export type FolderOrigin = 'LAB' | 'MI';

export type OperationMode = 'copiar' | 'mover';

export type HealthStatus = 'sana' | 'sospechosa' | 'dañada';

export type ImageFormatKind =
  | 'JPEG'
  | 'PNG'
  | 'WEBP'
  | 'GIF'
  | 'BMP'
  | 'RAW-TIFF'
  | 'RAW-MP4'
  | 'DESCONOCIDO';

export type MatchMethod =
  | 'sha256'
  | 'dhash'
  | 'dhash_top'
  | 'filename'
  | 'only_lab'
  | 'only_mi';

export type GroupAlertKind =
  | 'lab_corrupt_mi_healthy'
  | 'lab_suspect_mi_healthy'
  | 'possible_lab_thumbnail'
  | 'both_healthy_exact'
  | 'both_healthy_similar'
  | 'both_issues'
  | 'only_mi'
  | 'only_lab';

export type DecisionStatus =
  | 'pending'
  | 'replaced_lab'
  | 'kept_lab'
  | 'untouched'
  | 'skipped'
  | 'imported_to_lab'
  | 'none';

export type DecisionAction =
  | 'replace_lab'
  | 'keep_lab'
  | 'untouched'
  | 'skip';

export interface ForensicFinding {
  code: string;
  severity: 'ok' | 'warning' | 'error';
  label: string;
  detail: string;
}

export interface RowProfileBin {
  /** Normalized vertical position 0..1 */
  yRatio: number;
  /** Mean luminance 0..255 */
  meanLuma: number;
  /** Average row standard deviation (low = flat/solid band) */
  stdDev: number;
  /** Average row saturation (low = neutral gray) */
  chroma: number;
  /** Whether this vertical slice was flagged as flat/gray band */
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
  /** 64-bit hex string (16 hex chars) */
  dHash: string | null;
  /** 64-bit hex string computed strictly on top 50% of image */
  dHashTop: string | null;
  /** Compact preview data URL for table & fast inspection */
  thumbnailUrl: string | null;
  /** Error message if file failed to read */
  readError?: string;
}

export interface ComparisonGroup {
  id: string;
  lab: PhotoFileRecord | null;
  mi: PhotoFileRecord | null;
  matchMethod: MatchMethod;
  hammingDistance: number | null;
  alertKind: GroupAlertKind;
  alertSummary: string;
  requiresDecision: boolean;
  decision: DecisionStatus;
  decisionNote?: string;
  resolvedAt?: string;
}

export interface ScanConfig {
  mode: OperationMode;
  matchByFilename: boolean;
  maxDHashDistance: number;
  maxTopDHashDistance: number;
  flatBandMinPercent: number;
  thumbnailResolutionRatio: number;
  thumbnailSizeRatio: number;
}

export interface ScanProgress {
  phase:
    | 'idle'
    | 'listing'
    | 'analyzing_lab'
    | 'analyzing_mi'
    | 'matching'
    | 'done'
    | 'cancelled'
    | 'error';
  message: string;
  current: number;
  total: number;
  skippedQuarantineLab: number;
  skippedQuarantineMi: number;
  errorMessage?: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  action:
    | 'quarantine_lab'
    | 'replace_lab'
    | 'quarantine_mi'
    | 'keep_lab'
    | 'untouched'
    | 'skip'
    | 'import_mi_to_lab'
    | 'scan_summary'
    | 'error';
  summary: string;
  sourcePath?: string;
  targetPath?: string;
  bytes?: number;
  status: 'ok' | 'error';
}

export interface LocalForensicOpinion {
  recommendedAction: DecisionAction;
  headline: string;
  confidenceLabel: string;
  reasons: string[];
  labBytesPerMp: number | null;
  miBytesPerMp: number | null;
  resolutionRatio: number | null;
  sizeRatio: number | null;
}

export interface FileEntryRef {
  relativePath: string;
  name: string;
  size: number;
  lastModified: number;
}

export interface DirectoryAdapter {
  kind: 'native' | 'virtual';
  label: string;
  listPhotoFiles(
    skipTopDirs: string[],
    signal?: AbortSignal
  ): Promise<{ files: FileEntryRef[]; skippedQuarantineCount: number }>;
  readFileBuffer(relativePath: string): Promise<ArrayBuffer>;
  readFileBlob(relativePath: string): Promise<Blob>;
  exists(relativePath: string): Promise<boolean>;
  writeFileBuffer(relativePath: string, data: ArrayBuffer): Promise<void>;
  deleteFile(relativePath: string): Promise<void>;
  getFileSize(relativePath: string): Promise<number>;
}

export const QUARANTINE_LAB_DIR = '_cuarentena_LAB';
export const QUARANTINE_MI_DIR = '_cuarentena_MI';
export const IMPORT_FROM_MI_DIR = '_desde_MI';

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
