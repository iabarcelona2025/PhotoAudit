import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  EyeOff,
  FileWarning,
  Maximize2,
  Minimize2,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import {
  formatAlertLabel,
  formatBytes,
  formatDecisionLabel,
  formatHealthLabel,
  formatMatchMethodLabel,
  formatResolution,
} from '../engine/format';
import { computeLocalForensicOpinion } from '../engine/matcher';
import {
  ComparisonGroup,
  DecisionAction,
  DirectoryAdapter,
  HealthStatus,
  OperationMode,
  PhotoFileRecord,
  QUARANTINE_LAB_DIR,
  QUARANTINE_MI_DIR,
} from '../engine/types';

interface DecisionStudioViewProps {
  groups: ComparisonGroup[];
  activeGroupId: string | null;
  onSelectGroup: (groupId: string) => void;
  labAdapter: DirectoryAdapter | null;
  miAdapter: DirectoryAdapter | null;
  mode: OperationMode;
  busyGroupId: string | null;
  onDecide: (group: ComparisonGroup, action: DecisionAction) => Promise<void>;
  onImportMiOnly: (group: ComparisonGroup) => Promise<void>;
  onGoToTable: () => void;
}

/**
 * Extracts embedded JPEG preview if file is RAW, else returns raw blob for full-res display.
 */
async function loadDisplayObjectUrl(
  adapter: DirectoryAdapter | null,
  record: PhotoFileRecord | null
): Promise<string | null> {
  if (!adapter || !record) return null;
  try {
    if (record.format === 'RAW-TIFF' || record.format === 'RAW-MP4') {
      const buf = await adapter.readFileBuffer(record.relativePath);
      const bytes = new Uint8Array(buf);
      let bestStart = -1;
      let bestEnd = -1;
      let bestLen = 0;
      const maxScan = Math.min(bytes.length - 4, 24 * 1024 * 1024);
      for (let i = 12; i < maxScan; i++) {
        if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
          const m = bytes[i + 3];
          if ((m >= 0xe0 && m <= 0xef) || m === 0xdb || m === 0xc0 || m === 0xc4 || m === 0xfe) {
            const searchEnd = Math.min(bytes.length - 1, i + 12 * 1024 * 1024);
            for (let j = i + 4; j < searchEnd; j++) {
              if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
                const len = j + 2 - i;
                if (len > bestLen && len >= 1024) {
                  bestLen = len;
                  bestStart = i;
                  bestEnd = j + 2;
                }
                i = j + 1;
                break;
              }
            }
          }
        }
      }
      if (bestStart >= 0 && bestEnd > bestStart) {
        const previewBlob = new Blob([bytes.slice(bestStart, bestEnd)], { type: 'image/jpeg' });
        return URL.createObjectURL(previewBlob);
      }
      return record.thumbnailUrl;
    }

    const blob = await adapter.readFileBlob(record.relativePath);
    return URL.createObjectURL(blob);
  } catch {
    return record.thumbnailUrl;
  }
}

function healthTextColor(health: HealthStatus): string {
  if (health === 'sana') return 'text-[#16A34A] dark:text-[#4ADE80]';
  if (health === 'sospechosa') return 'text-[#D97706] dark:text-[#FBBF24]';
  return 'text-[#DC2626] dark:text-[#F87171]';
}

function RowProfileChart({
  lab,
  mi,
}: {
  lab: PhotoFileRecord | null;
  mi: PhotoFileRecord | null;
}) {
  const labProfile = lab?.bandAnalysis?.profile ?? [];
  const miProfile = mi?.bandAnalysis?.profile ?? [];
  if (labProfile.length === 0 && miProfile.length === 0) return null;

  const w = 360;
  const h = 110;
  const maxStd = 75;

  const buildPath = (profile: typeof labProfile) => {
    if (profile.length === 0) return '';
    return profile
      .map((pt, idx) => {
        const x = (idx / Math.max(1, profile.length - 1)) * w;
        const clamped = Math.min(maxStd, pt.stdDev);
        const y = h - (clamped / maxStd) * (h - 14) - 6;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[#14171F] dark:text-[#F1F3F5]">
          Perfil de detalle horizontal (0 % arriba → 100 % abajo)
        </span>
        <span className="text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
          Varianza cercana a 0 indica franja plana/gris
        </span>
      </div>

      <div className="overflow-hidden rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] p-3 dark:border-[#282B33] dark:bg-[#121316]">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="h-28 w-full"
          role="img"
          aria-label="Gráfico comparativo de varianza horizontal por filas entre LAB y MI"
        >
          {/* Highlight LAB flat band regions */}
          {labProfile.map((pt, idx) => {
            if (!pt.isFlatBand) return null;
            const binW = w / Math.max(1, labProfile.length);
            return (
              <rect
                key={`flat-${idx}`}
                x={idx * binW}
                y={0}
                width={binW + 0.8}
                height={h}
                fill="rgba(220, 38, 38, 0.18)"
              />
            );
          })}

          {/* Baseline grid */}
          <line x1={0} y1={h - 6} x2={w} y2={h - 6} stroke="currentColor" strokeOpacity={0.14} />
          <line x1={0} y1={h / 2} x2={w} y2={h / 2} stroke="currentColor" strokeOpacity={0.08} strokeDasharray="3 3" />

          {/* MI curve */}
          {miProfile.length > 0 && (
            <path
              d={buildPath(miProfile)}
              fill="none"
              stroke="#2563EB"
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
          )}

          {/* LAB curve */}
          {labProfile.length > 0 && (
            <path
              d={buildPath(labProfile)}
              fill="none"
              stroke="#F59E0B"
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
          )}
        </svg>

        <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-[#F59E0B]" />
            LAB (varianza por fila)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3 bg-[#2563EB]" />
            MI (varianza por fila)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-3 bg-[#DC2626]/30" />
            Zona detectada como banda plana/gris en LAB
          </span>
        </div>
      </div>
    </div>
  );
}

export function DecisionStudioView({
  groups,
  activeGroupId,
  onSelectGroup,
  labAdapter,
  miAdapter,
  mode,
  busyGroupId,
  onDecide,
  onImportMiOnly,
  onGoToTable,
}: DecisionStudioViewProps) {
  const [includeSkipped, setIncludeSkipped] = useState(false);
  const [viewMode, setViewMode] = useState<'side_by_side' | 'curtain'>('side_by_side');
  const [zoom100, setZoom100] = useState(false);
  const [curtainPos, setCurtainPos] = useState(50);
  const [showForensicPanel, setShowForensicPanel] = useState(true);
  const [labUrl, setLabUrl] = useState<string | null>(null);
  const [miUrl, setMiUrl] = useState<string | null>(null);

  const queue = useMemo(() => {
    return groups.filter(
      (g) =>
        g.requiresDecision &&
        (g.decision === 'pending' || (includeSkipped && g.decision === 'skipped'))
    );
  }, [groups, includeSkipped]);

  const activeGroup = useMemo(() => {
    if (activeGroupId) {
      const exact = groups.find((g) => g.id === activeGroupId);
      if (exact) return exact;
    }
    return queue[0] ?? null;
  }, [activeGroupId, groups, queue]);

  const queueIndex = activeGroup ? queue.findIndex((g) => g.id === activeGroup.id) : -1;

  // Load full-resolution previews for the currently inspected pair
  useEffect(() => {
    let cancelled = false;
    const urlsToRevoke: string[] = [];

    async function load() {
      setLabUrl(activeGroup?.lab?.thumbnailUrl ?? null);
      setMiUrl(activeGroup?.mi?.thumbnailUrl ?? null);

      const [nextLab, nextMi] = await Promise.all([
        loadDisplayObjectUrl(labAdapter, activeGroup?.lab ?? null),
        loadDisplayObjectUrl(miAdapter, activeGroup?.mi ?? null),
      ]);

      if (cancelled) {
        if (nextLab && nextLab.startsWith('blob:')) URL.revokeObjectURL(nextLab);
        if (nextMi && nextMi.startsWith('blob:')) URL.revokeObjectURL(nextMi);
        return;
      }
      if (nextLab && nextLab.startsWith('blob:')) urlsToRevoke.push(nextLab);
      if (nextMi && nextMi.startsWith('blob:')) urlsToRevoke.push(nextMi);

      setLabUrl(nextLab ?? activeGroup?.lab?.thumbnailUrl ?? null);
      setMiUrl(nextMi ?? activeGroup?.mi?.thumbnailUrl ?? null);
    }

    load();
    return () => {
      cancelled = true;
      for (const u of urlsToRevoke) URL.revokeObjectURL(u);
    };
  }, [activeGroup?.id, activeGroup?.lab?.relativePath, activeGroup?.mi?.relativePath, labAdapter, miAdapter]);

  const opinion = useMemo(
    () => (activeGroup ? computeLocalForensicOpinion(activeGroup) : null),
    [activeGroup]
  );

  const isBusy = activeGroup ? busyGroupId === activeGroup.id : false;

  // Keyboard shortcuts for rapid review
  useEffect(() => {
    if (!activeGroup || isBusy) return;
    const canPairDecide = Boolean(activeGroup.lab && activeGroup.mi);

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (canPairDecide && e.key === '1') {
        e.preventDefault();
        void onDecide(activeGroup, 'replace_lab');
      } else if (canPairDecide && e.key === '2') {
        e.preventDefault();
        void onDecide(activeGroup, 'keep_lab');
      } else if (canPairDecide && e.key === '3') {
        e.preventDefault();
        void onDecide(activeGroup, 'untouched');
      } else if (canPairDecide && e.key === '4') {
        e.preventDefault();
        void onDecide(activeGroup, 'skip');
      } else if (e.key === 'ArrowRight' && queue.length > 1 && queueIndex >= 0) {
        e.preventDefault();
        onSelectGroup(queue[(queueIndex + 1) % queue.length].id);
      } else if (e.key === 'ArrowLeft' && queue.length > 1 && queueIndex >= 0) {
        e.preventDefault();
        onSelectGroup(queue[(queueIndex - 1 + queue.length) % queue.length].id);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeGroup, isBusy, onDecide, onSelectGroup, queue, queueIndex]);

  const skippedCount = useMemo(
    () => groups.filter((g) => g.requiresDecision && g.decision === 'skipped').length,
    [groups]
  );

  if (!activeGroup) {
    return (
      <div className="mx-auto max-w-[960px] px-4 py-14 text-center sm:px-6">
        <div className="mx-auto max-w-md space-y-4 rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-8 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <ShieldCheck className="mx-auto h-9 w-9 text-[#16A34A] dark:text-[#4ADE80]" />
          <h2 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            {groups.length === 0
              ? 'Aún no hay análisis en curso'
              : 'No quedan decisiones pausadas pendientes'}
          </h2>
          <p className="text-sm text-[#5A6270] dark:text-[#9BA1AE]">
            {groups.length === 0
              ? 'Selecciona las carpetas LAB y MI (o carga la simulación) para iniciar la auditoría.'
              : skippedCount > 0
                ? `Has revisado todos los conflictos activos. Quedan ${skippedCount} casos saltados que puedes reabrir ahora o consultar en la tabla.`
                : 'Todos los casos con LAB dañada, sospechosa o posible miniatura ya han sido resueltos.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {skippedCount > 0 && (
              <button
                type="button"
                onClick={() => setIncludeSkipped(true)}
                className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
              >
                Revisar {skippedCount} saltados
              </button>
            )}
            <button
              type="button"
              onClick={onGoToTable}
              className="rounded-lg border border-[#E2E5EC] px-4 py-2 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#323640] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              Ir a la tabla comparativa
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { lab, mi } = activeGroup;
  const bothPresent = Boolean(lab && mi);
  const resDelta =
    lab && mi && lab.width > 0 && lab.height > 0 && mi.width > 0 && mi.height > 0
      ? (mi.width * mi.height) / (lab.width * lab.height)
      : null;
  const sizeDelta = lab && mi && lab.size > 0 ? mi.size / lab.size : null;

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6">
      {/* Studio header bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E2E5EC] pb-4 dark:border-[#262930]">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
            <span className="font-mono font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              {activeGroup.id}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatAlertLabel(activeGroup.alertKind)}</span>
            <span aria-hidden="true">·</span>
            <span>{formatMatchMethodLabel(activeGroup.matchMethod)}</span>
            {activeGroup.hammingDistance !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">dHash Δ {activeGroup.hammingDistance}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>Estado: {formatDecisionLabel(activeGroup.decision)}</span>
          </div>
          <h2 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            {activeGroup.alertSummary}
          </h2>
        </div>

        {/* Queue navigation & viewer controls */}
        <div className="flex flex-wrap items-center gap-2">
          {skippedCount > 0 && (
            <label className="mr-2 inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#5A6270] dark:text-[#9BA1AE]">
              <input
                type="checkbox"
                checked={includeSkipped}
                onChange={(e) => setIncludeSkipped(e.target.checked)}
                className="accent-[#2563EB]"
              />
              Incluir saltados ({skippedCount})
            </label>
          )}

          {bothPresent && (
            <div className="inline-flex rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] p-0.5 dark:border-[#282B33] dark:bg-[#121316]">
              <button
                type="button"
                onClick={() => setViewMode('side_by_side')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  viewMode === 'side_by_side'
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                Lado a lado
              </button>
              <button
                type="button"
                onClick={() => setViewMode('curtain')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                  viewMode === 'curtain'
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#5A6270] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Cortina
              </button>
            </div>
          )}

          {viewMode === 'side_by_side' && (
            <button
              type="button"
              onClick={() => setZoom100((z) => !z)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F1F3F7] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              {zoom100 ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              {zoom100 ? 'Ajustar' : 'Zoom 100 %'}
            </button>
          )}

          {queue.length > 0 && (
            <div className="inline-flex items-center gap-1 pl-2 text-xs tabular-nums">
              <button
                type="button"
                disabled={queue.length <= 1}
                onClick={() => {
                  const idx = queueIndex >= 0 ? queueIndex : 0;
                  onSelectGroup(queue[(idx - 1 + queue.length) % queue.length].id);
                }}
                aria-label="Caso anterior"
                className="rounded-lg border border-[#E2E5EC] p-1.5 text-[#14171F] hover:bg-[#F1F3F7] disabled:opacity-40 dark:border-[#282B33] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-2 font-mono text-[#5A6270] dark:text-[#9BA1AE]">
                {queueIndex >= 0 ? `${queueIndex + 1} / ${queue.length}` : `Cola: ${queue.length}`}
              </span>
              <button
                type="button"
                disabled={queue.length <= 1}
                onClick={() => {
                  const idx = queueIndex >= 0 ? queueIndex : 0;
                  onSelectGroup(queue[(idx + 1) % queue.length].id);
                }}
                aria-label="Siguiente caso"
                className="rounded-lg border border-[#E2E5EC] p-1.5 text-[#14171F] hover:bg-[#F1F3F7] disabled:opacity-40 dark:border-[#282B33] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Main Photo Light-Table Viewport */}
      {viewMode === 'curtain' && bothPresent ? (
        <section className="space-y-3 rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex items-center justify-between text-xs text-[#5A6270] dark:text-[#9BA1AE]">
            <span>Izquierda: LAB ({lab?.name})</span>
            <span className="font-mono tabular-nums">Cortina: {curtainPos}%</span>
            <span>Derecha: MI ({mi?.name})</span>
          </div>
          <div className="photo-canvas-bg relative mx-auto h-[440px] w-full overflow-hidden rounded-lg border border-[#282B33]">
            {miUrl && (
              <img
                src={miUrl}
                alt={`Copia MI: ${mi?.relativePath}`}
                referrerPolicy="no-referrer"
                className="absolute inset-0 h-full w-full object-contain"
              />
            )}
            {labUrl && (
              <div
                className="absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - curtainPos}% 0 0)` }}
              >
                <img
                  src={labUrl}
                  alt={`Copia LAB: ${lab?.relativePath}`}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain"
                />
              </div>
            )}
            <div
              className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#3B82F6]"
              style={{ left: `${curtainPos}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={curtainPos}
            onChange={(e) => setCurtainPos(Number(e.target.value))}
            aria-label="Deslizador de comparación entre LAB y MI"
            className="w-full accent-[#2563EB]"
          />
        </section>
      ) : (
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* LAB Panel */}
          <PhotoComparisonPane
            title="LAB · Recuperación de laboratorio"
            record={lab}
            imageUrl={labUrl}
            zoom100={zoom100}
            emptyMessage="Este archivo no existe en LAB (presente únicamente en MI)."
          />

          {/* MI Panel */}
          <PhotoComparisonPane
            title="MI · Copia previa de respaldo"
            record={mi}
            imageUrl={miUrl}
            zoom100={zoom100}
            emptyMessage="Este archivo no tiene coincidencia en MI (presente únicamente en LAB)."
          />
        </section>
      )}

      {/* Explicit Delta Comparison Strip */}
      {bothPresent && (resDelta !== null || sizeDelta !== null) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] px-4 py-3 text-xs dark:border-[#282B33] dark:bg-[#1A1C20]">
          <div className="flex flex-wrap items-center gap-3 text-[#5A6270] dark:text-[#9BA1AE] tabular-nums">
            <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              Comparación directa:
            </span>
            {resDelta !== null && (
              <span>
                Resolución MI / LAB:{' '}
                <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                  {resDelta.toFixed(2)}×
                </strong>
              </span>
            )}
            <span aria-hidden="true">·</span>
            {sizeDelta !== null && (
              <span>
                Peso MI / LAB:{' '}
                <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                  {sizeDelta.toFixed(2)}×
                </strong>
              </span>
            )}
            <span aria-hidden="true">·</span>
            <span>
              Modo activo:{' '}
              <strong className="text-[#14171F] dark:text-[#F1F3F5]">
                {mode === 'copiar'
                  ? 'Copiar (MI no se modifica)'
                  : `Mover (descartes a MI/${QUARANTINE_MI_DIR}/)`}
              </strong>
            </span>
          </div>

          {activeGroup.decisionNote && (
            <span className="font-mono text-[11px] text-[#16A34A] dark:text-[#4ADE80]">
              {activeGroup.decisionNote}
            </span>
          )}
        </div>
      )}

      {/* Decision Buttons Bar */}
      <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
        {bothPresent ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5A6270] dark:text-[#9BA1AE]">
              <span>
                Elige una acción para este par (atajos de teclado{' '}
                <span className="font-mono text-[#14171F] dark:text-[#F1F3F5]">1 · 2 · 3 · 4</span>
                ):
              </span>
              <span>
                Sustituir mueve primero LAB a{' '}
                <span className="font-mono text-[#14171F] dark:text-[#E2E6EE]">
                  LAB/{QUARANTINE_LAB_DIR}/
                </span>
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onDecide(activeGroup, 'replace_lab')}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1D4ED8] disabled:opacity-50 whitespace-nowrap"
              >
                <Check className="h-4 w-4 shrink-0" />
                [1] Sustituir LAB con MI buena
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onDecide(activeGroup, 'keep_lab')}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#E2E5EC] bg-[#F6F7F9] px-4 py-2.5 text-xs font-semibold text-[#14171F] transition-colors hover:bg-[#ECEFF4] disabled:opacity-50 dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5] dark:hover:bg-[#23262D] whitespace-nowrap"
              >
                <ShieldCheck className="h-4 w-4 shrink-0" />
                [2] Mantener LAB
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onDecide(activeGroup, 'untouched')}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-4 py-2.5 text-xs font-medium text-[#14171F] transition-colors hover:bg-[#F6F7F9] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#D5D9E2] dark:hover:bg-[#23262D] whitespace-nowrap"
              >
                <EyeOff className="h-4 w-4 shrink-0" />
                [3] No tocar nada
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onDecide(activeGroup, 'skip')}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#E2E5EC] bg-[#FFFFFF] px-4 py-2.5 text-xs font-medium text-[#5A6270] transition-colors hover:bg-[#F6F7F9] hover:text-[#14171F] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:bg-[#23262D] dark:hover:text-[#F1F3F5] whitespace-nowrap"
              >
                <SkipForward className="h-4 w-4 shrink-0" />
                [4] Saltar
              </button>
            </div>
          </div>
        ) : mi && !lab ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
              Esta fotografía solo existe en MI. Puedes traerla a{' '}
              <span className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                LAB/_desde_MI/{mi.relativePath}
              </span>
              .
            </div>
            <button
              type="button"
              disabled={isBusy || activeGroup.decision === 'imported_to_lab'}
              onClick={() => void onImportMiOnly(activeGroup)}
              className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50"
            >
              {activeGroup.decision === 'imported_to_lab'
                ? 'Ya traída a LAB/_desde_MI/'
                : 'Traer foto a LAB/_desde_MI/'}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between text-xs text-[#5A6270] dark:text-[#9BA1AE]">
            <span>Esta fotografía solo existe en LAB y permanece protegida.</span>
            <button
              type="button"
              onClick={onGoToTable}
              className="rounded-lg border border-[#E2E5EC] px-3 py-1.5 font-medium text-[#14171F] hover:bg-[#F6F7F9] dark:border-[#323640] dark:text-[#F1F3F5]"
            >
              Volver a la tabla
            </button>
          </div>
        )}
      </section>

      {/* Local Deep Forensic Analysis Panel (100% browser-local, zero API key) */}
      {opinion && (
        <section className="rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]">
          <button
            type="button"
            onClick={() => setShowForensicPanel((v) => !v)}
            className="flex w-full items-center justify-between gap-4 px-5 py-3.5 text-left"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
              <span className="text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                {opinion.headline}
              </span>
              <span className="text-xs text-[#5A6270] dark:text-[#9BA1AE]">
                · {opinion.confidenceLabel} · Motor forense local
              </span>
            </div>
            {showForensicPanel ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-[#5A6270]" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-[#5A6270]" />
            )}
          </button>

          {showForensicPanel && (
            <div className="grid grid-cols-1 gap-6 border-t border-[#E2E5EC] p-5 dark:border-[#282B33] lg:grid-cols-2">
              <div className="space-y-4">
                <ul className="space-y-2 text-xs leading-relaxed text-[#5A6270] dark:text-[#C5CAD6]">
                  {opinion.reasons.map((r, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#2563EB] dark:bg-[#60A5FA]" />
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>

                <div className="grid grid-cols-2 gap-4 border-t border-[#E2E5EC] pt-3 text-xs tabular-nums dark:border-[#282B33]">
                  <div>
                    <span className="block text-[#5A6270] dark:text-[#9BA1AE]">
                      Densidad LAB
                    </span>
                    <span className="font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                      {opinion.labBytesPerMp
                        ? `${formatBytes(opinion.labBytesPerMp)} / MP`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#5A6270] dark:text-[#9BA1AE]">
                      Densidad MI
                    </span>
                    <span className="font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                      {opinion.miBytesPerMp
                        ? `${formatBytes(opinion.miBytesPerMp)} / MP`
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>

              <RowProfileChart lab={lab} mi={mi} />
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function PhotoComparisonPane({
  title,
  record,
  imageUrl,
  zoom100,
  emptyMessage,
}: {
  title: string;
  record: PhotoFileRecord | null;
  imageUrl: string | null;
  zoom100: boolean;
  emptyMessage: string;
}) {
  return (
    <div className="flex flex-col rounded-xl border border-[#E2E5EC] bg-[#FFFFFF] dark:border-[#282B33] dark:bg-[#1A1C20]">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[#E2E5EC] px-4 py-3 dark:border-[#282B33]">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">{title}</p>
          <p className="truncate font-mono text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
            {record ? record.relativePath : '—'}
          </p>
        </div>
        {record && (
          <span className={`text-xs font-semibold whitespace-nowrap shrink-0 ${healthTextColor(record.health)}`}>
            {formatHealthLabel(record.health)}
          </span>
        )}
      </div>

      {/* Image light table */}
      <div
        className={`photo-canvas-bg relative flex h-[340px] w-full items-center justify-center border-b border-[#E2E5EC] dark:border-[#282B33] ${
          zoom100 ? 'overflow-auto' : 'overflow-hidden'
        }`}
      >
        {!record ? (
          <p className="px-6 text-center text-xs text-[#9BA1AE]">{emptyMessage}</p>
        ) : imageUrl ? (
          <img
            src={imageUrl}
            alt={`${title}: ${record.relativePath}`}
            referrerPolicy="no-referrer"
            className={
              zoom100
                ? 'max-w-none'
                : 'h-full w-full object-contain'
            }
          />
        ) : (
          <div className="flex flex-col items-center gap-2 px-6 text-center text-xs text-[#9BA1AE]">
            <FileWarning className="h-8 w-8 text-[#DC2626]" />
            <p className="font-medium text-[#F1F3F5]">No se pudo decodificar la vista previa</p>
            <p>Archivo corrupto o RAW sin miniatura JPEG embebida.</p>
          </div>
        )}
      </div>

      {/* Technical metrics */}
      {record && (
        <div className="space-y-3 p-4 text-xs">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 tabular-nums sm:grid-cols-3">
            <div>
              <span className="block text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                Resolución
              </span>
              <span className="font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                {formatResolution(record.width, record.height)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">Peso</span>
              <span className="font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                {formatBytes(record.size)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">Formato</span>
              <span className="font-mono font-medium text-[#14171F] dark:text-[#F1F3F5]">
                {record.format}
              </span>
            </div>
            <div className="col-span-2 sm:col-span-3">
              <span className="block text-[11px] text-[#5A6270] dark:text-[#9BA1AE]">
                SHA-256
              </span>
              <span className="font-mono text-[11px] text-[#14171F] dark:text-[#D5D9E2]">
                {record.sha256.slice(0, 24)}…
              </span>
            </div>
          </div>

          {/* Forensic findings list */}
          <div className="space-y-1 border-t border-[#E2E5EC] pt-2.5 dark:border-[#282B33]">
            {record.findings.map((f, idx) => (
              <div key={`${f.code}-${idx}`} className="flex items-start gap-2 text-[11px]">
                {f.severity === 'error' ? (
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#DC2626] dark:text-[#F87171]" />
                ) : f.severity === 'warning' ? (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D97706] dark:text-[#FBBF24]" />
                ) : (
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#16A34A] dark:text-[#4ADE80]" />
                )}
                <div>
                  <span className="font-medium text-[#14171F] dark:text-[#F1F3F5]">{f.label}</span>
                  <span className="text-[#5A6270] dark:text-[#9BA1AE]"> — {f.detail}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
