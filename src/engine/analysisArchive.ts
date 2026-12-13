import { APP_VERSION } from '../version';
import { getExtension } from './fsAdapter';
import {
  ForensicFinding,
  HealthStatus,
  ImageFormatKind,
  PhotoFileRecord,
} from './types';

export const CSV_EMBEDDED_DATA_HEADER = 'PicReplant_Datos';

export interface ExportedAnalysisArchive {
  schema: 'picreplant_analysis_v1' | 'photoaudit_analysis_v1';
  appVersion: string;
  exportedAt: string;
  primaryLabel: string;
  primaryRootPath: string;
  totalAnalyzedCount: number;
  problemPhotos: PhotoFileRecord[];
}

export interface ImportedAnalysisResult {
  primaryLabel: string;
  primaryRootPath: string;
  problemPhotos: PhotoFileRecord[];
  hasFullFingerprints: boolean;
  sourceFormat: 'json' | 'csv';
}

interface CsvEmbeddedPayload {
  v: 1;
  rp?: string; // rootPath
  sl?: string; // sourceLabel
  rec: Omit<PhotoFileRecord, 'thumbnailUrl'>;
}

function bytesToBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64Utf8ToString(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Encodes a PhotoFileRecord (excluding thumbnailUrl to keep CSV compact and spreadsheet-friendly)
 * into a self-contained Base64 UTF-8 JSON token embedded in the final CSV column so any exported
 * CSV can be re-imported with 100% of its pixel, EXIF, and binary-chunk fingerprints intact.
 */
export function encodePhotoRecordForCsv(
  photo: PhotoFileRecord,
  rootPath = '',
  folderLabel: string | null = null
): string {
  const { thumbnailUrl: _omitThumb, ...rest } = photo;
  const payload: CsvEmbeddedPayload = {
    v: 1,
    rp: rootPath.trim() || undefined,
    sl: folderLabel || photo.sourceLabel || undefined,
    rec: rest,
  };
  return bytesToBase64Utf8(JSON.stringify(payload));
}

/**
 * Builds a complete, portable JSON archive of all damaged & suspect photos from Step 1
 * (including thumbnails and all internal forensic fingerprints) for instant re-import.
 */
export function buildAnalysisArchiveJson(
  primaryLabel: string,
  primaryRootPath: string,
  photos: PhotoFileRecord[]
): string {
  const problemPhotos = photos.filter((p) => p.health !== 'sana');
  const archive: ExportedAnalysisArchive = {
    schema: 'picreplant_analysis_v1',
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    primaryLabel,
    primaryRootPath,
    totalAnalyzedCount: photos.length,
    problemPhotos,
  };
  return JSON.stringify(archive);
}

function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  if (!text.trim()) return [];

  // Detect delimiter from first header line (comma vs semicolon from Excel ES)
  const firstLineEnd = text.search(/\r?\n/);
  const firstLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const delim = semiCount > commaCount ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

function normalizeImportedHealth(raw: string): HealthStatus {
  const s = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (s === 'sana' || s === 'ok' || s === 'healthy') return 'sana';
  if (s === 'sospechosa' || s === 'suspect' || s === 'warning') return 'sospechosa';
  return 'dañada';
}

function normalizeImportedFormat(raw: string): ImageFormatKind {
  const upper = raw.trim().toUpperCase();
  const valid: ImageFormatKind[] = [
    'JPEG',
    'PNG',
    'WEBP',
    'GIF',
    'BMP',
    'RAW-TIFF',
    'RAW-MP4',
    'RAW-RAF',
    'DESCONOCIDO',
  ];
  return (valid.includes(upper as ImageFormatKind) ? upper : 'DESCONOCIDO') as ImageFormatKind;
}

function sanitizePhotoRecord(raw: unknown, fallbackSourceLabel: string): PhotoFileRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<PhotoFileRecord>;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;

  const health: HealthStatus =
    r.health === 'sana' || r.health === 'sospechosa' || r.health === 'dañada'
      ? r.health
      : 'dañada';

  const sourceLabel =
    typeof r.sourceLabel === 'string' && r.sourceLabel.trim()
      ? r.sourceLabel.trim()
      : fallbackSourceLabel;
  const relativePath =
    typeof r.relativePath === 'string' && r.relativePath.trim()
      ? r.relativePath.trim()
      : r.name.trim();

  return {
    id:
      typeof r.id === 'string' && r.id.trim()
        ? r.id
        : `PRIMARY:${sourceLabel}:${relativePath}`,
    origin: 'PRIMARY',
    sourceLabel,
    name: r.name.trim(),
    relativePath,
    size: typeof r.size === 'number' && Number.isFinite(r.size) ? r.size : 0,
    lastModified:
      typeof r.lastModified === 'number' && Number.isFinite(r.lastModified)
        ? r.lastModified
        : 0,
    format: normalizeImportedFormat(typeof r.format === 'string' ? r.format : 'DESCONOCIDO'),
    extension:
      typeof r.extension === 'string' && r.extension
        ? r.extension.toLowerCase()
        : getExtension(r.name),
    width: typeof r.width === 'number' && Number.isFinite(r.width) ? r.width : 0,
    height: typeof r.height === 'number' && Number.isFinite(r.height) ? r.height : 0,
    decodesOk: Boolean(r.decodesOk),
    eofMarkerOk: typeof r.eofMarkerOk === 'boolean' ? r.eofMarkerOk : null,
    rawContainerOk: typeof r.rawContainerOk === 'boolean' ? r.rawContainerOk : null,
    embeddedPreviewFound:
      typeof r.embeddedPreviewFound === 'boolean' ? r.embeddedPreviewFound : null,
    health,
    findings: Array.isArray(r.findings) ? r.findings : [],
    bandAnalysis: r.bandAnalysis ?? null,
    sha256: typeof r.sha256 === 'string' ? r.sha256 : '',
    dHash: typeof r.dHash === 'string' ? r.dHash : null,
    vHash: typeof r.vHash === 'string' ? r.vHash : null,
    dHashTop: typeof r.dHashTop === 'string' ? r.dHashTop : null,
    vHashTop: typeof r.vHashTop === 'string' ? r.vHashTop : null,
    colorSig: Array.isArray(r.colorSig) ? r.colorSig : null,
    colorSigTop: Array.isArray(r.colorSigTop) ? r.colorSigTop : null,
    pixelLuma16: Array.isArray(r.pixelLuma16) ? r.pixelLuma16 : null,
    pixelRgb8: Array.isArray(r.pixelRgb8) ? r.pixelRgb8 : null,
    exifThumbLuma16: Array.isArray(r.exifThumbLuma16) ? r.exifThumbLuma16 : null,
    exifThumbRgb8: Array.isArray(r.exifThumbRgb8) ? r.exifThumbRgb8 : null,
    exifShot: r.exifShot ?? null,
    binaryChunkHashes: Array.isArray(r.binaryChunkHashes) ? r.binaryChunkHashes : null,
    visualEntropy: typeof r.visualEntropy === 'number' ? r.visualEntropy : 0,
    visualEntropyTop: typeof r.visualEntropyTop === 'number' ? r.visualEntropyTop : 0,
    thumbnailUrl: typeof r.thumbnailUrl === 'string' ? r.thumbnailUrl : null,
  };
}

function recordHasFingerprints(rec: PhotoFileRecord): boolean {
  return Boolean(
    (rec.pixelLuma16 && rec.pixelLuma16.length === 256) ||
      rec.dHash ||
      rec.exifShot ||
      (rec.exifThumbLuma16 && rec.exifThumbLuma16.length === 256) ||
      (rec.binaryChunkHashes && rec.binaryChunkHashes.length > 0)
  );
}

function inferFolderLabelFromFileName(fileName: string): string {
  const stem = fileName.replace(/\.(json|csv)$/i, '').trim();
  const cleaned = stem
    .replace(/^analisis_(?:picreplant|photoaudit)_/i, '')
    .replace(/^auditoria_fotos_(con_errores|completo)_/i, '')
    .replace(/_\d{4}-\d{2}-\d{2}$/, '')
    .trim();
  return cleaned || 'Análisis importado';
}

function splitPathForLegacyCsv(fullPath: string, name: string): {
  sourceLabel: string;
  rootPath: string;
  relativePath: string;
} {
  const normalized = fullPath.replace(/\\/g, '/').trim();
  if (!normalized) {
    return { sourceLabel: '', rootPath: '', relativePath: name };
  }

  // If it starts with a drive letter (e.g. D:/Fotos/2020/img.jpg) or leading slash (/Volumes/...)
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 1) {
    return { sourceLabel: '', rootPath: '', relativePath: parts[0] ?? name };
  }

  const isWinDrive = /^[a-zA-Z]:$/.test(parts[0]);
  if (isWinDrive && parts.length >= 3) {
    const folderLabel = parts[1];
    const rootPath = `${parts[0]}\\${folderLabel}`;
    const relativePath = parts.slice(2).join('/');
    return { sourceLabel: folderLabel, rootPath, relativePath };
  }

  return {
    sourceLabel: parts[0],
    rootPath: '',
    relativePath: parts.slice(1).join('/'),
  };
}

/**
 * Parses an imported PhotoAudit `.json` archive or `.csv` report into a ready-to-use Step 1
 * catalog of damaged and suspect photos so the user can jump directly to Step 2.
 */
export function parseImportedAnalysisFile(
  rawText: string,
  fileName: string
): ImportedAnalysisResult {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new Error('El archivo seleccionado está vacío.');
  }

  const fallbackLabel = inferFolderLabelFromFileName(fileName);

  // 1. JSON archive
  if (trimmed.startsWith('{') || fileName.toLowerCase().endsWith('.json')) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      throw new Error('El archivo JSON no tiene un formato válido de PicReplant.');
    }

    const rawList = Array.isArray(parsed.problemPhotos)
      ? parsed.problemPhotos
      : Array.isArray(parsed.photos)
        ? parsed.photos
        : null;

    if (!rawList) {
      throw new Error(
        'Este archivo JSON no contiene un listado de fotos de PicReplant (falta "problemPhotos").'
      );
    }

    const primaryLabel =
      typeof parsed.primaryLabel === 'string' && parsed.primaryLabel.trim()
        ? parsed.primaryLabel.trim()
        : fallbackLabel;
    const primaryRootPath =
      typeof parsed.primaryRootPath === 'string' ? parsed.primaryRootPath.trim() : '';

    const problemPhotos: PhotoFileRecord[] = [];
    for (const item of rawList) {
      const rec = sanitizePhotoRecord(item, primaryLabel);
      if (rec && rec.health !== 'sana') {
        problemPhotos.push(rec);
      }
    }

    if (problemPhotos.length === 0) {
      throw new Error('El archivo importado no contiene ninguna foto dañada ni sospechosa.');
    }

    return {
      primaryLabel,
      primaryRootPath,
      problemPhotos,
      hasFullFingerprints: problemPhotos.some(recordHasFingerprints),
      sourceFormat: 'json',
    };
  }

  // 2. CSV report (with full embedded forensic payload OR legacy 12-column CSV fallback)
  const rows = parseCsvRows(trimmed);
  if (rows.length < 2) {
    throw new Error('El archivo CSV no contiene filas de fotos para importar.');
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const colIdx = (candidates: string[]): number => {
    for (const name of candidates) {
      const idx = headers.indexOf(name.toLowerCase());
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const embeddedCol = colIdx([
    CSV_EMBEDDED_DATA_HEADER,
    'picreplant_datos',
    'PhotoAudit_Datos',
    'photoaudit_datos',
  ]);
  const estadoCol = colIdx(['estado', 'health', 'status']);
  const nombreCol = colIdx(['nombre', 'name', 'archivo', 'fichero']);
  const rutaCol = colIdx(['ruta_completa', 'ruta', 'relativepath', 'path']);
  const formatoCol = colIdx(['formato', 'format']);
  const resCol = colIdx(['resolucion', 'resolución', 'resolution']);
  const bytesCol = colIdx(['bytes', 'size', 'tamano', 'tamaño']);
  const decodificaCol = colIdx(['decodifica', 'decodesok']);
  const eofCol = colIdx(['fin_archivo_ok', 'eofmarkerok']);
  const motivoCol = colIdx(['motivo_principal', 'motivo']);
  const hallazgosCol = colIdx(['todos_hallazgos', 'hallazgos']);
  const shaCol = colIdx(['sha256', 'hash']);

  if (embeddedCol < 0 && nombreCol < 0 && rutaCol < 0) {
    throw new Error(
      'El CSV no coincide con el formato exportado por PicReplant (no se encontró columna "Nombre" ni "PicReplant_Datos").'
    );
  }

  let detectedLabel = '';
  let detectedRootPath = '';
  let embeddedRestoredCount = 0;
  const problemPhotos: PhotoFileRecord[] = [];
  const seenIds = new Set<string>();

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];

    // Prefer lossless embedded PhotoAudit payload when present
    if (embeddedCol >= 0 && r[embeddedCol] && r[embeddedCol].trim()) {
      try {
        const payload = JSON.parse(base64Utf8ToString(r[embeddedCol].trim())) as CsvEmbeddedPayload;
        if (payload && payload.rec) {
          if (!detectedLabel && payload.sl) detectedLabel = payload.sl;
          if (!detectedRootPath && payload.rp) detectedRootPath = payload.rp;
          const rec = sanitizePhotoRecord(payload.rec, detectedLabel || fallbackLabel);
          if (rec && rec.health !== 'sana' && !seenIds.has(rec.id)) {
            seenIds.add(rec.id);
            problemPhotos.push(rec);
            embeddedRestoredCount++;
          }
          continue;
        }
      } catch {
        // Fall through to visible-column reconstruction
      }
    }

    // Legacy CSV fallback (CSVs exported before v1.2.6 without PhotoAudit_Datos column)
    const health = estadoCol >= 0 ? normalizeImportedHealth(r[estadoCol] ?? '') : 'dañada';
    if (health === 'sana') continue;

    const rawPath = rutaCol >= 0 ? (r[rutaCol] ?? '').trim() : '';
    const rawName =
      nombreCol >= 0 && (r[nombreCol] ?? '').trim()
        ? (r[nombreCol] ?? '').trim()
        : rawPath.split(/[\\/]/).pop() ?? '';
    if (!rawName) continue;

    const pathInfo = splitPathForLegacyCsv(rawPath, rawName);
    if (!detectedLabel && pathInfo.sourceLabel) detectedLabel = pathInfo.sourceLabel;
    if (!detectedRootPath && pathInfo.rootPath) detectedRootPath = pathInfo.rootPath;

    let width = 0;
    let height = 0;
    if (resCol >= 0 && r[resCol]) {
      const m = /(\d+)\s*[x×]\s*(\d+)/i.exec(r[resCol]);
      if (m) {
        width = Number(m[1]) || 0;
        height = Number(m[2]) || 0;
      }
    }

    const size = bytesCol >= 0 ? Number.parseInt((r[bytesCol] ?? '').replace(/[^\d]/g, ''), 10) || 0 : 0;
    const decodesStr = decodificaCol >= 0 ? (r[decodificaCol] ?? '').trim().toUpperCase() : '';
    const decodesOk = decodesStr === 'SI' || decodesStr === 'SÍ' || decodesStr === 'TRUE';
    const eofStr = eofCol >= 0 ? (r[eofCol] ?? '').trim().toUpperCase() : '';
    const eofMarkerOk =
      eofStr === 'SI' || eofStr === 'SÍ' ? true : eofStr === 'NO' ? false : null;

    const labels =
      hallazgosCol >= 0 && (r[hallazgosCol] ?? '').trim()
        ? (r[hallazgosCol] ?? '')
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean)
        : motivoCol >= 0 && (r[motivoCol] ?? '').trim()
          ? [(r[motivoCol] ?? '').trim()]
          : ['Importado desde CSV'];

    const findings: ForensicFinding[] = labels.map((label, idx) => ({
      code: `CSV_IMPORTED_${idx + 1}`,
      severity: health === 'dañada' ? 'error' : 'warning',
      category: 'container',
      label,
      detail: 'Registro restaurado desde un informe CSV exportado anteriormente.',
    }));

    const sourceLabel = detectedLabel || fallbackLabel;
    const rec: PhotoFileRecord = {
      id: `PRIMARY:${sourceLabel}:${pathInfo.relativePath}`,
      origin: 'PRIMARY',
      sourceLabel,
      name: rawName,
      relativePath: pathInfo.relativePath,
      size,
      lastModified: 0,
      format: normalizeImportedFormat(formatoCol >= 0 ? r[formatoCol] ?? '' : ''),
      extension: getExtension(rawName),
      width,
      height,
      decodesOk,
      eofMarkerOk,
      rawContainerOk: null,
      embeddedPreviewFound: null,
      health,
      findings,
      bandAnalysis: null,
      sha256: shaCol >= 0 ? (r[shaCol] ?? '').trim() : '',
      dHash: null,
      vHash: null,
      dHashTop: null,
      vHashTop: null,
      colorSig: null,
      colorSigTop: null,
      pixelLuma16: null,
      pixelRgb8: null,
      exifThumbLuma16: null,
      exifThumbRgb8: null,
      exifShot: null,
      binaryChunkHashes: null,
      visualEntropy: 0,
      visualEntropyTop: 0,
      thumbnailUrl: null,
    };

    if (!seenIds.has(rec.id)) {
      seenIds.add(rec.id);
      problemPhotos.push(rec);
    }
  }

  if (problemPhotos.length === 0) {
    throw new Error('El CSV importado no contiene fotos dañadas ni sospechosas.');
  }

  return {
    primaryLabel: detectedLabel || fallbackLabel,
    primaryRootPath: detectedRootPath,
    problemPhotos,
    hasFullFingerprints: embeddedRestoredCount > 0 && problemPhotos.some(recordHasFingerprints),
    sourceFormat: 'csv',
  };
}
