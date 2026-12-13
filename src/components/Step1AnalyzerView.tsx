import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ClipboardPaste,
  Cloud,
  Copy,
  Download,
  Eye,
  FileWarning,
  FlaskConical,
  FolderOpen,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ScanCountdown } from './ScanCountdown';
import { buildAnalysisArchiveJson } from '../engine/analysisArchive';
import {
  buildPhotosCsv,
  buildProblemListText,
  ProblemListFormat,
  triggerTextDownload,
} from '../engine/csvExport';
import {
  applyDriveLetterToRootPath,
  composeDisplayFolderPath,
  composeFullFilePath,
  extractDriveLetter,
  formatBytes,
  formatFindingCategory,
  formatHealthLabel,
  formatResolution,
  formatResolutionCompact,
  isWindowsPath,
  primaryErrorReason,
  sanitizeRootPath,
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
type ProblemListScope = 'all' | 'damaged' | 'suspect';

interface Step1AnalyzerViewProps {
  sourceLabel: string | null;
  rootPath: string;
  onChangeRootPath: (path: string) => void;
  canRescan: boolean;
  photos: PhotoFileRecord[];
  config: ScanConfig;
  progress: ScanProgress;
  errorBanner: string | null;
  onUpdateConfig: (patch: Partial<ScanConfig>) => void;
  onResetConfig: () => void;
  onRescan: () => void;
  onClearAnalysis: () => void;
  onSelectUniversalFiles: (files: FileList) => void;
  onSelectNativeFolder: () => void;
  onImportAnalysisFile: (file: File) => void;
  onLoadSimulation: () => void;
  onCancelScan: () => void;
  onGoToStep2: () => void;
  canSaveToAccount?: boolean;
  onSaveAnalysisToAccount?: () => void;
  onToast: (msg: string) => void;
}

function healthColor(health: HealthStatus): string {
  if (health === 'sana') return 'text-[#16A34A] dark:text-[#4ADE80]';
  if (health === 'sospechosa') return 'text-[#D97706] dark:text-[#FBBF24]';
  return 'text-[#DC2626] dark:text-[#F87171]';
}

export function Step1AnalyzerView({
  sourceLabel,
  rootPath,
  onChangeRootPath,
  canRescan,
  photos,
  config,
  progress,
  errorBanner,
  onUpdateConfig,
  onResetConfig,
  onRescan,
  onClearAnalysis,
  onSelectUniversalFiles,
  onSelectNativeFolder,
  onImportAnalysisFile,
  onLoadSimulation,
  onCancelScan,
  onGoToStep2,
  canSaveToAccount = false,
  onSaveAnalysisToAccount,
  onToast,
}: Step1AnalyzerViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [filter, setFilter] = useState<AnalyzerFilter>('problems');
  const [search, setSearch] = useState('');
  const [listFormat, setListFormat] = useState<ProblemListFormat>('names');
  const [listScope, setListScope] = useState<ProblemListScope>('all');
  const [copied, setCopied] = useState(false);
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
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

  const fullFolderPath = useMemo(
    () => (sourceLabel ? composeDisplayFolderPath(rootPath, sourceLabel) : null),
    [rootPath, sourceLabel]
  );

  const detectedSubfolders = useMemo(() => {
    const map = new Map<string, { total: number; problems: number }>();
    for (const p of photos) {
      const idx = p.relativePath.lastIndexOf('/');
      if (idx > 0) {
        const dir = p.relativePath.slice(0, idx);
        const cur = map.get(dir) ?? { total: 0, problems: 0 };
        cur.total += 1;
        if (p.health !== 'sana') cur.problems += 1;
        map.set(dir, cur);
      }
    }
    const base = fullFolderPath ?? (sourceLabel ? `/${sourceLabel}/` : '/');
    const winStyle = isWindowsPath(base);
    const sep = winStyle ? '\\' : '/';
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'es'))
      .map(([relDir, stats]) => {
        const normalizedRel = winStyle ? relDir.replace(/\//g, '\\') : relDir;
        const cleanBase = base.endsWith(sep) ? base : `${base}${sep}`;
        return {
          relDir,
          fullDir: `${cleanBase}${normalizedRel}${sep}`,
          total: stats.total,
          problems: stats.problems,
        };
      });
  }, [photos, fullFolderPath, sourceLabel]);

  const problemPhotosForList = useMemo(() => {
    return photos.filter((p) => {
      if (listScope === 'damaged') return p.health === 'dañada';
      if (listScope === 'suspect') return p.health === 'sospechosa';
      return p.health === 'dañada' || p.health === 'sospechosa';
    });
  }, [photos, listScope]);

  const problemListText = useMemo(
    () => buildProblemListText(problemPhotosForList, listFormat, rootPath, sourceLabel),
    [problemPhotosForList, listFormat, rootPath, sourceLabel]
  );

  const formatListEntry = (photo: PhotoFileRecord): string => {
    if (listFormat === 'names') return photo.name;
    const displayPath = rootPath.trim()
      ? composeFullFilePath(rootPath, sourceLabel ?? photo.sourceLabel, photo.relativePath)
      : photo.relativePath;
    if (listFormat === 'paths') return displayPath;
    return `${displayPath} — ${formatHealthLabel(photo.health)}: ${primaryErrorReason(photo.findings)}`;
  };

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

  const handleCopySingleItem = async (photo: PhotoFileRecord) => {
    const line = formatListEntry(photo);
    try {
      await navigator.clipboard.writeText(line);
      setCopiedItemId(photo.id);
      onToast(`Copiado: ${photo.name}`);
      window.setTimeout(() => {
        setCopiedItemId((curr) => (curr === photo.id ? null : curr));
      }, 1800);
    } catch {
      onToast('No se pudo copiar al portapapeles.');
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
      buildPhotosCsv(subset, rootPath, sourceLabel),
      `auditoria_fotos_${suffix}_${stamp}.csv`,
      'text/csv;charset=utf-8;'
    );
    onToast(`Informe CSV exportado (${subset.length} filas, reimportable).`);
  };

  const handleDownloadAnalysisJson = () => {
    const problems = photos.filter((p) => p.health !== 'sana');
    if (problems.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const safeName = (sourceLabel ?? 'carpeta')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'carpeta';
    triggerTextDownload(
      buildAnalysisArchiveJson(sourceLabel ?? 'Carpeta analizada', rootPath, photos),
      `analisis_picreplant_${safeName}_${stamp}.json`,
      'application/json;charset=utf-8;'
    );
    onToast(`Análisis guardado (.json con ${problems.length} fotos con problemas, miniaturas y huellas).`);
  };

  const handlePasteRootPath = async () => {
    try {
      const text = sanitizeRootPath(await navigator.clipboard.readText());
      if (!text) {
        onToast(
          'El portapapeles está vacío. En Windows pulsa Ctrl+Mayús+C («Copiar como ruta de acceso») o en Mac ⌥⌘C.'
        );
        return;
      }
      onChangeRootPath(text);
      onToast('Ruta completa aplicada.');
    } catch {
      onToast('No se pudo leer el portapapeles; pega la ruta con Ctrl+V / ⌘V en el campo.');
    }
  };

  const handleCopyFullFolderPath = async () => {
    if (!fullFolderPath) return;
    try {
      await navigator.clipboard.writeText(fullFolderPath);
      onToast(`Ruta copiada: ${fullFolderPath}`);
    } catch {
      onToast('No se pudo copiar la ruta al portapapeles.');
    }
  };

  const handleClickRescan = () => {
    if (canRescan) {
      onRescan();
      return;
    }
    onToast(
      `Vuelve a seleccionar "${sourceLabel ?? 'la carpeta'}" para reanalizar sus archivos actuales.`
    );
    if (nativeSupported) {
      onSelectNativeFolder();
    } else {
      fileInputRef.current?.click();
    }
  };

  const selectedDriveLetter = extractDriveLetter(rootPath);
  const DRIVE_LETTERS = ['C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Z'];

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

      {/* Hidden analysis archive importer (.csv / .json) */}
      <input
        ref={importInputRef}
        type="file"
        accept=".csv,.json,text/csv,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            onImportAnalysisFile(file);
          }
          e.target.value = '';
        }}
      />

      {/* Step 1 Hero / Folder Selection Card */}
      <section className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-6 dark:border-[#282B33] dark:bg-[#1A1C20]">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA]">
              Paso 1 · Dispositivo principal
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[#14171F] sm:text-3xl dark:text-[#F1F3F5]">
              Analizador de fotos con errores
            </h1>
            <p className="text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
              Elige una carpeta de tu ordenador o disco externo para auditar cada foto (JPG, PNG,
              WebP, GIF, BMP y RAW como CR2, CR3, NEF, ARW, DNG o RAF): inspecciona encabezados y
              metadatos (<span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">EXIF</span>,{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">XMP</span>,{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">ICC</span>,{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">IFD</span>),
              codificación interna (flujo Huffman,{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">CRC-32</span>, cierre{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">FF D9</span>/
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">IEND</span>), franjas
              grises y posibles miniaturas.
            </p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap lg:flex-col lg:items-stretch shrink-0">
            {sourceLabel ? (
              <>
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={handleClickRescan}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-5 py-2.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#1D4ED8] disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${isScanning ? 'animate-spin' : ''}`} />
                  {isScanning
                    ? progress.isRescan
                      ? 'Reanalizando carpeta…'
                      : 'Analizando carpeta…'
                    : 'Reanalizar esta carpeta'}
                </button>

                <button
                  type="button"
                  disabled={isScanning}
                  onClick={() => {
                    if (nativeSupported) {
                      onSelectNativeFolder();
                    } else {
                      fileInputRef.current?.click();
                    }
                  }}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#2563EB]/40 bg-[#E6EBF1] px-4 py-2 text-xs font-semibold text-[#2563EB] whitespace-nowrap transition-colors hover:bg-[#2563EB]/8 disabled:opacity-50 dark:border-[#3B82F6]/40 dark:bg-[#1A1C20] dark:text-[#60A5FA] dark:hover:bg-[#2563EB]/15"
                >
                  <FolderOpen className="h-4 w-4" />
                  Analizar otra carpeta
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={isScanning}
                onClick={() => {
                  if (nativeSupported) {
                    onSelectNativeFolder();
                  } else {
                    fileInputRef.current?.click();
                  }
                }}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-5 py-2.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#1D4ED8] disabled:opacity-50"
              >
                <FolderOpen className="h-4 w-4" />
                Elegir carpeta del dispositivo
              </button>
            )}

            <button
              type="button"
              disabled={isScanning}
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-4 py-2 text-xs font-semibold text-[#14171F] whitespace-nowrap transition-colors hover:border-[#2563EB]/40 hover:text-[#2563EB] disabled:opacity-50 dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:border-[#3B82F6]/45 dark:hover:text-[#60A5FA]"
              title="Carga un archivo .csv o .json exportado anteriormente para saltar directo al Paso 2 sin reanalizar"
            >
              <Upload className="h-3.5 w-3.5" />
              Importar análisis (.csv / .json)
            </button>

            <div className="flex items-center gap-2">
              {nativeSupported && (
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] px-3.5 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap transition-colors hover:bg-[#CED5DF] disabled:opacity-50 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                  title="Selector alternativo en modo solo lectura"
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  Selector alternativo
                </button>
              )}

              <button
                type="button"
                disabled={isScanning}
                onClick={onLoadSimulation}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3.5 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap transition-colors hover:bg-[#CED5DF] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#D5D9E2] dark:hover:bg-[#23262D]"
              >
                <FlaskConical className="h-3.5 w-3.5" />
                Probar simulación
              </button>
            </div>
          </div>
        </div>

        {/* Prominent Selected Folder Path Bar */}
        {sourceLabel && fullFolderPath && (
          <div className="mt-5 space-y-3 rounded-lg border border-[#2563EB]/30 bg-[#2563EB]/[0.05] px-4 py-3.5 dark:border-[#3B82F6]/35 dark:bg-[#2563EB]/10">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-[11px] font-medium text-[#47505E] dark:text-[#9BA1AE]">
                    Ruta completa de la carpeta seleccionada
                  </p>
                  <p
                    className="break-all font-mono text-sm font-semibold text-[#14171F] select-text dark:text-[#F1F3F5]"
                    title={fullFolderPath}
                  >
                    {fullFolderPath}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={handleClickRescan}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#1D4ED8] disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                  Reanalizar carpeta
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyFullFolderPath()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] whitespace-nowrap transition-colors hover:bg-[#CED5DF] dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copiar ruta
                </button>
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={onClearAnalysis}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#DC2626]/35 bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#DC2626] whitespace-nowrap transition-colors hover:bg-[#DC2626]/10 disabled:opacity-40 dark:border-[#F87171]/35 dark:bg-[#1A1C20] dark:text-[#F87171] dark:hover:bg-[#DC2626]/15"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Limpiar análisis
                </button>
              </div>
            </div>

            {detectedSubfolders.length > 0 && (
              <div className="space-y-1 border-t border-[#2563EB]/15 pt-2.5 dark:border-[#3B82F6]/20">
                <p className="text-[11px] font-medium text-[#47505E] dark:text-[#9BA1AE]">
                  Todas las subcarpetas detectadas ({detectedSubfolders.length}):
                </p>
                <div className="max-h-48 space-y-1 overflow-y-auto pr-1">
                  {detectedSubfolders.map((sub) => (
                    <div
                      key={sub.relDir}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#C1C9D6]/80 bg-[#F4F7FB] px-2.5 py-1 font-mono text-[11px] dark:border-[#282B33] dark:bg-[#121316]/80"
                    >
                      <span className="break-all text-[#14171F] select-text dark:text-[#E2E6EE]">
                        {sub.fullDir}
                      </span>
                      <span className="shrink-0 text-[10px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                        {sub.total} {sub.total === 1 ? 'foto' : 'fotos'}
                        {sub.problems > 0 && (
                          <span className="ml-1.5 font-semibold text-[#DC2626] dark:text-[#F87171]">
                            · {sub.problems} con error
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5 border-t border-[#2563EB]/15 pt-2.5 dark:border-[#3B82F6]/20">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="flex shrink-0 items-center gap-1.5">
                  <label
                    htmlFor="step1-drive-letter"
                    className="text-[11px] font-medium text-[#47505E] dark:text-[#9BA1AE]"
                  >
                    Unidad:
                  </label>
                  <select
                    id="step1-drive-letter"
                    value={selectedDriveLetter}
                    onChange={(e) =>
                      onChangeRootPath(applyDriveLetterToRootPath(rootPath, e.target.value))
                    }
                    className="rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2 py-1 font-mono text-xs font-medium text-[#14171F] focus:border-[#2563EB] focus:outline-none dark:border-[#2E323C] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  >
                    <option value="">Sin letra</option>
                    {DRIVE_LETTERS.map((letter) => (
                      <option key={letter} value={letter}>
                        {letter}:\
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <input
                    id="step1-root-path"
                    type="text"
                    value={rootPath}
                    onChange={(e) => onChangeRootPath(e.target.value)}
                    onBlur={(e) => {
                      const clean = sanitizeRootPath(e.target.value);
                      if (clean !== e.target.value) onChangeRootPath(clean);
                    }}
                    placeholder={`Ej. D:\\Subcarpeta1\\Subcarpeta2\\${sourceLabel} (Windows: Ctrl+Mayús+C · Mac: ⌥⌘C)`}
                    className="min-w-0 flex-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 font-mono text-xs text-[#14171F] placeholder:font-sans placeholder:text-[#8A92A0] focus:border-[#2563EB] focus:outline-none dark:border-[#2E323C] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePasteRootPath()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#CED5DF] whitespace-nowrap dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                  >
                    <ClipboardPaste className="h-3 w-3" />
                    Pegar ruta
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                Por seguridad, el navegador oculta la letra de unidad (<span className="font-mono">C:\</span>, <span className="font-mono">D:\</span>…) y cualquier carpeta <strong>por encima</strong> de la elegida; las subcarpetas <strong>dentro</strong> de ella sí se listan todas arriba automáticamente. Para añadir las carpetas padre, pega la ruta con <strong>Pegar ruta</strong> (<span className="font-mono">Ctrl+Mayús+C</span> en Windows / <span className="font-mono">⌥⌘C</span> en Mac).
              </p>
            </div>
          </div>
        )}

        {/* Tunable Forensic Parameters & Logical Scales */}
        <div className="mt-5 space-y-4 border-t border-[#C1C9D6] pt-4 text-xs dark:border-[#282B33]">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            {/* 1. Gray Band Tolerance (excludes black) */}
            <div className="space-y-2.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3.5 dark:border-[#282B33] dark:bg-[#121316]">
              <label className="flex cursor-pointer items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  <input
                    type="checkbox"
                    checked={config.detectGrayBands}
                    onChange={(e) => onUpdateConfig({ detectGrayBands: e.target.checked })}
                    className="accent-[#2563EB]"
                  />
                  Tolerancia franja gris
                </span>
                <span className="font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                  {config.detectGrayBands ? 'Activa' : 'Inactiva'}
                </span>
              </label>

              <div className={`space-y-2 ${config.detectGrayBands ? '' : 'opacity-45'}`}>
                <div className="flex items-center justify-between gap-2 text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                  <label htmlFor="step1-band-slider">Altura mínima de banda</label>
                  <span className="font-mono font-semibold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
                    ≥ {config.flatBandMinPercent} %
                  </span>
                </div>
                <input
                  id="step1-band-slider"
                  type="range"
                  disabled={!config.detectGrayBands}
                  min={5}
                  max={45}
                  step={1}
                  value={config.flatBandMinPercent}
                  onChange={(e) => onUpdateConfig({ flatBandMinPercent: Number(e.target.value) })}
                  className="w-full accent-[#2563EB]"
                />
                <div className="flex justify-between font-mono text-[10px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                  <span>5 % Estricto</span>
                  <span>12 % Normal</span>
                  <span>25 %</span>
                  <span>45 % Grave</span>
                </div>
              </div>
              <p className="text-[11px] leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                Detecta franjas grises (ignora zonas negras).
              </p>
            </div>

            {/* 2. Possible Thumbnail / Low-Res Alert */}
            <div className="space-y-2.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3.5 dark:border-[#282B33] dark:bg-[#121316]">
              <label className="flex cursor-pointer items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  <input
                    type="checkbox"
                    checked={config.detectPossibleThumbnails}
                    onChange={(e) =>
                      onUpdateConfig({ detectPossibleThumbnails: e.target.checked })
                    }
                    className="accent-[#2563EB]"
                  />
                  Alerta de posible miniatura
                </span>
                <span className="font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                  {config.detectPossibleThumbnails ? 'Activa' : 'Inactiva'}
                </span>
              </label>

              <div className={`space-y-2 ${config.detectPossibleThumbnails ? '' : 'opacity-45'}`}>
                <div>
                  <div className="mb-1 flex justify-between text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                    <label htmlFor="step1-thumb-px">Lado máximo</label>
                    <span className="font-mono font-medium tabular-nums text-[#14171F] dark:text-[#E2E6EE]">
                      ≤ {config.thumbnailMaxEdgePx} px
                    </span>
                  </div>
                  <input
                    id="step1-thumb-px"
                    type="range"
                    disabled={!config.detectPossibleThumbnails}
                    min={200}
                    max={1200}
                    step={40}
                    value={config.thumbnailMaxEdgePx}
                    onChange={(e) => onUpdateConfig({ thumbnailMaxEdgePx: Number(e.target.value) })}
                    className="w-full accent-[#2563EB]"
                  />
                  <div className="flex justify-between font-mono text-[10px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                    <span>200 px</span>
                    <span>600 px Estándar</span>
                    <span>1200 px</span>
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                    <label htmlFor="step1-thumb-kb">Peso mínimo sospechoso</label>
                    <span className="font-mono font-medium tabular-nums text-[#14171F] dark:text-[#E2E6EE]">
                      ≤ {config.thumbnailMaxSizeKb} KB
                    </span>
                  </div>
                  <input
                    id="step1-thumb-kb"
                    type="range"
                    disabled={!config.detectPossibleThumbnails}
                    min={10}
                    max={200}
                    step={5}
                    value={config.thumbnailMaxSizeKb}
                    onChange={(e) => onUpdateConfig({ thumbnailMaxSizeKb: Number(e.target.value) })}
                    className="w-full accent-[#2563EB]"
                  />
                  <div className="flex justify-between font-mono text-[10px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                    <span>10 KB</span>
                    <span>35 KB Miniatura</span>
                    <span>200 KB</span>
                  </div>
                </div>
              </div>
            </div>

            {/* 3. Metadata Headers & Encoding Verification */}
            <div className="flex flex-col justify-between space-y-2.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3.5 dark:border-[#282B33] dark:bg-[#121316]">
              <div className="space-y-2">
                <label className="flex cursor-pointer items-start gap-2 font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  <input
                    type="checkbox"
                    checked={config.checkMetadataHeaders}
                    onChange={(e) => onUpdateConfig({ checkMetadataHeaders: e.target.checked })}
                    className="mt-0.5 accent-[#2563EB]"
                  />
                  <span>Encabezados de metadatos (EXIF, XMP, ICC y extensión)</span>
                </label>
                <p className="text-[11px] leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
                  Los errores graves de codificación (marcadores JPEG, flujo Huffman, CRC-32 PNG,
                  sectores a cero y estructura RAW) se verifican siempre.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {canRescan && (
                  <button
                    type="button"
                    disabled={isScanning}
                    onClick={onRescan}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Reanalizar
                  </button>
                )}
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={onResetConfig}
                  className="inline-flex items-center gap-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 text-[11px] font-medium text-[#47505E] hover:text-[#14171F] disabled:opacity-50 dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
                >
                  <RotateCcw className="h-3 w-3" />
                  Restablecer
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
            <span>Modo solo lectura · Ningún archivo se modifica ni se sube a internet</span>
          </div>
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
        <section className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                {progress.message}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#47505E] dark:text-[#9BA1AE] tabular-nums">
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
            <div className="flex flex-wrap items-center gap-2.5">
              <ScanCountdown
                phase={progress.phase}
                etaFinishAtMs={progress.etaFinishAtMs}
                etaConfidence={progress.etaConfidence}
                current={progress.current}
                total={progress.total}
              />
              <button
                type="button"
                onClick={onCancelScan}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
              >
                <X className="h-3.5 w-3.5" />
                Cancelar
              </button>
            </div>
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
      {(photos.length > 0 || isScanning) && (
        <>
          {/* Next Step Banner + Problem Filename List */}
          {counts.problems > 0 || isScanning ? (
            <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left: Vertical Single-Column List of Erroneous / Suspect / Damaged Filenames */}
              <div className="space-y-3 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#282B33] dark:bg-[#1A1C20] lg:col-span-8">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                      Listado vertical de ficheros con problemas ({problemPhotosForList.length})
                    </h2>
                    <p className="text-xs text-[#47505E] dark:text-[#9BA1AE]">
                      Una columna en vertical con las fotos dañadas y sospechosas; tanto{' '}
                      <span className="font-mono">.csv</span> como{' '}
                      <span className="font-mono">.json</span> se pueden volver a importar para
                      saltar directo al Paso 2.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={problemPhotosForList.length === 0}
                      onClick={() => void handleCopyList()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-40 whitespace-nowrap"
                    >
                      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Copiada' : 'Copiar lista'}
                    </button>
                    <button
                      type="button"
                      disabled={problemPhotosForList.length === 0}
                      onClick={handleDownloadTxt}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] disabled:opacity-40 dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      .txt
                    </button>
                    <button
                      type="button"
                      disabled={problemPhotosForList.length === 0}
                      onClick={() => handleDownloadCsv(problemPhotosForList, 'con_errores')}
                      title="Exporta un CSV legible en Excel que además incluye las huellas forenses para poder reimportarlo luego"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] disabled:opacity-40 dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      .csv
                    </button>
                    <button
                      type="button"
                      disabled={counts.problems === 0}
                      onClick={handleDownloadAnalysisJson}
                      title="Guarda el análisis completo (.json con miniaturas y huellas) para importarlo más tarde y pasar directo al Paso 2"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/40 bg-[#2563EB]/[0.06] px-3 py-1.5 text-xs font-semibold text-[#2563EB] hover:bg-[#2563EB]/12 disabled:opacity-40 dark:border-[#3B82F6]/45 dark:bg-[#2563EB]/12 dark:text-[#60A5FA] dark:hover:bg-[#2563EB]/20 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Guardar análisis (.json)
                    </button>
                    {canSaveToAccount && onSaveAnalysisToAccount && (
                      <button
                        type="button"
                        disabled={counts.problems === 0 || isScanning}
                        onClick={onSaveAnalysisToAccount}
                        title="Guarda el análisis en tu cuenta personal para recuperarlo desde cualquier dispositivo"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#16A34A]/40 bg-[#16A34A]/10 px-3 py-1.5 text-xs font-semibold text-[#15803D] hover:bg-[#16A34A]/15 disabled:opacity-40 dark:border-[#4ADE80]/35 dark:bg-[#16A34A]/15 dark:text-[#4ADE80] whitespace-nowrap"
                      >
                        <Cloud className="h-3.5 w-3.5" />
                        Guardar en mi cuenta
                      </button>
                    )}
                  </div>
                </div>

                {/* Scope & Format switches */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <div
                    role="tablist"
                    aria-label="Filtrar listado vertical"
                    className="inline-flex flex-wrap rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-0.5 dark:border-[#282B33] dark:bg-[#121316]"
                  >
                    {(
                      [
                        ['all', `Todas (${counts.problems})`],
                        ['damaged', `Dañadas (${counts.damaged})`],
                        ['suspect', `Sospechosas (${counts.suspect})`],
                      ] as Array<[ProblemListScope, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={listScope === key}
                        onClick={() => setListScope(key)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap tabular-nums transition-colors ${
                          listScope === key
                            ? 'bg-[#E6EBF1] text-[#14171F] shadow-xs dark:bg-[#262930] dark:text-[#F1F3F5]'
                            : 'text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex flex-wrap rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-0.5 dark:border-[#282B33] dark:bg-[#121316]">
                    {(
                      [
                        ['names', 'Solo nombres'],
                        ['paths', rootPath.trim() ? 'Rutas completas' : 'Rutas relativas'],
                        ['paths_with_reason', 'Ruta + error'],
                      ] as Array<[ProblemListFormat, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setListFormat(key)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                          listFormat === key
                            ? 'bg-[#E6EBF1] text-[#14171F] shadow-xs dark:bg-[#262930] dark:text-[#F1F3F5]'
                            : 'text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Vertical single-column list */}
                <div className="max-h-96 overflow-y-auto rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] dark:border-[#282B33] dark:bg-[#121316]">
                  {problemPhotosForList.length === 0 ? (
                    <p className="px-4 py-6 text-center text-xs text-[#47505E] dark:text-[#9BA1AE]">
                      {isScanning
                        ? 'Analizando carpeta… Los ficheros con problemas aparecerán aquí conforme se detecten.'
                        : 'No hay ficheros en esta categoría.'}
                    </p>
                  ) : (
                    <ol
                      aria-label="Listado vertical de ficheros con problemas"
                      className="divide-y divide-[#C1C9D6] dark:divide-[#23262D]"
                    >
                      {problemPhotosForList.map((photo, idx) => {
                        const isItemCopied = copiedItemId === photo.id;
                        const entryText = formatListEntry(photo);
                        return (
                          <li
                            key={photo.id}
                            className="group flex items-center gap-3 px-3.5 py-2 transition-colors hover:bg-[#CED5DF] dark:hover:bg-[#1B1E24]"
                          >
                            <span className="w-7 shrink-0 text-right font-mono text-[11px] text-[#8A92A0] tabular-nums select-none dark:text-[#6B7280]">
                              {String(idx + 1).padStart(2, '0')}
                            </span>

                            <span
                              className="min-w-0 flex-1 break-all font-mono text-xs text-[#14171F] select-text dark:text-[#E2E6EE]"
                              title={photo.relativePath}
                            >
                              {entryText}
                            </span>

                            <span
                              className={`shrink-0 text-[11px] font-medium whitespace-nowrap select-none ${healthColor(photo.health)}`}
                            >
                              {formatHealthLabel(photo.health)}
                            </span>

                            <div className="flex shrink-0 items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={() => void handleCopySingleItem(photo)}
                                title="Copiar nombre"
                                aria-label={`Copiar ${photo.name}`}
                                className="rounded p-1 text-[#47505E] hover:bg-[#E2E5EC] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:bg-[#2A2E38] dark:hover:text-[#F1F3F5]"
                              >
                                {isItemCopied ? (
                                  <Check className="h-3.5 w-3.5 text-[#16A34A] dark:text-[#4ADE80]" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => setInspectedPhoto(photo)}
                                title="Inspeccionar foto"
                                aria-label={`Inspeccionar ${photo.name}`}
                                className="rounded p-1 text-[#47505E] hover:bg-[#E2E5EC] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:bg-[#2A2E38] dark:hover:text-[#F1F3F5]"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              </div>

              {/* Right: Call to action to Step 2 (Connect second disk) */}
              <div className="flex flex-col justify-between rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#282B33] dark:bg-[#1A1C20] lg:col-span-4">
                <div className="space-y-3">
                  <p className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA]">
                    Siguiente paso · Recuperar copias buenas
                  </p>
                  <h3 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                    ¿Tienes otro disco o copia de seguridad?
                  </h3>
                  <p className="text-xs leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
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
                  disabled={isScanning || counts.problems === 0}
                  onClick={onGoToStep2}
                  className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Paso 2: Buscar repuestos en otro disco
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </section>
          ) : (
            <section className="flex items-center gap-3 rounded-xl border border-[#16A34A]/35 bg-[#E6EBF1] px-5 py-4 dark:bg-[#1A1C20]">
              <ShieldCheck className="h-5 w-5 shrink-0 text-[#16A34A] dark:text-[#4ADE80]" />
              <div className="text-xs">
                <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  No se detectaron fotos dañadas ni sospechosas en {sourceLabel}
                </p>
                <p className="text-[#47505E] dark:text-[#9BA1AE]">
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
                className="flex flex-wrap items-center gap-1 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] p-1 dark:border-[#282B33] dark:bg-[#121316]"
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
                          : 'text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                      }`}
                    >
                      {label} ({count})
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#47505E] dark:text-[#9BA1AE]" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar fichero o motivo…"
                    className="w-full rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] py-1.5 pl-8 pr-3 text-xs text-[#14171F] placeholder:text-[#8A92A0] focus:border-[#2563EB] focus:outline-none dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => handleDownloadCsv(filteredPhotos, filter)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  Exportar CSV ({filteredPhotos.length})
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] dark:border-[#282B33] dark:bg-[#1A1C20]">
              <table className="w-full min-w-[860px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#C1C9D6] bg-[#D7DCE4] text-[11px] font-semibold text-[#47505E] dark:border-[#282B33] dark:bg-[#16181C] dark:text-[#9BA1AE]">
                    <th className="px-4 py-3">Vista</th>
                    <th className="px-3 py-3">Fichero</th>
                    <th className="px-3 py-3">Estado</th>
                    <th className="px-3 py-3">Problema / Diagnóstico</th>
                    <th className="px-3 py-3 text-right">Resolución</th>
                    <th className="px-3 py-3 text-right">Peso</th>
                    <th className="px-4 py-3 text-right">Detalle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#C1C9D6] dark:divide-[#262930]">
                  {filteredPhotos.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-6 py-10 text-center text-sm text-[#47505E] dark:text-[#9BA1AE]"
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
                        className="transition-colors hover:bg-[#CED5DF] dark:hover:bg-[#20232A]"
                      >
                        <td className="px-4 py-2.5">
                          <button
                            type="button"
                            onClick={() => setInspectedPhoto(p)}
                            className="block h-10 w-14 overflow-hidden rounded border border-[#C1C9D6] bg-[#181A1F] dark:border-[#2E323C]"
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

                        <td className="max-w-[300px] px-3 py-2.5">
                          {(() => {
                            const fullItemPath = composeFullFilePath(
                              rootPath,
                              sourceLabel ?? p.sourceLabel,
                              p.relativePath
                            );
                            return (
                              <>
                                <p
                                  className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]"
                                  title={fullItemPath}
                                >
                                  {p.name}
                                </p>
                                <p
                                  className="truncate font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]"
                                  title={fullItemPath}
                                >
                                  {fullItemPath} · {p.format}
                                </p>
                              </>
                            );
                          })()}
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

                        <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-[#47505E] dark:text-[#9BA1AE]">
                          {formatBytes(p.size)}
                        </td>

                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setInspectedPhoto(p)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#C1C9D6] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#2A2E38]"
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
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-[#2E323C] bg-[#E6EBF1] dark:bg-[#1A1C20]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 border-b border-[#C1C9D6] px-5 py-3.5 dark:border-[#282B33]">
              <div className="min-w-0">
                <p className="break-all font-mono text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  {composeFullFilePath(
                    rootPath,
                    sourceLabel ?? inspectedPhoto.sourceLabel,
                    inspectedPhoto.relativePath
                  )}
                </p>
                <p className="text-xs text-[#47505E] dark:text-[#9BA1AE]">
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
                className="rounded-lg p-1.5 text-[#47505E] hover:bg-[#CED5DF] dark:text-[#9BA1AE] dark:hover:bg-[#262930]"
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
                      <span className="font-mono text-[10px] font-semibold uppercase tracking-wide text-[#47505E] dark:text-[#9BA1AE]">
                        {formatFindingCategory(f.category)} ·{' '}
                      </span>
                      <span className="font-medium text-[#14171F] dark:text-[#F1F3F5]">
                        {f.label}
                      </span>
                      <span className="text-[#47505E] dark:text-[#9BA1AE]"> — {f.detail}</span>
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
