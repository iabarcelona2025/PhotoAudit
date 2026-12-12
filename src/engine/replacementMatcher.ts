import { joinSafePath } from './fsAdapter';
import {
  DirectoryAdapter,
  PhotoFileRecord,
  QUARANTINE_DIR,
  ReplacementCandidate,
  ReplacementMatchMethod,
  ScanConfig,
} from './types';

export function hammingDistanceHex64(a: string | null, b: string | null): number {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let xor = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist++;
  }
  return dist;
}

export function extractNormalizedExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return '';
  return filename.slice(dot + 1).toLowerCase().trim();
}

export function hasSameExtension(nameA: string, nameB: string): boolean {
  const extA = extractNormalizedExtension(nameA);
  const extB = extractNormalizedExtension(nameB);
  return extA.length > 0 && extA === extB;
}

export function normalizeBaseName(filename: string): string {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  return stem
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '_')
    .trim();
}

export interface LiveMatchHit {
  problemPhoto: PhotoFileRecord;
  matchMethod: ReplacementMatchMethod;
  hammingDistance: number | null;
}

/**
 * Checks a single HEALTHY candidate photo from a secondary device against
 * the catalog of damaged/suspect photos found in Step 1.
 * Returns all matching problem photos (typically 0 or 1, preferring strongest match).
 */
export function findMatchesForBackupCandidate(
  candidate: PhotoFileRecord,
  problemPhotos: PhotoFileRecord[],
  config: ScanConfig
): LiveMatchHit[] {
  // Only healthy copies from Device 2 should trigger replacement alerts
  if (candidate.health !== 'sana') return [];
  if (problemPhotos.length === 0) return [];

  const hits: LiveMatchHit[] = [];
  const candidateNormName = normalizeBaseName(candidate.name);
  const candidateMaxEdge = Math.max(candidate.width, candidate.height);

  for (const problem of problemPhotos) {
    // Never treat files with different extensions (e.g. .CR2 vs .JPG or .PNG vs .JPG) as replaceable
    if (!hasSameExtension(candidate.name, problem.name)) {
      continue;
    }

    // Reject tiny downgraded thumbnails when both dimensions are known
    const problemMaxEdge = Math.max(problem.width, problem.height);
    if (
      candidateMaxEdge > 0 &&
      problemMaxEdge > 0 &&
      config.minReplacementScalePercent > 0 &&
      candidateMaxEdge < problemMaxEdge * (config.minReplacementScalePercent / 100)
    ) {
      continue;
    }

    // 1. Exact SHA-256 (unlikely if damaged, but check first)
    if (candidate.sha256 && problem.sha256 && candidate.sha256 === problem.sha256) {
      hits.push({ problemPhoto: problem, matchMethod: 'sha256', hammingDistance: 0 });
      continue;
    }

    // 2. Full perceptual dHash match
    if (candidate.dHash && problem.dHash) {
      const dist = hammingDistanceHex64(candidate.dHash, problem.dHash);
      if (dist <= config.maxDHashDistance) {
        hits.push({ problemPhoto: problem, matchMethod: 'dhash', hammingDistance: dist });
        continue;
      }
    }

    // 3. Top-half dHash + same dimensions (specifically rescues truncated or gray-banded photos)
    if (
      candidate.dHashTop &&
      problem.dHashTop &&
      candidate.width > 0 &&
      candidate.height > 0 &&
      candidate.width === problem.width &&
      candidate.height === problem.height
    ) {
      const topDist = hammingDistanceHex64(candidate.dHashTop, problem.dHashTop);
      if (topDist <= config.maxTopDHashDistance) {
        hits.push({
          problemPhoto: problem,
          matchMethod: 'dhash_top',
          hammingDistance: topDist,
        });
        continue;
      }
    }

    // 4. Optional normalized filename match (essential when damaged file failed to decode at all)
    if (config.matchByFilename) {
      if (normalizeBaseName(problem.name) === candidateNormName) {
        const dist =
          candidate.dHash && problem.dHash
            ? hammingDistanceHex64(candidate.dHash, problem.dHash)
            : null;
        hits.push({
          problemPhoto: problem,
          matchMethod: 'filename',
          hammingDistance: dist,
        });
      }
    }
  }

  return hits;
}

async function resolveUniquePath(
  adapter: DirectoryAdapter,
  desiredPath: string
): Promise<string> {
  const clean = joinSafePath(desiredPath);
  if (!(await adapter.exists(clean))) return clean;

  const slashIdx = clean.lastIndexOf('/');
  const dir = slashIdx >= 0 ? clean.slice(0, slashIdx) : '';
  const file = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
  const dotIdx = file.lastIndexOf('.');
  const stem = dotIdx > 0 ? file.slice(0, dotIdx) : file;
  const ext = dotIdx > 0 ? file.slice(dotIdx) : '';

  for (let n = 2; n < 10_000; n++) {
    const candidate = dir ? `${dir}/${stem}__${n}${ext}` : `${stem}__${n}${ext}`;
    if (!(await adapter.exists(candidate))) return candidate;
  }
  throw new Error(`No se pudo generar un nombre libre para "${desiredPath}".`);
}

/**
 * Complete automatic replacement on disk:
 * 1. Locates the damaged photo inside the destination folder (supports root folder or direct subfolder)
 * 2. Optionally backs up the damaged photo into <PRIMARY>/_cuarentena/<relPath> and verifies byte size
 * 3. Copies the healthy replacement photo directly into the damaged photo's folder with the EXACT SAME filename
 * 4. Verifies the written file size matches the healthy source byte-for-byte
 */
export async function executeSafeReplacementOnDisk(
  match: ReplacementCandidate,
  primaryAdapter: DirectoryAdapter,
  backupAdapter: DirectoryAdapter,
  keepQuarantineBackup = true
): Promise<string> {
  if (!primaryAdapter.canWrite) {
    throw new Error(
      'La carpeta principal no tiene permiso de escritura. Concede acceso a la carpeta destino para sustituir automáticamente.'
    );
  }

  if (!hasSameExtension(match.problemPhoto.name, match.replacementPhoto.name)) {
    const badExt = extractNormalizedExtension(match.problemPhoto.name) || 'sin extensión';
    const goodExt = extractNormalizedExtension(match.replacementPhoto.name) || 'sin extensión';
    throw new Error(
      `Sustitución bloqueada: no se puede sustituir "${match.problemPhoto.name}" (.${badExt}) por un archivo con extensión diferente (.${goodExt}).`
    );
  }

  const badRelPath = joinSafePath(match.problemPhoto.relativePath);
  const badFileNameOnly = joinSafePath(match.problemPhoto.name);
  const goodPath = match.replacementPhoto.relativePath;

  // Locate exact target file inside the selected destination folder
  let resolvedBadPath = badRelPath;
  let badExists = await primaryAdapter.exists(badRelPath);
  if (!badExists && badFileNameOnly !== badRelPath) {
    const existsAtRoot = await primaryAdapter.exists(badFileNameOnly);
    if (existsAtRoot) {
      resolvedBadPath = badFileNameOnly;
      badExists = true;
    }
  }

  if (
    !badExists &&
    primaryAdapter.kind === 'native' &&
    primaryAdapter.label.toLowerCase() !== match.problemPhoto.sourceLabel.toLowerCase()
  ) {
    throw new Error(
      `La carpeta elegida ("${primaryAdapter.label}") no contiene "${match.problemPhoto.relativePath}". Selecciona la carpeta "${match.problemPhoto.sourceLabel}".`
    );
  }

  let quarantineTarget: string | null = null;

  // Step 1 (optional, ON by default): Backup damaged file into _cuarentena/ and verify
  if (keepQuarantineBackup && badExists) {
    const badBuf = await primaryAdapter.readFileBuffer(resolvedBadPath);
    quarantineTarget = await resolveUniquePath(
      primaryAdapter,
      joinSafePath(QUARANTINE_DIR, resolvedBadPath)
    );
    await primaryAdapter.writeFileBuffer(quarantineTarget, badBuf);
    const verifiedQ = await primaryAdapter.getFileSize(quarantineTarget);
    if (verifiedQ !== badBuf.byteLength) {
      throw new Error('Falló la verificación del respaldo en cuarentena. Operación cancelada.');
    }
  }

  // Step 2: Copy healthy photo directly into the bad photo's folder with the EXACT SAME filename
  const goodBuf = await backupAdapter.readFileBuffer(goodPath);
  await primaryAdapter.writeFileBuffer(resolvedBadPath, goodBuf);

  const verifiedNew = await primaryAdapter.getFileSize(resolvedBadPath);
  if (verifiedNew !== goodBuf.byteLength) {
    throw new Error(
      quarantineTarget
        ? `Falló la verificación al copiar el repuesto. El original sigue intacto en ${quarantineTarget}.`
        : 'Falló la verificación al copiar el repuesto en destino.'
    );
  }

  return quarantineTarget
    ? `Foto buena copiada y sustituida como "${resolvedBadPath}" (respaldo en ${quarantineTarget})`
    : `Foto buena copiada y sustituida directamente como "${resolvedBadPath}"`;
}

