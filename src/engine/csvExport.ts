import {
  formatAlertLabel,
  formatDecisionLabel,
  formatHealthLabel,
  formatMatchMethodLabel,
} from './format';
import { AuditLogEntry, ComparisonGroup } from './types';

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildComparisonCsv(groups: ComparisonGroup[]): string {
  const headers = [
    'ID_Grupo',
    'Alerta',
    'Metodo_Coincidencia',
    'Distancia_dHash',
    'Decision',
    'Nota_Decision',
    'LAB_Ruta',
    'LAB_Estado',
    'LAB_Formato',
    'LAB_Resolucion',
    'LAB_Bytes',
    'LAB_Banda_Gris_Pct',
    'LAB_Hallazgos',
    'LAB_SHA256',
    'MI_Ruta',
    'MI_Estado',
    'MI_Formato',
    'MI_Resolucion',
    'MI_Bytes',
    'MI_Banda_Gris_Pct',
    'MI_Hallazgos',
    'MI_SHA256',
  ];

  const rows = groups.map((g) => {
    const labFindings = g.lab
      ? g.lab.findings.map((f) => f.label).join(' | ')
      : '';
    const miFindings = g.mi
      ? g.mi.findings.map((f) => f.label).join(' | ')
      : '';

    return [
      g.id,
      formatAlertLabel(g.alertKind),
      formatMatchMethodLabel(g.matchMethod),
      g.hammingDistance ?? '',
      formatDecisionLabel(g.decision),
      g.decisionNote ?? '',
      g.lab?.relativePath ?? '',
      g.lab ? formatHealthLabel(g.lab.health) : '',
      g.lab?.format ?? '',
      g.lab && g.lab.width > 0 ? `${g.lab.width}x${g.lab.height}` : '',
      g.lab?.size ?? '',
      g.lab?.bandAnalysis ? `${g.lab.bandAnalysis.largestContiguousPercent}%` : '',
      labFindings,
      g.lab?.sha256 ?? '',
      g.mi?.relativePath ?? '',
      g.mi ? formatHealthLabel(g.mi.health) : '',
      g.mi?.format ?? '',
      g.mi && g.mi.width > 0 ? `${g.mi.width}x${g.mi.height}` : '',
      g.mi?.size ?? '',
      g.mi?.bandAnalysis ? `${g.mi.bandAnalysis.largestContiguousPercent}%` : '',
      miFindings,
      g.mi?.sha256 ?? '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  // Prefix UTF-8 BOM so Spanish characters open cleanly in Microsoft Excel
  return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
}

export function buildAuditLogCsv(logs: AuditLogEntry[]): string {
  const headers = [
    'ID',
    'Fecha_Hora',
    'Accion',
    'Estado',
    'Resumen',
    'Origen',
    'Destino',
    'Bytes',
  ];

  const rows = logs.map((l) =>
    [
      l.id,
      l.timestamp,
      l.action,
      l.status,
      l.summary,
      l.sourcePath ?? '',
      l.targetPath ?? '',
      l.bytes ?? '',
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
}

export function triggerCsvDownload(csvContent: string, filename: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
