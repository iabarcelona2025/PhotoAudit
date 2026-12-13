import { FileEntryRef } from './types';

const FILE_OVERHEAD_BYTES = 1.5 * 1024 * 1024; // ~1.5 MB equivalent fixed work per photo (open, decode setup, hashing)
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

function computeFileWorkWeight(entry: FileEntryRef): number {
  const dotIdx = entry.name.lastIndexOf('.');
  const ext = dotIdx >= 0 ? entry.name.slice(dotIdx + 1).toLowerCase() : '';
  const multiplier = RAW_EXTENSIONS.has(ext) ? 1.25 : 1.0;
  return FILE_OVERHEAD_BYTES + Math.max(0, entry.size) * multiplier;
}

/**
 * Byte-weighted + EWMA-blended ETA tracker for local photo folder scans.
 * Accounts for mixed file sizes (JPG vs large RAW) and smooths jitter so the
 * live countdown stays accurate and steady throughout the scan.
 */
export class ScanEtaTracker {
  private readonly weights: number[];
  private readonly totalWork: number;
  private completedWork = 0;
  private completedFiles = 0;
  private totalActiveMs = 0;
  private ewmaMsPerUnit: number | null = null;
  private lastEtaFinishAtMs: number | null = null;

  constructor(files: FileEntryRef[]) {
    this.weights = files.map(computeFileWorkWeight);
    let sum = 0;
    for (let i = 0; i < this.weights.length; i++) {
      sum += this.weights[i];
    }
    this.totalWork = Math.max(1, sum);
  }

  /**
   * Records completion of file `index` taking `rawDurationMs` milliseconds and returns
   * the updated predicted completion timestamp (`Date.now() + remainingMs`), or `null`
   * while still gathering initial samples.
   */
  recordFileDone(index: number, rawDurationMs: number): number | null {
    const weight = this.weights[index] ?? FILE_OVERHEAD_BYTES;
    // Clamp abnormal spikes (e.g., OS sleep or background tab throttling) so the rate stays realistic
    const durationMs = Math.min(15_000, Math.max(1, rawDurationMs));

    this.completedWork += weight;
    this.completedFiles += 1;
    this.totalActiveMs += durationMs;

    const sampleRate = durationMs / weight;
    this.ewmaMsPerUnit =
      this.ewmaMsPerUnit === null
        ? sampleRate
        : this.ewmaMsPerUnit * 0.8 + sampleRate * 0.2;

    const remainingWork = Math.max(0, this.totalWork - this.completedWork);
    const now = Date.now();

    if (remainingWork <= 0) {
      this.lastEtaFinishAtMs = now;
      return now;
    }

    // Wait for at least 2 files (or 450 ms of active work) before publishing first numeric ETA
    if (this.completedFiles < 2 && this.totalActiveMs < 450) {
      return null;
    }

    const cumulativeRate = this.totalActiveMs / Math.max(1, this.completedWork);
    const blendedRate =
      this.completedFiles < 8
        ? cumulativeRate
        : cumulativeRate * 0.65 + this.ewmaMsPerUnit * 0.35;

    const rawRemainingMs = remainingWork * blendedRate;

    let smoothedRemainingMs = rawRemainingMs;
    if (this.lastEtaFinishAtMs !== null) {
      const prevRemainingMs = Math.max(0, this.lastEtaFinishAtMs - now);
      smoothedRemainingMs = prevRemainingMs * 0.55 + rawRemainingMs * 0.45;
    }

    this.lastEtaFinishAtMs = now + smoothedRemainingMs;
    return this.lastEtaFinishAtMs;
  }

  getCurrentEtaFinishAtMs(): number | null {
    return this.lastEtaFinishAtMs;
  }
}

export function formatRemainingCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  if (totalSec <= 1) return 'Finalizando…';
  if (totalSec < 60) return `Quedan ${totalSec} s`;

  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const padSecs = String(secs).padStart(2, '0');

  if (hours > 0) {
    const padMins = String(mins).padStart(2, '0');
    return `Quedan ${hours} h ${padMins} min ${padSecs} s`;
  }
  return `Quedan ${mins} min ${padSecs} s`;
}
