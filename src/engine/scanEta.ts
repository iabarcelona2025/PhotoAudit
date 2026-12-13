import { FileEntryRef } from './types';

const MB = 1024 * 1024;

// Half-life in milliseconds for time-decayed online regression (~28s recent window)
const MODEL_HALF_LIFE_MS = 28_000;
const SPEED_HALF_LIFE_MS = 10_000;

// Physical prior overhead (expressed in equivalent MB) used while size variance is low
const PRIOR_OVERHEAD_MB_STANDARD = 2.5;
const PRIOR_OVERHEAD_MB_RAW = 4.0;
const FALLBACK_RAW_SIZE_FACTOR = 1.15;

// Ridge regularization on size variance (MB^2) to keep slope estimates well-conditioned
const RIDGE_VARIANCE_MB2 = 0.6;

const RAW_EXTENSIONS = new Set([
  'cr2',
  'cr3',
  'nef',
  'arw',
  'dng',
  'orf',
  'rw2',
  'pef',
  'srw',
  'raf',
  'tif',
  'tiff',
  'heic',
  'heif',
]);

type FileClass = 0 | 1; // 0 = standard decoded image (JPEG/PNG/WEBP/GIF/BMP), 1 = RAW/TIFF/HEIC

export type EtaConfidence = 'warming' | 'estimating' | 'calibrated';

export interface EtaSnapshot {
  etaFinishAtMs: number | null;
  confidence: EtaConfidence;
  filesPerSec: number | null;
}

interface LinearClassStats {
  samples: number;
  w: number;
  sx: number;
  sxx: number;
  sy: number;
  sxy: number;
}

function createEmptyStats(): LinearClassStats {
  return { samples: 0, w: 0, sx: 0, sxx: 0, sy: 0, sxy: 0 };
}

function classifyFile(entry: FileEntryRef): FileClass {
  const dotIdx = entry.name.lastIndexOf('.');
  const ext = dotIdx >= 0 ? entry.name.slice(dotIdx + 1).toLowerCase() : '';
  return RAW_EXTENSIONS.has(ext) ? 1 : 0;
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function solveLinearModel(
  stats: LinearClassStats,
  priorOverheadMb: number
): { alpha: number; beta: number } | null {
  if (stats.w <= 1e-6 || stats.samples === 0) return null;

  const meanX = stats.sx / stats.w;
  const meanY = stats.sy / stats.w;
  if (!(meanY > 0)) return null;

  // Prior split that is guaranteed exact at meanX: alpha0 + beta0 * meanX === meanY
  const beta0 = meanY / (meanX + priorOverheadMb);
  const alpha0 = beta0 * priorOverheadMb;

  if (stats.samples < 5) {
    return { alpha: alpha0, beta: beta0 };
  }

  const varX = Math.max(0, stats.sxx / stats.w - meanX * meanX);
  const covXY = stats.sxy / stats.w - meanX * meanY;

  // Regularized OLS slope, clamped to physically valid non-negative bounds
  const rawBeta = covXY / (varX + RIDGE_VARIANCE_MB2);
  const maxBeta = (meanY * 0.92) / Math.max(0.2, meanX);
  const olsBeta = Math.min(maxBeta, Math.max(0, rawBeta));

  // Smoothly trust the learned slope as both sample count and file-size diversity grow
  const varianceTrust = varX / (varX + 1.5);
  const countTrust = Math.min(1, Math.max(0, stats.samples - 4) / 12);
  const k = varianceTrust * countTrust;

  const beta = (1 - k) * beta0 + k * olsBeta;
  const alpha = Math.max(0, meanY - beta * meanX);
  return { alpha, beta };
}

/**
 * High-precision self-calibrating ETA tracker for local photo folder scans.
 *
 * Key properties:
 * 1. Measures true wall-clock time per file (capturing disk I/O, decoding, hashing,
 *    event-loop yields, and React commits) while Winsorizing sleep/GC/disk-hiccup spikes.
 * 2. Fits an online time-decayed two-parameter cost model (alpha + beta * MB) separately
 *    for standard decoded images (JPEG/PNG/WebP) and RAW/TIFF/HEIC files, automatically
 *    adapting to each device's actual CPU decode overhead and disk read bandwidth.
 * 3. Uses O(1) precomputed suffix sums so the predicted remaining time accounts for the
 *    exact count and size of upcoming standard and RAW files (e.g. small JPEGs followed
 *    by large RAW folders).
 * 4. Smooths output with a time-constant adaptive filter so the countdown decreases
 *    steadily and lands cleanly right as the scan completes.
 */
export class ScanEtaTracker {
  private readonly totalFiles: number;
  private readonly fileClasses: Uint8Array;
  private readonly fileSizeMb: Float64Array;

  // Precomputed suffix sums: rem*[c][i] = remaining count / MB of class c in [i .. totalFiles - 1]
  private readonly remCountStd: Int32Array;
  private readonly remMbStd: Float64Array;
  private readonly remCountRaw: Int32Array;
  private readonly remMbRaw: Float64Array;

  private readonly statsStd: LinearClassStats = createEmptyStats();
  private readonly statsRaw: LinearClassStats = createEmptyStats();
  private readonly statsAll: LinearClassStats = createEmptyStats();

  // Rolling window of normalized rates (ms per prior-work-unit) for robust outlier clamping
  private readonly recentRates: number[] = [];
  private readonly recentRatesMax = 17;

  // Time-decayed live throughput (files / sec)
  private speedFilesWeighted = 0;
  private speedMsWeighted = 0;

  private completedFiles = 0;
  private totalWallMs = 0;
  private minObservedMs = Number.POSITIVE_INFINITY;

  private lastWallPerfMs: number | null = null;
  private lastEtaUpdateWallMs: number | null = null;
  private lastEtaFinishAtMs: number | null = null;
  private lastConfidence: EtaConfidence = 'warming';
  private lastFilesPerSec: number | null = null;

  constructor(files: FileEntryRef[]) {
    this.totalFiles = files.length;
    this.fileClasses = new Uint8Array(this.totalFiles);
    this.fileSizeMb = new Float64Array(this.totalFiles);

    for (let i = 0; i < this.totalFiles; i++) {
      this.fileClasses[i] = classifyFile(files[i]);
      this.fileSizeMb[i] = Math.max(0, files[i].size) / MB;
    }

    this.remCountStd = new Int32Array(this.totalFiles + 1);
    this.remMbStd = new Float64Array(this.totalFiles + 1);
    this.remCountRaw = new Int32Array(this.totalFiles + 1);
    this.remMbRaw = new Float64Array(this.totalFiles + 1);

    for (let i = this.totalFiles - 1; i >= 0; i--) {
      const isRaw = this.fileClasses[i] === 1;
      const mb = this.fileSizeMb[i];
      this.remCountStd[i] = this.remCountStd[i + 1] + (isRaw ? 0 : 1);
      this.remMbStd[i] = this.remMbStd[i + 1] + (isRaw ? 0 : mb);
      this.remCountRaw[i] = this.remCountRaw[i + 1] + (isRaw ? 1 : 0);
      this.remMbRaw[i] = this.remMbRaw[i + 1] + (isRaw ? mb : 0);
    }
  }

  /**
   * Call right before entering the per-file scan loop so the first file's timing
   * excludes directory listing time.
   */
  start(): void {
    const perfNow = performance.now();
    this.lastWallPerfMs = perfNow;
    this.lastEtaUpdateWallMs = perfNow;
  }

  private pushWeightedSample(
    stats: LinearClassStats,
    sizeMb: number,
    durationMs: number,
    decay: number
  ): void {
    stats.w = stats.w * decay + 1;
    stats.sx = stats.sx * decay + sizeMb;
    stats.sxx = stats.sxx * decay + sizeMb * sizeMb;
    stats.sy = stats.sy * decay + durationMs;
    stats.sxy = stats.sxy * decay + sizeMb * durationMs;
    stats.samples += 1;
  }

  private predictRemainingMs(nextIndex: number): number {
    const rCountStd = this.remCountStd[nextIndex] ?? 0;
    const rMbStd = this.remMbStd[nextIndex] ?? 0;
    const rCountRaw = this.remCountRaw[nextIndex] ?? 0;
    const rMbRaw = this.remMbRaw[nextIndex] ?? 0;

    if (rCountStd + rCountRaw === 0) return 0;

    const modelAll = solveLinearModel(this.statsAll, PRIOR_OVERHEAD_MB_STANDARD);
    if (!modelAll) return 0;

    const modelStd = solveLinearModel(this.statsStd, PRIOR_OVERHEAD_MB_STANDARD);
    const modelRaw = solveLinearModel(this.statsRaw, PRIOR_OVERHEAD_MB_RAW);

    let predStd = 0;
    if (rCountStd > 0) {
      if (modelStd && this.statsStd.samples >= 3) {
        const trust = Math.min(1, (this.statsStd.samples - 2) / 5);
        const dedicated = modelStd.alpha * rCountStd + modelStd.beta * rMbStd;
        const pooled = modelAll.alpha * rCountStd + modelAll.beta * rMbStd;
        predStd = dedicated * trust + pooled * (1 - trust);
      } else {
        predStd = modelAll.alpha * rCountStd + modelAll.beta * rMbStd;
      }
    }

    let predRaw = 0;
    if (rCountRaw > 0) {
      if (modelRaw && this.statsRaw.samples >= 3) {
        const trust = Math.min(1, (this.statsRaw.samples - 2) / 5);
        const dedicated = modelRaw.alpha * rCountRaw + modelRaw.beta * rMbRaw;
        const pooled =
          modelAll.alpha * rCountRaw + modelAll.beta * FALLBACK_RAW_SIZE_FACTOR * rMbRaw;
        predRaw = dedicated * trust + pooled * (1 - trust);
      } else {
        predRaw =
          modelAll.alpha * rCountRaw + modelAll.beta * FALLBACK_RAW_SIZE_FACTOR * rMbRaw;
      }
    }

    return Math.max(0, predStd + predRaw);
  }

  /**
   * Records completion of file `index` and returns the updated ETA snapshot.
   * If `fallbackActiveDurationMs` is supplied and `start()` wasn't called yet,
   * it is used for the initial sample; thereafter true wall-clock deltas are measured.
   */
  recordFileDone(index: number, fallbackActiveDurationMs?: number): EtaSnapshot {
    const perfNow = performance.now();
    const wallDeltaRaw =
      this.lastWallPerfMs !== null
        ? perfNow - this.lastWallPerfMs
        : fallbackActiveDurationMs ?? 20;
    this.lastWallPerfMs = perfNow;

    const isRaw = (this.fileClasses[index] ?? 0) === 1;
    const sizeMb = this.fileSizeMb[index] ?? 0;
    const priorUnits = (isRaw ? PRIOR_OVERHEAD_MB_RAW : PRIOR_OVERHEAD_MB_STANDARD) + sizeMb;

    // Hard safety clamp against OS sleep / background tab hibernation
    const safeWallMs = Math.min(15_000, Math.max(1, wallDeltaRaw));

    // Robust outlier rejection (Winsorize single-file spikes > 3.5x recent median rate)
    const rawRate = safeWallMs / priorUnits;
    let modelDurationMs = safeWallMs;
    if (this.recentRates.length >= 5) {
      const medianRate = computeMedian(this.recentRates);
      if (medianRate > 0 && rawRate > medianRate * 3.5) {
        modelDurationMs = Math.min(safeWallMs, medianRate * 2.5 * priorUnits);
      }
    }

    this.recentRates.push(rawRate);
    if (this.recentRates.length > this.recentRatesMax) {
      this.recentRates.shift();
    }

    this.completedFiles += 1;
    this.totalWallMs += modelDurationMs;
    if (modelDurationMs < this.minObservedMs) {
      this.minObservedMs = modelDurationMs;
    }

    // Time-based exponential decay keeps the adaptation window steady (~28s) regardless of file speed
    const modelDecay = Math.exp(-modelDurationMs / MODEL_HALF_LIFE_MS);
    this.pushWeightedSample(this.statsAll, sizeMb, modelDurationMs, modelDecay);
    if (isRaw) {
      this.pushWeightedSample(this.statsRaw, sizeMb, modelDurationMs, modelDecay);
    } else {
      this.pushWeightedSample(this.statsStd, sizeMb, modelDurationMs, modelDecay);
    }

    // Live throughput (files / sec) with ~10s half-life
    const speedDecay = Math.exp(-safeWallMs / SPEED_HALF_LIFE_MS);
    this.speedFilesWeighted = this.speedFilesWeighted * speedDecay + 1;
    this.speedMsWeighted = this.speedMsWeighted * speedDecay + safeWallMs;
    this.lastFilesPerSec =
      this.speedMsWeighted > 150
        ? (this.speedFilesWeighted * 1000) / this.speedMsWeighted
        : null;

    const nextIndex = Math.min(this.totalFiles, index + 1);
    const remainingFiles = Math.max(0, this.totalFiles - nextIndex);
    const nowEpoch = Date.now();

    if (remainingFiles === 0) {
      this.lastEtaFinishAtMs = nowEpoch;
      this.lastConfidence = 'calibrated';
      this.lastEtaUpdateWallMs = perfNow;
      return this.getSnapshot();
    }

    // Warmup gate: avoid publishing wild guesses on the first 1-2 cold-cache files
    const minWarmupFiles = Math.min(5, Math.max(2, Math.ceil(this.totalFiles * 0.08)));
    const pctDone = this.completedFiles / Math.max(1, this.totalFiles);
    const warmedUp =
      (this.completedFiles >= minWarmupFiles && this.totalWallMs >= 650) ||
      (this.completedFiles >= 3 && this.totalWallMs >= 1_400) ||
      (pctDone >= 0.25 && this.completedFiles >= 2);

    if (!warmedUp) {
      this.lastConfidence = 'warming';
      return this.getSnapshot();
    }

    const rawRemainingMs = this.predictRemainingMs(nextIndex);

    // Prevent premature "0 s" while files are still genuinely running
    const perFileFloorMs = Number.isFinite(this.minObservedMs)
      ? Math.min(250, Math.max(12, this.minObservedMs * 0.65))
      : 40;
    const minRemainingFloorMs = Math.min(2_500, remainingFiles * perFileFloorMs);
    const boundedRawRemainingMs = Math.max(minRemainingFloorMs, rawRemainingMs);

    let smoothedRemainingMs = boundedRawRemainingMs;
    const dtSinceLastUpdateMs =
      this.lastEtaUpdateWallMs !== null ? Math.max(16, perfNow - this.lastEtaUpdateWallMs) : 250;
    this.lastEtaUpdateWallMs = perfNow;

    if (this.lastEtaFinishAtMs !== null) {
      const prevRemainingMs = Math.max(minRemainingFloorMs, this.lastEtaFinishAtMs - nowEpoch);

      // Adaptive smoothing time constant: snappy near finish, rock-steady on long scans
      const tauMs =
        boundedRawRemainingMs < 12_000
          ? 900
          : boundedRawRemainingMs < 90_000
          ? 2_000
          : 3_600;

      let alpha = 1 - Math.exp(-dtSinceLastUpdateMs / tauMs);
      alpha = Math.min(0.65, Math.max(0.04, alpha));

      // Dampen sudden upward spikes slightly more than downward convergence
      if (boundedRawRemainingMs > prevRemainingMs) {
        const relIncrease = (boundedRawRemainingMs - prevRemainingMs) / Math.max(1_000, prevRemainingMs);
        alpha *= relIncrease > 0.35 ? 0.72 : 0.55;
      }

      smoothedRemainingMs = prevRemainingMs * (1 - alpha) + boundedRawRemainingMs * alpha;
    }

    this.lastEtaFinishAtMs = nowEpoch + Math.max(minRemainingFloorMs, smoothedRemainingMs);
    this.lastConfidence =
      this.completedFiles >= 12 || this.totalWallMs >= 2_500 || pctDone >= 0.35
        ? 'calibrated'
        : 'estimating';

    return this.getSnapshot();
  }

  getCurrentEtaFinishAtMs(): number | null {
    return this.lastEtaFinishAtMs;
  }

  getSnapshot(): EtaSnapshot {
    return {
      etaFinishAtMs: this.lastEtaFinishAtMs,
      confidence: this.lastConfidence,
      filesPerSec: this.lastFilesPerSec,
    };
  }
}

export function formatRemainingCountdown(
  remainingMs: number,
  options?: {
    approximate?: boolean;
    remainingFiles?: number | null;
  }
): string {
  const approx = options?.approximate ? '~' : '';
  const remainingFiles = options?.remainingFiles;

  // Never get stuck on "Finalizando…" if several files are still pending
  if (remainingMs <= 1_200) {
    if (remainingFiles != null && remainingFiles > 2) {
      return `Quedan ${approx}2 s`;
    }
    return 'Finalizando…';
  }

  const totalSec = Math.max(1, Math.round(remainingMs / 1000));
  if (totalSec <= 1 && (remainingFiles == null || remainingFiles <= 2)) {
    return 'Finalizando…';
  }

  if (totalSec < 60) {
    return `Quedan ${approx}${Math.max(2, totalSec)} s`;
  }

  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const padSecs = String(secs).padStart(2, '0');

  if (hours > 0) {
    const padMins = String(mins).padStart(2, '0');
    return `Quedan ${approx}${hours} h ${padMins} min`;
  }
  return `Quedan ${approx}${mins} min ${padSecs} s`;
}
