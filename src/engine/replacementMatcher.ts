import { joinSafePath } from './fsAdapter';
import {
  DirectoryAdapter,
  PhotoFileRecord,
  QUARANTINE_DIR,
  ReplacementCandidate,
  ReplacementMatchMethod,
  ScanConfig,
} from './types';

export function hammingDistanceHex64(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let xor = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist++;
  }
  return dist;
}

function popcountHex64(hex: string | null | undefined): number {
  if (!hex || hex.length !== 16) return 0;
  let v = BigInt(`0x${hex}`);
  let count = 0;
  while (v > 0n) {
    v &= v - 1n;
    count++;
  }
  return count;
}

/**
 * Rejects degenerate/collapsed gradient hashes (e.g. blown-out pure white skies or flat regions)
 * that produce mostly 0s or mostly 1s and collide across unrelated photographs.
 */
function isHashInformative(
  hash: string | null | undefined,
  entropy: number | undefined,
  minEntropy = 11
): boolean {
  if (!hash || hash.length !== 16) return false;
  const ones = popcountHex64(hash);
  if (ones < 6 || ones > 58) return false;
  if (typeof entropy === 'number' && entropy < minEntropy) return false;
  return true;
}

function hasCompatibleAspectRatio(
  w1: number,
  h1: number,
  w2: number,
  h2: number
): boolean {
  if (w1 <= 0 || h1 <= 0 || w2 <= 0 || h2 <= 0) return true;
  const r1 = w1 / h1;
  const r2 = w2 / h2;
  const directDiff = Math.abs(r1 - r2) / Math.max(r1, r2);
  const rotatedDiff = Math.abs(r1 - 1 / r2) / Math.max(r1, 1 / r2);
  return Math.min(directDiff, rotatedDiff) <= 0.08;
}

function compareColorSignatures(
  sigA: number[] | null | undefined,
  sigB: number[] | null | undefined
): { meanAbsDiff: number; corr: number } | null {
  if (!sigA || !sigB || sigA.length === 0 || sigA.length !== sigB.length) return null;
  const n = sigA.length;
  let sumAbs = 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumAbs += Math.abs(sigA[i] - sigB[i]);
    sumA += sigA[i];
    sumB += sigB[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = sigA[i] - meanA;
    const db = sigB[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  const denom = Math.sqrt(varA * varB);
  const corr = denom > 1e-6 ? cov / denom : sumAbs / n < 6 ? 1 : 0;
  return { meanAbsDiff: sumAbs / n, corr };
}

/**
 * Top-half matching is ONLY appropriate when the damaged photo actually exhibits
 * a flat/gray visual corruption band affecting its lower half.
 */
function hasLowerHalfVisualCorruption(problem: PhotoFileRecord): boolean {
  const band = problem.bandAnalysis;
  if (!band) return false;
  return (
    band.largestContiguousPercent >= 10 &&
    band.bandStartPercent >= 30 &&
    band.bandEndPercent >= 68
  );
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

/**
 * Computes the destination relative path when replacing a damaged photo.
 * - Same extension: keeps the exact damaged file path.
 * - Different extension (cross-format visual replacement): keeps the damaged
 *   folder + base name but adopts the healthy file's real extension so the
 *   resulting file on disk never has a mismatched binary signature.
 */
export function resolveReplacementTargetPath(
  damagedRelativePath: string,
  replacementName: string
): string {
  const cleanBad = joinSafePath(damagedRelativePath);
  const slashIdx = cleanBad.lastIndexOf('/');
  const dir = slashIdx >= 0 ? cleanBad.slice(0, slashIdx) : '';
  const badFile = slashIdx >= 0 ? cleanBad.slice(slashIdx + 1) : cleanBad;

  if (hasSameExtension(badFile, replacementName)) {
    return cleanBad;
  }

  const goodDot = replacementName.lastIndexOf('.');
  const goodExt = goodDot > 0 ? replacementName.slice(goodDot) : '';
  if (!goodExt) return cleanBad;

  const badDot = badFile.lastIndexOf('.');
  const badStem = badDot > 0 ? badFile.slice(0, badDot) : badFile;
  const nextFile = `${badStem}${goodExt}`;
  return dir ? `${dir}/${nextFile}` : nextFile;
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
 * Enforces strict extension matching, multi-directional perceptual hashes (dHash + vHash),
 * spatial RGB color correlation, visual entropy guards against blown-out skies,
 * and strict lower-band gating for top-half matching.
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

  // Harmonize color verification thresholds smoothly with the user's similarity slider (maxDHashDistance: 2..19)
  const sliderRelax = Math.max(0, Math.min(1, (config.maxDHashDistance - 2) / 17));
  const diffNameMaxColorDiff = 18 + sliderRelax * 14; // ~24.6 at default dist=10
  const diffNameMinColorCorr = 0.91 - sliderRelax * 0.08; // ~0.87 at default dist=10
  const sameNameMaxColorDiff = 26 + sliderRelax * 18; // ~34.5 at default dist=10
  const sameNameMinColorCorr = 0.8 - sliderRelax * 0.12; // ~0.74 at default dist=10

  for (const problem of problemPhotos) {
    const sameBaseName = normalizeBaseName(problem.name) === candidateNormName;
    const sameExtension = hasSameExtension(candidate.name, problem.name);

    // Never treat files with the SAME base name but DIFFERENT extensions (e.g. IMG_001.CR2 vs IMG_001.JPG) as replaceable
    if (sameBaseName && !sameExtension) {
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

    const aspectOk = hasCompatibleAspectRatio(
      candidate.width,
      candidate.height,
      problem.width,
      problem.height
    );

    // 1. Exact SHA-256 (unlikely if damaged, but check first)
    if (candidate.sha256 && problem.sha256 && candidate.sha256 === problem.sha256) {
      hits.push({ problemPhoto: problem, matchMethod: 'sha256', hammingDistance: 0 });
      continue;
    }

    // 2. Full-image perceptual match (horizontal dHash + vertical vHash + spatial RGB color verification)
    if (aspectOk && candidate.dHash && problem.dHash) {
      const hDist = hammingDistanceHex64(candidate.dHash, problem.dHash);
      const hasBothVHash = Boolean(candidate.vHash && problem.vHash);
      const vDist = hasBothVHash
        ? hammingDistanceHex64(candidate.vHash, problem.vHash)
        : hDist;
      const combinedDist = Math.round((hDist + vDist) / 2);

      const hashesInformative =
        sameBaseName ||
        (isHashInformative(candidate.dHash, candidate.visualEntropy, 10) &&
          isHashInformative(problem.dHash, problem.visualEntropy, 10) &&
          (!hasBothVHash ||
            (isHashInformative(candidate.vHash, candidate.visualEntropy, 10) &&
              isHashInformative(problem.vHash, problem.visualEntropy, 10))));

      const colorCheck = compareColorSignatures(candidate.colorSig, problem.colorSig);
      const colorOk =
        !colorCheck ||
        (sameBaseName
          ? colorCheck.meanAbsDiff <= sameNameMaxColorDiff && colorCheck.corr >= sameNameMinColorCorr
          : colorCheck.meanAbsDiff <= diffNameMaxColorDiff && colorCheck.corr >= diffNameMinColorCorr);

      const maxH = config.maxDHashDistance;
      const maxV = sameBaseName ? config.maxDHashDistance + 2 : config.maxDHashDistance;
      const maxCombined = sameBaseName
        ? config.maxDHashDistance
        : Math.max(2, config.maxDHashDistance - 1);

      if (hashesInformative && colorOk && hDist <= maxH && vDist <= maxV && combinedDist <= maxCombined) {
        hits.push({ problemPhoto: problem, matchMethod: 'dhash', hammingDistance: combinedDist });
        continue;
      }
    }

    // 3. Top-half visual match — for photos with lower-half gray/flat corruption or structural truncation
    const hasFlatLowerBand = hasLowerHalfVisualCorruption(problem);
    const hasStructuralTruncation =
      problem.eofMarkerOk === false ||
      problem.findings.some(
        (f) =>
          f.code === 'JPEG_ZERO_RUN' ||
          f.code === 'JPEG_TRUNCATED_SCAN' ||
          f.code === 'FILE_ZERO_FILL'
      );

    if (
      aspectOk &&
      (hasFlatLowerBand || hasStructuralTruncation) &&
      candidate.dHashTop &&
      problem.dHashTop &&
      candidate.width > 0 &&
      candidate.height > 0
    ) {
      const topHDist = hammingDistanceHex64(candidate.dHashTop, problem.dHashTop);
      const hasBothTopVHash = Boolean(candidate.vHashTop && problem.vHashTop);
      const topVDist = hasBothTopVHash
        ? hammingDistanceHex64(candidate.vHashTop, problem.vHashTop)
        : topHDist;
      const topCombined = Math.round((topHDist + topVDist) / 2);

      // Require informative top-half contrast so blown-out white skies can never collide
      const topInformative =
        isHashInformative(candidate.dHashTop, candidate.visualEntropyTop, 13) &&
        isHashInformative(problem.dHashTop, problem.visualEntropyTop, 13) &&
        (!hasBothTopVHash ||
          (isHashInformative(candidate.vHashTop, candidate.visualEntropyTop, 13) &&
            isHashInformative(problem.vHashTop, problem.visualEntropyTop, 13)));

      const topColorCheck = compareColorSignatures(candidate.colorSigTop, problem.colorSigTop);
      const strictTruncationOnly = !hasFlatLowerBand && hasStructuralTruncation;
      const topColorOk = strictTruncationOnly
        ? Boolean(topColorCheck && topColorCheck.meanAbsDiff <= 16 && topColorCheck.corr >= 0.93)
        : !topColorCheck ||
          (sameBaseName
            ? topColorCheck.meanAbsDiff <= sameNameMaxColorDiff &&
              topColorCheck.corr >= sameNameMinColorCorr
            : topColorCheck.meanAbsDiff <= diffNameMaxColorDiff &&
              topColorCheck.corr >= diffNameMinColorCorr);

      const maxTop = strictTruncationOnly
        ? Math.min(5, config.maxTopDHashDistance)
        : config.maxTopDHashDistance;

      if (
        topInformative &&
        topColorOk &&
        topHDist <= maxTop &&
        topVDist <= maxTop &&
        topCombined <= maxTop
      ) {
        hits.push({
          problemPhoto: problem,
          matchMethod: 'dhash_top',
          hammingDistance: topCombined,
        });
        continue;
      }
    }

    // 4. Optional normalized filename + same-extension match (essential when damaged file failed to decode at all)
    if (config.matchByFilename && sameBaseName && sameExtension) {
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

  const sameBaseName =
    normalizeBaseName(match.problemPhoto.name) ===
    normalizeBaseName(match.replacementPhoto.name);
  const sameExt = hasSameExtension(match.problemPhoto.name, match.replacementPhoto.name);

  if (sameBaseName && !sameExt) {
    const badExt = extractNormalizedExtension(match.problemPhoto.name) || 'sin extensión';
    const goodExt = extractNormalizedExtension(match.replacementPhoto.name) || 'sin extensión';
    throw new Error(
      `Sustitución bloqueada: no se puede sustituir "${match.problemPhoto.name}" (.${badExt}) por un archivo con el mismo nombre y extensión diferente (.${goodExt}).`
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

  const targetWritePath = resolveReplacementTargetPath(
    resolvedBadPath,
    match.replacementPhoto.name
  );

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

  // Step 2: Copy healthy photo into the bad photo's folder (preserving honest extension if cross-format)
  const goodBuf = await backupAdapter.readFileBuffer(goodPath);
  await primaryAdapter.writeFileBuffer(targetWritePath, goodBuf);

  const verifiedNew = await primaryAdapter.getFileSize(targetWritePath);
  if (verifiedNew !== goodBuf.byteLength) {
    throw new Error(
      quarantineTarget
        ? `Falló la verificación al copiar el repuesto. El original sigue intacto en ${quarantineTarget}.`
        : 'Falló la verificación al copiar el repuesto en destino.'
    );
  }

  // Step 3: If cross-format replacement wrote a new extension (e.g. .png replacing .jpg), remove the old broken file
  if (targetWritePath !== resolvedBadPath && badExists) {
    try {
      await primaryAdapter.deleteFile(resolvedBadPath);
    } catch {
      // Non-fatal if browser denied delete; replacement file is already verified on disk
    }
  }

  return quarantineTarget
    ? `Foto buena copiada y sustituida como "${targetWritePath}" (respaldo en ${quarantineTarget})`
    : `Foto buena copiada y sustituida directamente como "${targetWritePath}"`;
}

