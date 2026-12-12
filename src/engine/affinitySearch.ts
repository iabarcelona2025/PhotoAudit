import { hammingDistanceHex64 } from './matcher';
import { PhotoFileRecord } from './types';

export interface SearchSourceRecord {
  sourceFolderLabel: string;
  record: PhotoFileRecord;
}

export type AffinityMatchBasis =
  | 'dhash_full'
  | 'dhash_top_same_dims'
  | 'dhash_top'
  | 'filename_fallback';

export interface AffinityCandidate {
  sourceFolderLabel: string;
  candidate: PhotoFileRecord;
  affinityPercent: number;
  matchBasis: AffinityMatchBasis;
  hammingDistance: number | null;
}

export interface ProblemAffinityResult {
  problem: PhotoFileRecord;
  matches: AffinityCandidate[];
}

function normalizeStem(filename: string): string {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  return stem
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function formatAffinityBasis(basis: AffinityMatchBasis): string {
  switch (basis) {
    case 'dhash_full':
      return 'Afinidad visual completa (dHash)';
    case 'dhash_top_same_dims':
      return 'Mitad superior + mismas dimensiones';
    case 'dhash_top':
      return 'Afinidad mitad superior (dHash)';
    case 'filename_fallback':
      return 'Nombre coincidente (error sin decodificar)';
  }
}

/**
 * Matches each problematic file against a pool of STRICTLY HEALTHY (`health === 'sana'`)
 * candidate photos from external/internal search folders, ranked by visual image affinity.
 */
export function computeAffinityResults(
  problems: PhotoFileRecord[],
  searchPool: SearchSourceRecord[],
  minAffinityPercent: number,
  maxMatchesPerProblem = 4
): ProblemAffinityResult[] {
  // Strictly keep only healthy candidate files
  const healthyPool = searchPool.filter((entry) => entry.record.health === 'sana');

  const results: ProblemAffinityResult[] = problems.map((problem) => {
    const problemStem = normalizeStem(problem.name);
    const isTruncatedOrBanded =
      problem.eofMarkerOk === false || Boolean(problem.bandAnalysis?.hasSuspiciousBand);

    const candidates: AffinityCandidate[] = [];

    for (const entry of healthyPool) {
      const cand = entry.record;
      // Avoid matching the exact same binary file if the user re-added the same folder
      if (cand.sha256 === problem.sha256 && cand.relativePath === problem.relativePath) {
        continue;
      }

      const sameDims =
        problem.width > 0 &&
        problem.height > 0 &&
        cand.width === problem.width &&
        cand.height === problem.height;

      const distFull =
        problem.dHash && cand.dHash ? hammingDistanceHex64(problem.dHash, cand.dHash) : null;
      const distTop =
        problem.dHashTop && cand.dHashTop
          ? hammingDistanceHex64(problem.dHashTop, cand.dHashTop)
          : null;

      let bestAffinity = 0;
      let bestBasis: AffinityMatchBasis | null = null;
      let bestDist: number | null = null;

      if (distFull !== null) {
        const fullScore = Math.round(((64 - distFull) / 64) * 100);
        bestAffinity = fullScore;
        bestBasis = 'dhash_full';
        bestDist = distFull;
      }

      if (distTop !== null) {
        const topScore = Math.round(((64 - distTop) / 64) * 100);
        // When the bad file is truncated or has a lower gray band, top-half affinity is far more reliable
        const preferTop =
          sameDims || isTruncatedOrBanded
            ? topScore >= bestAffinity
            : topScore > bestAffinity + 4;

        if (preferTop && topScore >= minAffinityPercent) {
          bestAffinity = topScore;
          bestBasis = sameDims ? 'dhash_top_same_dims' : 'dhash_top';
          bestDist = distTop;
        }
      }

      // Fallback by exact normalized filename when the damaged photo could not be visually decoded at all
      if (!problem.dHash && problemStem.length >= 3 && normalizeStem(cand.name) === problemStem) {
        bestAffinity = 100;
        bestBasis = 'filename_fallback';
        bestDist = null;
      }

      if (bestBasis && bestAffinity >= minAffinityPercent) {
        candidates.push({
          sourceFolderLabel: entry.sourceFolderLabel,
          candidate: cand,
          affinityPercent: bestAffinity,
          matchBasis: bestBasis,
          hammingDistance: bestDist,
        });
      }
    }

    // Sort candidates: highest affinity first, then exact filename boost, then higher resolution
    candidates.sort((a, b) => {
      if (b.affinityPercent !== a.affinityPercent) {
        return b.affinityPercent - a.affinityPercent;
      }
      const aName = normalizeStem(a.candidate.name) === problemStem ? 1 : 0;
      const bName = normalizeStem(b.candidate.name) === problemStem ? 1 : 0;
      if (bName !== aName) return bName - aName;
      return b.candidate.width * b.candidate.height - a.candidate.width * a.candidate.height;
    });

    return {
      problem,
      matches: candidates.slice(0, maxMatchesPerProblem),
    };
  });

  // Sort problems: those with best healthy matches first, then descending affinity
  results.sort((a, b) => {
    const aBest = a.matches[0]?.affinityPercent ?? -1;
    const bBest = b.matches[0]?.affinityPercent ?? -1;
    if (bBest !== aBest) return bBest - aBest;
    return a.problem.relativePath.localeCompare(b.problem.relativePath, 'es');
  });

  return results;
}

export function buildAffinityMatchesCsv(results: ProblemAffinityResult[]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const headers = [
    'Fichero_Erroneo',
    'Ruta_Erroneo',
    'Estado_Erroneo',
    'Carpeta_Busqueda',
    'Copia_Sana_Encontrada',
    'Ruta_Copia_Sana',
    'Afinidad_Pct',
    'Criterio_Afinidad',
    'Distancia_dHash',
    'Resolucion_Sana',
    'Bytes_Sana',
  ];

  const rows: string[] = [];
  for (const item of results) {
    if (item.matches.length === 0) {
      rows.push(
        [
          item.problem.name,
          item.problem.relativePath,
          item.problem.health,
          '',
          'Sin coincidencia sana encontrada',
          '',
          '',
          '',
          '',
          '',
          '',
        ]
          .map(esc)
          .join(',')
      );
      continue;
    }
    for (const m of item.matches) {
      rows.push(
        [
          item.problem.name,
          item.problem.relativePath,
          item.problem.health,
          m.sourceFolderLabel,
          m.candidate.name,
          m.candidate.relativePath,
          `${m.affinityPercent}%`,
          formatAffinityBasis(m.matchBasis),
          m.hammingDistance ?? '',
          m.candidate.width > 0 ? `${m.candidate.width}x${m.candidate.height}` : '',
          m.candidate.size,
        ]
          .map(esc)
          .join(',')
      );
    }
  }

  return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
}
