import { CSV_EMBEDDED_DATA_HEADER, encodePhotoRecordForCsv } from './analysisArchive';
import {
  composeFullFilePath,
  formatHealthLabel,
  formatMatchMethodLabel,
  formatReplacementStatus,
  primaryErrorReason,
} from './format';
import {
  PhotoFileRecord,
  QUARANTINE_DIR,
  ReplacementCandidate,
} from './types';

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export type ProblemListFormat = 'names' | 'paths' | 'paths_with_reason';

export function buildProblemListText(
  photos: PhotoFileRecord[],
  format: ProblemListFormat,
  rootPath = '',
  folderLabel: string | null = null
): string {
  return photos
    .map((p) => {
      if (format === 'names') return p.name;
      const fullPath = rootPath.trim()
        ? composeFullFilePath(rootPath, folderLabel ?? p.sourceLabel, p.relativePath)
        : p.relativePath;
      if (format === 'paths') return fullPath;
      return `${fullPath} — [${formatHealthLabel(p.health)}] ${primaryErrorReason(p.findings)}`;
    })
    .join('\n');
}

export function buildPhotosCsv(
  photos: PhotoFileRecord[],
  rootPath = '',
  folderLabel: string | null = null
): string {
  const headers = [
    'Estado',
    'Nombre',
    'Ruta_Completa',
    'Formato',
    'Resolucion',
    'Bytes',
    'Decodifica',
    'Fin_Archivo_OK',
    'Banda_Gris_Pct',
    'Motivo_Principal',
    'Todos_Hallazgos',
    'SHA256',
    CSV_EMBEDDED_DATA_HEADER,
  ];

  const rows = photos.map((p) =>
    [
      formatHealthLabel(p.health),
      p.name,
      composeFullFilePath(rootPath, folderLabel ?? p.sourceLabel, p.relativePath),
      p.format,
      p.width > 0 ? `${p.width}x${p.height}` : '',
      p.size,
      p.decodesOk ? 'SI' : 'NO',
      p.eofMarkerOk === null ? '' : p.eofMarkerOk ? 'SI' : 'NO',
      p.bandAnalysis ? `${p.bandAnalysis.largestContiguousPercent}%` : '',
      primaryErrorReason(p.findings),
      p.findings.map((f) => f.label).join(' | '),
      p.sha256,
      encodePhotoRecordForCsv(p, rootPath, folderLabel),
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
}

export function buildReplacementsCsv(matches: ReplacementCandidate[]): string {
  const headers = [
    'Estado_Repuesto',
    'Metodo_Coincidencia',
    'Distancia_dHash',
    'Dispositivo_1_Ruta_Con_Error',
    'Dispositivo_1_Estado',
    'Dispositivo_1_Motivo',
    'Dispositivo_1_Resolucion',
    'Dispositivo_1_Bytes',
    'Dispositivo_2_Origen',
    'Dispositivo_2_Ruta_Sana',
    'Dispositivo_2_Resolucion',
    'Dispositivo_2_Bytes',
  ];

  const rows = matches.map((m) =>
    [
      formatReplacementStatus(m.status),
      formatMatchMethodLabel(m.matchMethod),
      m.hammingDistance ?? '',
      m.problemPhoto.relativePath,
      formatHealthLabel(m.problemPhoto.health),
      primaryErrorReason(m.problemPhoto.findings),
      m.problemPhoto.width > 0 ? `${m.problemPhoto.width}x${m.problemPhoto.height}` : '',
      m.problemPhoto.size,
      m.backupSourceLabel,
      m.replacementPhoto.relativePath,
      m.replacementPhoto.width > 0
        ? `${m.replacementPhoto.width}x${m.replacementPhoto.height}`
        : '',
      m.replacementPhoto.size,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
}

export function buildReplacementsListText(matches: ReplacementCandidate[]): string {
  return matches
    .map(
      (m) =>
        `${m.problemPhoto.relativePath}  <--  [${m.backupSourceLabel}] ${m.replacementPhoto.relativePath}`
    )
    .join('\n');
}

function shellSingleQuote(str: string): string {
  return `'${str.replace(/'/g, `'\\''`)}'`;
}

/**
 * Generates a safe, zero-delete macOS/Linux bash script that:
 * 1. Moves each damaged file from PRIMARY into PRIMARY/_cuarentena/
 * 2. Copies the healthy replacement file from BACKUP into PRIMARY
 */
export function buildSafeReplacementShellScript(
  matches: ReplacementCandidate[],
  primaryLabel: string,
  backupLabel: string
): string {
  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    '# Script generado por PhotoAudit (100 % local, sin borrados)',
    '# 1) Respalda cada foto dañada en <CARPETA_PRINCIPAL>/_cuarentena/',
    '# 2) Copia la foto sana desde <CARPETA_RESPALDO> en su lugar',
    '',
    `# Ajusta estas dos rutas absolutas antes de ejecutar (ej. /Volumes/Disco1/${primaryLabel}):`,
    `CARPETA_PRINCIPAL=${shellSingleQuote(
      primaryLabel.startsWith('/') ? primaryLabel.replace(/\/+$/, '') : `/RUTA/A/${primaryLabel}`
    )}`,
    `CARPETA_RESPALDO=${shellSingleQuote(
      backupLabel.startsWith('/') ? backupLabel.replace(/\/+$/, '') : `/RUTA/A/${backupLabel}`
    )}`,
    '',
    'if [ ! -d "$CARPETA_PRINCIPAL" ] || [ ! -d "$CARPETA_RESPALDO" ]; then',
    '  echo "Edita CARPETA_PRINCIPAL y CARPETA_RESPALDO con tus rutas reales antes de ejecutar."',
    '  exit 1',
    'fi',
    '',
  ];

  for (const m of matches) {
    const badRel = m.problemPhoto.relativePath;
    const goodRel = m.replacementPhoto.relativePath;
    lines.push(`# ${m.problemPhoto.name} (${primaryErrorReason(m.problemPhoto.findings)})`);
    lines.push(`mkdir -p "$CARPETA_PRINCIPAL/${QUARANTINE_DIR}/$(dirname ${shellSingleQuote(badRel)})"`);
    lines.push(
      `mv -n "$CARPETA_PRINCIPAL/"${shellSingleQuote(badRel)} "$CARPETA_PRINCIPAL/${QUARANTINE_DIR}/"${shellSingleQuote(badRel)}`
    );
    lines.push(
      `cp -p "$CARPETA_RESPALDO/"${shellSingleQuote(goodRel)} "$CARPETA_PRINCIPAL/"${shellSingleQuote(badRel)}`
    );
    lines.push('');
  }

  lines.push('echo "Proceso completado. Todos los originales dañados quedaron respaldados en _cuarentena/."');
  return lines.join('\n');
}

export function triggerTextDownload(
  content: string,
  filename: string,
  mimeType = 'text/plain;charset=utf-8;'
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
