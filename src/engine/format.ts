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
      return 'Similitud visual (dHash)';
    case 'dhash_top':
      return 'Mitad superior + mismas dim.';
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
