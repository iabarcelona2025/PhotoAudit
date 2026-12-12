import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  Download,
  Eye,
  FileWarning,
  FlaskConical,
  FolderOpen,
  HardDrive,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  buildPhotosCsv,
  buildProblemListText,
  ProblemListFormat,
  triggerTextDownload,
} from '../engine/csvExport';
import {
  formatBytes,
  formatHealthLabel,
  formatResolution,
  formatResolutionCompact,
  primaryErrorReason,
} from '../engine/format';
import { supportsDirectoryPicker } from '../engine/fsAdapter';
import {
  HealthStatus,
  PhotoFileRecord,
  ScanConfig,
  ScanProgress,
} from '../engine/types';
import { RowProfileChart } from './RowProfileChart';

type AnalyzerFilter = 'problems' | 'damaged' | 'suspect' | 'healthy' | 'all';

interface Step1AnalyzerViewProps {
  sourceLabel: string | null;
  photos: PhotoFileRecord[];
  config: ScanConfig;
  progress: ScanProgress;
  errorBanner: string | null;
  onUpdateConfig: (patch: Partial<ScanConfig>) => void;
  onSelectUniversalFiles: (files: FileList) => void;
  onSelectNativeFolder: () => void;
  onLoadSimulation: () => void;
  onCancelScan: () => void;
  onGoToStep2: () => void;
  onToast: (msg: string) => void;
}

function healthColor(health: HealthStatus): string {
  if (health === 'sana') return 'text-[#16A34A] dark:text-[#4ADE80]';
  if (health === 'sospechosa') return 'text-[#D97706] dark:text-[#FBBF24]';
  return 'text-[#DC2626] dark:text-[#F87171]';
}

export function Step1AnalyzerView({
  sourceLabel,
  photos,
  config,
  progress,
  errorBanner,
  onUpdateConfig,
  onSelectUniversalFiles,
  onSelectNativeFolder,
  onLoadSimulation,
  onCancelScan,
  onGoToStep2,
  onToast,
}: Step1AnalyzerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [filter, setFilter] = useState<AnalyzerFilter>('problems');
  const [search, setSearch] = useState('');
  const [listFormat, setListFormat] = useState<ProblemListFormat>('names');
  const [onlyDamagedInList, setOnlyDamagedInList] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inspectedPhoto, setInspectedPhoto] = useState<PhotoFileRecord | null>(null);

  const isScanning = progress.phase === 'listing' || progress.phase === 'analyzing';
  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  const counts = useMemo(() => {
    let damaged = 0;
    let suspect = 0;
    let healthy = 0;
    for (const p of photos) {
      if (p.health === 'dañada') damaged++;
      else if (p.health === 'sospechosa') suspect++;
      else healthy++;
    }
    return {
      all: photos.length,
      problems: damaged + suspect,
      damaged,
      suspect,
      healthy,
    };
  }, [photos]);

  const problemPhotosForList = useMemo(() => {
    return photos.filter((p) =>
      onlyDamagedInList ? p.health === 'dañada' : p.health === 'dañada' || p.health === 'sospechosa'
    );
  }, [photos, onlyDamagedInList]);

  const problemListText = useMemo(
    () => buildProblemListText(problemPhotosForList, listFormat),
    [problemPhotosForList, listFormat]
  );

  const filteredPhotos = useMemo(() => {
    const q = search.trim().toLowerCase();
    return photos.filter((p) => {
      if (filter === 'problems' && p.health === 'sana') return false;
      if (filter === 'damaged' && p.health !== 'dañada') return false;
      if (filter === 'suspect' && p.health !== 'sospechosa') return false;
      if (filter === 'healthy' && p.health !== 'sana') return false;

      if (q) {
        const hay = [
          p.name,
          p.relativePath,
          p.format,
          formatHealthLabel(p.health),
          ...p.findings.map((f) => `${f.label} ${f.detail}`),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [photos, filter, search]);

  const handleCopyList = async () => {
    if (!problemListText) return;
    try {
      await navigator.clipboard.writeText(problemListText);
      setCopied(true);
      onToast(`Lista copiada (${problemPhotosForList.length} ficheros).`);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      onToast('No se pudo acceder al portapapeles; puedes seleccionar el texto y copiarlo.');
    }
  };

  const handleDownloadTxt = () => {
    if (!problemListText) return;
    const stamp = new Date().toISOString().slice(0, 10);
    triggerTextDownload(problemListText + '\n', `ficheros_con_errores_${stamp}.txt`);
    onToast(`Lista descargada (${problemPhotosForList.length} ficheros).`);
  };

  const handleDownloadCsv = (subset: PhotoFileRecord[], suffix: string) => {
    if (subset.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    triggerTextDownload(
      buildPhotosCsv(subset),
      `auditoria_fotos_${suffix}_${stamp}.csv`,
      'text/csv;charset=utf-8;'
    );
    onToast(`Informe CSV exportado (${subset.length} filas).`);
  };

  const nativeSupported = supportsDirectoryPicker();

  return (
    <div className="mx-auto max-w-[1320px] space-y-6 px-4 py-7 sm:px-6">
      {/* Hidden universal folder picker (works in Brave, Safari, Firefox, Chrome, Edge) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            onSelectUniversalFiles(files);
          }
          e.target.value = '';
        }}
      />

      {/* Step 1 Hero / Folder Selection Card */}
      <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-6 dark:border-[#282B33] dark:bg-[#1A1C20]">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA]">
              Paso 1 · Dispositivo principal
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[#14171F] sm:text-3xl dark:text-[#F1F3F5]">
              Analizador de fotos con errores
            </h1>
            <p className="text-sm leading-relaxed text-[#5A6270] dark:text-[#9BA1AE]">
              Elige una carpeta de tu ordenador o disco externo para comprobar cada foto (JPG, PNG,
              WebP y RAW como CR2, CR3, NEF, ARW o DNG): verifica decodificación, fin de archivo (
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">FF D9</span> /{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">IEND</span>),
              estructura RAW con vista previa embebida y franjas horizontales grises.
            </p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap lg:flex-col lg:items-stretch shrink-0">
            <button
              type="button"
              disabled={isScanning}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-5 py-2.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              <FolderOpen className="h-4 w-4" />
              {sourceLabel ? 'Analizar otra carpeta' : 'Elegir carpeta del dispositivo'}
            </button>

            <div className="flex items-center gap-2">
              {nativeSupported && (
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={onSelectNativeFolder}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-3.5 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap transition-colors hover:bg-[#ECEFF4] disabled:opacity-50 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                  title="Permite sustituir archivos con cuarentena directa en Chrome/Edge o Brave con flag activada"
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  Picker nativo
                </button>
              )}

              <button
                type="button"
                disabled={isScanning}
                onClick={onLoadSimulation}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3.5 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap transition-colors hover:bg-[#F6F7F9] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#D5D9E2] dark:hover:bg-[#23262D]"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                Probar simulación
              </button>
            </div>
          </div>
        </div>

        {/* Sensitivity bar */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-[#E2E5EC] pt-4 text-xs dark:border-[#282B33]">
          <div className="flex flex-wrap items-center gap-3 text-[#5A6270] dark:text-[#9BA1AE]">
            <label htmlFor="step1-band-slider" className="font-medium text-[#14171F] dark:text-[#F1F3F5]">
              Sensibilidad franja gris/plana:
            </label>
            <input
              id="step1-band-slider"
              type="range"
              min={6}
              max={40}
              step={2}
              value={config.flatBandMinPercent}
              onChange={(e) => onUpdateConfig({ flatBandMinPercent: Number(e.target.value) })}
              className="w-32 accent-[#2563EB]"
            />
            <span className="font-mono tabular-nums text-[#14171F] dark:text-[#F1F3F5]">
              ≥ {config.flatBandMinPercent}% de altura
            </span>
          </div>

          <span className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
            Modo solo lectura · Ningún archivo se modifica ni se sube a internet
          </span>
        </div>
      </section>

      {errorBanner && (
        <div className="flex items-start gap-3 rounded-xl border border-[#DC2626]/40 bg-[#DC2626]/5 px-4 py-3 text-xs text-[#DC2626] dark:border-[#DC2626]/50 dark:bg-[#DC2626]/10 dark:text-[#FCA5A5]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{errorBanner}</p>
        </div>
      )}

      {/* Live Scan Progress */}
      {isScanning && (
        <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-5 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                {progress.message}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
                <span>
                  {progress.current} / {progress.total} ({progressPct}%)
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[#DC2626] dark:text-[#F87171]">
                  {progress.damagedCount} dañadas
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[#D97706] dark:text-[#FBBF24]">
                  {progress.suspectCount} sospechosas
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[#16A34A] dark:text-[#4ADE80]">
                  {progress.healthyCount} sanas
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onCancelScan}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <X className="h-3.5 w-3.5" />
              Cancelar
            </button>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#E2E5EC] dark:bg-[#262930]">
            <div
              className="h-full bg-[#2563EB] transition-all duration-150 dark:bg-[#3B82F6]"
              style={{ width: `${Math.max(4, progressPct)}%` }}
            />
          </div>
        </section>
      )}

      {/* Results Area */}
      {photos.length > 0 && (
        <>
          {/* Next Step Banner + Problem Filename List */}
          {counts.problems > 0 ? (
            <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left: Copyable / Downloadable List of Problematic Filenames */}
              <div className="space-y-3 rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-5 dark:border-[#282B33] dark:bg-[#1A1C20] lg:col-span-8">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                      Lista de ficheros con problemas ({problemPhotosForList.length})
                    </h2>
                    <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                      Copia o guarda los nombres exactos de las fotos dañadas o sospechosas.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyList()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap"
                    >
                      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Copiada' : 'Copiar lista'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadTxt}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      .txt
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadCsv(problemPhotosForList, 'con_errores')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      .csv
                    </button>
                  </div>
                </div>

                {/* Format switches */}
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="inline-flex rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] p-0.5 dark:border-[#282B33] dark:bg-[#121316]">
                    {(
                      [
                        ['names', 'Solo nombres'],
                        ['paths', 'Rutas relativas'],
                        ['paths_with_reason', 'Ruta + error'],
                      ] as Array<[ProblemListFormat, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setListFormat(key)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                          listFormat === key
                            ? 'bg-[#FFFFFF] text-[#14171F] shadow-xs dark:bg-[#262930] dark:text-[#F1F3F5]'
                            : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                    <input
                      type="checkbox"
                      checked={onlyDamagedInList}
                      onChange={(e) => setOnlyDamagedInList(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    Solo dañadas ({counts.damaged})
                  </label>
                </div>

                <textarea
                  readOnly
                  value={problemListText}
                  rows={Math.min(8, Math.max(3, problemPhotosForList.length))}
                  aria-label="Lista de nombres de ficheros con problemas"
                  className="w-full resize-y rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] p-3 font-mono text-xs leading-relaxed text-[#14171F] focus:border-[#2563EB] focus:outline-none dark:border-[#282B33] dark:bg-[#121316] dark:text-[#E2E6EE]"
                />
              </div>

              {/* Right: Call to action to Step 2 (Connect second disk) */}
              <div className="flex flex-col justify-between rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-5 dark:border-[#282B33] dark:bg-[#1A1C20] lg:col-span-4">
                <div className="space-y-3">
                  <p className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA]">
                    Siguiente paso · Recuperar copias buenas
                  </p>
                  <h3 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                    ¿Tienes otro disco o copia de seguridad?
                  </h3>
                  <p className="text-xs leading-relaxed text-[#5A6270] dark:text-[#9BA1AE]">
                    Ya hemos guardado las huellas visuales y los nombres de estas{' '}
                    <strong className="text-[#14171F] dark:text-[#F1F3F5]">
                      {counts.problems} fotos con problemas
                    </strong>
                    . Ahora puedes conectar otro disco duro (incluso desconectando el primero) y la
                    aplicación te avisará en cuanto encuentre una foto sana que pueda sustituirlas.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={onGoToStep2}
                  className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8]"
                >
                  Paso 2: Buscar repuestos en otro disco
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </section>
          ) : (
            <section className="flex items-center gap-3 rounded-xl border border-[#16A34A]/35 bg-[#FFFFFF] px-5 py-4 dark:bg-[#1A1C20]">
              <ShieldCheck className="h-5 w-5 shrink-0 text-[#16A34A] dark:text-[#4ADE80]" />
              <div className="text-xs">
                <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  No se detectaron fotos dañadas ni sospechosas en {sourceLabel}
                </p>
                <p className="text-[#5A6270] dark:text-[#9BA1AE]">
                  Las {counts.healthy} imágenes analizadas decodificaron correctamente y superaron
                  las comprobaciones binarias y de bandas horizontales.
                </p>
              </div>
            </section>
          )}

          {/* Filter Bar & Table (Default: Only Problems) */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label="Filtrar resultados del análisis"
                className="flex flex-wrap items-center gap-1 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] p-1 dark:border-[#282B33] dark:bg-[#121316]"
              >
                {(
                  [
                    ['problems', 'Con problemas', counts.problems],
                    ['damaged', 'Dañadas', counts.damaged],
                    ['suspect', 'Sospechosas', counts.suspect],
                    ['healthy', 'Sanas', counts.healthy],
                    ['all', 'Todas', counts.all],
                  ] as Array<[AnalyzerFilter, string, number]>
                ).map(([key, label, count]) => {
                  const active = filter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setFilter(key)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap tabular-nums transition-colors ${
                        active
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                      }`}
                    >
                      {label} ({count})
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
                    className="w-full rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] py-1.5 pl-8 pr-3 text-xs text-[#14171F] placeholder:text-[#8A92A0] focus:border-[#2563EB] focus:outline-none dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => handleDownloadCsv(filteredPhotos, filter)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F6F7F9] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  Exportar CSV ({filteredPhotos.length})
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]">
              <table className="w-full min-w-[860px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E2E5EC] bg-[#F6F7F9] text-[11px] font-semibold text-[#5A6270] dark:border-[#282B33] dark:bg-[#16181C] dark:text-[#9BA1AE]">
                    <th className="px-4 py-3">Vista</th>
                    <th className="px-3 py-3">Fichero</th>
                    <th className="px-3 py-3">Estado</th>
                    <th className="px-3 py-3">Problema / Diagnóstico</th>
                    <th className="px-3 py-3 text-right">Resolución</th>
                    <th className="px-3 py-3 text-right">Peso</th>
                    <th className="px-4 py-3 text-right">Detalle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E5EC] dark:divide-[#262930]">
                  {filteredPhotos.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-6 py-10 text-center text-sm text-[#5A6270] dark:text-[#9BA1AE]"
                      >
                        {filter === 'problems' && counts.problems === 0
                          ? 'No hay fotos con problemas. Cambia al filtro "Todas" para ver las sanas.'
                          : 'Ningún archivo coincide con el filtro actual.'}
                      </td>
                    </tr>
                  ) : (
                    filteredPhotos.map((p) => (
                      <tr
                        key={p.id}
                        className="transition-colors hover:bg-[#F6F7F9] dark:hover:bg-[#20232A]"
                      >
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() => setInspectedPhoto(p)}
                            className="block h-10 w-14 overflow-hidden rounded border border-[#E2E5EC] bg-[#181A1F] dark:border-[#2E323C]"
                          >
                            {p.thumbnailUrl ? (
                              <img
                                src={p.thumbnailUrl}
                                alt={p.name}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center font-mono text-[10px] text-[#DC2626]">
                                ERR
                              </span>
                            )}
                          </button>
                        </td>

                        <td className="max-w-[260px] px-3 py-2.5">
                          <p
                            className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]"
                            title={p.relativePath}
                          >
                            {p.name}
                          </p>
                          <p
                            className="truncate font-mono text-[11px] text-[#5A6270] dark:text-[#9BA1AE]"
                            title={p.relativePath}
                          >
                            {p.relativePath} · {p.format}
                          </p>
                        </td>

                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={`font-semibold ${healthColor(p.health)}`}>
                            {formatHealthLabel(p.health)}
                          </span>
                        </td>

                        <td className="max-w-[300px] px-3 py-2.5 text-[#14171F] dark:text-[#D5D9E2]">
                          {primaryErrorReason(p.findings)}
                        </td>

                        <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#14171F] dark:text-[#E2E6EE]">
                          {formatResolutionCompact(p.width, p.height)}
                        </td>

                        <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#5A6270] dark:text-[#9BA1AE]">
                          {formatBytes(p.size)}
                        </td>

                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setInspectedPhoto(p)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#E2E5EC] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#ECEFF4] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#2A2E38]"
                          >
                            <Eye className="h-3 w-3" />
                            Inspeccionar
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* Quick Forensic Inspection Modal */}
      {inspectedPhoto && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Inspección de ${inspectedPhoto.name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setInspectedPhoto(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#2E323C] bg-[#FFFFFF] dark:bg-[#1A1C20]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 border-b border-[#E2E5EC] px-5 py-3.5 dark:border-[#282B33]">
              <div className="min-w-0">
                <p className="truncate font-mono text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  {inspectedPhoto.relativePath}
                </p>
                <p className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                  <span className={`font-semibold ${healthColor(inspectedPhoto.health)}`}>
                    {formatHealthLabel(inspectedPhoto.health)}
                  </span>
                  {' · '}
                  {inspectedPhoto.format} · {formatResolution(inspectedPhoto.width, inspectedPhoto.height)} ·{' '}
                  {formatBytes(inspectedPhoto.size)}
                </p>
              </div>
              <button
                type="button"
                aria-label="Cerrar inspección"
                onClick={() => setInspectedPhoto(null)}
                className="rounded-lg p-1.5 text-[#5A6270] hover:bg-[#F1F3F7] dark:text-[#9BA1AE] dark:hover:bg-[#262930]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-5 p-5">
              <div className="photo-canvas-bg flex h-72 w-full items-center justify-center overflow-hidden rounded-lg border border-[#282B33]">
                {inspectedPhoto.thumbnailUrl ? (
                  <img
                    src={inspectedPhoto.thumbnailUrl}
                    alt={inspectedPhoto.relativePath}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-xs text-[#9BA1AE]">
                    <FileWarning className="h-8 w-8 text-[#DC2626]" />
                    <span>No se pudo decodificar la imagen</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 text-xs">
                <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Hallazgos forenses
                </p>
                {inspectedPhoto.findings.map((f, i) => (
                  <div key={`${f.code}-${i}`} className="flex items-start gap-2">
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

              <RowProfileChart primary={inspectedPhoto} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
