import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  HardDrive,
  SkipForward,
  Sparkles,
  Square,
} from 'lucide-react';
import { extractLargestEmbeddedJpeg } from '../engine/forensicAnalyzer';
import {
  formatBytes,
  formatMatchMethodLabel,
  formatResolution,
  primaryErrorReason,
} from '../engine/format';
import {
  DirectoryAdapter,
  PhotoFileRecord,
  ReplacementCandidate,
} from '../engine/types';

export interface BatchConflictPrompt {
  problemPhoto: PhotoFileRecord;
  candidates: ReplacementCandidate[];
  recommendedId: string;
  reason: string;
  batchIndex: number;
  batchTotal: number;
}

export type BatchConflictDecision =
  | { action: 'choose'; candidate: ReplacementCandidate }
  | { action: 'skip' }
  | { action: 'cancel_batch' };

interface BatchConflictModalProps {
  conflict: BatchConflictPrompt | null;
  primaryAdapter: DirectoryAdapter | null;
  backupAdaptersByLabel: Record<string, DirectoryAdapter>;
  onDecide: (decision: BatchConflictDecision) => void;
}

async function buildLivePreviewUrl(
  adapter: DirectoryAdapter | null | undefined,
  photo: PhotoFileRecord
): Promise<string | null> {
  if (!adapter) return null;
  try {
    let relPath = photo.relativePath;
    if (!(await adapter.exists(relPath)) && photo.name !== relPath) {
      if (await adapter.exists(photo.name)) {
        relPath = photo.name;
      }
    }
    const buf = await adapter.readFileBuffer(relPath);
    if (
      photo.format === 'RAW-TIFF' ||
      photo.format === 'RAW-MP4' ||
      photo.format === 'RAW-RAF'
    ) {
      const embedded = extractLargestEmbeddedJpeg(new Uint8Array(buf));
      if (embedded) {
        return URL.createObjectURL(new Blob([embedded], { type: 'image/jpeg' }));
      }
    }
    const mime =
      photo.format === 'PNG'
        ? 'image/png'
        : photo.format === 'WEBP'
          ? 'image/webp'
          : photo.format === 'GIF'
            ? 'image/gif'
            : 'image/jpeg';
    return URL.createObjectURL(new Blob([buf], { type: mime }));
  } catch {
    return null;
  }
}

export function BatchConflictModal({
  conflict,
  primaryAdapter,
  backupAdaptersByLabel,
  onDecide,
}: BatchConflictModalProps) {
  const [primaryPreview, setPrimaryPreview] = useState<string | null>(null);
  const [candidatePreviews, setCandidatePreviews] = useState<Record<string, string | null>>({});

  useEffect(() => {
    if (!conflict) {
      setPrimaryPreview(null);
      setCandidatePreviews({});
      return;
    }

    let cancelled = false;
    const createdUrls: string[] = [];

    const loadAll = async () => {
      const pUrl = await buildLivePreviewUrl(primaryAdapter, conflict.problemPhoto);
      if (pUrl) createdUrls.push(pUrl);
      if (!cancelled) {
        setPrimaryPreview(pUrl ?? conflict.problemPhoto.thumbnailUrl ?? null);
      }

      const entries = await Promise.all(
        conflict.candidates.map(async (cand) => {
          const adapter = backupAdaptersByLabel[cand.backupSourceLabel];
          const url = await buildLivePreviewUrl(adapter, cand.replacementPhoto);
          if (url) createdUrls.push(url);
          return [cand.id, url ?? cand.replacementPhoto.thumbnailUrl ?? null] as const;
        })
      );

      if (!cancelled) {
        setCandidatePreviews(Object.fromEntries(entries));
      }
    };

    void loadAll();

    return () => {
      cancelled = true;
      for (const u of createdUrls) {
        URL.revokeObjectURL(u);
      }
    };
  }, [backupAdaptersByLabel, conflict, primaryAdapter]);

  if (!conflict) return null;

  const { problemPhoto, candidates, recommendedId, reason, batchIndex, batchTotal } = conflict;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-conflict-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#B2BCCA] bg-[#E6EBF1] shadow-2xl dark:border-[#323640] dark:bg-[#1A1C20]">
        {/* Header */}
        <div className="border-b border-[#C1C9D6] bg-[#D7DCE4] px-5 py-4 dark:border-[#262930] dark:bg-[#14161A]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#D97706]/15 text-[#B45309] dark:text-[#FBBF24]">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div>
                <h2
                  id="batch-conflict-title"
                  className="font-display text-base font-bold text-[#14171F] dark:text-[#F1F3F5]"
                >
                  Posible controversia en el lote ({batchIndex} / {batchTotal})
                </h2>
                <p className="text-xs text-[#47505E] dark:text-[#9BA1AE]">
                  El lote se ha detenido para que elijas qué foto sana aplicar. En cuanto elijas,
                  continuará automáticamente.
                </p>
              </div>
            </div>
            <span className="font-mono text-xs font-semibold text-[#B45309] tabular-nums dark:text-[#FBBF24]">
              {candidates.length} copias candidatas
            </span>
          </div>

          <p className="mt-2.5 rounded-lg border border-[#D97706]/35 bg-[#D97706]/10 px-3 py-2 text-xs font-medium text-[#92400E] dark:border-[#FBBF24]/30 dark:text-[#FDE68A]">
            Motivo de la pausa: {reason}
          </p>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Damaged original reference card */}
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[#DC2626]/35 bg-[#EFF3F8] p-3.5 dark:border-[#F87171]/30 dark:bg-[#222733]">
            <div className="h-24 w-32 shrink-0 overflow-hidden rounded-lg border border-[#C1C9D6] bg-[#121316] dark:border-[#2E323C]">
              {primaryPreview ? (
                <img
                  src={primaryPreview}
                  alt={problemPhoto.name}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center px-2 text-center text-[10px] text-[#9BA1AE]">
                  Sin vista previa (archivo corrupto)
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1 text-xs">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#DC2626] dark:text-[#F87171]">
                Original con problemas a sustituir
              </p>
              <p className="truncate font-mono text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                {problemPhoto.name}
              </p>
              <p className="truncate font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                {problemPhoto.relativePath}
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#47505E] tabular-nums dark:text-[#B4BCCB]">
                <span>{formatResolution(problemPhoto.width, problemPhoto.height)}</span>
                <span>·</span>
                <span>{formatBytes(problemPhoto.size)}</span>
                <span>·</span>
                <span className="font-medium text-[#DC2626] dark:text-[#F87171]">
                  {primaryErrorReason(problemPhoto.findings)}
                </span>
              </div>
            </div>
          </div>

          {/* Competing healthy candidates grid */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {candidates.map((cand, idx) => {
              const isRecommended = cand.id === recommendedId;
              const isExactName =
                cand.problemPhoto.name.trim().toLowerCase() ===
                cand.replacementPhoto.name.trim().toLowerCase();
              const previewUrl = candidatePreviews[cand.id] ?? cand.replacementPhoto.thumbnailUrl;

              return (
                <div
                  key={cand.id}
                  className={`flex flex-col justify-between overflow-hidden rounded-xl border p-3.5 transition-colors ${
                    isRecommended
                      ? 'border-[#16A34A]/60 bg-[#EFF3F8] dark:border-[#4ADE80]/50 dark:bg-[#242B37]'
                      : 'border-[#C1C9D6] bg-[#EFF3F8] dark:border-[#323846] dark:bg-[#222733]'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono font-semibold text-[#47505E] dark:text-[#9BA1AE]">
                        Opción {idx + 1}
                      </span>
                      {isRecommended && (
                        <span className="inline-flex items-center gap-1 font-semibold text-[#15803D] dark:text-[#4ADE80]">
                          <Sparkles className="h-3 w-3" />
                          Recomendada
                        </span>
                      )}
                    </div>

                    <div className="aspect-[4/3] w-full overflow-hidden rounded-lg border border-[#C1C9D6] bg-[#121316] dark:border-[#2E323C]">
                      {previewUrl ? (
                        <img
                          src={previewUrl}
                          alt={cand.replacementPhoto.name}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[11px] text-[#9BA1AE]">
                          Cargando vista previa…
                        </div>
                      )}
                    </div>

                    <div className="space-y-1 text-xs">
                      <p
                        className={`truncate font-mono ${
                          isExactName
                            ? 'block w-fit max-w-full rounded bg-[#16A34A] px-1.5 py-0.5 text-[11px] font-semibold text-white dark:bg-[#15803D]'
                            : 'font-semibold text-[#14171F] dark:text-[#F1F3F5]'
                        }`}
                        title={cand.replacementPhoto.name}
                      >
                        {cand.replacementPhoto.name}
                      </p>
                      <p
                        className="flex items-center gap-1 truncate text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA]"
                        title={`${cand.backupSourceLabel} / ${cand.replacementPhoto.relativePath}`}
                      >
                        <HardDrive className="h-3 w-3 shrink-0" />
                        <span className="truncate">{cand.backupSourceLabel}</span>
                      </p>
                      <p
                        className="truncate font-mono text-[10px] text-[#47505E] dark:text-[#9BA1AE]"
                        title={cand.replacementPhoto.relativePath}
                      >
                        {cand.replacementPhoto.relativePath}
                      </p>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-1 font-mono text-[11px] text-[#14171F] tabular-nums dark:text-[#E5E7EB]">
                        <span>
                          {formatResolution(
                            cand.replacementPhoto.width,
                            cand.replacementPhoto.height
                          )}
                        </span>
                        <span className="text-[#8A92A0]">·</span>
                        <span>{formatBytes(cand.replacementPhoto.size)}</span>
                      </div>
                      <p className="text-[11px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                        {formatMatchMethodLabel(cand.matchMethod)}
                        {cand.hammingDistance !== null && ` · dHash Δ ${cand.hammingDistance}`}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onDecide({ action: 'choose', candidate: cand })}
                    className={`mt-3.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white transition-colors ${
                      isRecommended
                        ? 'bg-[#16A34A] hover:bg-[#15803D]'
                        : 'bg-[#2563EB] hover:bg-[#1D4ED8]'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" />
                    Elegir esta y continuar
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#C1C9D6] bg-[#D7DCE4] px-5 py-3.5 dark:border-[#262930] dark:bg-[#14161A]">
          <button
            type="button"
            onClick={() => onDecide({ action: 'cancel_batch' })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#DC2626]/40 bg-[#E6EBF1] px-3 py-2 text-xs font-semibold text-[#DC2626] transition-colors hover:bg-[#DC2626]/10 dark:border-[#F87171]/35 dark:bg-[#1A1C20] dark:text-[#F87171]"
          >
            <Square className="h-3 w-3 fill-current" />
            Detener resto del lote
          </button>

          <button
            type="button"
            onClick={() => onDecide({ action: 'skip' })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3.5 py-2 text-xs font-semibold text-[#14171F] transition-colors hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
          >
            <SkipForward className="h-3.5 w-3.5" />
            Omitir esta foto y seguir con el lote
          </button>
        </div>
      </div>
    </div>
  );
}
