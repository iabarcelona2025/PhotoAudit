import { getExtension, joinSafePath } from './fsAdapter';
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
 * Safe direct replacement when BOTH primary and backup folders were opened with
 * a writable adapter (Native showDirectoryPicker or Simulation):
 * 1. Copies damaged photo into <PRIMARY>/_cuarentena/<relPath> and verifies byte size
 * 2. Writes healthy replacement photo from backup into <PRIMARY>
 * Never deletes the damaged photo without verified quarantine backup.
 */
export async function executeSafeReplacementOnDisk(
  match: ReplacementCandidate,
  primaryAdapter: DirectoryAdapter,
  backupAdapter: DirectoryAdapter,
  keepQuarantineBackup = true
): Promise<string> {
  if (!primaryAdapter.canWrite) {
    throw new Error(
      'La carpeta principal se abrió en modo solo lectura. Usa el diálogo de guardado, el comando de Terminal o abre la carpeta con permisos de escritura.'
    );
  }

  const badPath = match.problemPhoto.relativePath;
  const goodPath = match.replacementPhoto.relativePath;
  let quarantineTarget: string | null = null;

  // Step 1 (optional, ON by default): Backup damaged file into _cuarentena/ and verify
  if (keepQuarantineBackup) {
    const badBuf = await primaryAdapter.readFileBuffer(badPath);
    quarantineTarget = await resolveUniquePath(
      primaryAdapter,
      joinSafePath(QUARANTINE_DIR, badPath)
    );
    await primaryAdapter.writeFileBuffer(quarantineTarget, badBuf);
    const verifiedQ = await primaryAdapter.getFileSize(quarantineTarget);
    if (verifiedQ !== badBuf.byteLength) {
      throw new Error('Falló la verificación del respaldo en cuarentena. Operación cancelada.');
    }
  }

  // Step 2: Write healthy replacement into primary folder replacing the damaged file
  const goodBuf = await backupAdapter.readFileBuffer(goodPath);
  const badExt = getExtension(match.problemPhoto.name);
  const goodExt = getExtension(match.replacementPhoto.name);

  let finalTarget = joinSafePath(badPath);
  const extChanged = badExt !== goodExt && goodExt.length > 0;
  if (extChanged) {
    const dot = finalTarget.lastIndexOf('.');
    const base = dot > 0 ? finalTarget.slice(0, dot) : finalTarget;
    finalTarget = await resolveUniquePath(primaryAdapter, `${base}.${goodExt}`);
  }

  await primaryAdapter.writeFileBuffer(finalTarget, goodBuf);
  const verifiedNew = await primaryAdapter.getFileSize(finalTarget);
  if (verifiedNew !== goodBuf.byteLength) {
    throw new Error(
      quarantineTarget
        ? `Falló la verificación al copiar el repuesto. El original sigue intacto en ${quarantineTarget}.`
        : 'Falló la verificación al copiar el repuesto en destino.'
    );
  }

  if (extChanged && finalTarget !== joinSafePath(badPath)) {
    await primaryAdapter.deleteFile(badPath);
  }

  return quarantineTarget
    ? `Copiada y sustituida (respaldo en ${quarantineTarget})`
    : `Copiada y sustituida directamente en ${finalTarget}`;
}
