import {
  FindingCategory,
  HealthStatus,
  ReplacementMatchMethod,
  ReplacementStatus,
} from './types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 1 : 2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatResolution(width: number, height: number): string {
  if (width <= 0 || height <= 0) return 'Sin decodificar';
  const mp = (width * height) / 1_000_000;
  const mpLabel = mp >= 0.1 ? ` (${mp.toFixed(1)} MP)` : '';
  return `${width} × ${height} px${mpLabel}`;
}

export function formatResolutionCompact(width: number, height: number): string {
  if (width <= 0 || height <= 0) return '—';
  return `${width}×${height}`;
}

export function formatHealthLabel(health: HealthStatus): string {
  switch (health) {
    case 'sana':
      return 'Sana';
    case 'sospechosa':
      return 'Sospechosa';
    case 'dañada':
      return 'Dañada';
  }
}

export function formatFindingCategory(category?: FindingCategory): string {
  switch (category) {
    case 'metadata':
      return 'Metadatos';
    case 'encoding':
      return 'Codificación';
    case 'container':
      return 'Contenedor';
    case 'visual':
      return 'Visual';
    default:
      return 'Análisis';
  }
}

export function formatMatchMethodLabel(method: ReplacementMatchMethod): string {
  switch (method) {
    case 'sha256':
      return 'SHA-256 exacto';
    case 'dhash':
      return 'Coincidencia de píxeles';
    case 'dhash_top':
      return 'Zona superior intacta (píxeles)';
    case 'exif_thumb':
      return 'Miniatura EXIF interna (píxeles)';
    case 'exif_shot':
      return 'Metadatos EXIF de disparo';
    case 'binary_chunks':
      return 'Fragmentos binarios intactos';
    case 'exact_size':
      return 'Tamaño exacto al byte';
    case 'file_timestamp':
      return 'Fecha exacta de captura / archivo';
    case 'filename':
      return 'Nombre de archivo';
  }
}

export function formatReplacementStatus(status: ReplacementStatus): string {
  switch (status) {
    case 'pending':
      return 'Pendiente de confirmar';
    case 'confirmed':
      return 'Repuesto confirmado';
    case 'discarded':
      return 'Descartado';
    case 'replaced_on_disk':
      return 'Sustituido en disco';
  }
}

export function primaryErrorReason(findings: Array<{ severity: string; label: string }>): string {
  const err = findings.find((f) => f.severity === 'error');
  if (err) return err.label;
  const warn = findings.find((f) => f.severity === 'warning');
  if (warn) return warn.label;
  return 'Sin errores detectados';
}

/**
 * Cleans a user-pasted OS path: trims whitespace, removes surrounding quotes
 * (e.g. from Windows Explorer "Copiar como ruta de acceso" -> "D:\Fotos\2024"),
 * and normalizes Windows drive letters and separators.
 */
export function sanitizeRootPath(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^[a-zA-Z]:/.test(cleaned)) {
    cleaned = cleaned[0].toUpperCase() + cleaned.slice(1).replace(/\//g, '\\');
  }
  return cleaned;
}

export function isWindowsPath(path: string): boolean {
  return (
    /^[a-zA-Z]:/.test(path) ||
    path.startsWith('\\\\') ||
    (path.includes('\\') && !path.includes('/'))
  );
}

export function extractDriveLetter(raw: string): string {
  const cleaned = sanitizeRootPath(raw);
  const match = /^([A-Z]):/.exec(cleaned);
  return match ? match[1] : '';
}

export function applyDriveLetterToRootPath(raw: string, letter: string): string {
  const cleaned = sanitizeRootPath(raw);
  if (!letter) {
    if (/^[A-Z]:[\\/]?$/.test(cleaned)) return '';
    return cleaned.replace(/^[A-Z]:[\\/]+/, '');
  }
  const upper = letter.toUpperCase();
  if (!cleaned) return `${upper}:\\`;
  if (/^[A-Z]:/.test(cleaned)) {
    const rest = cleaned.slice(2).replace(/^[\\/]+/, '').replace(/\//g, '\\');
    return rest ? `${upper}:\\${rest}` : `${upper}:\\`;
  }
  const rest = cleaned.replace(/^[\\/]+/, '').replace(/\//g, '\\');
  return rest ? `${upper}:\\${rest}` : `${upper}:\\`;
}

/**
 * Composes the full displayed folder path from an optional user-provided system root path
 * (e.g. "D:\Fotos\Verano" or "/Volumes/Disco/Fotos/Verano") and the browser-provided folder label.
 * Avoids duplicating the folder name when the pasted path already ends with it.
 */
export function composeDisplayFolderPath(rootPath: string, folderLabel: string): string {
  const sanitized = sanitizeRootPath(rootPath);
  const cleanRoot = sanitized.replace(/[\\/]+$/, '');
  if (!cleanRoot) return `/${folderLabel}/`;

  const isWin = isWindowsPath(cleanRoot);
  const sep = isWin ? '\\' : '/';
  const normalizedParts = cleanRoot.split(/[\\/]+/).filter(Boolean);
  const lastSeg = normalizedParts[normalizedParts.length - 1] ?? '';

  // Drive root only (e.g. "D:") -> "D:\Folder\"
  if (/^[A-Z]:$/i.test(cleanRoot)) {
    return `${cleanRoot}\\${folderLabel}\\`;
  }

  if (lastSeg.toLowerCase() === folderLabel.toLowerCase()) {
    return `${cleanRoot}${sep}`;
  }
  return `${cleanRoot}${sep}${folderLabel}${sep}`;
}

export function composeFullFilePath(
  rootPath: string,
  folderLabel: string | null,
  relativePath: string
): string {
  const sanitized = sanitizeRootPath(rootPath);
  const cleanRoot = sanitized.replace(/[\\/]+$/, '');
  if (!cleanRoot) {
    return folderLabel ? `${folderLabel}/${relativePath}` : relativePath;
  }
  const isWin = isWindowsPath(cleanRoot);
  const base = folderLabel
    ? composeDisplayFolderPath(cleanRoot, folderLabel)
    : `${cleanRoot}${isWin ? '\\' : '/'}`;
  const rel = isWin ? relativePath.replace(/\//g, '\\') : relativePath;
  return `${base}${rel}`;
}

