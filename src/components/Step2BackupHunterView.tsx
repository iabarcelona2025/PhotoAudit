import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Bookmark,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FlaskConical,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Layers,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ScanCountdown } from './ScanCountdown';
import { SavedBackupBatchPreset } from '../engine/batchPresetStore';
import {
  applyDriveLetterToRootPath,
  composeDisplayFolderPath,
  extractDriveLetter,
  formatBytes,
  formatHealthLabel,
  formatMatchMethodLabel,
  formatResolutionCompact,
  primaryErrorReason,
  sanitizeRootPath,
} from '../engine/format';
import { supportsDirectoryPicker } from '../engine/fsAdapter';
import {
  BackupBatchQueueItem,
  PhotoFileRecord,
  ReplacementCandidate,
  ScanConfig,
  ScanProgress,
} from '../engine/types';

interface Step2BackupHunterViewProps {
  primaryLabel: string | null;
  primaryDisplayPath: string | null;
  problemPhotos: PhotoFileRecord[];
  replacements: ReplacementCandidate[];
  scannedBackupLabels: string[];
  rescanableBackupLabels: string[];
  backupRootPaths: Record<string, string>;
  onChangeBackupRootPath: (label: string, path: string) => void;
  config: ScanConfig;
  activeSessionName?: string | null;
  onOpenSessions?: () => void;
  progress: ScanProgress;
  errorBanner: string | null;
  sameFolderWarning: { label: string; exactOsMatch: boolean } | null;
  onDismissSameFolderWarning: () => void;
  onForceScanSameFolder: () => void;
  hasSimulationBackup: boolean;
  backupQueue: BackupBatchQueueItem[];
  savedBatchPresets: SavedBackupBatchPreset[];
  isBatchRunning: boolean;
  onUpdateConfig: (patch: Partial<ScanConfig>) => void;
  onSelectUniversalBackup: (files: FileList) => void;
  onSelectNativeBackup: () => void;
  onEnqueueNativeBackup: () => void;
  onEnqueueUniversalBackup: (files: FileList) => void;
  onRemoveQueuedBackup: (id: string) => void;
  onClearBackupQueue: () => void;
  onStartBackupBatch: () => void;
  onSaveBatchPreset: (name: string) => void;
  onLoadBatchPreset: (presetId: string) => void;
  onReconnectBatchItem: (itemId: string, files?: FileList) => void;
  onDeleteBatchPreset: (presetId: string) => void;
  onExportBatchPreset: (presetId: string) => void;
  onImportBatchPresetFile: (file: File) => void;
  onRescanBackup: (label?: string) => void;
  onRescanAllBackups: () => void;
  onRunSimulationBackup: () => void;
  onClearBackupSearch: () => void;
  onCancelScan: () => void;
  onGoToStep1: () => void;
  onInspectReplacement: (matchId: string) => void;
  onOpenReplacementsView: () => void;
}

export function Step2BackupHunterView({
  primaryLabel,
  primaryDisplayPath,
  problemPhotos,
  replacements,
  scannedBackupLabels,
  rescanableBackupLabels,
  backupRootPaths,
  onChangeBackupRootPath,
  config,
  activeSessionName,
  onOpenSessions,
  progress,
  errorBanner,
  sameFolderWarning,
  onDismissSameFolderWarning,
  onForceScanSameFolder,
  hasSimulationBackup,
  backupQueue,
  savedBatchPresets,
  isBatchRunning,
  onUpdateConfig,
  onSelectUniversalBackup,
  onSelectNativeBackup,
  onEnqueueNativeBackup,
  onEnqueueUniversalBackup,
  onRemoveQueuedBackup,
  onClearBackupQueue,
  onStartBackupBatch,
  onSaveBatchPreset,
  onLoadBatchPreset,
  onReconnectBatchItem,
  onDeleteBatchPreset,
  onExportBatchPreset,
  onImportBatchPresetFile,
  onRescanBackup,
  onRescanAllBackups,
  onRunSimulationBackup,
  onClearBackupSearch,
  onCancelScan,
  onGoToStep1,
  onInspectReplacement,
  onOpenReplacementsView,
}: Step2BackupHunterViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const batchFileInputRef = useRef<HTMLInputElement | null>(null);
  const reconnectFileInputRef = useRef<HTMLInputElement | null>(null);
  const importPresetInputRef = useRef<HTMLInputElement | null>(null);
  const [reconnectTargetId, setReconnectTargetId] = useState<string | null>(null);
  const [showSavePresetForm, setShowSavePresetForm] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState('');
  const nativeSupported = supportsDirectoryPicker();

  const isScanning =
    progress.phase === 'listing' || progress.phase === 'analyzing' || isBatchRunning;
  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  const queuedReadyCount = useMemo(
    () => backupQueue.filter((item) => item.status === 'queued' && Boolean(item.adapter)).length,
    [backupQueue]
  );
  const reconnectNeededCount = useMemo(
    () => backupQueue.filter((item) => item.status === 'queued' && !item.adapter).length,
    [backupQueue]
  );
  const completedBatchCount = useMemo(
    () =>
      backupQueue.filter(
        (item) =>
          item.status === 'done' || item.status === 'skipped' || item.status === 'error'
      ).length,
    [backupQueue]
  );
  const activeBatchIndex = useMemo(
    () => backupQueue.findIndex((item) => item.status === 'scanning'),
    [backupQueue]
  );

  const handleOpenSavePreset = () => {
    const defaultName =
      backupQueue.length > 0
        ? `Lote (${backupQueue.map((i) => i.label).slice(0, 2).join(' + ')}${
            backupQueue.length > 2 ? ` +${backupQueue.length - 2}` : ''
          })`
        : `Lote (${scannedBackupLabels.length} carpetas)`;
    setPresetNameInput(defaultName);
    setShowSavePresetForm(true);
  };

  const handleConfirmSavePreset = () => {
    onSaveBatchPreset(presetNameInput);
    setShowSavePresetForm(false);
    setPresetNameInput('');
  };

  const activeMatches = useMemo(
    () => replacements.filter((r) => r.status !== 'discarded'),
    [replacements]
  );

  const coveredProblemIds = useMemo(() => {
    const set = new Set<string>();
    for (const r of activeMatches) {
      set.add(r.problemPhoto.id);
    }
    return set;
  }, [activeMatches]);

  const uncoveredProblems = useMemo(
    () => problemPhotos.filter((p) => !coveredProblemIds.has(p.id)),
    [problemPhotos, coveredProblemIds]
  );

  if (problemPhotos.length === 0) {
    return (
      <div className="mx-auto max-w-[820px] px-4 py-14 text-center sm:px-6">
        <div className="mx-auto max-w-md space-y-4 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-8 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <HardDrive className="mx-auto h-9 w-9 text-[#47505E] dark:text-[#9BA1AE]" />
          <h2 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            Primero analiza una carpeta en el Paso 1
          </h2>
          <p className="text-sm text-[#47505E] dark:text-[#9BA1AE]">
            {primaryLabel
              ? `No hay fotos con errores registradas en "${primaryLabel}", por lo que no hace falta buscar repuestos.`
              : 'Para buscar repuestos en un segundo disco, primero escanea la carpeta principal y detecta qué ficheros tienen errores.'}
          </p>
          <button
            type="button"
            onClick={onGoToStep1}
            className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
          >
            Ir al Paso 1 · Analizar carpeta
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1320px] space-y-6 px-4 py-7 sm:px-6">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            onSelectUniversalBackup(files);
          }
          e.target.value = '';
        }}
      />

      <input
        ref={batchFileInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) {
            onEnqueueUniversalBackup(files);
          }
          e.target.value = '';
        }}
      />

      <input
        ref={reconnectFileInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0 && reconnectTargetId) {
            onReconnectBatchItem(reconnectTargetId, files);
          }
          setReconnectTargetId(null);
          e.target.value = '';
        }}
      />

      <input
        ref={importPresetInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            onImportBatchPresetFile(file);
          }
          e.target.value = '';
        }}
      />

      {/* Step 2 Hero / Secondary Disk Connector */}
      <section className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-6 dark:border-[#282B33] dark:bg-[#1A1C20]">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-2xl space-y-2">
            <p className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA]">
              Paso 2 · Segundo disco o copia de seguridad
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[#14171F] sm:text-3xl dark:text-[#F1F3F5]">
              Buscar repuestos sanos en otro dispositivo
            </h1>
            <p className="text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
              Conecta otro disco duro, pendrive o carpeta de respaldo. Mientras analizamos sus
              fotos, te avisaremos en tiempo real en cuanto aparezca una copia{' '}
              <strong className="text-[#14171F] dark:text-[#F1F3F5]">sana</strong> capaz de
              sustituir alguna de las{' '}
              <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                {problemPhotos.length}
              </strong>{' '}
              fotos con errores de{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                {primaryLabel ?? 'Dispositivo 1'}
              </span>
              . Puedes repetir este paso con varios discos consecutivos.
            </p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap lg:flex-col lg:items-stretch shrink-0">
            <button
              type="button"
              disabled={isScanning}
              onClick={() => {
                if (nativeSupported) {
                  onSelectNativeBackup();
                } else {
                  fileInputRef.current?.click();
                }
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-5 py-2.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              <FolderOpen className="h-4 w-4" />
              {scannedBackupLabels.length > 0
                ? 'Conectar otro disco / carpeta'
                : 'Elegir segundo disco / carpeta'}
            </button>

            <button
              type="button"
              onClick={() => {
                if (nativeSupported) {
                  onEnqueueNativeBackup();
                } else {
                  batchFileInputRef.current?.click();
                }
              }}
              title="Añade varias carpetas a una cola y analízalas automáticamente una detrás de otra"
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#2563EB]/45 bg-[#2563EB]/[0.07] px-4 py-2 text-xs font-semibold text-[#2563EB] whitespace-nowrap transition-colors hover:bg-[#2563EB]/14 dark:border-[#60A5FA]/45 dark:bg-[#2563EB]/14 dark:text-[#60A5FA] dark:hover:bg-[#2563EB]/22"
            >
              <FolderPlus className="h-4 w-4" />
              {backupQueue.length > 0
                ? `Añadir carpeta al lote (${backupQueue.length})`
                : 'Añadir carpetas en lote'}
            </button>

            {rescanableBackupLabels.length > 0 && (
              <button
                type="button"
                disabled={isScanning}
                onClick={() =>
                  rescanableBackupLabels.length > 1 ? onRescanAllBackups() : onRescanBackup()
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-4 py-2 text-xs font-semibold text-[#14171F] whitespace-nowrap transition-colors hover:border-[#2563EB]/40 hover:text-[#2563EB] disabled:opacity-50 dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:border-[#60A5FA]/40 dark:hover:text-[#60A5FA]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                {isScanning
                  ? progress.isRescan
                    ? 'Reanalizando carpeta…'
                    : 'Analizando carpeta…'
                  : rescanableBackupLabels.length > 1
                    ? `Reanalizar todas (${rescanableBackupLabels.length})`
                    : 'Reanalizar carpeta de repuesto'}
              </button>
            )}

            <div className="flex items-center gap-2">
              {nativeSupported && (
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] px-3.5 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap hover:bg-[#CED5DF] disabled:opacity-50 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  Selector alternativo
                </button>
              )}

              {hasSimulationBackup && (
                <button
                  type="button"
                  disabled={isScanning}
                  onClick={onRunSimulationBackup}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3.5 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap hover:bg-[#CED5DF] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#D5D9E2] dark:hover:bg-[#23262D]"
                >
                  <FlaskConical className="h-3.5 w-3.5" />
                  Escanear Disco 2 simulado
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Prominent Selected Secondary Folder(s) Path Bar */}
        {scannedBackupLabels.length > 0 && (() => {
          const latestBackup = scannedBackupLabels[scannedBackupLabels.length - 1];
          const canRescanLatest = rescanableBackupLabels.includes(latestBackup);
          return (
            <div className="mt-5 space-y-3 rounded-lg border border-[#2563EB]/30 bg-[#2563EB]/[0.05] px-4 py-3.5 dark:border-[#3B82F6]/35 dark:bg-[#2563EB]/10">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-[11px] font-medium text-[#47505E] dark:text-[#9BA1AE]">
                      {scannedBackupLabels.length === 1
                        ? 'Ruta completa del segundo dispositivo seleccionado'
                        : `Rutas de dispositivos secundarios analizados (${scannedBackupLabels.length})`}
                    </p>
                    <p className="break-all font-mono text-sm font-semibold text-[#14171F] select-text dark:text-[#F1F3F5]">
                      {scannedBackupLabels
                        .map((lbl) => composeDisplayFolderPath(backupRootPaths[lbl] ?? '', lbl))
                        .join('  ·  ')}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                    Principal:{' '}
                    <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                      {primaryDisplayPath ?? `/${primaryLabel}/`}
                    </span>
                  </span>
                  {canRescanLatest && (
                    <button
                      type="button"
                      disabled={isScanning}
                      onClick={() => onRescanBackup(latestBackup)}
                      title={`Volver a analizar "${latestBackup}" con la configuración actual`}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#2563EB]/40 bg-[#E6EBF1] px-3 py-1.5 text-xs font-semibold text-[#2563EB] whitespace-nowrap transition-colors hover:bg-[#2563EB]/10 disabled:opacity-40 dark:border-[#60A5FA]/40 dark:bg-[#1A1C20] dark:text-[#60A5FA] dark:hover:bg-[#2563EB]/20"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Reanalizar
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isScanning}
                    onClick={onClearBackupSearch}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#DC2626]/35 bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#DC2626] whitespace-nowrap transition-colors hover:bg-[#DC2626]/10 disabled:opacity-40 dark:border-[#F87171]/35 dark:bg-[#1A1C20] dark:text-[#F87171] dark:hover:bg-[#DC2626]/15"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Limpiar búsqueda
                  </button>
                </div>
              </div>

              {rescanableBackupLabels.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[#2563EB]/15 pt-2.5 text-[11px] dark:border-[#3B82F6]/20">
                  <span className="font-medium text-[#47505E] dark:text-[#9BA1AE]">
                    Reanalizar un disco conectado:
                  </span>
                  {rescanableBackupLabels.map((lbl) => (
                    <button
                      key={lbl}
                      type="button"
                      disabled={isScanning}
                      onClick={() => onRescanBackup(lbl)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 font-mono text-[11px] font-medium text-[#14171F] hover:border-[#2563EB]/50 hover:text-[#2563EB] disabled:opacity-40 dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#E2E6EE] dark:hover:border-[#60A5FA]/50 dark:hover:text-[#60A5FA]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {lbl}
                    </button>
                  ))}
                </div>
              )}

              {(() => {
                const currentBackupRoot = backupRootPaths[latestBackup] ?? '';
                const driveLetter = extractDriveLetter(currentBackupRoot);
                const letters = ['C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Z'];
                const handlePasteBackupRoot = async () => {
                  try {
                    const text = sanitizeRootPath(await navigator.clipboard.readText());
                    if (text) onChangeBackupRootPath(latestBackup, text);
                  } catch {
                    // Clipboard permission denied; user can paste manually with Ctrl+V / Cmd+V
                  }
                };
                return (
                  <div className="flex flex-col gap-2 border-t border-[#2563EB]/15 pt-2.5 sm:flex-row sm:items-center dark:border-[#3B82F6]/20">
                    <div className="flex shrink-0 items-center gap-1.5">
                      <label
                        htmlFor="step2-drive-letter"
                        className="text-[11px] font-medium text-[#47505E] dark:text-[#9BA1AE]"
                      >
                        Unidad ({latestBackup}):
                      </label>
                      <select
                        id="step2-drive-letter"
                        value={driveLetter}
                        onChange={(e) =>
                          onChangeBackupRootPath(
                            latestBackup,
                            applyDriveLetterToRootPath(currentBackupRoot, e.target.value)
                          )
                        }
                        className="rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2 py-1 font-mono text-xs font-medium text-[#14171F] focus:border-[#2563EB] focus:outline-none dark:border-[#2E323C] dark:bg-[#121316] dark:text-[#F1F3F5]"
                      >
                        <option value="">Sin letra</option>
                        {letters.map((letter) => (
                          <option key={letter} value={letter}>
                            {letter}:\
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <input
                        id="step2-root-path"
                        type="text"
                        value={currentBackupRoot}
                        onChange={(e) => onChangeBackupRootPath(latestBackup, e.target.value)}
                        onBlur={(e) => {
                          const clean = sanitizeRootPath(e.target.value);
                          if (clean !== e.target.value) onChangeBackupRootPath(latestBackup, clean);
                        }}
                        placeholder={`Pega la ruta completa (Windows: Ctrl+Mayús+C -> E:\\Respaldo\\${latestBackup} · Mac: ⌥⌘C)`}
                        className="min-w-0 flex-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 font-mono text-xs text-[#14171F] placeholder:font-sans placeholder:text-[#8A92A0] focus:border-[#2563EB] focus:outline-none dark:border-[#2E323C] dark:bg-[#121316] dark:text-[#F1F3F5]"
                      />
                      <button
                        type="button"
                        onClick={() => void handlePasteBackupRoot()}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#CED5DF] whitespace-nowrap dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                      >
                        <ClipboardPaste className="h-3 w-3" />
                        Pegar ruta
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })()}

        {/* Matching options with logical percentage scales */}
        <div className="mt-5 space-y-3 border-t border-[#C1C9D6] pt-4 text-xs dark:border-[#282B33]">
          {activeSessionName && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#2563EB]/30 bg-[#2563EB]/[0.06] px-3.5 py-2 text-[11px] text-[#1D4ED8] dark:border-[#3B82F6]/35 dark:bg-[#2563EB]/12 dark:text-[#93C5FD]">
              <span>
                Sesión activa <strong className="font-semibold">«{activeSessionName}»</strong>:
                mandan sus criterios de búsqueda (cualquier ajuste que hagas aquí se guarda en esta
                sesión).
              </span>
              {onOpenSessions && (
                <button
                  type="button"
                  onClick={onOpenSessions}
                  className="font-semibold underline underline-offset-2 hover:text-[#1E40AF] dark:hover:text-[#BFDBFE]"
                >
                  Gestionar sesiones
                </button>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {/* 1. Visual similarity minimum % */}
            <div className="space-y-1.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3.5 dark:border-[#282B33] dark:bg-[#121316]">
              {(() => {
                const simPct = Math.round(((64 - config.maxDHashDistance) / 64) * 100);
                return (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="step2-dhash"
                        className="font-semibold text-[#14171F] dark:text-[#F1F3F5]"
                      >
                        Similitud visual mínima
                      </label>
                      <span className="font-mono font-semibold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
                        ≥ {simPct} % (≤ {config.maxDHashDistance} bits)
                      </span>
                    </div>
                    <input
                      id="step2-dhash"
                      type="range"
                      min={70}
                      max={97}
                      step={1}
                      value={Math.min(97, Math.max(70, simPct))}
                      onChange={(e) => {
                        const pct = Number(e.target.value);
                        const dist = Math.max(2, Math.min(19, Math.round((64 * (100 - pct)) / 100)));
                        onUpdateConfig({
                          maxDHashDistance: dist,
                          maxTopDHashDistance: Math.max(2, dist - 1),
                        });
                      }}
                      className="w-full accent-[#2563EB]"
                    />
                    <div className="flex justify-between font-mono text-[10px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                      <span>70 % Amplia</span>
                      <span>84 % Recomendada</span>
                      <span>97 % Estricta</span>
                    </div>
                  </>
                );
              })()}
            </div>

            {/* 2. Minimum replacement resolution scale (anti-thumbnail) */}
            <div className="space-y-1.5 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3.5 dark:border-[#282B33] dark:bg-[#121316]">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="step2-min-scale"
                  className="font-semibold text-[#14171F] dark:text-[#F1F3F5]"
                >
                  Tamaño mínimo del repuesto
                </label>
                <span className="font-mono font-semibold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
                  {config.minReplacementScalePercent === 0
                    ? 'Cualquier tamaño'
                    : `≥ ${config.minReplacementScalePercent} %`}
                </span>
              </div>
              <input
                id="step2-min-scale"
                type="range"
                min={0}
                max={100}
                step={5}
                value={config.minReplacementScalePercent}
                onChange={(e) =>
                  onUpdateConfig({ minReplacementScalePercent: Number(e.target.value) })
                }
                className="w-full accent-[#2563EB]"
              />
              <div className="flex justify-between font-mono text-[10px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                <span>0 % Cualquier tamaño</span>
                <span>25 % Recomendada</span>
                <span>100 % Igual o mayor</span>
              </div>
            </div>

            {/* 3. Filename fallback + Scanned disks summary */}
            <div className="flex flex-col justify-between space-y-2 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-3.5 dark:border-[#282B33] dark:bg-[#121316]">
              <label className="flex cursor-pointer items-start gap-2 text-[#14171F] dark:text-[#F1F3F5]">
                <input
                  type="checkbox"
                  checked={config.matchByFilename}
                  onChange={(e) => onUpdateConfig({ matchByFilename: e.target.checked })}
                  className="mt-0.5 accent-[#2563EB]"
                />
                <span className="font-medium leading-snug">
                  Coincidir también por nombre de fichero y misma extensión (útil si el archivo roto no abre)
                </span>
              </label>

              {scannedBackupLabels.length > 0 && (
                <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                  Discos revisados:{' '}
                  <strong className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                    {scannedBackupLabels.join(' · ')}
                  </strong>
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Batch Folder Queue Panel */}
      {backupQueue.length > 0 && (
        <section className="space-y-3 rounded-xl border border-[#2563EB]/35 bg-[#E6EBF1] p-5 dark:border-[#3B82F6]/35 dark:bg-[#1A1C20]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
                <h2 className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Cola de búsqueda por lotes ({backupQueue.length}{' '}
                  {backupQueue.length === 1 ? 'carpeta' : 'carpetas'})
                </h2>
              </div>
              <p className="text-xs text-[#47505E] dark:text-[#9BA1AE] tabular-nums">
                {isBatchRunning
                  ? `Analizando secuencialmente una detrás de otra (${completedBatchCount} de ${backupQueue.length} terminadas). Puedes seguir añadiendo carpetas mientras corre.`
                  : queuedReadyCount > 0 || reconnectNeededCount > 0
                    ? `${queuedReadyCount} ${queuedReadyCount === 1 ? 'lista' : 'listas'}${
                        reconnectNeededCount > 0
                          ? ` · ${reconnectNeededCount} por reconectar`
                          : ''
                      } · Puedes guardar este lote para reutilizarlo en otras búsquedas.`
                    : `Lote finalizado (${completedBatchCount} de ${backupQueue.length} procesadas).`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (nativeSupported) {
                    onEnqueueNativeBackup();
                  } else {
                    batchFileInputRef.current?.click();
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-semibold text-[#14171F] hover:border-[#2563EB]/45 hover:text-[#2563EB] whitespace-nowrap dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:border-[#60A5FA]/45 dark:hover:text-[#60A5FA]"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Añadir otra carpeta
              </button>

              <button
                type="button"
                disabled={isScanning}
                onClick={handleOpenSavePreset}
                title="Guarda este conjunto de carpetas para recuperarlo en futuras búsquedas"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-semibold text-[#14171F] hover:border-[#2563EB]/45 hover:text-[#2563EB] disabled:opacity-45 whitespace-nowrap dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:border-[#60A5FA]/45 dark:hover:text-[#60A5FA]"
              >
                <Save className="h-3.5 w-3.5" />
                Guardar lote
              </button>

              {queuedReadyCount > 0 && !isScanning && (
                <button
                  type="button"
                  onClick={onStartBackupBatch}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap"
                >
                  <Play className="h-3.5 w-3.5" />
                  Iniciar lote ({queuedReadyCount})
                </button>
              )}

              {!isScanning && (
                <button
                  type="button"
                  onClick={onClearBackupQueue}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#C1C9D6] px-2.5 py-1.5 text-xs font-medium text-[#47505E] hover:text-[#DC2626] whitespace-nowrap dark:border-[#323640] dark:text-[#9BA1AE] dark:hover:text-[#F87171]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Vaciar cola
                </button>
              )}
            </div>
          </div>

          {showSavePresetForm && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleConfirmSavePreset();
              }}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-[#2563EB]/30 bg-[#2563EB]/[0.05] px-3.5 py-2.5 dark:border-[#3B82F6]/35 dark:bg-[#2563EB]/10"
            >
              <label
                htmlFor="batch-preset-name"
                className="text-xs font-medium text-[#14171F] whitespace-nowrap dark:text-[#F1F3F5]"
              >
                Nombre del lote:
              </label>
              <input
                id="batch-preset-name"
                type="text"
                autoFocus
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                placeholder="Ej. Discos respaldo casa"
                className="min-w-[180px] flex-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1.5 text-xs text-[#14171F] focus:border-[#2563EB] focus:outline-none dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-md bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap"
              >
                <Save className="h-3.5 w-3.5" />
                Guardar
              </button>
              <button
                type="button"
                onClick={() => setShowSavePresetForm(false)}
                className="rounded-md px-2 py-1.5 text-xs text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
              >
                Cancelar
              </button>
            </form>
          )}

          <ol className="divide-y divide-[#C1C9D6] overflow-hidden rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] dark:divide-[#262930] dark:border-[#282B33] dark:bg-[#121316]">
            {backupQueue.map((item, idx) => (
              <li
                key={item.id}
                className={`flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs ${
                  item.status === 'scanning'
                    ? 'bg-[#2563EB]/[0.07] dark:bg-[#2563EB]/15'
                    : ''
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="w-6 shrink-0 text-right font-mono text-[11px] text-[#8A92A0] tabular-nums dark:text-[#6B7280]">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <FolderOpen
                    className={`h-4 w-4 shrink-0 ${
                      item.status === 'scanning'
                        ? 'text-[#2563EB] dark:text-[#60A5FA]'
                        : item.status === 'done'
                          ? 'text-[#16A34A] dark:text-[#4ADE80]'
                          : !item.adapter
                            ? 'text-[#D97706] dark:text-[#FBBF24]'
                            : 'text-[#47505E] dark:text-[#9BA1AE]'
                    }`}
                  />
                  <div className="min-w-0">
                    <span className="block truncate font-mono font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                      {item.label}
                    </span>
                    {item.rootPath && (
                      <span className="block truncate font-mono text-[10px] text-[#47505E] dark:text-[#9BA1AE]">
                        {item.rootPath}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2.5 text-[11px] tabular-nums">
                  {item.status === 'queued' && !item.adapter && (
                    <button
                      type="button"
                      disabled={isScanning}
                      onClick={() => {
                        if (nativeSupported) {
                          onReconnectBatchItem(item.id);
                        } else {
                          setReconnectTargetId(item.id);
                          reconnectFileInputRef.current?.click();
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[#D97706]/50 bg-[#D97706]/10 px-2.5 py-1 text-[11px] font-semibold text-[#B45309] hover:bg-[#D97706]/20 disabled:opacity-45 dark:border-[#FBBF24]/45 dark:bg-[#F59E0B]/15 dark:text-[#FCD34D] dark:hover:bg-[#F59E0B]/25"
                    >
                      <Link2 className="h-3 w-3" />
                      Reconectar
                    </button>
                  )}
                  {item.status === 'queued' && item.adapter && (
                    <span className="font-medium text-[#47505E] dark:text-[#9BA1AE]">En espera</span>
                  )}
                  {item.status === 'scanning' && (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Analizando…
                    </span>
                  )}
                  {item.status === 'done' && (
                    <span className="font-medium text-[#16A34A] dark:text-[#4ADE80]">
                      Completada · {item.filesScanned} fotos ·{' '}
                      <strong className="font-semibold">
                        {item.matchesFound}{' '}
                        {item.matchesFound === 1 ? 'repuesto' : 'repuestos'}
                      </strong>
                    </span>
                  )}
                  {item.status === 'skipped' && (
                    <span className="font-medium text-[#D97706] dark:text-[#FBBF24]">
                      Omitida{item.note ? ` · ${item.note}` : ''}
                    </span>
                  )}
                  {item.status === 'error' && (
                    <span className="font-medium text-[#DC2626] dark:text-[#F87171]">
                      Error{item.note ? ` · ${item.note}` : ''}
                    </span>
                  )}
                  {item.status === 'cancelled' && (
                    <span className="font-medium text-[#47505E] dark:text-[#9BA1AE]">Cancelada</span>
                  )}

                  {item.status !== 'scanning' && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueuedBackup(item.id)}
                      aria-label={`Quitar ${item.label} de la cola`}
                      className="rounded p-1 text-[#8A92A0] transition-colors hover:bg-[#E2E5EC] hover:text-[#DC2626] dark:hover:bg-[#262930] dark:hover:text-[#F87171]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* Saved Batch Presets Panel (persisted in browser IndexedDB + portable JSON) */}
      <section className="space-y-3 rounded-xl border border-[#B6C5DC] bg-[#EFF3F8] p-4 dark:border-[#394356] dark:bg-[#242A36]">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <Bookmark className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
            <h2 className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              Lotes de carpetas guardados ({savedBatchPresets.length})
            </h2>
            <span className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
              · Reutiliza tus grupos de discos o carpetas de respaldo en futuras búsquedas
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {backupQueue.length === 0 && scannedBackupLabels.length > 0 && (
              <button
                type="button"
                disabled={isScanning}
                onClick={handleOpenSavePreset}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/40 bg-[#2563EB]/[0.06] px-2.5 py-1 text-[11px] font-semibold text-[#2563EB] hover:bg-[#2563EB]/12 disabled:opacity-45 whitespace-nowrap dark:border-[#3B82F6]/45 dark:bg-[#2563EB]/12 dark:text-[#60A5FA]"
              >
                <Save className="h-3 w-3" />
                Guardar carpetas actuales ({scannedBackupLabels.length})
              </button>
            )}
            <button
              type="button"
              disabled={isScanning}
              onClick={() => importPresetInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 text-[11px] font-medium text-[#14171F] hover:border-[#2563EB]/45 hover:text-[#2563EB] disabled:opacity-45 whitespace-nowrap dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:border-[#60A5FA]/45 dark:hover:text-[#60A5FA]"
            >
              <Upload className="h-3 w-3" />
              Importar lote (.json)
            </button>
          </div>
        </div>

        {showSavePresetForm && backupQueue.length === 0 && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleConfirmSavePreset();
            }}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-[#2563EB]/30 bg-[#2563EB]/[0.05] px-3 py-2 dark:border-[#3B82F6]/35 dark:bg-[#2563EB]/10"
          >
            <label
              htmlFor="batch-preset-name-alt"
              className="text-xs font-medium text-[#14171F] whitespace-nowrap dark:text-[#F1F3F5]"
            >
              Nombre del lote:
            </label>
            <input
              id="batch-preset-name-alt"
              type="text"
              autoFocus
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              placeholder="Ej. Discos respaldo casa"
              className="min-w-[180px] flex-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2.5 py-1 text-xs text-[#14171F] focus:border-[#2563EB] focus:outline-none dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-md bg-[#2563EB] px-3 py-1 text-xs font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap"
            >
              <Save className="h-3 w-3" />
              Guardar
            </button>
            <button
              type="button"
              onClick={() => setShowSavePresetForm(false)}
              className="rounded-md px-2 py-1 text-xs text-[#47505E] hover:text-[#14171F] dark:text-[#9BA1AE]"
            >
              Cancelar
            </button>
          </form>
        )}

        {savedBatchPresets.length === 0 ? (
          <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
            Aún no hay lotes guardados. Añade varias carpetas a la cola y pulsa{' '}
            <strong className="text-[#14171F] dark:text-[#E2E6EE]">Guardar lote</strong> para
            recuperarlas en un clic en próximas sesiones.
          </p>
        ) : (
          <ul className="divide-y divide-[#C8D4E6] overflow-hidden rounded-lg border border-[#C8D4E6] bg-[#F4F7FB] dark:divide-[#343D4E] dark:border-[#343D4E] dark:bg-[#1D222D]">
            {savedBatchPresets.map((preset) => {
              const directHandles = preset.folders.filter((f) => Boolean(f.handle)).length;
              const dateLabel = new Date(preset.savedAt).toLocaleDateString('es-ES', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              });
              return (
                <li
                  key={preset.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                        {preset.name}
                      </span>
                      <span className="font-mono text-[11px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                        {preset.folders.length}{' '}
                        {preset.folders.length === 1 ? 'carpeta' : 'carpetas'} · {dateLabel}
                      </span>
                      {directHandles > 0 && (
                        <span className="text-[10px] font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                          · Acceso directo ({directHandles}/{preset.folders.length})
                        </span>
                      )}
                    </div>
                    <p className="truncate font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                      {preset.folders.map((f) => f.label).join('  ·  ')}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isScanning}
                      onClick={() => onLoadBatchPreset(preset.id)}
                      className="inline-flex items-center gap-1 rounded-md bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-45 whitespace-nowrap"
                    >
                      <FolderOpen className="h-3 w-3" />
                      Cargar en cola
                    </button>
                    <button
                      type="button"
                      onClick={() => onExportBatchPreset(preset.id)}
                      title="Exportar lista de carpetas como archivo .json"
                      className="inline-flex items-center gap-1 rounded-md border border-[#C1C9D6] bg-[#E6EBF1] px-2 py-1 text-[11px] font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#E2E6EE] dark:hover:bg-[#23262D]"
                    >
                      <Download className="h-3 w-3" />
                      .json
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteBatchPreset(preset.id)}
                      aria-label={`Eliminar lote ${preset.name}`}
                      className="rounded-md p-1 text-[#8A92A0] transition-colors hover:bg-[#E2E5EC] hover:text-[#DC2626] dark:hover:bg-[#262930] dark:hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {sameFolderWarning && (
        <div
          role="alert"
          className="space-y-3 rounded-xl border border-[#D97706]/50 bg-[#D97706]/[0.08] px-4 py-4 text-xs dark:border-[#F59E0B]/45 dark:bg-[#F59E0B]/10"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706] dark:text-[#FBBF24]" />
              <div className="space-y-1">
                <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Aviso: has seleccionado la misma carpeta que en el Paso 1
                </p>
                <p className="leading-relaxed text-[#47505E] dark:text-[#D5D9E2]">
                  La carpeta{' '}
                  <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                    {sameFolderWarning.label}
                  </strong>{' '}
                  coincide con la carpeta principal que ya analizaste (
                  <span className="font-mono">{primaryDisplayPath ?? primaryLabel}</span>). Para
                  buscar repuestos sanos debes elegir{' '}
                  <strong>otro disco duro o una carpeta de copia de seguridad distinta</strong>.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissSameFolderWarning}
              aria-label="Cerrar aviso"
              className="rounded p-1 text-[#47505E] hover:bg-[#E2E5EC] dark:text-[#9BA1AE] dark:hover:bg-[#262930]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 pl-6">
            <button
              type="button"
              onClick={() => {
                onDismissSameFolderWarning();
                if (nativeSupported) {
                  onSelectNativeBackup();
                } else {
                  fileInputRef.current?.click();
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Elegir otro disco / carpeta
            </button>

            {!sameFolderWarning.exactOsMatch && (
              <button
                type="button"
                onClick={onForceScanSameFolder}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#47505E] hover:text-[#14171F] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
              >
                Es otro disco distinto, analizar igualmente
              </button>
            )}
          </div>
        </div>
      )}

      {errorBanner && (
        <div className="flex items-start gap-3 rounded-xl border border-[#DC2626]/40 bg-[#DC2626]/5 px-4 py-3 text-xs text-[#DC2626] dark:border-[#DC2626]/50 dark:bg-[#DC2626]/10 dark:text-[#FCA5A5]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{errorBanner}</p>
        </div>
      )}

      {/* Live Progress */}
      {isScanning && (
        <section className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              {isBatchRunning && backupQueue.length > 0 && (
                <p className="text-[11px] font-semibold text-[#2563EB] tabular-nums dark:text-[#60A5FA]">
                  Lote en curso · Carpeta{' '}
                  {activeBatchIndex >= 0 ? activeBatchIndex + 1 : completedBatchCount + 1} de{' '}
                  {backupQueue.length}
                </p>
              )}
              <p className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                {progress.message || 'Preparando siguiente carpeta del lote…'}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#47505E] dark:text-[#9BA1AE] tabular-nums">
                <span>
                  {progress.current} / {progress.total} ({progressPct}%)
                </span>
                <span aria-hidden="true">·</span>
                <span>{progress.healthyCount} sanas evaluadas</span>
                <span aria-hidden="true">·</span>
                <span className="font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                  {progress.matchesFoundLive} repuestos encontrados en este disco
                </span>
                {progress.filesPerSec != null && progress.filesPerSec >= 0.2 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {progress.filesPerSec >= 10
                        ? `${Math.round(progress.filesPerSec)} fotos/s`
                        : `${progress.filesPerSec.toFixed(1).replace('.', ',')} fotos/s`}
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <ScanCountdown
                phase={progress.phase}
                etaFinishAtMs={progress.etaFinishAtMs}
                etaConfidence={progress.etaConfidence}
                current={progress.current}
                total={progress.total}
                scopeLabel={isBatchRunning && backupQueue.length > 1 ? 'Carpeta actual' : undefined}
              />
              <button
                type="button"
                onClick={onCancelScan}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:text-[#F1F3F5]"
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

      {/* Two-Column Live Status: Found Replacements Alerts vs Still Uncovered Problems */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Live Alerts of Found Healthy Replacements */}
        <div className="space-y-3 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#282B33] dark:bg-[#1A1C20] lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#C1C9D6] pb-3 dark:border-[#282B33]">
            <div className="flex items-center gap-2">
              <BellRing className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
              <h2 className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                Avisos de posibles repuestos sanos ({activeMatches.length})
              </h2>
            </div>

            {activeMatches.length > 0 && (
              <button
                type="button"
                disabled={isScanning}
                title={
                  isScanning
                    ? 'Espera a que termine el análisis de la carpeta para comparar sin perder repuestos'
                    : undefined
                }
                onClick={onOpenReplacementsView}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#2563EB] hover:underline disabled:cursor-not-allowed disabled:text-[#8A92A0] disabled:no-underline dark:text-[#60A5FA] dark:disabled:text-[#6B7280]"
              >
                {isScanning
                  ? 'Comparar disponible al terminar el análisis…'
                  : 'Comparar todos lado a lado'}
                {!isScanning && <ArrowRight className="h-3.5 w-3.5" />}
              </button>
            )}
          </div>

          {activeMatches.length === 0 ? (
            <p className="py-8 text-center text-xs text-[#47505E] dark:text-[#9BA1AE]">
              {isScanning
                ? 'Analizando carpeta de repuesto… Los repuestos sanos irán apareciendo aquí conforme se encuentren.'
                : 'Cuando selecciones un segundo disco y aparezca una foto sana que coincida con alguna foto dañada del Paso 1, te avisaremos aquí al instante.'}
            </p>
          ) : (
            <ul className="divide-y divide-[#C1C9D6] dark:divide-[#262930]">
              {activeMatches.map((m) => (
                <li
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="h-11 w-14 shrink-0 overflow-hidden rounded border border-[#C1C9D6] bg-[#181A1F] dark:border-[#2E323C]">
                      {m.replacementPhoto.thumbnailUrl ? (
                        <img
                          src={m.replacementPhoto.thumbnailUrl}
                          alt={m.replacementPhoto.name}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0 space-y-0.5 text-xs">
                      <p className="truncate font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                        Posible repuesto para{' '}
                        <span className="font-mono">{m.problemPhoto.name}</span>
                      </p>
                      <p className="truncate font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                        [{m.backupSourceLabel}] {m.replacementPhoto.relativePath}
                      </p>
                      <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE] tabular-nums">
                        <span className="font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                          Sana
                        </span>
                        {' · '}
                        {formatMatchMethodLabel(m.matchMethod)}
                        {m.hammingDistance !== null ? ` (Δ ${m.hammingDistance})` : ''}
                        {' · '}
                        {formatResolutionCompact(
                          m.replacementPhoto.width,
                          m.replacementPhoto.height
                        )}{' '}
                        · {formatBytes(m.replacementPhoto.size)}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isScanning}
                    title={
                      isScanning
                        ? 'Espera a que termine el análisis de la carpeta para comparar sin perder repuestos'
                        : undefined
                    }
                    onClick={() => onInspectReplacement(m.id)}
                    className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-[#E2E5EC] disabled:text-[#47505E] whitespace-nowrap shrink-0 dark:disabled:bg-[#262930] dark:disabled:text-[#8A92A0]"
                  >
                    Comparar
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Right: Remaining Uncovered Problem Photos */}
        <div className="space-y-3 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#282B33] dark:bg-[#1A1C20] lg:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-[#C1C9D6] pb-3 dark:border-[#282B33]">
            <h2 className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              Errores aún sin repuesto ({uncoveredProblems.length} / {problemPhotos.length})
            </h2>
          </div>

          {uncoveredProblems.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center text-xs text-[#16A34A] dark:text-[#4ADE80]">
              <CheckCircle2 className="h-6 w-6" />
              <p className="font-semibold">
                ¡Todas las fotos con errores ya tienen al menos un repuesto sano candidato!
              </p>
            </div>
          ) : (
            <ul className="max-h-[420px] divide-y divide-[#C1C9D6] overflow-y-auto dark:divide-[#262930]">
              {uncoveredProblems.map((p) => (
                <li key={p.id} className="py-2.5 text-xs">
                  <p className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                    {p.relativePath}
                  </p>
                  <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                    <span
                      className={
                        p.health === 'dañada'
                          ? 'font-semibold text-[#DC2626] dark:text-[#F87171]'
                          : 'font-semibold text-[#D97706] dark:text-[#FBBF24]'
                      }
                    >
                      {formatHealthLabel(p.health)}
                    </span>
                    {' · '}
                    {primaryErrorReason(p.findings)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
