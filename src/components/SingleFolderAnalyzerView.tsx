import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Columns2,
  Copy,
  Download,
  Eye,
  FileText,
  FileWarning,
  FlaskConical,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  AffinityCandidate,
  buildAffinityMatchesCsv,
  computeAffinityResults,
  formatAffinityBasis,
  SearchSourceRecord,
} from '../engine/affinitySearch';
import {
  buildSingleFolderCsv,
  triggerCsvDownload,
  triggerTextDownload,
} from '../engine/csvExport';
import {
  formatBytes,
  formatHealthLabel,
  formatResolution,
  formatResolutionCompact,
} from '../engine/format';
import { supportsDirectoryPicker } from '../engine/fsAdapter';
import { HealthStatus, PhotoFileRecord } from '../engine/types';

export interface SingleScanProgress {
  phase: 'idle' | 'listing' | 'analyzing' | 'done' | 'cancelled' | 'error';
  message: string;
  current: number;
  total: number;
  skippedQuarantine: number;
  errorMessage?: string;
}

export interface SearchFolderSummary {
  id: string;
  label: string;
  totalScanned: number;
  healthyCount: number;
  discardedUnhealthyCount: number;
}

type AnalyzerFilter = 'problems' | 'dañada' | 'sospechosa' | 'sana' | 'all';
type ListFormatMode = 'names' | 'paths' | 'detailed';
type ListScopeMode = 'all_problems' | 'damaged_only';

interface SingleFolderAnalyzerViewProps {
  records: PhotoFileRecord[];
  folderLabel: string | null;
  progress: SingleScanProgress;
  flatBandMinPercent: number;
  onChangeFlatBandMinPercent: (val: number) => void;
  onScanFromFileList: (files: FileList) => void;
  onScanFromNativePicker: () => void;
  onScanSimulation: () => void;
  onCancelScan: () => void;
  onClearResults: () => void;
  // External / internal healthy-copy search by image affinity
  searchPool: SearchSourceRecord[];
  searchFolders: SearchFolderSummary[];
  searchProgress: SingleScanProgress;
  onAddSearchFileList: (files: FileList) => void;
  onAddSearchNativePicker: () => void;
  onAddSearchSimulation: () => void;
  onCancelSearchScan: () => void;
  onClearSearchPool: () => void;
  onNotify: (text: string, tone?: 'ok' | 'error') => void;
}

function healthColor(health: HealthStatus): string {
  if (health === 'sana') return 'text-[#16A34A] dark:text-[#4ADE80]';
  if (health === 'sospechosa') return 'text-[#D97706] dark:text-[#FBBF24]';
  return 'text-[#DC2626] dark:text-[#F87171]';
}

function primaryIssueText(record: PhotoFileRecord): string {
  const errs = record.findings.filter((f) => f.severity === 'error');
  if (errs.length > 0) return errs.map((f) => f.label).join(' · ');
  const warns = record.findings.filter((f) => f.severity === 'warning');
  if (warns.length > 0) return warns.map((f) => f.label).join(' · ');
  return 'Sin errores detectados';
}

export function SingleFolderAnalyzerView({
  records,
  folderLabel,
  progress,
  flatBandMinPercent,
  onChangeFlatBandMinPercent,
  onScanFromFileList,
  onScanFromNativePicker,
  onScanSimulation,
  onCancelScan,
  onClearResults,
  searchPool,
  searchFolders,
  searchProgress,
  onAddSearchFileList,
  onAddSearchNativePicker,
  onAddSearchSimulation,
  onCancelSearchScan,
  onClearSearchPool,
  onNotify,
}: SingleFolderAnalyzerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [filter, setFilter] = useState<AnalyzerFilter>('problems');
  const [search, setSearch] = useState('');
  const [listScope, setListScope] = useState<ListScopeMode>('all_problems');
  const [listFormat, setListFormat] = useState<ListFormatMode>('names');
  const [copied, setCopied] = useState(false);
  const [copiedMatches, setCopiedMatches] = useState(false);
  const [minAffinity, setMinAffinity] = useState(78);
  const [onlyWithMatches, setOnlyWithMatches] = useState(false);

  const [inspected, setInspected] = useState<PhotoFileRecord | null>(null);
  const [comparedPair, setComparedPair] = useState<{
    problem: PhotoFileRecord;
    match: AffinityCandidate;
  } | null>(null);

  const nativeSupported = supportsDirectoryPicker();
  const isScanning = progress.phase === 'listing' || progress.phase === 'analyzing';
  const isSearchingHealthy =
    searchProgress.phase === 'listing' || searchProgress.phase === 'analyzing';

  // Attach webkitdirectory cleanly via DOM refs so strict TypeScript JSX stays clean
  useEffect(() => {
    for (const el of [fileInputRef.current, searchInputRef.current]) {
      if (!el) continue;
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  // Close modals on Escape
  useEffect(() => {
    if (!inspected && !comparedPair) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspected(null);
        setComparedPair(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspected, comparedPair]);

  const counts = useMemo(() => {
    let damaged = 0;
    let suspect = 0;
    let healthy = 0;
    for (const r of records) {
      if (r.health === 'dañada') damaged++;
      else if (r.health === 'sospechosa') suspect++;
      else healthy++;
    }
    return {
      all: records.length,
      problems: damaged + suspect,
      dañada: damaged,
      sospechosa: suspect,
      sana: healthy,
    };
  }, [records]);

  const problemRecordsAll = useMemo(
    () => records.filter((r) => r.health !== 'sana'),
    [records]
  );

  const problemListRecords = useMemo(() => {
    return records.filter((r) =>
      listScope === 'damaged_only' ? r.health === 'dañada' : r.health !== 'sana'
    );
  }, [records, listScope]);

  const problemListText = useMemo(() => {
    return problemListRecords
      .map((r) => {
        if (listFormat === 'names') return r.name;
        if (listFormat === 'paths') return r.relativePath;
        return `${r.relativePath} — [${formatHealthLabel(r.health)}] ${primaryIssueText(r)}`;
      })
      .join('\n');
  }, [problemListRecords, listFormat]);

  // Affinity matching against strictly healthy photos from added external/internal folders
  const affinityResults = useMemo(() => {
    if (problemRecordsAll.length === 0 || searchPool.length === 0) return [];
    return computeAffinityResults(problemRecordsAll, searchPool, minAffinity, 4);
  }, [problemRecordsAll, searchPool, minAffinity]);

  const matchedProblemCount = useMemo(
    () => affinityResults.filter((r) => r.matches.length > 0).length,
    [affinityResults]
  );

  const visibleAffinityResults = useMemo(() => {
    if (!onlyWithMatches) return affinityResults;
    return affinityResults.filter((r) => r.matches.length > 0);
  }, [affinityResults, onlyWithMatches]);

  const filteredRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      if (filter === 'problems' && r.health === 'sana') return false;
      if (filter === 'dañada' && r.health !== 'dañada') return false;
      if (filter === 'sospechosa' && r.health !== 'sospechosa') return false;
      if (filter === 'sana' && r.health !== 'sana') return false;

      if (q) {
        const hay = [
          r.name,
          r.relativePath,
          r.format,
          formatHealthLabel(r.health),
          ...r.findings.map((f) => `${f.label} ${f.detail}`),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, filter, search]);

  const copyTextSafe = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  };

  const handleCopyList = async () => {
    if (!problemListText) return;
    await copyTextSafe(problemListText);
    setCopied(true);
    onNotify(
      `Lista copiada (${problemListRecords.length} ${problemListRecords.length === 1 ? 'fichero' : 'ficheros'}).`
    );
    window.setTimeout(() => setCopied(false), 2200);
  };

  const handleDownloadTxt = () => {
    if (!problemListText) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const safeFolder = (folderLabel ?? 'carpeta').replace(/[^a-zA-Z0-9_-]+/g, '_');
    triggerTextDownload(problemListText + '\n', `errores_${safeFolder}_${stamp}.txt`);
    onNotify(`Archivo .txt descargado (${problemListRecords.length} ficheros).`);
  };

  const handleDownloadCsv = (subset: PhotoFileRecord[], suffix: string) => {
    if (subset.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const safeFolder = (folderLabel ?? 'carpeta').replace(/[^a-zA-Z0-9_-]+/g, '_');
    triggerCsvDownload(buildSingleFolderCsv(subset), `analisis_${safeFolder}_${suffix}_${stamp}.csv`);
    onNotify(`Informe CSV descargado (${subset.length} filas).`);
  };

  const affinitySummaryText = useMemo(() => {
    const lines: string[] = [];
    for (const item of affinityResults) {
      if (item.matches.length === 0) continue;
      const top = item.matches[0];
      lines.push(
        `${item.problem.relativePath}  =>  ${top.sourceFolderLabel}/${top.candidate.relativePath}  (${top.affinityPercent}% · ${formatAffinityBasis(top.matchBasis)})`
      );
    }
    return lines.join('\n');
  }, [affinityResults]);

  const handleCopyAffinityList = async () => {
    if (!affinitySummaryText) return;
    await copyTextSafe(affinitySummaryText);
    setCopiedMatches(true);
    onNotify(`Lista de copias sanas copiada (${matchedProblemCount} coincidencias).`);
    window.setTimeout(() => setCopiedMatches(false), 2200);
  };

  const handleDownloadAffinityTxt = () => {
    if (!affinitySummaryText) return;
    const stamp = new Date().toISOString().slice(0, 10);
    triggerTextDownload(affinitySummaryText + '\n', `copias_sanas_por_afinidad_${stamp}.txt`);
    onNotify('Archivo .txt de copias sanas descargado.');
  };

  const handleDownloadAffinityCsv = () => {
    if (affinityResults.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    triggerCsvDownload(
      buildAffinityMatchesCsv(affinityResults),
      `busqueda_afinidad_sanas_${stamp}.csv`
    );
    onNotify('Informe CSV de afinidad descargado.');
  };

  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;
  const searchProgressPct =
    searchProgress.total > 0
      ? Math.min(100, Math.round((searchProgress.current / searchProgress.total) * 100))
      : 0;

  const filterTabs: Array<{ key: AnalyzerFilter; label: string; count: number }> = [
    { key: 'problems', label: 'Con problemas', count: counts.problems },
    { key: 'dañada', label: 'Dañadas', count: counts.dañada },
    { key: 'sospechosa', label: 'Sospechosas', count: counts.sospechosa },
    { key: 'sana', label: 'Sanas', count: counts.sana },
    { key: 'all', label: 'Todas', count: counts.all },
  ];

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-7 sm:px-6">
      {/* Hidden universal folder inputs (Brave, Safari, Firefox, Chrome, Edge without flags) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            setFilter('problems');
            onScanFromFileList(files);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={searchInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            onAddSearchFileList(files);
          }
          e.target.value = '';
        }}
      />

      {/* Step 1: Folder Selection Header */}
      <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-6 dark:border-[#282B33] dark:bg-[#1A1C20]">
        <div className="flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
          <div className="max-w-2xl space-y-1.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
              Analizador de fotos y rescate por afinidad
            </h1>
            <p className="text-sm leading-relaxed text-[#5A6270] dark:text-[#9BA1AE]">
              Paso 1: analiza una carpeta para sacar la lista de ficheros con errores o franjas
              grises. Paso 2: añade carpetas de discos externos o internos para buscar
              automáticamente copias <strong className="text-[#14171F] dark:text-[#F1F3F5]">sanas</strong>{' '}
              de esos ficheros ordenadas por afinidad visual de imagen.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={isScanning}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              <FolderOpen className="h-4 w-4" />
              Elegir carpeta (Brave / Safari / Chrome)
            </button>

            <button
              type="button"
              disabled={isScanning || !nativeSupported}
              onClick={() => {
                setFilter('problems');
                onScanFromNativePicker();
              }}
              title={
                nativeSupported
                  ? 'Abrir con File System Access API (showDirectoryPicker)'
                  : 'showDirectoryPicker no está activo en este navegador; usa el botón principal compatible'
              }
              className="inline-flex items-center gap-2 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-3.5 py-2.5 text-xs font-medium text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:bg-[#ECEFF4] disabled:cursor-not-allowed disabled:opacity-45 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Picker nativo
            </button>

            <button
              type="button"
              disabled={isScanning}
              onClick={() => {
                setFilter('problems');
                onScanSimulation();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3.5 py-2.5 text-xs font-medium text-[#5A6270] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F6F7F9] hover:text-[#14171F] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:bg-[#23262D] dark:hover:text-[#F1F3F5]"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Probar simulación
            </button>
          </div>
        </div>

        {/* Settings & Current Folder Metadata */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-[#E2E5EC] pt-4 text-xs dark:border-[#282B33]">
          <div className="flex flex-wrap items-center gap-3 text-[#5A6270] dark:text-[#9BA1AE]">
            <span>
              Carpeta analizada:{' '}
              <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                {folderLabel ?? 'Ninguna'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>Solo lectura · No modifica ni borra archivos</span>
            {records.length > 0 && !isScanning && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onClearResults}
                  className="inline-flex items-center gap-1 text-[#5A6270] hover:text-[#DC2626] dark:text-[#9BA1AE] dark:hover:text-[#F87171]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Limpiar resultados
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-3">
            <label
              htmlFor="single-flat-band"
              className="font-medium text-[#14171F] dark:text-[#F1F3F5] whitespace-nowrap"
            >
              Umbral franja plana/gris
            </label>
            <input
              id="single-flat-band"
              type="range"
              min={6}
              max={40}
              step={2}
              value={flatBandMinPercent}
              onChange={(e) => onChangeFlatBandMinPercent(Number(e.target.value))}
              className="w-28 accent-[#2563EB]"
            />
            <span className="font-mono tabular-nums text-[#5A6270] dark:text-[#9BA1AE]">
              ≥ {flatBandMinPercent}%
            </span>
          </div>
        </div>
      </section>

      {/* Live Progress Strip (Step 1) */}
      {progress.phase !== 'idle' && (
        <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                {progress.message}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
                {progress.total > 0 && (
                  <span>
                    {progress.current} / {progress.total} ({progressPct}%)
                  </span>
                )}
                <span aria-hidden="true">·</span>
                <span className="text-[#DC2626] dark:text-[#F87171]">
                  Dañadas: <strong className="font-mono">{counts.dañada}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[#D97706] dark:text-[#FBBF24]">
                  Sospechosas: <strong className="font-mono">{counts.sospechosa}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[#16A34A] dark:text-[#4ADE80]">
                  Sanas: <strong className="font-mono">{counts.sana}</strong>
                </span>
                {progress.skippedQuarantine > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Omitidas cuarentena: {progress.skippedQuarantine}</span>
                  </>
                )}
              </div>
            </div>

            {isScanning && (
              <button
                type="button"
                onClick={onCancelScan}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
              >
                <X className="h-3.5 w-3.5" />
                Cancelar
              </button>
            )}
          </div>

          {isScanning && (
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E5EC] dark:bg-[#262930]">
              <div
                className="h-full bg-[#2563EB] transition-all duration-150 dark:bg-[#3B82F6]"
                style={{ width: `${Math.max(4, progressPct)}%` }}
              />
            </div>
          )}

          {progress.phase === 'error' && progress.errorMessage && (
            <p className="mt-2 text-xs text-[#DC2626] dark:text-[#FCA5A5]">
              {progress.errorMessage}
            </p>
          )}
        </section>
      )}

      {/* Problematic Filenames List Panel */}
      {records.length > 0 && (
        <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-5 dark:border-[#282B33] dark:bg-[#1A1C20]">
          {counts.problems === 0 ? (
            <div className="flex items-center gap-3 text-sm text-[#16A34A] dark:text-[#4ADE80]">
              <ShieldCheck className="h-5 w-5 shrink-0" />
              <p className="font-medium">
                Todas las fotografías analizadas ({counts.all}) pasaron la verificación binaria y
                visual sin errores ni franjas grises.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <h2 className="text-base font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                    Lista de ficheros con problemas ({problemListRecords.length})
                  </h2>
                  <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                    Copia los nombres directamente o descarga la lista en texto plano (.txt) o CSV.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={problemListRecords.length === 0}
                    onClick={() => void handleCopyList()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-45 whitespace-nowrap"
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? 'Lista copiada' : 'Copiar lista'}
                  </button>

                  <button
                    type="button"
                    disabled={problemListRecords.length === 0}
                    onClick={handleDownloadTxt}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-3.5 py-2 text-xs font-medium text-[#14171F] hover:bg-[#ECEFF4] disabled:opacity-45 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Descargar .txt
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDownloadCsv(problemListRecords, 'problemas')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3.5 py-2 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    CSV problemas
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] p-0.5 dark:border-[#282B33] dark:bg-[#121316]">
                  <button
                    type="button"
                    onClick={() => setListFormat('names')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                      listFormat === 'names'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                    }`}
                  >
                    Solo nombres
                  </button>
                  <button
                    type="button"
                    onClick={() => setListFormat('paths')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                      listFormat === 'paths'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                    }`}
                  >
                    Rutas relativas
                  </button>
                  <button
                    type="button"
                    onClick={() => setListFormat('detailed')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                      listFormat === 'detailed'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                    }`}
                  >
                    Ruta + motivo
                  </button>
                </div>

                <div className="inline-flex rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] p-0.5 dark:border-[#282B33] dark:bg-[#121316]">
                  <button
                    type="button"
                    onClick={() => setListScope('all_problems')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap tabular-nums ${
                      listScope === 'all_problems'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                    }`}
                  >
                    Dañadas + Sospechosas ({counts.problems})
                  </button>
                  <button
                    type="button"
                    onClick={() => setListScope('damaged_only')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap tabular-nums ${
                      listScope === 'damaged_only'
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                    }`}
                  >
                    Solo Dañadas ({counts.dañada})
                  </button>
                </div>
              </div>

              <textarea
                readOnly
                aria-label="Lista de nombres de ficheros con problemas"
                value={
                  problemListText ||
                  'No hay archivos en esta selección (prueba cambiar a Dañadas + Sospechosas).'
                }
                rows={Math.min(8, Math.max(4, problemListRecords.length))}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] p-3 font-mono text-xs leading-relaxed text-[#14171F] focus:border-[#2563EB] focus:outline-none dark:border-[#282B33] dark:bg-[#121316] dark:text-[#E2E6EE]"
              />
            </div>
          )}
        </section>
      )}

      {/* Step 2: Search Healthy Replacements in External/Internal Folders by Image Affinity */}
      {counts.problems > 0 && (
        <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-5 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div className="max-w-2xl space-y-1">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                <h2 className="text-base font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Buscar copias sanas en otros discos o carpetas (por afinidad de imagen)
                </h2>
              </div>
              <p className="text-xs leading-relaxed text-[#5A6270] dark:text-[#9BA1AE]">
                Añade una o varias carpetas de un disco externo o interno. El motor analizará las
                fotos, descartará automáticamente cualquier archivo con errores y emparejará tus{' '}
                <strong className="text-[#14171F] dark:text-[#F1F3F5]">
                  {counts.problems} fotos erróneas
                </strong>{' '}
                con las copias sanas más afines visualmente.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isSearchingHealthy || isScanning}
                onClick={() => searchInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8] disabled:opacity-50"
              >
                <FolderPlus className="h-4 w-4" />
                Añadir carpeta de búsqueda (disco ext. / int.)
              </button>

              {nativeSupported && (
                <button
                  type="button"
                  disabled={isSearchingHealthy || isScanning}
                  onClick={onAddSearchNativePicker}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-3 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap hover:bg-[#ECEFF4] disabled:opacity-50 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                >
                  Picker nativo
                </button>
              )}

              <button
                type="button"
                disabled={isSearchingHealthy || isScanning}
                onClick={onAddSearchSimulation}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-2 text-xs font-medium text-[#5A6270] whitespace-nowrap hover:bg-[#F6F7F9] hover:text-[#14171F] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:bg-[#23262D]"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                Simular disco respaldo
              </button>
            </div>
          </div>

          {/* Search scan progress */}
          {searchProgress.phase !== 'idle' && (
            <div className="mt-4 border-t border-[#E2E5EC] pt-4 dark:border-[#282B33]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#14171F] dark:text-[#F1F3F5]">
                  {searchProgress.message}
                  {searchProgress.total > 0 && (
                    <span className="ml-2 font-mono tabular-nums text-[#5A6270] dark:text-[#9BA1AE]">
                      ({searchProgress.current} / {searchProgress.total} · {searchProgressPct}%)
                    </span>
                  )}
                </span>
                {isSearchingHealthy && (
                  <button
                    type="button"
                    onClick={onCancelSearchScan}
                    className="inline-flex items-center gap-1 rounded-md border border-[#E2E5EC] px-2.5 py-1 text-xs font-medium text-[#14171F] dark:border-[#323640] dark:text-[#F1F3F5]"
                  >
                    <X className="h-3 w-3" />
                    Cancelar búsqueda
                  </button>
                )}
              </div>
              {isSearchingHealthy && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E5EC] dark:bg-[#262930]">
                  <div
                    className="h-full bg-[#2563EB] transition-all duration-150 dark:bg-[#3B82F6]"
                    style={{ width: `${Math.max(4, searchProgressPct)}%` }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Added search folders summary + Affinity controls */}
          {searchFolders.length > 0 && (
            <div className="mt-4 space-y-4 border-t border-[#E2E5EC] pt-4 dark:border-[#282B33]">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
                  <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                    Carpetas añadidas:
                  </span>
                  {searchFolders.map((sf, idx) => (
                    <span key={sf.id} className="inline-flex items-center gap-1.5">
                      {idx > 0 && <span aria-hidden="true">·</span>}
                      <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                        {sf.label}
                      </span>
                      <span>
                        ({sf.healthyCount} sanas
                        {sf.discardedUnhealthyCount > 0
                          ? `, ${sf.discardedUnhealthyCount} descartadas por error`
                          : ''}
                        )
                      </span>
                    </span>
                  ))}
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    disabled={isSearchingHealthy}
                    onClick={onClearSearchPool}
                    className="inline-flex items-center gap-1 text-[#5A6270] hover:text-[#DC2626] dark:text-[#9BA1AE] dark:hover:text-[#F87171]"
                  >
                    <Trash2 className="h-3 w-3" />
                    Vaciar búsqueda
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                    <input
                      type="checkbox"
                      checked={onlyWithMatches}
                      onChange={(e) => setOnlyWithMatches(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    Solo con copia sana ({matchedProblemCount}/{affinityResults.length})
                  </label>

                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="min-affinity-range"
                      className="font-medium text-[#14171F] dark:text-[#F1F3F5] whitespace-nowrap"
                    >
                      Afinidad mínima
                    </label>
                    <input
                      id="min-affinity-range"
                      type="range"
                      min={65}
                      max={98}
                      step={1}
                      value={minAffinity}
                      onChange={(e) => setMinAffinity(Number(e.target.value))}
                      className="w-24 accent-[#2563EB]"
                    />
                    <span className="font-mono tabular-nums text-[#14171F] dark:text-[#F1F3F5]">
                      {minAffinity}%
                    </span>
                  </div>
                </div>
              </div>

              {/* Export buttons for affinity rescue matches */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
                  Encontradas copias sanas para{' '}
                  <strong className="font-mono text-[#16A34A] dark:text-[#4ADE80]">
                    {matchedProblemCount}
                  </strong>{' '}
                  de{' '}
                  <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                    {affinityResults.length}
                  </strong>{' '}
                  ficheros con problemas.
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={matchedProblemCount === 0}
                    onClick={() => void handleCopyAffinityList()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#ECEFF4] disabled:opacity-45 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                  >
                    {copiedMatches ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedMatches ? 'Copiado' : 'Copiar coincidencias'}
                  </button>
                  <button
                    type="button"
                    disabled={matchedProblemCount === 0}
                    onClick={handleDownloadAffinityTxt}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] disabled:opacity-45 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Descargar .txt
                  </button>
                  <button
                    type="button"
                    disabled={affinityResults.length === 0}
                    onClick={handleDownloadAffinityCsv}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] disabled:opacity-45 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    CSV afinidad
                  </button>
                </div>
              </div>

              {/* Affinity Matches Table */}
              <div className="overflow-x-auto rounded-lg border border-[#E2E5EC] dark:border-[#282B33]">
                <table className="w-full min-w-[920px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E2E5EC] bg-[#F6F7F9] text-[11px] font-semibold text-[#5A6270] dark:border-[#282B33] dark:bg-[#16181C] dark:text-[#9BA1AE]">
                      <th className="px-3 py-2.5">Fichero erróneo</th>
                      <th className="px-3 py-2.5">Copia sana encontrada (ordenada por afinidad)</th>
                      <th className="px-3 py-2.5 text-right">Afinidad</th>
                      <th className="px-3 py-2.5 text-right">Resolución / Peso sano</th>
                      <th className="px-3 py-2.5 text-right">Comparar</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E5EC] dark:divide-[#262930]">
                    {visibleAffinityResults.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="px-5 py-8 text-center text-xs text-[#5A6270] dark:text-[#9BA1AE]"
                        >
                          Ningún fichero erróneo alcanzó el {minAffinity}% de afinidad en las
                          carpetas añadidas. Prueba bajar el umbral de afinidad o añadir otra
                          carpeta/disco.
                        </td>
                      </tr>
                    ) : (
                      visibleAffinityResults.map((item) => {
                        if (item.matches.length === 0) {
                          return (
                            <tr key={item.problem.id}>
                              <td className="px-3 py-2.5">
                                <div className="flex items-center gap-3">
                                  <div className="h-9 w-12 shrink-0 overflow-hidden rounded border border-[#E2E5EC] bg-[#181A1F] dark:border-[#2E323C]">
                                    {item.problem.thumbnailUrl ? (
                                      <img
                                        src={item.problem.thumbnailUrl}
                                        alt={item.problem.name}
                                        referrerPolicy="no-referrer"
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <span className="flex h-full w-full items-center justify-center font-mono text-[9px] text-[#9BA1AE]">
                                        ERR
                                      </span>
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                                      {item.problem.relativePath}
                                    </p>
                                    <p className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                                      <span className={`font-semibold ${healthColor(item.problem.health)}`}>
                                        {formatHealthLabel(item.problem.health)}
                                      </span>
                                      {' · '}
                                      {primaryIssueText(item.problem)}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td
                                colSpan={4}
                                className="px-3 py-2.5 text-[#8A92A0] dark:text-[#6B7280]"
                              >
                                Sin copia sana equivalente encontrada (≥ {minAffinity}% afinidad)
                              </td>
                            </tr>
                          );
                        }

                        return item.matches.map((m, idx) => (
                          <tr
                            key={`${item.problem.id}-${m.sourceFolderLabel}-${m.candidate.id}`}
                            className="transition-colors hover:bg-[#F6F7F9] dark:hover:bg-[#20232A]"
                          >
                            <td className="max-w-[270px] px-3 py-2.5">
                              {idx === 0 ? (
                                <div className="flex items-center gap-3">
                                  <div className="h-10 w-14 shrink-0 overflow-hidden rounded border border-[#E2E5EC] bg-[#181A1F] dark:border-[#2E323C]">
                                    {item.problem.thumbnailUrl ? (
                                      <img
                                        src={item.problem.thumbnailUrl}
                                        alt={item.problem.name}
                                        referrerPolicy="no-referrer"
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <span className="flex h-full w-full items-center justify-center font-mono text-[9px] text-[#9BA1AE]">
                                        ERR
                                      </span>
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <p
                                      className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]"
                                      title={item.problem.relativePath}
                                    >
                                      {item.problem.relativePath}
                                    </p>
                                    <p className="truncate text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                                      <span className={`font-semibold ${healthColor(item.problem.health)}`}>
                                        {formatHealthLabel(item.problem.health)}
                                      </span>
                                      {' · '}
                                      {formatResolutionCompact(item.problem.width, item.problem.height)}
                                      {' · '}
                                      {formatBytes(item.problem.size)}
                                    </p>
                                  </div>
                                </div>
                              ) : (
                                <span className="pl-16 text-[11px] text-[#8A92A0] dark:text-[#6B7280]">
                                  ↳ Candidata alternativa #{idx + 1}
                                </span>
                              )}
                            </td>

                            <td className="max-w-[300px] px-3 py-2.5">
                              <div className="flex items-center gap-3">
                                <div className="h-10 w-14 shrink-0 overflow-hidden rounded border border-[#E2E5EC] bg-[#181A1F] dark:border-[#2E323C]">
                                  {m.candidate.thumbnailUrl ? (
                                    <img
                                      src={m.candidate.thumbnailUrl}
                                      alt={m.candidate.name}
                                      referrerPolicy="no-referrer"
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <span className="flex h-full w-full items-center justify-center font-mono text-[9px] text-[#9BA1AE]">
                                      OK
                                    </span>
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p
                                    className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]"
                                    title={`${m.sourceFolderLabel}/${m.candidate.relativePath}`}
                                  >
                                    {m.sourceFolderLabel}/{m.candidate.relativePath}
                                  </p>
                                  <p className="truncate text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                                    <span className="font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                                      Sana
                                    </span>
                                    {' · '}
                                    {formatAffinityBasis(m.matchBasis)}
                                  </p>
                                </div>
                              </div>
                            </td>

                            <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              <span
                                className={`font-semibold ${
                                  m.affinityPercent >= 90
                                    ? 'text-[#16A34A] dark:text-[#4ADE80]'
                                    : m.affinityPercent >= 82
                                      ? 'text-[#2563EB] dark:text-[#60A5FA]'
                                      : 'text-[#D97706] dark:text-[#FBBF24]'
                                }`}
                              >
                                {m.affinityPercent}%
                              </span>
                              {m.hammingDistance !== null && (
                                <div className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                                  Δ {m.hammingDistance} bits
                                </div>
                              )}
                            </td>

                            <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#14171F] dark:text-[#E2E6EE]">
                              <div>
                                {formatResolutionCompact(m.candidate.width, m.candidate.height)}
                              </div>
                              <div className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                                {formatBytes(m.candidate.size)} · {m.candidate.format}
                              </div>
                            </td>

                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setComparedPair({ problem: item.problem, match: m })}
                                className="inline-flex items-center gap-1 rounded-md border border-[#E2E5EC] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#ECEFF4] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#2A2E38]"
                              >
                                <Columns2 className="h-3 w-3" />
                                Comparar
                              </button>
                            </td>
                          </tr>
                        ));
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Results Table (Defaults to "Con problemas") */}
      {records.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Filtrar resultados del analizador"
              className="flex flex-wrap items-center gap-1 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] p-1 dark:border-[#282B33] dark:bg-[#121316]"
            >
              {filterTabs.map((t) => {
                const active = filter === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(t.key)}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 tabular-nums transition-colors ${
                      active
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                    }`}
                  >
                    {t.label} ({t.count})
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5A6270] dark:text-[#9BA1AE]" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar fichero o motivo…"
                  className="w-full rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] py-1.5 pl-9 pr-3 text-xs text-[#14171F] placeholder:text-[#8A92A0] focus:border-[#2563EB] focus:outline-none dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5]"
                />
              </div>
              <button
                type="button"
                onClick={() => handleDownloadCsv(records, 'completo')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                CSV todas ({records.length})
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]">
            <table className="w-full min-w-[880px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E5EC] bg-[#F6F7F9] text-[11px] font-semibold text-[#5A6270] dark:border-[#282B33] dark:bg-[#16181C] dark:text-[#9BA1AE]">
                  <th className="px-4 py-3">Vista</th>
                  <th className="px-3 py-3">Fichero</th>
                  <th className="px-3 py-3">Estado</th>
                  <th className="px-3 py-3">Formato</th>
                  <th className="px-3 py-3 text-right">Resolución</th>
                  <th className="px-3 py-3 text-right">Peso</th>
                  <th className="px-3 py-3">Problema / Diagnóstico</th>
                  <th className="px-4 py-3 text-right">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E5EC] dark:divide-[#262930]">
                {filteredRecords.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-6 py-10 text-center text-sm text-[#5A6270] dark:text-[#9BA1AE]"
                    >
                      {filter === 'problems' && counts.problems === 0
                        ? 'No se detectaron fotos dañadas ni sospechosas. Pulsa "Todas" para ver las fotos sanas.'
                        : 'Ningún fichero coincide con el filtro actual.'}
                    </td>
                  </tr>
                ) : (
                  filteredRecords.map((r) => (
                    <tr
                      key={r.id}
                      className="transition-colors hover:bg-[#F6F7F9] dark:hover:bg-[#20232A]"
                    >
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => setInspected(r)}
                          className="block h-10 w-14 overflow-hidden rounded border border-[#E2E5EC] bg-[#181A1F] dark:border-[#2E323C]"
                          title="Inspeccionar foto y hallazgos"
                        >
                          {r.thumbnailUrl ? (
                            <img
                              src={r.thumbnailUrl}
                              alt={r.name}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="flex h-full w-full items-center justify-center font-mono text-[10px] text-[#9BA1AE]">
                              ERR
                            </span>
                          )}
                        </button>
                      </td>

                      <td className="max-w-[260px] px-3 py-2.5">
                        <p
                          className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]"
                          title={r.relativePath}
                        >
                          {r.name}
                        </p>
                        {r.relativePath !== r.name && (
                          <p
                            className="truncate font-mono text-[11px] text-[#5A6270] dark:text-[#9BA1AE]"
                            title={r.relativePath}
                          >
                            {r.relativePath}
                          </p>
                        )}
                      </td>

                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <span className={`font-semibold ${healthColor(r.health)}`}>
                          {formatHealthLabel(r.health)}
                        </span>
                      </td>

                      <td className="px-3 py-2.5 font-mono whitespace-nowrap text-[#5A6270] dark:text-[#C5CAD6]">
                        {r.format}
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#14171F] dark:text-[#E2E6EE]">
                        {formatResolutionCompact(r.width, r.height)}
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#14171F] dark:text-[#E2E6EE]">
                        {formatBytes(r.size)}
                      </td>

                      <td className="max-w-[320px] px-3 py-2.5 text-[#5A6270] dark:text-[#C5CAD6]">
                        <p className="truncate" title={primaryIssueText(r)}>
                          {primaryIssueText(r)}
                        </p>
                      </td>

                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setInspected(r)}
                          className="inline-flex items-center gap-1 rounded-md border border-[#E2E5EC] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#ECEFF4] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#2A2E38]"
                        >
                          <Eye className="h-3 w-3" />
                          Ver
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Side-by-Side Affinity Comparison Modal */}
      {comparedPair && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Comparación de fichero erróneo frente a copia sana encontrada"
          onClick={() => setComparedPair(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]"
          >
            <div className="flex items-center justify-between gap-4 border-b border-[#E2E5EC] px-5 py-3.5 dark:border-[#282B33]">
              <div>
                <h3 className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Coincidencia por afinidad · {comparedPair.match.affinityPercent}%
                </h3>
                <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                  {formatAffinityBasis(comparedPair.match.matchBasis)}
                  {comparedPair.match.hammingDistance !== null &&
                    ` · Distancia dHash ${comparedPair.match.hammingDistance} bits`}
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar comparación"
                onClick={() => setComparedPair(null)}
                className="rounded-lg border border-[#E2E5EC] p-1.5 text-[#5A6270] hover:text-[#14171F] dark:border-[#282B33] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-5 p-5 md:grid-cols-2">
              {/* Left: Erroneous file */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                    Archivo con problema
                  </span>
                  <span className={`font-semibold ${healthColor(comparedPair.problem.health)}`}>
                    {formatHealthLabel(comparedPair.problem.health)}
                  </span>
                </div>
                <p className="truncate font-mono text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                  {folderLabel}/{comparedPair.problem.relativePath}
                </p>
                <div className="photo-canvas-bg flex h-[280px] items-center justify-center rounded-lg border border-[#282B33]">
                  {comparedPair.problem.thumbnailUrl ? (
                    <img
                      src={comparedPair.problem.thumbnailUrl}
                      alt={comparedPair.problem.relativePath}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 text-xs text-[#9BA1AE]">
                      <FileWarning className="h-7 w-7 text-[#DC2626]" />
                      <span>Sin decodificación visual</span>
                    </div>
                  )}
                </div>
                <p className="font-mono text-[11px] text-[#5A6270] dark:text-[#C5CAD6] tabular-nums">
                  {formatResolution(comparedPair.problem.width, comparedPair.problem.height)} ·{' '}
                  {formatBytes(comparedPair.problem.size)} · {comparedPair.problem.format}
                </p>
                <p className="text-[11px] text-[#DC2626] dark:text-[#FCA5A5]">
                  {primaryIssueText(comparedPair.problem)}
                </p>
              </div>

              {/* Right: Healthy candidate found */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                    Copia sana encontrada
                  </span>
                  <span className="font-semibold text-[#16A34A] dark:text-[#4ADE80]">Sana</span>
                </div>
                <p className="truncate font-mono text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                  {comparedPair.match.sourceFolderLabel}/{comparedPair.match.candidate.relativePath}
                </p>
                <div className="photo-canvas-bg flex h-[280px] items-center justify-center rounded-lg border border-[#282B33]">
                  {comparedPair.match.candidate.thumbnailUrl ? (
                    <img
                      src={comparedPair.match.candidate.thumbnailUrl}
                      alt={comparedPair.match.candidate.relativePath}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <span className="text-xs text-[#9BA1AE]">Sin vista previa</span>
                  )}
                </div>
                <p className="font-mono text-[11px] text-[#5A6270] dark:text-[#C5CAD6] tabular-nums">
                  {formatResolution(
                    comparedPair.match.candidate.width,
                    comparedPair.match.candidate.height
                  )}{' '}
                  · {formatBytes(comparedPair.match.candidate.size)} ·{' '}
                  {comparedPair.match.candidate.format}
                </p>
                <p className="text-[11px] text-[#16A34A] dark:text-[#4ADE80]">
                  Verificada sin errores binarios ni franjas grises.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick Forensic Inspector Modal */}
      {inspected && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Inspección de ${inspected.name}`}
          onClick={() => setInspected(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]"
          >
            <div className="flex items-center justify-between gap-4 border-b border-[#E2E5EC] px-5 py-3.5 dark:border-[#282B33]">
              <div className="min-w-0">
                <p className="truncate font-mono text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  {inspected.relativePath}
                </p>
                <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                  <span className={`font-semibold ${healthColor(inspected.health)}`}>
                    {formatHealthLabel(inspected.health)}
                  </span>
                  {' · '}
                  {inspected.format}
                  {' · '}
                  {formatResolution(inspected.width, inspected.height)}
                  {' · '}
                  {formatBytes(inspected.size)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar inspección"
                onClick={() => setInspected(null)}
                className="rounded-lg border border-[#E2E5EC] p-1.5 text-[#5A6270] hover:text-[#14171F] dark:border-[#282B33] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="photo-canvas-bg flex h-[300px] w-full items-center justify-center border-b border-[#E2E5EC] dark:border-[#282B33]">
              {inspected.thumbnailUrl ? (
                <img
                  src={inspected.thumbnailUrl}
                  alt={inspected.relativePath}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 px-6 text-center text-xs text-[#9BA1AE]">
                  <FileWarning className="h-8 w-8 text-[#DC2626]" />
                  <p className="font-medium text-[#F1F3F5]">No se pudo decodificar la vista previa</p>
                </div>
              )}
            </div>

            <div className="space-y-4 p-5 text-xs">
              <div className="space-y-1.5">
                <h3 className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Hallazgos forenses
                </h3>
                {inspected.findings.map((f, idx) => (
                  <div key={`${f.code}-${idx}`} className="flex items-start gap-2">
                    {f.severity === 'error' ? (
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#DC2626] dark:text-[#F87171]" />
                    ) : f.severity === 'warning' ? (
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D97706] dark:text-[#FBBF24]" />
                    ) : (
                      <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#16A34A] dark:text-[#4ADE80]" />
                    )}
                    <div>
                      <span className="font-medium text-[#14171F] dark:text-[#F1F3F5]">
                        {f.label}
                      </span>
                      <span className="text-[#5A6270] dark:text-[#9BA1AE]"> — {f.detail}</span>
                    </div>
                  </div>
                ))}
              </div>

              {inspected.bandAnalysis && inspected.bandAnalysis.profile.length > 0 && (
                <div className="space-y-2 border-t border-[#E2E5EC] pt-3 dark:border-[#282B33]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                      Perfil horizontal (0 % arriba → 100 % abajo)
                    </span>
                    <span className="font-mono text-[11px] text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
                      Mayor banda plana: {inspected.bandAnalysis.largestContiguousPercent}%
                    </span>
                  </div>
                  <div className="rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] p-2.5 dark:border-[#282B33] dark:bg-[#121316]">
                    <svg viewBox="0 0 360 88" className="h-20 w-full">
                      {inspected.bandAnalysis.profile.map((pt, idx) => {
                        if (!pt.isFlatBand) return null;
                        const binW = 360 / inspected.bandAnalysis!.profile.length;
                        return (
                          <rect
                            key={idx}
                            x={idx * binW}
                            y={0}
                            width={binW + 0.8}
                            height={88}
                            fill="rgba(220, 38, 38, 0.2)"
                          />
                        );
                      })}
                      <path
                        d={inspected.bandAnalysis.profile
                          .map((pt, idx) => {
                            const x =
                              (idx / Math.max(1, inspected.bandAnalysis!.profile.length - 1)) * 360;
                            const y = 82 - (Math.min(75, pt.stdDev) / 75) * 74;
                            return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                          })
                          .join(' ')}
                        fill="none"
                        stroke="#F59E0B"
                        strokeWidth={1.8}
                      />
                    </svg>
                  </div>
                </div>
              )}

              <div className="border-t border-[#E2E5EC] pt-3 font-mono text-[11px] text-[#5A6270] dark:border-[#282B33] dark:text-[#9BA1AE]">
                SHA-256: {inspected.sha256}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
