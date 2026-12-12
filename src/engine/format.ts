import {
  DecisionStatus,
  GroupAlertKind,
  HealthStatus,
  MatchMethod,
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

export function formatMatchMethodLabel(method: MatchMethod): string {
  switch (method) {
    case 'sha256':
      return 'SHA-256 exacto';
    case 'dhash':
      return 'dHash visual';
    case 'dhash_top':
      return 'dHash mitad superior + dim.';
    case 'filename':
      return 'Nombre de archivo';
    case 'only_lab':
      return 'Solo en LAB';
    case 'only_mi':
      return 'Solo en MI';
  }
}

export function formatAlertLabel(kind: GroupAlertKind): string {
  switch (kind) {
    case 'lab_corrupt_mi_healthy':
      return 'LAB dañada · MI sana';
    case 'lab_suspect_mi_healthy':
      return 'LAB sospechosa · MI sana';
    case 'possible_lab_thumbnail':
      return 'Posible miniatura en LAB';
    case 'both_healthy_exact':
      return 'Idénticas y sanas';
    case 'both_healthy_similar':
      return 'Similares y sanas';
    case 'both_issues':
      return 'Incidencias en copia';
    case 'only_mi':
      return 'Solo en MI';
    case 'only_lab':
      return 'Solo en LAB';
  }
}

export function formatDecisionLabel(decision: DecisionStatus): string {
  switch (decision) {
    case 'pending':
      return 'Pendiente';
    case 'replaced_lab':
      return 'LAB sustituida con MI';
    case 'kept_lab':
      return 'LAB mantenida';
    case 'untouched':
      return 'Sin tocar';
    case 'skipped':
      return 'Saltada';
    case 'imported_to_lab':
      return 'Traída a LAB/_desde_MI';
    case 'none':
      return 'Sin acción requerida';
  }
}

export function formatTimeShort(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}
