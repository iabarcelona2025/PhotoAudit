import { parseExifDateToLocalMs } from './forensicFingerprints';
import { joinSafePath } from './fsAdapter';
import {
  DirectoryAdapter,
  ExifShotFingerprint,
  ImageFormatKind,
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

function getAspectCompatibility(
  w1: number,
  h1: number,
  w2: number,
  h2: number
): { directOk: boolean; rotatedOk: boolean; anyOk: boolean } {
  if (w1 <= 0 || h1 <= 0 || w2 <= 0 || h2 <= 0) {
    return { directOk: true, rotatedOk: false, anyOk: true };
  }
  const r1 = w1 / h1;
  const r2 = w2 / h2;
  const directDiff = Math.abs(r1 - r2) / Math.max(r1, r2);
  const rotatedDiff = Math.abs(r1 - 1 / r2) / Math.max(r1, 1 / r2);
  const directOk = directDiff <= 0.1;
  const rotatedOk = rotatedDiff <= 0.1;
  return { directOk, rotatedOk, anyOk: directOk || rotatedOk };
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

type RotationDeg = 0 | 90 | 180 | 270;

function sampleGridIndex(x: number, y: number, size: number, rot: RotationDeg): number {
  switch (rot) {
    case 0:
      return y * size + x;
    case 90:
      return (size - 1 - x) * size + y;
    case 180:
      return (size - 1 - y) * size + (size - 1 - x);
    case 270:
      return x * size + (size - 1 - y);
  }
}

interface PurePixelScore {
  lumaCorr: number;
  gradCorr: number;
  centeredLumaMae: number;
  rgbCorr: number;
  rgbMae: number;
  usableContrastOk: boolean;
  equivalentDist: number;
}

/**
 * Pure pixel-to-pixel comparison on the downsampled 16x16 luminance and 8x8 RGB grids.
 * Invariant to file name, file extension, compression format, pixel resolution, and EXIF rotation.
 */
function comparePurePixelGrids(
  lumaA: number[],
  rgbA: number[] | null | undefined,
  lumaB: number[],
  rgbB: number[] | null | undefined,
  rowCount: number,
  rotB: RotationDeg
): PurePixelScore {
  const cols = 16;
  const rows = Math.max(4, Math.min(16, rowCount));
  const n = rows * cols;

  // 1. Luminance ZNCC + centered MAE + visual texture/contrast check
  let sumA = 0;
  let sumB = 0;
  let nonExtremeA = 0;
  let nonExtremeB = 0;

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const a = lumaA[y * 16 + x];
      const b = lumaB[sampleGridIndex(x, y, 16, rotB)];
      sumA += a;
      sumB += b;
      if (a > 8 && a < 247) nonExtremeA++;
      if (b > 8 && b < 247) nonExtremeB++;
    }
  }

  const meanA = sumA / n;
  const meanB = sumB / n;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  let centeredAbs = 0;

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const da = lumaA[y * 16 + x] - meanA;
      const db = lumaB[sampleGridIndex(x, y, 16, rotB)] - meanB;
      cov += da * db;
      varA += da * da;
      varB += db * db;
      centeredAbs += Math.abs(da - db);
    }
  }

  const stdA = Math.sqrt(varA / n);
  const stdB = Math.sqrt(varB / n);
  const denom = Math.sqrt(varA * varB);
  const lumaCorr = denom > 1e-6 ? cov / denom : 0;
  const centeredLumaMae = centeredAbs / n;

  // Reject featureless/blown-out regions (like pure white skies) so unrelated photos never collide
  const usableRatioA = nonExtremeA / n;
  const usableRatioB = nonExtremeB / n;
  const minStd = rows < 16 ? 12 : 8;
  const minUsableRatio = rows < 16 ? 0.45 : 0.3;
  const usableContrastOk =
    stdA >= minStd &&
    stdB >= minStd &&
    usableRatioA >= minUsableRatio &&
    usableRatioB >= minUsableRatio;

  // 2. Spatial gradient correlation (horizontal + vertical finite differences)
  // Two unrelated photos with bright sky + dark ground have near-zero fine gradient correlation,
  // whereas resized/re-encoded/recompressed copies of the same photo score 0.85..0.99+.
  let gCov = 0;
  let gVarA = 0;
  let gVarB = 0;

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const a0 = lumaA[y * 16 + x];
      const b0 = lumaB[sampleGridIndex(x, y, 16, rotB)];

      if (x + 1 < cols) {
        const ga = lumaA[y * 16 + (x + 1)] - a0;
        const gb = lumaB[sampleGridIndex(x + 1, y, 16, rotB)] - b0;
        gCov += ga * gb;
        gVarA += ga * ga;
        gVarB += gb * gb;
      }
      if (y + 1 < rows) {
        const ga = lumaA[(y + 1) * 16 + x] - a0;
        const gb = lumaB[sampleGridIndex(x, y + 1, 16, rotB)] - b0;
        gCov += ga * gb;
        gVarA += ga * ga;
        gVarB += gb * gb;
      }
    }
  }

  const gDenom = Math.sqrt(gVarA * gVarB);
  const gradCorr = gDenom > 1e-6 ? gCov / gDenom : 0;

  // 3. Spatial RGB color verification on the 8x8 color grid (proportional rows for partial top match)
  let rgbCorr = lumaCorr;
  let rgbMae = centeredLumaMae;

  if (rgbA && rgbB && rgbA.length === 192 && rgbB.length === 192) {
    const rgbRows = Math.max(2, Math.min(8, Math.floor((rows / 16) * 8)));
    const rgbCount = rgbRows * 8 * 3;
    let rSumA = 0;
    let rSumB = 0;
    let rAbs = 0;

    for (let y = 0; y < rgbRows; y++) {
      for (let x = 0; x < 8; x++) {
        const idxA = (y * 8 + x) * 3;
        const idxB = sampleGridIndex(x, y, 8, rotB) * 3;
        for (let c = 0; c < 3; c++) {
          const va = rgbA[idxA + c];
          const vb = rgbB[idxB + c];
          rSumA += va;
          rSumB += vb;
          rAbs += Math.abs(va - vb);
        }
      }
    }

    const rMeanA = rSumA / rgbCount;
    const rMeanB = rSumB / rgbCount;
    let rCov = 0;
    let rVarA = 0;
    let rVarB = 0;

    for (let y = 0; y < rgbRows; y++) {
      for (let x = 0; x < 8; x++) {
        const idxA = (y * 8 + x) * 3;
        const idxB = sampleGridIndex(x, y, 8, rotB) * 3;
        for (let c = 0; c < 3; c++) {
          const da = rgbA[idxA + c] - rMeanA;
          const db = rgbB[idxB + c] - rMeanB;
          rCov += da * db;
          rVarA += da * da;
          rVarB += db * db;
        }
      }
    }

    const rDenom = Math.sqrt(rVarA * rVarB);
    rgbCorr = rDenom > 1e-6 ? rCov / rDenom : rAbs / rgbCount < 6 ? 1 : 0;
    rgbMae = rAbs / rgbCount;
  }

  const combinedQuality = Math.max(0, Math.min(1, lumaCorr * 0.45 + gradCorr * 0.35 + rgbCorr * 0.2));
  const equivalentDist = Math.max(0, Math.min(64, Math.round((1 - combinedQuality) * 64)));

  return {
    lumaCorr,
    gradCorr,
    centeredLumaMae,
    rgbCorr,
    rgbMae,
    usableContrastOk,
    equivalentDist,
  };
}

/**
 * Top-half / partial matching is used when the damaged photo has a flat gray band
 * or structural truncation affecting its lower region.
 */
function hasLowerHalfVisualCorruption(problem: PhotoFileRecord): boolean {
  const band = problem.bandAnalysis;
  if (!band) return false;
  return (
    band.largestContiguousPercent >= 10 &&
    band.bandStartPercent >= 25 &&
    band.bandEndPercent >= 65
  );
}

const STRUCTURAL_TRUNCATION_CODES = new Set([
  'DEAD_SECTOR_FILL',
  'JPG_ENTROPY_ZERO_BLOCK',
  'JPG_SEGMENT_TRUNCATED',
  'JPG_ENTROPY_CORRUPT',
  'JPG_NO_EOI',
  'PNG_CHUNK_TRUNCATED',
  'PNG_CRC_MISMATCH',
  'PNG_NO_IEND',
  'WEBP_TRUNCATED',
  'GIF_TRUNCATED',
  'BMP_TRUNCATED',
  'FLAT_GRAY_BAND',
]);

function hasStructuralLowerCorruption(problem: PhotoFileRecord): boolean {
  if (problem.eofMarkerOk === false) return true;
  return problem.findings.some((f) => STRUCTURAL_TRUNCATION_CODES.has(f.code));
}

function numericClose(a: number | undefined, b: number | undefined, relTol = 0.03): boolean {
  if (a === undefined || b === undefined) return true;
  const maxV = Math.max(Math.abs(a), Math.abs(b), 1e-9);
  return Math.abs(a - b) / maxV <= relTol;
}

/**
 * Matches two photos by internal EXIF capture metadata (exact capture second + subseconds +
 * camera model + exposure settings), even across different names, formats, and file sizes.
 */
function matchesExifShot(
  a: ExifShotFingerprint | null | undefined,
  b: ExifShotFingerprint | null | undefined
): boolean {
  if (!a || !b) return false;
  if (!a.dateTimeOriginal || a.dateTimeOriginal !== b.dateTimeOriginal) return false;

  if (a.subSec && b.subSec && a.subSec !== b.subSec) return false;
  if (a.make && b.make && a.make !== b.make) return false;
  if (a.model && b.model && a.model !== b.model) return false;
  if (!numericClose(a.exposureTime, b.exposureTime)) return false;
  if (!numericClose(a.fNumber, b.fNumber)) return false;
  if (!numericClose(a.iso, b.iso, 0.01)) return false;
  if (!numericClose(a.focalLength, b.focalLength)) return false;

  // Require at least one corroborating camera/capture attribute besides the timestamp
  const corroborated =
    Boolean(a.subSec && b.subSec && a.subSec === b.subSec) ||
    Boolean(a.model && b.model && a.model === b.model) ||
    Boolean(a.make && b.make && a.make === b.make) ||
    (a.iso !== undefined && b.iso !== undefined) ||
    (a.exposureTime !== undefined && b.exposureTime !== undefined) ||
    (a.fNumber !== undefined && b.fNumber !== undefined) ||
    (a.focalLength !== undefined && b.focalLength !== undefined);

  return corroborated;
}

/**
 * Counts how many intact high-entropy 4 KB binary blocks match at identical offsets (>= 16 KB).
 */
function countSharedBinaryChunks(
  a: string[] | null | undefined,
  b: string[] | null | undefined
): number {
  if (!a || !b || a.length < 2 || b.length < 2) return 0;
  const setA = new Set(a);
  let shared = 0;
  for (const h of b) {
    if (setA.has(h)) shared++;
  }
  return shared;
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
 * Returns true if a backup file is genuinely healthy and usable as a replacement:
 * - Either health === 'sana'
 * - Or health === 'sospechosa' ONLY because its filename extension was renamed
 *   (FORMAT_EXT_MISMATCH), while its binary container, encoding, and decoded pixels are 100% intact.
 */
export function isUsableHealthyBackup(rec: PhotoFileRecord): boolean {
  if (rec.health === 'sana') return true;
  if (rec.health !== 'sospechosa' || !rec.decodesOk) return false;
  if (rec.bandAnalysis?.hasSuspiciousBand) return false;
  const nonOk = rec.findings.filter((f) => f.severity !== 'ok');
  return nonOk.length > 0 && nonOk.every((f) => f.code === 'FORMAT_EXT_MISMATCH');
}

function canonicalExtensionForFormat(format?: ImageFormatKind): string | null {
  switch (format) {
    case 'JPEG':
      return '.jpg';
    case 'PNG':
      return '.png';
    case 'WEBP':
      return '.webp';
    case 'GIF':
      return '.gif';
    case 'BMP':
      return '.bmp';
    default:
      return null;
  }
}

function extensionMatchesBinaryFormat(extNoDot: string, format?: ImageFormatKind): boolean {
  const e = extNoDot.toLowerCase();
  if (!format) return false;
  if (format === 'JPEG') return e === 'jpg' || e === 'jpeg';
  if (format === 'PNG') return e === 'png';
  if (format === 'WEBP') return e === 'webp';
  if (format === 'GIF') return e === 'gif';
  if (format === 'BMP') return e === 'bmp';
  return false;
}

/**
 * Computes the destination relative path when replacing a damaged photo:
 * - If the healthy file's real binary format matches the damaged file's extension,
 *   keeps the exact damaged filename and extension (even if the backup copy had a renamed extension).
 * - If the healthy file is truly a different image format (e.g. genuine PNG replacing a damaged JPG),
 *   keeps the damaged folder + base name and adopts the healthy file's real extension so the
 *   resulting file on disk never has a mismatched binary signature.
 */
export function resolveReplacementTargetPath(
  damagedRelativePath: string,
  replacementName: string,
  replacementFormat?: ImageFormatKind
): string {
  const cleanBad = joinSafePath(damagedRelativePath);
  const slashIdx = cleanBad.lastIndexOf('/');
  const dir = slashIdx >= 0 ? cleanBad.slice(0, slashIdx) : '';
  const badFile = slashIdx >= 0 ? cleanBad.slice(slashIdx + 1) : cleanBad;
  const badExtNoDot = extractNormalizedExtension(badFile);

  if (
    hasSameExtension(badFile, replacementName) ||
    extensionMatchesBinaryFormat(badExtNoDot, replacementFormat)
  ) {
    return cleanBad;
  }

  const realExtFromFormat = canonicalExtensionForFormat(replacementFormat);
  const goodDot = replacementName.lastIndexOf('.');
  const goodExtFromName = goodDot > 0 ? replacementName.slice(goodDot) : '';
  const finalExt = realExtFromFormat ?? goodExtFromName;
  if (!finalExt) return cleanBad;

  const badDot = badFile.lastIndexOf('.');
  const badStem = badDot > 0 ? badFile.slice(0, badDot) : badFile;
  const nextFile = `${badStem}${finalExt}`;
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
 *
 * Pure pixel engine:
 * 1. Exact SHA-256 match
 * 2. Full-image pure pixel analysis (16x16 luminance ZNCC + 15x15 edge gradient correlation + 8x8 RGB)
 *    supporting different filenames, extensions, image sizes, recompression, and EXIF rotations
 * 3. Perceptual dHash + vHash + RGB fallback (for legacy cached catalogs)
 * 4. Partial uncorrupted upper-region pixel analysis (dynamic top 25%..75% rows) for truncated/gray-band photos
 * 5. Optional exact filename + same-extension fallback (when damaged file could not decode at all)
 */
export function findMatchesForBackupCandidate(
  candidate: PhotoFileRecord,
  problemPhotos: PhotoFileRecord[],
  config: ScanConfig
): LiveMatchHit[] {
  if (!isUsableHealthyBackup(candidate)) return [];
  if (problemPhotos.length === 0) return [];

  const hits: LiveMatchHit[] = [];
  const candidateNormName = normalizeBaseName(candidate.name);
  const candidateMaxEdge = Math.max(candidate.width, candidate.height);

  // Harmonize pixel similarity thresholds smoothly with the user's similarity slider (maxDHashDistance: 2..19)
  const sliderRelax = Math.max(0, Math.min(1, (config.maxDHashDistance - 2) / 17));
  const minLumaCorr = 0.955 - sliderRelax * 0.085; // ~0.915 at default 84%
  const minGradCorr = 0.88 - sliderRelax * 0.16; // ~0.805 at default 84%
  const minRgbCorr = 0.935 - sliderRelax * 0.095; // ~0.89 at default 84%
  const maxRgbMae = 22 + sliderRelax * 18; // ~30.5 at default 84%
  const maxCenteredLumaMae = 18 + sliderRelax * 15; // ~25 at default 84%

  const diffNameMaxColorDiff = 18 + sliderRelax * 14;
  const diffNameMinColorCorr = 0.91 - sliderRelax * 0.08;
  const sameNameMaxColorDiff = 26 + sliderRelax * 18;
  const sameNameMinColorCorr = 0.8 - sliderRelax * 0.12;

  // Pre-count 2-second mtime buckets among undecodable problem photos so batch-recovered
  // folders where dozens of files share one identical timestamp never cause false matches.
  const undecodableMtimeBuckets = new Map<number, number>();
  for (const p of problemPhotos) {
    if (!p.decodesOk && p.lastModified > 0) {
      const bucket = Math.floor(p.lastModified / 2000);
      undecodableMtimeBuckets.set(bucket, (undecodableMtimeBuckets.get(bucket) ?? 0) + 1);
    }
  }
  const candidateExifMs = parseExifDateToLocalMs(candidate.exifShot?.dateTimeOriginal);
  const tenMinutesAgoMs = Date.now() - 10 * 60 * 1000;

  for (const problem of problemPhotos) {
    const sameBaseName = normalizeBaseName(problem.name) === candidateNormName;
    const sameExtension = hasSameExtension(candidate.name, problem.name);

    // Never treat files with the SAME base name but DIFFERENT extensions (e.g. IMG_001.CR2 vs IMG_001.JPG) as replaceable
    if (sameBaseName && !sameExtension) {
      continue;
    }

    // Respect user's minimum scale slider (0% allows any resolution)
    const problemMaxEdge = Math.max(problem.width, problem.height);
    if (
      candidateMaxEdge > 0 &&
      problemMaxEdge > 0 &&
      config.minReplacementScalePercent > 0 &&
      candidateMaxEdge < problemMaxEdge * (config.minReplacementScalePercent / 100)
    ) {
      continue;
    }

    const aspect = getAspectCompatibility(
      candidate.width,
      candidate.height,
      problem.width,
      problem.height
    );

    // 1. Exact SHA-256 match
    if (candidate.sha256 && problem.sha256 && candidate.sha256 === problem.sha256) {
      hits.push({ problemPhoto: problem, matchMethod: 'sha256', hammingDistance: 0 });
      continue;
    }

    // 2. Full-image Pure Pixel Analysis (16x16 luma ZNCC + 15x15 edge gradient + 8x8 RGB + EXIF rotations)
    if (
      aspect.anyOk &&
      problem.pixelLuma16 &&
      candidate.pixelLuma16 &&
      problem.pixelLuma16.length === 256 &&
      candidate.pixelLuma16.length === 256
    ) {
      const rotations: RotationDeg[] = [];
      if (aspect.directOk) rotations.push(0, 180);
      if (aspect.rotatedOk) rotations.push(90, 270);

      let bestFull: PurePixelScore | null = null;
      for (const rot of rotations) {
        const score = comparePurePixelGrids(
          problem.pixelLuma16,
          problem.pixelRgb8,
          candidate.pixelLuma16,
          candidate.pixelRgb8,
          16,
          rot
        );
        if (
          score.usableContrastOk &&
          score.lumaCorr >= minLumaCorr &&
          score.gradCorr >= minGradCorr &&
          score.rgbCorr >= minRgbCorr &&
          score.rgbMae <= maxRgbMae &&
          score.centeredLumaMae <= maxCenteredLumaMae
        ) {
          if (!bestFull || score.equivalentDist < bestFull.equivalentDist) {
            bestFull = score;
          }
        }
      }

      if (bestFull) {
        hits.push({
          problemPhoto: problem,
          matchMethod: 'dhash',
          hammingDistance: bestFull.equivalentDist,
        });
        continue;
      }
    }

    // 3. Full-image perceptual hash fallback (dHash + vHash + RGB)
    if (aspect.directOk && candidate.dHash && problem.dHash) {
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

    // 4. Partial uncorrupted upper-region Pure Pixel Match (for truncated JPEGs or lower gray-band photos)
    const hasFlatLowerBand = hasLowerHalfVisualCorruption(problem);
    const hasStructuralTruncation = hasStructuralLowerCorruption(problem);

    if (aspect.anyOk && (hasFlatLowerBand || hasStructuralTruncation)) {
      let matchedPartial = false;

      if (
        problem.pixelLuma16 &&
        candidate.pixelLuma16 &&
        problem.pixelLuma16.length === 256 &&
        candidate.pixelLuma16.length === 256
      ) {
        // Choose clean top row windows to inspect (e.g., everything above detected gray band, or 75%/50%/37.5%)
        const rowCandidates: number[] = [];
        if (hasFlatLowerBand && problem.bandAnalysis) {
          const preBandRows = Math.max(4, Math.min(12, Math.floor((problem.bandAnalysis.bandStartPercent / 100) * 16)));
          rowCandidates.push(preBandRows);
        }
        for (const r of [12, 8, 6]) {
          if (!rowCandidates.includes(r)) rowCandidates.push(r);
        }

        const rotations: RotationDeg[] = [];
        if (aspect.directOk) rotations.push(0);
        if (aspect.rotatedOk) rotations.push(90, 270);

        const partialMinLuma = Math.max(0.93, minLumaCorr + 0.015);
        const partialMinGrad = Math.max(0.85, minGradCorr + 0.04);
        const partialMinRgb = Math.max(0.91, minRgbCorr + 0.015);
        const partialMaxRgbMae = Math.min(22, maxRgbMae - 4);
        const partialMaxLumaMae = Math.min(18, maxCenteredLumaMae - 4);

        let bestPartial: PurePixelScore | null = null;
        for (const rowCount of rowCandidates) {
          for (const rot of rotations) {
            const score = comparePurePixelGrids(
              problem.pixelLuma16,
              problem.pixelRgb8,
              candidate.pixelLuma16,
              candidate.pixelRgb8,
              rowCount,
              rot
            );
            if (
              score.usableContrastOk &&
              score.lumaCorr >= partialMinLuma &&
              score.gradCorr >= partialMinGrad &&
              score.rgbCorr >= partialMinRgb &&
              score.rgbMae <= partialMaxRgbMae &&
              score.centeredLumaMae <= partialMaxLumaMae
            ) {
              if (!bestPartial || score.equivalentDist < bestPartial.equivalentDist) {
                bestPartial = score;
              }
            }
          }
          if (bestPartial) break;
        }

        if (bestPartial) {
          hits.push({
            problemPhoto: problem,
            matchMethod: 'dhash_top',
            hammingDistance: bestPartial.equivalentDist,
          });
          matchedPartial = true;
        }
      }

      if (matchedPartial) continue;

      // Fallback top-half dHash + vHash + RGB (for cached records without 16x16 grids)
      if (
        aspect.directOk &&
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
    }

    // 5. Internal Forensic Attempt 1: Surviving EXIF IFD1 thumbnail pixel matching (for undecodable RAW/JPG)
    if (
      !problem.decodesOk &&
      problem.exifThumbLuma16 &&
      problem.exifThumbLuma16.length === 256 &&
      candidate.pixelLuma16 &&
      candidate.pixelLuma16.length === 256
    ) {
      let bestThumb: PurePixelScore | null = null;
      const allRotations: RotationDeg[] = [0, 90, 180, 270];
      for (const rot of allRotations) {
        const score = comparePurePixelGrids(
          problem.exifThumbLuma16,
          problem.exifThumbRgb8,
          candidate.pixelLuma16,
          candidate.pixelRgb8,
          16,
          rot
        );
        if (
          score.usableContrastOk &&
          score.lumaCorr >= Math.min(0.9, minLumaCorr) &&
          score.gradCorr >= Math.min(0.76, minGradCorr) &&
          score.rgbCorr >= Math.min(0.87, minRgbCorr) &&
          score.rgbMae <= Math.max(34, maxRgbMae) &&
          score.centeredLumaMae <= Math.max(28, maxCenteredLumaMae)
        ) {
          if (!bestThumb || score.equivalentDist < bestThumb.equivalentDist) {
            bestThumb = score;
          }
        }
      }

      if (bestThumb) {
        hits.push({
          problemPhoto: problem,
          matchMethod: 'exif_thumb',
          hammingDistance: bestThumb.equivalentDist,
        });
        continue;
      }
    }

    // 6. Internal Forensic Attempt 2: Internal EXIF capture metadata (timestamp + subsec + camera + exposure)
    if (matchesExifShot(problem.exifShot, candidate.exifShot)) {
      let visuallyContradicted = false;
      if (
        problem.decodesOk &&
        problem.pixelLuma16 &&
        candidate.pixelLuma16 &&
        problem.pixelLuma16.length === 256 &&
        candidate.pixelLuma16.length === 256
      ) {
        let bestCorr = -1;
        for (const rot of [0, 90, 180, 270] as RotationDeg[]) {
          const s = comparePurePixelGrids(
            problem.pixelLuma16,
            problem.pixelRgb8,
            candidate.pixelLuma16,
            candidate.pixelRgb8,
            16,
            rot
          );
          if (s.lumaCorr > bestCorr) bestCorr = s.lumaCorr;
        }
        // Prevent burst-mode same-second collisions when both photos are visually readable and totally different
        if (bestCorr < 0.35) {
          visuallyContradicted = true;
        }
      }

      if (!visuallyContradicted) {
        hits.push({
          problemPhoto: problem,
          matchMethod: 'exif_shot',
          hammingDistance: null,
        });
        continue;
      }
    }

    // 7. Internal Forensic Attempt 3: Surviving intact 4 KB binary blocks deep inside the file
    if (countSharedBinaryChunks(problem.binaryChunkHashes, candidate.binaryChunkHashes) >= 2) {
      hits.push({
        problemPhoto: problem,
        matchMethod: 'binary_chunks',
        hammingDistance: 0,
      });
      continue;
    }

    // 8. Internal Forensic Attempt 4: Exact byte-size match (rescues 100% zero-filled undecodable files)
    if (
      !problem.decodesOk &&
      problem.size >= 100 * 1024 &&
      problem.size % 65536 !== 0 &&
      candidate.size === problem.size
    ) {
      hits.push({
        problemPhoto: problem,
        matchMethod: 'exact_size',
        hammingDistance: null,
      });
      continue;
    }

    // 9. Internal Forensic Attempt 5: Exact capture/file timestamp match for severely corrupted undecodable files
    // Rescues completely unreadable files (e.g. UNKNOWN_MAGIC_HEADER .CR2) against healthy copies even with
    // different name, different extension, and different byte size (e.g. JPG vs CR2) when the file's
    // original disk timestamp matches the healthy photo's EXIF shutter second (or exact preserved mtime).
    if (!problem.decodesOk && problem.lastModified > 0) {
      const bucket = Math.floor(problem.lastModified / 2000);
      const isUniqueTimestamp = (undecodableMtimeBuckets.get(bucket) ?? 0) <= 2;
      if (isUniqueTimestamp) {
        const matchesCandidateExifSecond =
          candidateExifMs !== null && Math.abs(problem.lastModified - candidateExifMs) <= 2500;
        const matchesPreservedMtime =
          candidate.lastModified > 0 &&
          problem.lastModified < tenMinutesAgoMs &&
          Math.abs(problem.lastModified - candidate.lastModified) <= 2000;

        if (matchesCandidateExifSecond || matchesPreservedMtime) {
          hits.push({
            problemPhoto: problem,
            matchMethod: 'file_timestamp',
            hammingDistance: null,
          });
          continue;
        }
      }
    }

    // 10. Optional normalized filename + same-extension match (when checkbox is enabled)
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
 * 3. Copies the healthy replacement photo into the damaged photo's folder preserving honest binary extension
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
    match.replacementPhoto.name,
    match.replacementPhoto.format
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

  // Step 2: Copy healthy photo into the bad photo's folder (preserving honest extension based on real binary format)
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

function getMatchMethodQualityTier(match: ReplacementCandidate): number {
  switch (match.matchMethod) {
    case 'sha256':
      return 0;
    case 'binary_chunks':
      return 1;
    case 'dhash':
    case 'dhash_top':
    case 'exif_thumb':
      return 2;
    case 'exif_shot':
      return 3;
    case 'exact_size':
    case 'file_timestamp':
      return 4;
    case 'filename':
      // If a filename match also has a strong visual dHash confirmation, treat it as visual tier
      return match.hammingDistance !== null && match.hammingDistance <= 10 ? 2 : 5;
  }
}

/**
 * Compares two healthy replacement candidates for the SAME damaged photo.
 * Returns < 0 when `a` is a better replacement than `b`.
 * Priority: user-confirmed > match quality tier > clear visual closeness > higher resolution > larger byte size > tighter dHash > exact same filename.
 */
export function compareReplacementQuality(
  a: ReplacementCandidate,
  b: ReplacementCandidate
): number {
  // 1. Respect explicit user confirmation
  const aConfirmed = a.status === 'confirmed' ? 0 : 1;
  const bConfirmed = b.status === 'confirmed' ? 0 : 1;
  if (aConfirmed !== bConfirmed) return aConfirmed - bConfirmed;

  // 2. Match evidence quality tier
  const aTier = getMatchMethodQualityTier(a);
  const bTier = getMatchMethodQualityTier(b);
  if (aTier !== bTier) return aTier - bTier;

  // 3. Within visual tier, noticeably stronger visual similarity wins
  if (
    aTier === 2 &&
    a.hammingDistance !== null &&
    b.hammingDistance !== null &&
    Math.abs(a.hammingDistance - b.hammingDistance) >= 4
  ) {
    return a.hammingDistance - b.hammingDistance;
  }

  // 4. Higher pixel resolution (width * height)
  const aPixels = (a.replacementPhoto.width || 0) * (a.replacementPhoto.height || 0);
  const bPixels = (b.replacementPhoto.width || 0) * (b.replacementPhoto.height || 0);
  if (aPixels !== bPixels) return bPixels - aPixels;

  // 5. Larger file size (less compression / richer original)
  if (a.replacementPhoto.size !== b.replacementPhoto.size) {
    return b.replacementPhoto.size - a.replacementPhoto.size;
  }

  // 6. Tighter dHash tie-breaker
  if (a.hammingDistance !== null && b.hammingDistance !== null && a.hammingDistance !== b.hammingDistance) {
    return a.hammingDistance - b.hammingDistance;
  }

  // 7. Exact same filename
  const aExact =
    a.problemPhoto.name.trim().toLowerCase() === a.replacementPhoto.name.trim().toLowerCase() ? 0 : 1;
  const bExact =
    b.problemPhoto.name.trim().toLowerCase() === b.replacementPhoto.name.trim().toLowerCase() ? 0 : 1;
  return aExact - bExact;
}

/**
 * Given a list of replacement candidates, keeps at most ONE candidate per unique damaged photo
 * (`problemPhoto.id`) — always selecting the highest-quality candidate while preserving list order.
 */
export function pickBestCandidatePerProblem(
  candidates: ReplacementCandidate[]
): ReplacementCandidate[] {
  const bestByProblem = new Map<string, ReplacementCandidate>();
  for (const cand of candidates) {
    const pid = cand.problemPhoto.id;
    const prev = bestByProblem.get(pid);
    if (!prev || compareReplacementQuality(cand, prev) < 0) {
      bestByProblem.set(pid, cand);
    }
  }
  const winnerIds = new Set(Array.from(bestByProblem.values()).map((c) => c.id));
  return candidates.filter((c) => winnerIds.has(c.id));
}

export interface BatchControversyAnalysis {
  hasControversy: boolean;
  reason: string;
  distinctCandidates: ReplacementCandidate[];
  recommended: ReplacementCandidate;
}

/**
 * Determines whether there is a genuine ambiguity/controversy when multiple healthy backup
 * copies exist for the SAME damaged photo during a batch replacement.
 *
 * Returns `hasControversy: false` only when:
 * - All copies are byte-identical (same SHA-256), OR
 * - The user already explicitly confirmed exactly one copy, OR
 * - The top candidate is visually identical (dHash Δ <= 6) AND strictly higher resolution (>15% more pixels)
 *   AND larger/equal byte size with no trade-off in match strength or exact filename.
 *
 * Otherwise returns `hasControversy: true` with a clear Spanish explanation so the batch pauses
 * and lets the user choose visually before continuing.
 */
export function analyzeBatchCandidateControversy(
  candidatesForSameProblem: ReplacementCandidate[]
): BatchControversyAnalysis {
  const sorted = [...candidatesForSameProblem].sort(compareReplacementQuality);
  const recommended = sorted[0];

  // Collapse byte-identical duplicates (same non-empty SHA-256 across backup disks)
  const seenSha = new Set<string>();
  const distinctCandidates: ReplacementCandidate[] = [];
  for (const cand of sorted) {
    const sha = cand.replacementPhoto.sha256?.trim();
    if (sha) {
      if (seenSha.has(sha)) continue;
      seenSha.add(sha);
    }
    distinctCandidates.push(cand);
  }

  if (distinctCandidates.length <= 1) {
    return {
      hasControversy: false,
      reason: '',
      distinctCandidates,
      recommended,
    };
  }

  // If the user explicitly confirmed exactly one distinct candidate, honor that decision without pausing
  const confirmed = distinctCandidates.filter((c) => c.status === 'confirmed');
  if (confirmed.length === 1) {
    return {
      hasControversy: false,
      reason: '',
      distinctCandidates,
      recommended: confirmed[0],
    };
  }

  const best = distinctCandidates[0];
  const bestTier = getMatchMethodQualityTier(best);
  const bestPixels = (best.replacementPhoto.width || 0) * (best.replacementPhoto.height || 0);
  const bestExactName =
    best.problemPhoto.name.trim().toLowerCase() ===
    best.replacementPhoto.name.trim().toLowerCase();

  for (let i = 1; i < distinctCandidates.length; i++) {
    const other = distinctCandidates[i];
    const otherTier = getMatchMethodQualityTier(other);
    const otherPixels = (other.replacementPhoto.width || 0) * (other.replacementPhoto.height || 0);
    const otherExactName =
      other.problemPhoto.name.trim().toLowerCase() ===
      other.replacementPhoto.name.trim().toLowerCase();

    // 1. Both candidates have dHash and look noticeably different (different shots, crops, or edits)
    if (best.replacementPhoto.dHash && other.replacementPhoto.dHash) {
      const pairDist = hammingDistanceHex64(
        best.replacementPhoto.dHash,
        other.replacementPhoto.dHash
      );
      if (pairDist > 6) {
        return {
          hasControversy: true,
          reason:
            'Las copias candidatas presentan diferencias visuales (posibles tomas distintas, recortes o ediciones).',
          distinctCandidates,
          recommended: best,
        };
      }
    } else if (bestTier >= 4 || otherTier >= 4) {
      // 2. Non-visual fallback match (filename/timestamp/size) with multiple distinct files
      return {
        hasControversy: true,
        reason:
          'Hay varias copias distintas que coinciden por nombre, fecha o tamaño sin verificación visual completa.',
        distinctCandidates,
        recommended: best,
      };
    }

    // 3. Conflicting advantages (trade-off between resolution, file size, similarity, or exact filename)
    const otherHasMorePixels = otherPixels > bestPixels;
    const otherIsLargerFile = other.replacementPhoto.size > best.replacementPhoto.size * 1.05;
    const otherCloserVisual =
      best.hammingDistance !== null &&
      other.hammingDistance !== null &&
      other.hammingDistance + 2 <= best.hammingDistance;
    const otherWinsExactName = otherExactName && !bestExactName;

    if (otherHasMorePixels || otherIsLargerFile || otherCloserVisual || otherWinsExactName) {
      return {
        hasControversy: true,
        reason:
          'Ventajas repartidas entre copias (una destaca en similitud o nombre exacto y otra en resolución o tamaño).',
        distinctCandidates,
        recommended: best,
      };
    }

    // 4. Close tie in resolution between two non-identical files (e.g., two different edits/compressions)
    const strictlyHigherRes = bestPixels > 0 && otherPixels > 0 && bestPixels >= otherPixels * 1.15;
    if (!strictlyHigherRes) {
      return {
        hasControversy: true,
        reason:
          'Hay varias copias distintas con resolución muy similar (posibles versiones o ediciones diferentes).',
        distinctCandidates,
        recommended: best,
      };
    }
  }

  return {
    hasControversy: false,
    reason: '',
    distinctCandidates,
    recommended: best,
  };
}
