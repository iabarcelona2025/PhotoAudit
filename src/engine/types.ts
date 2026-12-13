export type FolderOrigin = 'PRIMARY' | 'BACKUP';

export type HealthStatus = 'sana' | 'sospechosa' | 'dañada';

export type ImageFormatKind =
  | 'JPEG'
  | 'PNG'
  | 'WEBP'
  | 'GIF'
  | 'BMP'
  | 'RAW-TIFF'
  | 'RAW-MP4'
  | 'RAW-RAF'
  | 'DESCONOCIDO';

export type FindingCategory = 'metadata' | 'encoding' | 'container' | 'visual';

export type ReplacementMatchMethod =
  | 'sha256'
  | 'dhash'
  | 'dhash_top'
  | 'exif_thumb'
  | 'exif_shot'
  | 'binary_chunks'
  | 'exact_size'
  | 'file_timestamp'
  | 'filename';

export interface ExifShotFingerprint {
  dateTimeOriginal: string;
  subSec?: string;
  make?: string;
  model?: string;
  exposureTime?: number;
  fNumber?: number;
  iso?: number;
  focalLength?: number;
}

export type ReplacementStatus =
  | 'pending'
  | 'confirmed'
  | 'discarded'
  | 'replaced_on_disk';

export interface ForensicFinding {
  code: string;
  severity: 'ok' | 'warning' | 'error';
  category?: FindingCategory;
  label: string;
  detail: string;
}

export interface RowProfileBin {
  yRatio: number;
  meanLuma: number;
  stdDev: number;
  chroma: number;
  isFlatBand: boolean;
}

export interface BandAnalysisResult {
  hasSuspiciousBand: boolean;
  flatRowPercent: number;
  largestContiguousPercent: number;
  bandStartPercent: number;
  bandEndPercent: number;
  profile: RowProfileBin[];
}

export interface PhotoFileRecord {
  id: string;
  origin: FolderOrigin;
  sourceLabel: string;
  name: string;
  relativePath: string;
  size: number;
  lastModified: number;
  format: ImageFormatKind;
  extension: string;
  width: number;
  height: number;
  decodesOk: boolean;
  eofMarkerOk: boolean | null;
  rawContainerOk: boolean | null;
  embeddedPreviewFound: boolean | null;
  health: HealthStatus;
  findings: ForensicFinding[];
  bandAnalysis: BandAnalysisResult | null;
  sha256: string;
  dHash: string | null;
  vHash?: string | null;
  dHashTop: string | null;
  vHashTop?: string | null;
  colorSig?: number[] | null;
  colorSigTop?: number[] | null;
  pixelLuma16?: number[] | null;
  pixelRgb8?: number[] | null;
  exifThumbLuma16?: number[] | null;
  exifThumbRgb8?: number[] | null;
  exifShot?: ExifShotFingerprint | null;
  binaryChunkHashes?: string[] | null;
  visualEntropy?: number;
  visualEntropyTop?: number;
  thumbnailUrl: string | null;
  readError?: string;
}

export interface ReplacementCandidate {
  id: string;
  problemPhoto: PhotoFileRecord;
  replacementPhoto: PhotoFileRecord;
  backupSourceLabel: string;
  matchMethod: ReplacementMatchMethod;
  hammingDistance: number | null;
  status: ReplacementStatus;
  foundAt: string;
  actionNote?: string;
}

export interface ScanConfig {
  detectGrayBands: boolean;
  flatBandMinPercent: number;
  detectPossibleThumbnails: boolean;
  thumbnailMaxEdgePx: number;
  thumbnailMaxSizeKb: number;
  checkMetadataHeaders: boolean;
  matchByFilename: boolean;
  maxDHashDistance: number;
  maxTopDHashDistance: number;
  minReplacementScalePercent: number;
}

export interface ScanProgress {
  phase: 'idle' | 'listing' | 'analyzing' | 'done' | 'cancelled' | 'error';
  message: string;
  current: number;
  total: number;
  skippedQuarantine: number;
  healthyCount: number;
  suspectCount: number;
  damagedCount: number;
  matchesFoundLive: number;
  isRescan?: boolean;
  etaFinishAtMs?: number | null;
  etaConfidence?: 'warming' | 'estimating' | 'calibrated';
  filesPerSec?: number | null;
  errorMessage?: string;
}

export interface FileEntryRef {
  relativePath: string;
  name: string;
  size: number;
  lastModified: number;
}

export interface DirectoryAdapter {
  kind: 'native' | 'browser_input' | 'virtual';
  canWrite: boolean;
  label: string;
  listPhotoFiles(
    skipDirs: string[],
    signal?: AbortSignal
  ): Promise<{ files: FileEntryRef[]; skippedQuarantineCount: number }>;
  readFileBuffer(relativePath: string): Promise<ArrayBuffer>;
  readFileBlob(relativePath: string): Promise<Blob>;
  exists(relativePath: string): Promise<boolean>;
  writeFileBuffer(relativePath: string, data: ArrayBuffer): Promise<void>;
  deleteFile(relativePath: string): Promise<void>;
  getFileSize(relativePath: string): Promise<number>;
}

export type BackupBatchStatus =
  | 'queued'
  | 'scanning'
  | 'done'
  | 'skipped'
  | 'error'
  | 'cancelled';

export interface BackupBatchQueueItem {
  id: string;
  label: string;
  adapter: DirectoryAdapter | null;
  status: BackupBatchStatus;
  filesScanned: number;
  matchesFound: number;
  rootPath?: string;
  needsReconnect?: boolean;
  note?: string;
}

export const QUARANTINE_DIR = '_cuarentena';
export const SKIP_QUARANTINE_DIRS = ['_cuarentena', '_cuarentena_LAB', '_cuarentena_MI'];

export const SUPPORTED_IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'tif',
  'tiff',
  'dng',
  'cr2',
  'cr3',
  'nef',
  'arw',
  'orf',
  'rw2',
  'pef',
  'srw',
  'raf',
  'heic',
  'heif',
]);
