import {
  AlertTriangle,
  FlaskConical,
  FolderOpen,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { isEmbeddedIframe, supportsDirectoryPicker } from '../engine/fsAdapter';
import {
  DirectoryAdapter,
  IMPORT_FROM_MI_DIR,
  QUARANTINE_LAB_DIR,
  QUARANTINE_MI_DIR,
  ScanConfig,
  ScanProgress,
} from '../engine/types';

interface FolderSetupViewProps {
  labAdapter: DirectoryAdapter | null;
  miAdapter: DirectoryAdapter | null;
  config: ScanConfig;
  progress: ScanProgress;
  pickerError: string | null;
  hasResults: boolean;
  onPickLab: () => void;
  onPickMi: () => void;
  onLoadSimulation: () => void;
  onUpdateConfig: (patch: Partial<ScanConfig>) => void;
  onStartScan: () => void;
  onCancelScan: () => void;
  onOpenDecisionQueue: () => void;
  onOpenTable: () => void;
  pendingCount: number;
}

export function FolderSetupView({
  labAdapter,
  miAdapter,
  config,
  progress,
  pickerError,
  hasResults,
  onPickLab,
  onPickMi,
  onLoadSimulation,
  onUpdateConfig,
  onStartScan,
  onCancelScan,
  onOpenDecisionQueue,
  onOpenTable,
  pendingCount,
}: FolderSetupViewProps) {
  const apiSupported = supportsDirectoryPicker();
  const inIframe = isEmbeddedIframe();
  const isScanning =
    progress.phase === 'listing' ||
    progress.phase === 'analyzing_lab' ||
    progress.phase === 'analyzing_mi' ||
    progress.phase === 'matching';

  const progressPct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  return (
    <div className="mx-auto max-w-[1200px] space-y-8 px-4 py-8 sm:px-6">
      {/* Intro heading */}
      <section className="flex flex-col justify-between gap-4 border-b border-[#E2E5EC] pb-6 dark:border-[#262930] md:flex-row md:items-end">
        <div className="max-w-2xl space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-[#14171F] sm:text-3xl dark:text-[#F1F3F5]">
            Comparador de fotos · Recuperación LAB vs MI
          </h1>
          <p className="text-sm leading-relaxed text-[#5A6270] dark:text-[#9BA1AE]">
            Audita localmente la recuperación de laboratorio frente a tu copia previa sin subir
            archivos ni utilizar base de datos. Cada imagen se verifica por decodificación,
            marcadores binarios de cierre, estructura RAW y detección de bandas horizontales grises.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={isScanning}
            onClick={onLoadSimulation}
            className="inline-flex items-center gap-2 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-4 py-2 text-xs font-medium text-[#14171F] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F1F3F7] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
          >
            <FlaskConical className="h-3.5 w-3.5" />
            Cargar simulación de prueba
          </button>
          <button
            type="button"
            disabled={!labAdapter || !miAdapter || isScanning}
            onClick={onStartScan}
            className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {hasResults ? <RefreshCw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {hasResults ? 'Volver a escanear' : 'Iniciar análisis'}
          </button>
        </div>
      </section>

      {/* Capability notice if browser doesn't support File System Access API or inside iframe */}
      {(!apiSupported || inIframe) && (
        <div className="flex items-start gap-3 rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] px-4 py-3 text-xs text-[#5A6270] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#9BA1AE]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706] dark:text-[#F59E0B]" />
          <div className="space-y-1">
            {!apiSupported ? (
              <p>
                Tu navegador actual no expone{' '}
                <span className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                  showDirectoryPicker
                </span>
                . Para carpetas reales del disco abre esta aplicación en Chrome o Edge de
                escritorio; mientras tanto puedes usar{' '}
                <strong className="text-[#14171F] dark:text-[#F1F3F5]">
                  Cargar simulación de prueba
                </strong>{' '}
                para probar todas las reglas de recuperación y cuarentena.
              </p>
            ) : (
              <p>
                Si el navegador restringe{' '}
                <span className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                  showDirectoryPicker
                </span>{' '}
                dentro de un marco embebido, abre la aplicación en una pestaña independiente para
                acceder a tus carpetas locales, o pulsa{' '}
                <strong className="text-[#14171F] dark:text-[#F1F3F5]">
                  Cargar simulación de prueba
                </strong>{' '}
                para verificar todo el motor ahora mismo.
              </p>
            )}
          </div>
        </div>
      )}

      {pickerError && (
        <div className="flex items-start gap-3 rounded-xl border border-[#DC2626]/40 bg-[#DC2626]/5 px-4 py-3 text-xs text-[#DC2626] dark:border-[#DC2626]/50 dark:bg-[#DC2626]/10 dark:text-[#FCA5A5]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{pickerError}</p>
        </div>
      )}

      {/* 2-Column Folder Pickers (Single-elevation flat cards, equal height) */}
      <section className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-2">
        {/* LAB Folder */}
        <div className="flex flex-col justify-between rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-6 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-[#5A6270] dark:text-[#9BA1AE]">
                  Carpeta principal · Intocable
                </p>
                <h2 className="mt-1 text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Carpeta LAB (Recuperación)
                </h2>
              </div>
              <ShieldCheck className="h-5 w-5 shrink-0 text-[#16A34A] dark:text-[#4ADE80]" />
            </div>

            <p className="text-xs leading-relaxed text-[#5A6270] dark:text-[#9BA1AE]">
              Nunca se borra ningún archivo de LAB. Las fotos dañadas o miniaturas que decidas
              sustituir se mueven primero a{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                LAB/{QUARANTINE_LAB_DIR}/
              </span>{' '}
              (omitida automáticamente al volver a escanear). Las fotos exclusivas de MI se
              importan en{' '}
              <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                LAB/{IMPORT_FROM_MI_DIR}/
              </span>
              .
            </p>
          </div>

          <div className="mt-6 space-y-3 border-t border-[#E2E5EC] pt-4 dark:border-[#282B33]">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-[#5A6270] dark:text-[#9BA1AE]">Selección actual</span>
              <span className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                {labAdapter ? labAdapter.label : 'Sin seleccionar'}
              </span>
            </div>
            <button
              type="button"
              disabled={isScanning}
              onClick={onPickLab}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-4 py-2.5 text-xs font-semibold text-[#14171F] transition-colors hover:bg-[#ECEFF4] disabled:opacity-50 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <FolderOpen className="h-4 w-4" />
              {labAdapter ? 'Cambiar carpeta LAB' : 'Seleccionar carpeta LAB'}
            </button>
          </div>
        </div>

        {/* MI Folder */}
        <div className="flex flex-col justify-between rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-6 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-[#5A6270] dark:text-[#9BA1AE]">
                  Copia de respaldo · Referencia
                </p>
                <h2 className="mt-1 text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                  Carpeta MI (Copia previa)
                </h2>
              </div>
              <FolderOpen className="h-5 w-5 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
            </div>

            <p className="text-xs leading-relaxed text-[#5A6270] dark:text-[#9BA1AE]">
              {config.mode === 'copiar' ? (
                <>
                  En <strong className="text-[#14171F] dark:text-[#F1F3F5]">Modo Copiar</strong>{' '}
                  (activo por defecto) la carpeta MI permanece intacta: solo se leen archivos para
                  comparar, sustituir copias malas en LAB o traer fotos que faltan.
                </>
              ) : (
                <>
                  En <strong className="text-[#14171F] dark:text-[#F1F3F5]">Modo Mover</strong> los
                  descartes y copias procesadas de MI se apartan automáticamente a{' '}
                  <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                    MI/{QUARANTINE_MI_DIR}/
                  </span>{' '}
                  (carpeta omitida en futuros escaneos).
                </>
              )}
            </p>
          </div>

          <div className="mt-6 space-y-3 border-t border-[#E2E5EC] pt-4 dark:border-[#282B33]">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-[#5A6270] dark:text-[#9BA1AE]">Selección actual</span>
              <span className="truncate font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                {miAdapter ? miAdapter.label : 'Sin seleccionar'}
              </span>
            </div>
            <button
              type="button"
              disabled={isScanning}
              onClick={onPickMi}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-4 py-2.5 text-xs font-semibold text-[#14171F] transition-colors hover:bg-[#ECEFF4] disabled:opacity-50 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <FolderOpen className="h-4 w-4" />
              {miAdapter ? 'Cambiar carpeta MI' : 'Seleccionar carpeta MI'}
            </button>
          </div>
        </div>
      </section>

      {/* Progress / Scan Feedback */}
      {progress.phase !== 'idle' && (
        <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-5 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                {progress.message}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
                {progress.total > 0 && (
                  <span>
                    Progreso: {progress.current} / {progress.total} ({progressPct}%)
                  </span>
                )}
                {progress.skippedQuarantineLab > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Omitidas en {QUARANTINE_LAB_DIR}:{' '}
                      <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                        {progress.skippedQuarantineLab}
                      </strong>
                    </span>
                  </>
                )}
                {progress.skippedQuarantineMi > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Omitidas en {QUARANTINE_MI_DIR}:{' '}
                      <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                        {progress.skippedQuarantineMi}
                      </strong>
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {isScanning ? (
                <button
                  type="button"
                  onClick={onCancelScan}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                >
                  <X className="h-3.5 w-3.5" />
                  Cancelar
                </button>
              ) : (
                progress.phase === 'done' && (
                  <>
                    {pendingCount > 0 && (
                      <button
                        type="button"
                        onClick={onOpenDecisionQueue}
                        className="rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap shrink-0"
                      >
                        Revisar {pendingCount} pausadas
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onOpenTable}
                      className="rounded-lg border border-[#E2E5EC] px-3.5 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap shrink-0"
                    >
                      Ver tabla comparativa
                    </button>
                  </>
                )
              )}
            </div>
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

      {/* Analysis & Matching Configuration */}
      <section className="space-y-5 border-t border-[#E2E5EC] pt-6 dark:border-[#262930]">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-[#5A6270] dark:text-[#9BA1AE]" />
          <h3 className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            Criterios de diagnóstico y agrupación
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {/* Match by filename toggle */}
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={config.matchByFilename}
              onChange={(e) => onUpdateConfig({ matchByFilename: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-[#CBD2DC] accent-[#2563EB]"
            />
            <span className="space-y-0.5 text-xs">
              <span className="block font-medium text-[#14171F] dark:text-[#F1F3F5]">
                Agrupar también por nombre
              </span>
              <span className="block text-[#5A6270] dark:text-[#9BA1AE]">
                Opcional tras SHA-256, dHash y mitad superior (útil si LAB falló al decodificar).
              </span>
            </span>
          </label>

          {/* dHash threshold */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="dhash-threshold"
                className="font-medium text-[#14171F] dark:text-[#F1F3F5]"
              >
                Tolerancia dHash (bits)
              </label>
              <span className="font-mono tabular-nums text-[#5A6270] dark:text-[#9BA1AE]">
                ≤ {config.maxDHashDistance} / 64
              </span>
            </div>
            <input
              id="dhash-threshold"
              type="range"
              min={2}
              max={18}
              step={1}
              value={config.maxDHashDistance}
              onChange={(e) => onUpdateConfig({ maxDHashDistance: Number(e.target.value) })}
              className="w-full accent-[#2563EB]"
            />
            <p className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
              Distancia Hamming máxima para fotos similares o recomprimidas.
            </p>
          </div>

          {/* Flat band threshold */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="flat-band-threshold"
                className="font-medium text-[#14171F] dark:text-[#F1F3F5]"
              >
                Umbral franja plana/gris
              </label>
              <span className="font-mono tabular-nums text-[#5A6270] dark:text-[#9BA1AE]">
                ≥ {config.flatBandMinPercent}%
              </span>
            </div>
            <input
              id="flat-band-threshold"
              type="range"
              min={6}
              max={40}
              step={2}
              value={config.flatBandMinPercent}
              onChange={(e) => onUpdateConfig({ flatBandMinPercent: Number(e.target.value) })}
              className="w-full accent-[#2563EB]"
            />
            <p className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
              Altura mínima de banda horizontal uniforme para marcar como sospechosa.
            </p>
          </div>

          {/* Thumbnail detection ratio */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label
                htmlFor="thumb-ratio"
                className="font-medium text-[#14171F] dark:text-[#F1F3F5]"
              >
                Alerta de posible miniatura
              </label>
              <span className="font-mono tabular-nums text-[#5A6270] dark:text-[#9BA1AE]">
                MI ≥ {config.thumbnailResolutionRatio.toFixed(2)}× px
              </span>
            </div>
            <input
              id="thumb-ratio"
              type="range"
              min={1.1}
              max={2.5}
              step={0.05}
              value={config.thumbnailResolutionRatio}
              onChange={(e) =>
                onUpdateConfig({ thumbnailResolutionRatio: Number(e.target.value) })
              }
              className="w-full accent-[#2563EB]"
            />
            <p className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
              Pausa si LAB está sana pero MI supera este factor de resolución o peso.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
