import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Columns2,
  Copy,
  Download,
  FileWarning,
  FolderOutput,
  HardDriveDownload,
  Maximize2,
  Minimize2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  X,
} from 'lucide-react';
import {
  buildReplacementsCsv,
  buildReplacementsListText,
  buildSafeReplacementShellScript,
  triggerTextDownload,
} from '../engine/csvExport';
import { extractLargestEmbeddedJpeg } from '../engine/forensicAnalyzer';
import {
  pickBestCandidatePerProblem,
  resolveReplacementTargetPath,
} from '../engine/replacementMatcher';
import {
  composeDisplayFolderPath,
  formatBytes,
  formatHealthLabel,
  formatMatchMethodLabel,
  formatReplacementStatus,
  formatResolution,
} from '../engine/format';
import { supportsDirectoryPicker } from '../engine/fsAdapter';
import {
  DirectoryAdapter,
  PhotoFileRecord,
  QUARANTINE_DIR,
  ReplacementCandidate,
} from '../engine/types';
import { RowProfileChart } from './RowProfileChart';

interface ReplacementsStudioViewProps {
  primaryLabel: string | null;
  primaryAdapter: DirectoryAdapter | null;
  backupAdaptersByLabel: Record<string, DirectoryAdapter>;
  backupRootPaths: Record<string, string>;
  replacements: ReplacementCandidate[];
  activeMatchId: string | null;
  busyMatchId: string | null;
  batchProgress: { current: number; total: number; currentName: string } | null;
  onSelectMatch: (id: string) => void;
  onConfirmMatch: (id: string) => void;
  onDiscardMatch: (id: string) => void;
  onReplaceOnDisk: (match: ReplacementCandidate, keepQuarantineBackup?: boolean) => Promise<boolean>;
  onReplaceBatchOnDisk: (
    matches: ReplacementCandidate[],
    keepQuarantineBackup?: boolean
  ) => Promise<void>;
  onMarkReplacedManually: (id: string, note: string) => void;
  onConnectWritablePrimary: () => Promise<void>;
  onGoToStep2: () => void;
  onToast: (msg: string) => void;
}

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
  }) => Promise<{
    createWritable(): Promise<{
      write(data: Blob): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

function resolveTargetFilename(match: ReplacementCandidate): string {
  const targetRel = resolveReplacementTargetPath(
    match.problemPhoto.name,
    match.replacementPhoto.name,
    match.replacementPhoto.format
  );
  return targetRel;
}

function buildSingleCopyReplaceCommand(
  match: ReplacementCandidate,
  primaryLabel: string | null,
  backupRootPaths: Record<string, string>,
  keepQuarantine: boolean
): string {
  const rawPrimary = (primaryLabel ?? 'CARPETA_PRINCIPAL').trim();
  const isWin = /^[a-zA-Z]:/.test(rawPrimary) || rawPrimary.includes('\\');
  const badRel = match.problemPhoto.relativePath;
  const targetRel = resolveReplacementTargetPath(
    badRel,
    match.replacementPhoto.name,
    match.replacementPhoto.format
  );

  if (isWin) {
    const pBase = rawPrimary.replace(/[\\/]+$/, '');
    const backupPrefix = backupRootPaths[match.backupSourceLabel] ?? '';
    const bBase = composeDisplayFolderPath(backupPrefix, match.backupSourceLabel).replace(
      /[\\/]+$/,
      ''
    );
    const srcWin = `${bBase}\\${match.replacementPhoto.relativePath.replace(/\//g, '\\')}`;
    const badRelWin = badRel.replace(/\//g, '\\');
    const targetRelWin = targetRel.replace(/\//g, '\\');
    const badWin = `${pBase}\\${badRelWin}`;
    const destWin = `${pBase}\\${targetRelWin}`;
    if (keepQuarantine) {
      const qWin = `${pBase}\\${QUARANTINE_DIR}\\${badRelWin}`;
      const qDir = qWin.slice(0, qWin.lastIndexOf('\\'));
      const cleanup = badWin !== destWin ? ` && del /F /Q "${badWin}"` : '';
      return `mkdir "${qDir}" 2>nul & copy /Y "${badWin}" "${qWin}" && copy /Y "${srcWin}" "${destWin}"${cleanup}`;
    }
    const cleanup = badWin !== destWin ? ` && del /F /Q "${badWin}"` : '';
    return `copy /Y "${srcWin}" "${destWin}"${cleanup}`;
  }

  const cleanPrimaryRoot = rawPrimary.replace(/\/+$/, '');
  const primaryBase = cleanPrimaryRoot.startsWith('/')
    ? cleanPrimaryRoot
    : `/RUTA/A/${cleanPrimaryRoot.replace(/^\/+/, '')}`;

  const backupPrefix = backupRootPaths[match.backupSourceLabel] ?? '';
  const composedBackup = composeDisplayFolderPath(backupPrefix, match.backupSourceLabel).replace(
    /\/+$/,
    ''
  );
  const backupBase = composedBackup.startsWith('/') && backupPrefix.trim()
    ? composedBackup
    : `/RUTA/A/${match.backupSourceLabel}`;

  const srcFile = `${backupBase}/${match.replacementPhoto.relativePath}`;
  const badFile = `${primaryBase}/${badRel}`;
  const destFile = `${primaryBase}/${targetRel}`;

  if (keepQuarantine) {
    const qFile = `${primaryBase}/${QUARANTINE_DIR}/${badRel}`;
    const qDir = qFile.slice(0, qFile.lastIndexOf('/'));
    return `mkdir -p ${shellQuote(qDir)} && mv -n ${shellQuote(badFile)} ${shellQuote(qFile)} && cp -p ${shellQuote(srcFile)} ${shellQuote(destFile)}`;
  }
  const cleanup = badFile !== destFile ? ` && rm -f ${shellQuote(badFile)}` : '';
  return `cp -pf ${shellQuote(srcFile)} ${shellQuote(destFile)}${cleanup}`;
}

async function loadFullPreviewUrl(
  adapter: DirectoryAdapter | undefined | null,
  record: PhotoFileRecord
): Promise<string | null> {
  if (!adapter) return record.thumbnailUrl;
  try {
    if (
      record.format === 'RAW-TIFF' ||
      record.format === 'RAW-MP4' ||
      record.format === 'RAW-RAF'
    ) {
      const buf = await adapter.readFileBuffer(record.relativePath);
      const embedded = extractLargestEmbeddedJpeg(new Uint8Array(buf));
      if (embedded) {
        return URL.createObjectURL(new Blob([embedded], { type: 'image/jpeg' }));
      }
      return record.thumbnailUrl;
    }
    const blob = await adapter.readFileBlob(record.relativePath);
    return URL.createObjectURL(blob);
  } catch {
    return record.thumbnailUrl;
  }
}

export function ReplacementsStudioView({
  primaryLabel,
  primaryAdapter,
  backupAdaptersByLabel,
  backupRootPaths,
  replacements,
  activeMatchId,
  busyMatchId,
  batchProgress,
  onSelectMatch,
  onConfirmMatch,
  onDiscardMatch,
  onReplaceOnDisk,
  onReplaceBatchOnDisk,
  onMarkReplacedManually,
  onConnectWritablePrimary,
  onGoToStep2,
  onToast,
}: ReplacementsStudioViewProps) {
  const [viewMode, setViewMode] = useState<'side_by_side' | 'curtain'>('side_by_side');
  const [zoom100, setZoom100] = useState(false);
  const [curtainPos, setCurtainPos] = useState(50);
  const [showDiscarded, setShowDiscarded] = useState(false);
  const [keepQuarantineBackup, setKeepQuarantineBackup] = useState(true);
  const [showReplacePanel, setShowReplacePanel] = useState(false);
  const [savingCopy, setSavingCopy] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(new Set());
  const [primaryUrl, setPrimaryUrl] = useState<string | null>(null);
  const [backupUrl, setBackupUrl] = useState<string | null>(null);
  const [justReplacedId, setJustReplacedId] = useState<string | null>(null);
  const [lastCompletedId, setLastCompletedId] = useState<string | null>(null);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const queueListRef = useRef<HTMLUListElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLLIElement>>(new Map());

  const clearPendingAutoAdvance = () => {
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearPendingAutoAdvance();
    };
  }, []);

  const lastAnchorIdRef = useRef<string | null>(null);
  const lastAnchorCheckedRef = useRef<boolean>(true);
  const shiftHeldRef = useRef<boolean>(false);

  const visibleList = useMemo(
    () =>
      showDiscarded
        ? replacements
        : replacements.filter((r) => r.status !== 'discarded'),
    [replacements, showDiscarded]
  );

  const eligibleForBatch = useMemo(
    () =>
      visibleList.filter(
        (r) => r.status !== 'replaced_on_disk' && r.status !== 'discarded'
      ),
    [visibleList]
  );

  const bestEligibleMatches = useMemo(
    () => pickBestCandidatePerProblem(eligibleForBatch),
    [eligibleForBatch]
  );

  const bestEligibleIdSet = useMemo(
    () => new Set(bestEligibleMatches.map((r) => r.id)),
    [bestEligibleMatches]
  );

  const eligibleCountByProblemId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of eligibleForBatch) {
      counts.set(r.problemPhoto.id, (counts.get(r.problemPhoto.id) ?? 0) + 1);
    }
    return counts;
  }, [eligibleForBatch]);

  const hasMultipleCandidatesPerPhoto =
    eligibleForBatch.length > bestEligibleMatches.length;

  // Automatically drop any replaced or discarded item from batch selection
  useEffect(() => {
    const eligibleSet = new Set(eligibleForBatch.map((r) => r.id));
    setSelectedBatchIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (eligibleSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [eligibleForBatch]);

  const selectedBatchMatches = useMemo(
    () => eligibleForBatch.filter((r) => selectedBatchIds.has(r.id)),
    [eligibleForBatch, selectedBatchIds]
  );

  const allEligibleSelected =
    bestEligibleMatches.length > 0 &&
    bestEligibleMatches.every((r) => selectedBatchIds.has(r.id));

  const toggleBatchItem = (id: string, isShiftRange = false) => {
    const targetItem = visibleList.find((r) => r.id === id);
    if (!targetItem || targetItem.status === 'replaced_on_disk' || targetItem.status === 'discarded') {
      return;
    }

    const anchorId = lastAnchorIdRef.current;
    if (isShiftRange && anchorId) {
      const anchorIdx = visibleList.findIndex((r) => r.id === anchorId);
      const targetIdx = visibleList.findIndex((r) => r.id === id);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const from = Math.min(anchorIdx, targetIdx);
        const to = Math.max(anchorIdx, targetIdx);
        const rangeEligible = visibleList
          .slice(from, to + 1)
          .filter((r) => r.status !== 'replaced_on_disk' && r.status !== 'discarded');
        const shouldCheck = lastAnchorCheckedRef.current;

        setSelectedBatchIds((prev) => {
          const next = new Set(prev);
          if (shouldCheck) {
            // Keep at most 1 best candidate per damaged photo in the selected range,
            // honoring the user's explicit endpoint click if its photo has alternatives in range.
            const bestInRange = pickBestCandidatePerProblem(rangeEligible);
            const winnersByProblem = new Map<string, ReplacementCandidate>();
            for (const w of bestInRange) {
              winnersByProblem.set(w.problemPhoto.id, w);
            }
            winnersByProblem.set(targetItem.problemPhoto.id, targetItem);

            // Clear any previously checked sibling candidates for the affected damaged photos
            const affectedProblemIds = new Set(winnersByProblem.keys());
            for (const existing of eligibleForBatch) {
              if (affectedProblemIds.has(existing.problemPhoto.id)) {
                next.delete(existing.id);
              }
            }
            for (const winner of winnersByProblem.values()) {
              next.add(winner.id);
            }
          } else {
            for (const r of rangeEligible) {
              next.delete(r.id);
            }
          }
          return next;
        });

        lastAnchorIdRef.current = id;
        return;
      }
    }

    const willCheck = !selectedBatchIds.has(id);
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (willCheck) {
        // Ensure at most one candidate is checked per damaged photo (swap to the user's chosen copy)
        for (const existing of eligibleForBatch) {
          if (existing.problemPhoto.id === targetItem.problemPhoto.id) {
            next.delete(existing.id);
          }
        }
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
    lastAnchorIdRef.current = id;
    lastAnchorCheckedRef.current = willCheck;
  };

  const toggleSelectAllBatch = () => {
    if (allEligibleSelected) {
      setSelectedBatchIds(new Set());
      lastAnchorIdRef.current = null;
      lastAnchorCheckedRef.current = false;
    } else {
      // Automatically select only the single best healthy candidate per damaged photo
      setSelectedBatchIds(new Set(bestEligibleMatches.map((r) => r.id)));
      lastAnchorIdRef.current = bestEligibleMatches[0]?.id ?? null;
      lastAnchorCheckedRef.current = true;
    }
  };

  const activeMatch = useMemo(() => {
    if (activeMatchId) {
      const exact = visibleList.find((r) => r.id === activeMatchId);
      if (exact) return exact;
    }
    return visibleList[0] ?? null;
  }, [activeMatchId, visibleList]);

  const isExactFilenameMatch = activeMatch
    ? activeMatch.problemPhoto.name.trim().toLowerCase() ===
      activeMatch.replacementPhoto.name.trim().toLowerCase()
    : false;

  const isVisuallyReplaced =
    Boolean(activeMatch) &&
    (activeMatch!.status === 'replaced_on_disk' || justReplacedId === activeMatch!.id);

  const displayedPrimaryUrl = isVisuallyReplaced
    ? (backupUrl ?? activeMatch?.replacementPhoto.thumbnailUrl ?? primaryUrl)
    : primaryUrl;

  const selectNextInList = (
    currentId: string,
    action: 'confirm' | 'discard' | 'replace'
  ) => {
    const idx = visibleList.findIndex((m) => m.id === currentId);
    if (idx < 0) return;

    // 1. Prefer the next item after the current one in the visible queue
    const afterCurrent = visibleList.slice(idx + 1).filter((m) => m.id !== currentId);
    if (afterCurrent.length > 0) {
      const nextUnprocessed = afterCurrent.find(
        (m) => m.status === 'pending' || (action !== 'confirm' && m.status === 'confirmed')
      );
      onSelectMatch((nextUnprocessed ?? afterCurrent[0]).id);
      return;
    }

    // 2. If at the end of the list, wrap to the first earlier pending item if any exists
    const earlierPending = visibleList
      .slice(0, idx)
      .find((m) => m.id !== currentId && m.status === 'pending');
    if (earlierPending) {
      onSelectMatch(earlierPending.id);
      return;
    }

    // 3. When discarding the last visible item while discarded items are hidden, select the previous remaining item
    if (action === 'discard' && !showDiscarded) {
      const remaining = visibleList.filter((m) => m.id !== currentId);
      if (remaining.length > 0) {
        onSelectMatch(remaining[Math.min(idx, remaining.length - 1)].id);
      }
    }
  };

  const selectNextInListRef = useRef(selectNextInList);
  selectNextInListRef.current = selectNextInList;

  const showReplacedAndAdvance = (matchId: string) => {
    clearPendingAutoAdvance();
    setLastCompletedId(matchId);
    setJustReplacedId(matchId);
    autoAdvanceTimerRef.current = window.setTimeout(() => {
      autoAdvanceTimerRef.current = null;
      setJustReplacedId((curr) => (curr === matchId ? null : curr));
      selectNextInListRef.current(matchId, 'replace');
    }, 260);
  };

  // Smoothly advance scroll inside the left sidebar queue so the last completed item
  // and the newly active item always stay visible without jumping the outer page.
  useEffect(() => {
    const listEl = queueListRef.current;
    if (!listEl) return;

    // During batch replacement, follow the item currently being processed
    let focusId: string | null = activeMatch?.id ?? null;
    if (batchProgress?.currentName) {
      const batchItem = visibleList.find(
        (m) => m.problemPhoto.name === batchProgress.currentName
      );
      if (batchItem) {
        focusId = batchItem.id;
      }
    }

    if (!focusId) return;

    const rafId = window.requestAnimationFrame(() => {
      const container = queueListRef.current;
      const activeEl = itemRefs.current.get(focusId!);
      if (!container || !activeEl) return;

      const listRect = container.getBoundingClientRect();
      const activeRect = activeEl.getBoundingClientRect();
      const activeTop = activeRect.top - listRect.top + container.scrollTop;
      const activeBottom = activeTop + activeRect.height;

      let groupTop = activeTop;
      let groupBottom = activeBottom;

      const doneEl = lastCompletedId ? itemRefs.current.get(lastCompletedId) : null;
      if (doneEl && doneEl !== activeEl) {
        const doneRect = doneEl.getBoundingClientRect();
        const doneTop = doneRect.top - listRect.top + container.scrollTop;
        const doneBottom = doneTop + doneRect.height;
        const combinedTop = Math.min(activeTop, doneTop);
        const combinedBottom = Math.max(activeBottom, doneBottom);
        if (combinedBottom - combinedTop <= container.clientHeight - 24) {
          groupTop = combinedTop;
          groupBottom = combinedBottom;
        }
      }

      const padTop = 10;
      const padBottom = Math.min(84, Math.floor(container.clientHeight * 0.16));
      const viewTop = container.scrollTop;
      const viewBottom = viewTop + container.clientHeight;

      let nextScrollTop: number | null = null;
      if (groupTop < viewTop + padTop) {
        nextScrollTop = Math.max(0, groupTop - padTop);
      } else if (groupBottom > viewBottom - padBottom) {
        const desired = groupBottom + padBottom - container.clientHeight;
        nextScrollTop = Math.max(0, Math.min(desired, groupTop - padTop));
      }

      if (nextScrollTop !== null && Math.abs(nextScrollTop - viewTop) > 2) {
        container.scrollTo({ top: nextScrollTop, behavior: 'smooth' });
      }
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [activeMatch?.id, lastCompletedId, batchProgress?.currentName, visibleList]);

  const exportableMatches = useMemo(() => {
    const confirmed = replacements.filter(
      (r) => r.status === 'confirmed' || r.status === 'replaced_on_disk'
    );
    return confirmed.length > 0
      ? confirmed
      : replacements.filter((r) => r.status !== 'discarded');
  }, [replacements]);

  useEffect(() => {
    let cancelled = false;
    const toRevoke: string[] = [];

    async function load() {
      if (!activeMatch) {
        setPrimaryUrl(null);
        setBackupUrl(null);
        return;
      }
      setPrimaryUrl(activeMatch.problemPhoto.thumbnailUrl);
      setBackupUrl(activeMatch.replacementPhoto.thumbnailUrl);

      const backupAdapter = backupAdaptersByLabel[activeMatch.backupSourceLabel];
      const [pUrl, bUrl] = await Promise.all([
        loadFullPreviewUrl(primaryAdapter, activeMatch.problemPhoto),
        loadFullPreviewUrl(backupAdapter, activeMatch.replacementPhoto),
      ]);

      if (cancelled) {
        if (pUrl?.startsWith('blob:')) URL.revokeObjectURL(pUrl);
        if (bUrl?.startsWith('blob:')) URL.revokeObjectURL(bUrl);
        return;
      }
      if (pUrl?.startsWith('blob:')) toRevoke.push(pUrl);
      if (bUrl?.startsWith('blob:')) toRevoke.push(bUrl);

      setPrimaryUrl(pUrl ?? activeMatch.problemPhoto.thumbnailUrl);
      setBackupUrl(bUrl ?? activeMatch.replacementPhoto.thumbnailUrl);
    }

    void load();
    return () => {
      cancelled = true;
      for (const u of toRevoke) URL.revokeObjectURL(u);
    };
  }, [activeMatch?.id, primaryAdapter, backupAdaptersByLabel]);

  const handleCopyPairs = async () => {
    if (exportableMatches.length === 0) return;
    const text = buildReplacementsListText(exportableMatches);
    try {
      await navigator.clipboard.writeText(text);
      onToast(`Lista de ${exportableMatches.length} repuestos copiada.`);
    } catch {
      onToast('No se pudo copiar al portapapeles.');
    }
  };

  const handleDownloadTxt = () => {
    if (exportableMatches.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    triggerTextDownload(
      buildReplacementsListText(exportableMatches) + '\n',
      `repuestos_encontrados_${stamp}.txt`
    );
    onToast('Lista de repuestos (.txt) descargada.');
  };

  const handleDownloadCsv = () => {
    if (exportableMatches.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    triggerTextDownload(
      buildReplacementsCsv(exportableMatches),
      `repuestos_encontrados_${stamp}.csv`,
      'text/csv;charset=utf-8;'
    );
    onToast('Informe de repuestos (.csv) descargado.');
  };

  const handleDownloadShellScript = () => {
    if (exportableMatches.length === 0) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const firstBackup = exportableMatches[0]?.backupSourceLabel ?? 'Disco_Respaldo';
    const backupPrefix = backupRootPaths[firstBackup] ?? '';
    const backupDisplay = backupPrefix.trim()
      ? composeDisplayFolderPath(backupPrefix, firstBackup)
      : firstBackup;
    const script = buildSafeReplacementShellScript(
      exportableMatches,
      primaryLabel ?? 'Disco_Principal',
      backupDisplay
    );
    triggerTextDownload(script + '\n', `sustituir_con_cuarentena_${stamp}.sh`);
    onToast('Script seguro .sh descargado (mueve originales a _cuarentena/ antes de copiar).');
  };

  const handleSaveGoodCopyToReplaceBad = async (match: ReplacementCandidate) => {
    const backupAdapter = backupAdaptersByLabel[match.backupSourceLabel];
    if (!backupAdapter) {
      onToast('No se pudo leer el archivo del segundo dispositivo; vuelve a seleccionarlo en el Paso 2.');
      return;
    }
    const targetFilename = resolveTargetFilename(match);
    setSavingCopy(true);
    try {
      const goodBlob = await backupAdapter.readFileBlob(match.replacementPhoto.relativePath);
      const savePicker = (window as SaveFilePickerWindow).showSaveFilePicker;
      if (typeof savePicker === 'function') {
        try {
          const handle = await savePicker({ suggestedName: targetFilename });
          const writable = await handle.createWritable();
          await writable.write(goodBlob);
          await writable.close();
          onMarkReplacedManually(
            match.id,
            `Copia buena guardada como ${targetFilename}`
          );
          selectNextInList(match.id, 'replace');
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          // Fall through to standard download if picker fails
        }
      }

      const url = URL.createObjectURL(goodBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = targetFilename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      onToast(
        `Descargada copia buena como "${targetFilename}". Muévela a la carpeta de la mala para sustituirla.`
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Error al preparar la copia de la foto buena.'
      );
    } finally {
      setSavingCopy(false);
    }
  };

  const handleCopySingleCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      onToast('Comando de copia y sustitución copiado para Terminal.');
      window.setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      onToast('No se pudo copiar al portapapeles.');
    }
  };

  if (replacements.length === 0) {
    return (
      <div className="mx-auto max-w-[820px] px-4 py-14 text-center sm:px-6">
        <div className="mx-auto max-w-md space-y-4 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-8 dark:border-[#282B33] dark:bg-[#1A1C20]">
          <ShieldCheck className="mx-auto h-9 w-9 text-[#47505E] dark:text-[#9BA1AE]" />
          <h2 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            Todavía no se han encontrado repuestos
          </h2>
          <p className="text-sm text-[#47505E] dark:text-[#9BA1AE]">
            Conecta un segundo disco o carpeta de respaldo en el Paso 2 para localizar copias sanas
            que puedan sustituir a las fotos dañadas.
          </p>
          <button
            type="button"
            onClick={onGoToStep2}
            className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
          >
            Ir al Paso 2 · Buscar repuestos
          </button>
        </div>
      </div>
    );
  }

  const canWriteDirect = Boolean(
    activeMatch &&
      primaryAdapter?.canWrite &&
      backupAdaptersByLabel[activeMatch.backupSourceLabel]
  );

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-6 sm:px-6">
      {/* Top export & controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#C1C9D6] pb-4 dark:border-[#262930]">
        <div className="space-y-0.5">
          <h2 className="text-lg font-semibold text-[#14171F] dark:text-[#F1F3F5]">
            Repuestos sanos encontrados ({visibleList.length})
          </h2>
          <p className="text-xs text-[#47505E] dark:text-[#9BA1AE]">
            Verifica lado a lado cada coincidencia, confirma los repuestos válidos y descarga la
            lista o el script seguro con cuarentena.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {eligibleForBatch.length > 0 && (
            <button
              type="button"
              disabled={Boolean(batchProgress) || selectedBatchMatches.length === 0}
              onClick={() => void onReplaceBatchOnDisk(selectedBatchMatches, keepQuarantineBackup)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#16A34A] px-3.5 py-1.5 text-xs font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#15803D] disabled:cursor-not-allowed disabled:bg-[#E2E5EC] disabled:text-[#47505E] dark:disabled:bg-[#262930] dark:disabled:text-[#8A92A0]"
              title={
                selectedBatchMatches.length === 0
                  ? 'Marca una o varias coincidencias en la lista izquierda para sustituirlas en lote'
                  : `Copiar y sustituir ${selectedBatchMatches.length} foto(s) de una vez`
              }
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              {batchProgress
                ? `Sustituyendo (${batchProgress.current}/${batchProgress.total})…`
                : `Sustituir lote (${selectedBatchMatches.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopyPairs()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
          >
            <Copy className="h-3.5 w-3.5" />
            Copiar lista
          </button>
          <button
            type="button"
            onClick={handleDownloadTxt}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
          >
            <Download className="h-3.5 w-3.5" />
            .txt
          </button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
          >
            <Download className="h-3.5 w-3.5" />
            .csv
          </button>
          <button
            type="button"
            onClick={handleDownloadShellScript}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap"
          >
            <Terminal className="h-3.5 w-3.5" />
            Script seguro .sh (Mac/Linux)
          </button>
        </div>
      </div>

      {/* Live batch replacement progress bar */}
      {batchProgress && (
        <div className="space-y-1.5 rounded-xl border border-[#16A34A]/40 bg-[#16A34A]/[0.06] px-4 py-3 text-xs dark:border-[#4ADE80]/30 dark:bg-[#16A34A]/10">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              Copiando y sustituyendo en lote ({batchProgress.current} / {batchProgress.total})
            </span>
            <span className="truncate font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
              {batchProgress.currentName}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#E2E5EC] dark:bg-[#262930]">
            <div
              className="h-full bg-[#16A34A] transition-all duration-150"
              style={{
                width: `${Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Main Layout: Sidebar queue + Side-by-side comparator */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left column: Match queue + Batch selection */}
        <aside className="space-y-2 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-3 dark:border-[#282B33] dark:bg-[#1A1C20] lg:col-span-3">
          <div className="flex items-center justify-between px-1 pb-1.5 text-xs">
            <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
              Coincidencias
            </span>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
              <input
                type="checkbox"
                checked={showDiscarded}
                onChange={(e) => setShowDiscarded(e.target.checked)}
                className="accent-[#2563EB]"
              />
              Ver descartados
            </label>
          </div>

          {/* Batch multi-select toolbar */}
          {eligibleForBatch.length > 0 && (
            <div className="space-y-2 rounded-lg border border-[#C1C9D6] bg-[#D7DCE4] p-2 text-[11px] dark:border-[#282B33] dark:bg-[#121316]">
              <div className="flex items-center justify-between gap-2">
                <label
                  title={
                    hasMultipleCandidatesPerPhoto
                      ? 'Selecciona automáticamente la mejor copia sana por cada foto dañada (mayor calidad y resolución), sin sobrescribir dos veces.'
                      : 'Seleccionar todas las fotos pendientes para sustitución en lote'
                  }
                  className="inline-flex cursor-pointer select-none items-center gap-1.5 font-medium text-[#14171F] dark:text-[#E2E6EE]"
                >
                  <input
                    type="checkbox"
                    checked={allEligibleSelected}
                    disabled={Boolean(batchProgress)}
                    onChange={toggleSelectAllBatch}
                    className="accent-[#16A34A]"
                  />
                  <span>
                    {allEligibleSelected
                      ? 'Quitar selección'
                      : hasMultipleCandidatesPerPhoto
                        ? `Seleccionar mejores (${bestEligibleMatches.length})`
                        : `Seleccionar todas (${bestEligibleMatches.length})`}
                  </span>
                </label>
                {selectedBatchMatches.length > 0 && (
                  <span className="font-mono text-[#16A34A] tabular-nums dark:text-[#4ADE80]">
                    {selectedBatchMatches.length} sel.
                  </span>
                )}
              </div>

              <p className="text-[10px] leading-snug text-[#47505E] dark:text-[#8A92A0]">
                {hasMultipleCandidatesPerPhoto
                  ? '1 mejor copia por foto dañada · Mayús + clic para rango'
                  : 'Mayús + clic en la lista para seleccionar un rango'}
              </p>

              <button
                type="button"
                disabled={selectedBatchMatches.length === 0 || Boolean(batchProgress)}
                onClick={() => void onReplaceBatchOnDisk(selectedBatchMatches, keepQuarantineBackup)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-[#16A34A] px-2.5 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#15803D] disabled:cursor-not-allowed disabled:bg-[#E2E5EC] disabled:text-[#47505E] dark:disabled:bg-[#262930] dark:disabled:text-[#8A92A0]"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
                {batchProgress
                  ? `Procesando lote (${batchProgress.current}/${batchProgress.total})…`
                  : `Copiar y sustituir lote (${selectedBatchMatches.length})`}
              </button>
            </div>
          )}

          <ul ref={queueListRef} className="max-h-[600px] space-y-1.5 overflow-y-auto scroll-smooth pr-0.5 select-none">
            {visibleList.map((m) => {
              const selected = activeMatch?.id === m.id;
              const isReplaced = m.status === 'replaced_on_disk';
              const isLastDone = lastCompletedId === m.id && !selected;
              const isDiscarded = m.status === 'discarded';
              const isCheckedForBatch = selectedBatchIds.has(m.id);
              const candidateCountForThisPhoto =
                eligibleCountByProblemId.get(m.problemPhoto.id) ?? 0;
              const isBestOfMultiple =
                candidateCountForThisPhoto > 1 && bestEligibleIdSet.has(m.id);
              const isExactName =
                m.problemPhoto.name.trim().toLowerCase() ===
                m.replacementPhoto.name.trim().toLowerCase();

              return (
                <li
                  key={m.id}
                  ref={(el) => {
                    if (el) {
                      itemRefs.current.set(m.id, el);
                    } else {
                      itemRefs.current.delete(m.id);
                    }
                  }}
                >
                  <div
                    className={`flex w-full items-center gap-2 rounded-lg border p-2 transition-colors ${
                      selected
                        ? 'border-[#2563EB] bg-[#2563EB]/8 dark:bg-[#2563EB]/15'
                        : isLastDone && isReplaced
                          ? 'border-[#16A34A]/45 bg-[#16A34A]/[0.08] dark:border-[#4ADE80]/35 dark:bg-[#16A34A]/12'
                          : 'border-transparent hover:bg-[#CED5DF] dark:hover:bg-[#22252C]'
                    } ${isReplaced && !isLastDone ? 'opacity-60' : isReplaced ? 'opacity-85' : ''}`}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Seleccionar ${m.problemPhoto.name} para sustitución en lote`}
                      title="Clic para seleccionar · Mayús + clic para seleccionar un rango"
                      checked={isReplaced ? true : isCheckedForBatch}
                      disabled={isReplaced || isDiscarded || Boolean(batchProgress)}
                      onMouseDown={(e) => {
                        shiftHeldRef.current = e.shiftKey;
                      }}
                      onKeyDown={(e) => {
                        shiftHeldRef.current = e.shiftKey;
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        shiftHeldRef.current = e.shiftKey;
                      }}
                      onChange={() => {
                        toggleBatchItem(m.id, shiftHeldRef.current);
                        shiftHeldRef.current = false;
                      }}
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isReplaced
                          ? 'cursor-not-allowed accent-[#9BA1AE]'
                          : 'cursor-pointer accent-[#16A34A]'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        clearPendingAutoAdvance();
                        setJustReplacedId(null);
                        onSelectMatch(m.id);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <div className="h-10 w-12 shrink-0 overflow-hidden rounded bg-[#181A1F]">
                        {m.replacementPhoto.thumbnailUrl && (
                          <img
                            src={m.replacementPhoto.thumbnailUrl}
                            alt={m.replacementPhoto.name}
                            referrerPolicy="no-referrer"
                            className={`h-full w-full object-cover ${isReplaced ? 'grayscale' : ''}`}
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 text-xs">
                        <p
                          className={`truncate font-mono ${
                            isExactName
                              ? 'block w-fit max-w-full rounded bg-[#16A34A] px-1.5 py-0.5 text-[11px] font-semibold text-white dark:bg-[#15803D] dark:text-white'
                              : 'font-medium text-[#14171F] dark:text-[#F1F3F5]'
                          }`}
                          title={m.problemPhoto.name}
                        >
                          {m.problemPhoto.name}
                        </p>
                        <p
                          className={`truncate text-[11px] ${
                            isReplaced
                              ? 'font-medium text-[#47505E] dark:text-[#8A92A0]'
                              : 'text-[#47505E] dark:text-[#9BA1AE]'
                          }`}
                        >
                          {isReplaced ? (
                            '✓ Sustituida en disco'
                          ) : (
                            <>
                              {formatReplacementStatus(m.status)}
                              {isBestOfMultiple && (
                                <span className="ml-1 font-semibold text-[#16A34A] dark:text-[#4ADE80]">
                                  · Mejor ({candidateCountForThisPhoto})
                                </span>
                              )}
                            </>
                          )}
                        </p>
                      </div>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* Right column: Side-by-side Comparison Studio */}
        <div className="space-y-4 lg:col-span-9">
          {activeMatch ? (
            <>
              {/* Viewer controls */}
              <div className="flex min-h-[36px] flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-[#47505E] dark:text-[#9BA1AE] tabular-nums">
                  <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                    {formatMatchMethodLabel(activeMatch.matchMethod)}
                  </span>
                  {activeMatch.hammingDistance !== null && (
                    <>
                      {' · '}
                      <span className="font-mono">dHash Δ {activeMatch.hammingDistance}</span>
                    </>
                  )}
                  {' · '}
                  <span>{formatReplacementStatus(activeMatch.status)}</span>
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] p-0.5 dark:border-[#282B33] dark:bg-[#121316]">
                    <button
                      type="button"
                      onClick={() => setViewMode('side_by_side')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                        viewMode === 'side_by_side'
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#47505E] dark:text-[#9BA1AE]'
                      }`}
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      Lado a lado
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('curtain')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                        viewMode === 'curtain'
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#47505E] dark:text-[#9BA1AE]'
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      Cortina
                    </button>
                  </div>

                  {viewMode === 'side_by_side' && (
                    <button
                      type="button"
                      onClick={() => setZoom100((z) => !z)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#F1F3F5]"
                    >
                      {zoom100 ? (
                        <Minimize2 className="h-3.5 w-3.5" />
                      ) : (
                        <Maximize2 className="h-3.5 w-3.5" />
                      )}
                      {zoom100 ? 'Ajustar' : 'Zoom 100 %'}
                    </button>
                  )}
                </div>
              </div>

              {/* Viewport (fixed height so the decision bar below never shifts vertically) */}
              {viewMode === 'curtain' ? (
                <div className="flex h-[548px] flex-col gap-3 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
                  <div className="flex shrink-0 items-center justify-between gap-2 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0">Izquierda:</span>
                      <span
                        className={`truncate rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                          isExactFilenameMatch
                            ? 'bg-[#16A34A] text-white dark:bg-[#15803D] dark:text-white'
                            : 'bg-[#DC2626] text-white dark:bg-[#B91C1C] dark:text-white'
                        }`}
                        title={activeMatch.problemPhoto.relativePath}
                      >
                        {activeMatch.problemPhoto.name}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono tabular-nums">{curtainPos}%</span>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0">Derecha:</span>
                      <span
                        className={`truncate rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                          isExactFilenameMatch
                            ? 'bg-[#16A34A] text-white dark:bg-[#15803D] dark:text-white'
                            : 'bg-[#DC2626] text-white dark:bg-[#B91C1C] dark:text-white'
                        }`}
                        title={activeMatch.replacementPhoto.relativePath}
                      >
                        {activeMatch.replacementPhoto.name}
                      </span>
                    </div>
                  </div>
                  <div className="photo-canvas-bg relative min-h-0 w-full flex-1 overflow-hidden rounded-lg border border-[#282B33]">
                    {backupUrl && (
                      <img
                        src={backupUrl}
                        alt={activeMatch.replacementPhoto.relativePath}
                        referrerPolicy="no-referrer"
                        className="absolute inset-0 h-full w-full object-contain"
                      />
                    )}
                    {displayedPrimaryUrl && (
                      <div
                        className="absolute inset-0 overflow-hidden"
                        style={{ clipPath: `inset(0 ${100 - curtainPos}% 0 0)` }}
                      >
                        <img
                          src={displayedPrimaryUrl}
                          alt={activeMatch.problemPhoto.relativePath}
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
                    className="w-full shrink-0 accent-[#2563EB]"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <CompareCard
                    label={`Dispositivo 1 · Con error (${primaryLabel ?? 'Principal'})`}
                    record={activeMatch.problemPhoto}
                    imageUrl={displayedPrimaryUrl}
                    zoom100={zoom100}
                    filenameExactMatch={isExactFilenameMatch}
                    replacedVisual={isVisuallyReplaced}
                  />
                  <CompareCard
                    label={`Dispositivo 2 · Repuesto sano (${activeMatch.backupSourceLabel})`}
                    record={activeMatch.replacementPhoto}
                    imageUrl={backupUrl}
                    zoom100={zoom100}
                    filenameExactMatch={isExactFilenameMatch}
                  />
                </div>
              )}

              {/* Decision bar */}
              <div className="space-y-3 rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {activeMatch.status === 'replaced_on_disk' ? (
                      <button
                        type="button"
                        disabled
                        className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg bg-[#E2E5EC] px-4 py-2 text-xs font-semibold text-[#47505E] dark:bg-[#262930] dark:text-[#8A92A0]"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Ya sustituida en disco
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyMatchId === activeMatch.id || Boolean(batchProgress)}
                        onClick={async () => {
                          if (canWriteDirect || supportsDirectoryPicker()) {
                            const targetId = activeMatch.id;
                            const ok = await onReplaceOnDisk(activeMatch, keepQuarantineBackup);
                            if (ok) {
                              setShowReplacePanel(false);
                              showReplacedAndAdvance(targetId);
                            }
                          } else {
                            setShowReplacePanel((open) => !open);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#16A34A] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#15803D] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                        {busyMatchId === activeMatch.id
                          ? 'Copiando y sustituyendo…'
                          : 'Copiar foto buena y sustituir la mala'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={
                        activeMatch.status === 'replaced_on_disk' ||
                        busyMatchId === activeMatch.id ||
                        Boolean(batchProgress)
                      }
                      onClick={() => {
                        clearPendingAutoAdvance();
                        setJustReplacedId(null);
                        setLastCompletedId(activeMatch.id);
                        onConfirmMatch(activeMatch.id);
                        selectNextInList(activeMatch.id, 'confirm');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-[#E2E5EC] disabled:text-[#47505E] dark:disabled:bg-[#262930] dark:disabled:text-[#8A92A0]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Confirmar como repuesto
                    </button>

                    <button
                      type="button"
                      disabled={
                        activeMatch.status === 'replaced_on_disk' ||
                        busyMatchId === activeMatch.id ||
                        Boolean(batchProgress)
                      }
                      onClick={() => {
                        clearPendingAutoAdvance();
                        setJustReplacedId(null);
                        onDiscardMatch(activeMatch.id);
                        selectNextInList(activeMatch.id, 'discard');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] px-3.5 py-2 text-xs font-medium text-[#47505E] hover:bg-[#CED5DF] hover:text-[#DC2626] disabled:cursor-not-allowed disabled:opacity-40 dark:border-[#323640] dark:text-[#9BA1AE] dark:hover:bg-[#23262D]"
                    >
                      <X className="h-3.5 w-3.5" />
                      Descartar
                    </button>
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                    <input
                      type="checkbox"
                      checked={keepQuarantineBackup}
                      onChange={(e) => setKeepQuarantineBackup(e.target.checked)}
                      className="accent-[#2563EB]"
                    />
                    <span>Guardar respaldo de la mala en {QUARANTINE_DIR}/</span>
                  </label>
                </div>

                {activeMatch.actionNote && (
                  <p className="font-mono text-[11px] text-[#16A34A] dark:text-[#4ADE80]">
                    ✓ {activeMatch.actionNote}
                  </p>
                )}

                {/* Copy & Replace Assistant Panel (when opened in browser read-only mode) */}
                {!canWriteDirect && showReplacePanel && activeMatch.status !== 'replaced_on_disk' && (() => {
                  const targetName = resolveTargetFilename(activeMatch);
                  const singleCmd = buildSingleCopyReplaceCommand(
                    activeMatch,
                    primaryLabel,
                    backupRootPaths,
                    keepQuarantineBackup
                  );
                  const badFolder = activeMatch.problemPhoto.relativePath.includes('/')
                    ? `${primaryLabel ?? ''}${activeMatch.problemPhoto.relativePath.slice(
                        0,
                        activeMatch.problemPhoto.relativePath.lastIndexOf('/') + 1
                      )}`
                    : primaryLabel ?? '/';

                  return (
                    <div className="space-y-3 rounded-lg border border-[#16A34A]/35 bg-[#16A34A]/[0.04] p-4 text-xs dark:border-[#4ADE80]/30 dark:bg-[#16A34A]/10">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-0.5">
                          <p className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                            Este navegador bloquea la sustitución automática directa en disco
                          </p>
                          <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                            Para que la app copie y sustituya automáticamente en 1 clic sin intervención manual, ábrela en <strong>Chrome</strong> o <strong>Edge</strong> (en Brave/Safari/Firefox el navegador impide escribir en carpetas locales).
                          </p>
                          <p className="font-mono text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                            Origen (buena):{' '}
                            <span className="text-[#14171F] dark:text-[#E2E6EE]">
                              [{activeMatch.backupSourceLabel}] {activeMatch.replacementPhoto.relativePath}
                            </span>
                            <br />
                            Destino (sustituir):{' '}
                            <span className="text-[#14171F] dark:text-[#E2E6EE]">
                              {badFolder}
                              {targetName}
                            </span>
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowReplacePanel(false)}
                          aria-label="Cerrar panel de sustitución"
                          className="rounded p-1 text-[#47505E] hover:bg-[#E2E5EC] dark:text-[#9BA1AE] dark:hover:bg-[#262930]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={savingCopy}
                          onClick={() => void handleSaveGoodCopyToReplaceBad(activeMatch)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#16A34A] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#15803D] disabled:opacity-50"
                        >
                          <FolderOutput className="h-3.5 w-3.5" />
                          Guardar buena como "{targetName}"
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleCopySingleCommand(singleCmd)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-2 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                        >
                          {copiedCmd ? (
                            <Check className="h-3.5 w-3.5 text-[#16A34A]" />
                          ) : (
                            <Terminal className="h-3.5 w-3.5" />
                          )}
                          {copiedCmd ? 'Comando copiado' : 'Copiar comando Terminal'}
                        </button>

                        {supportsDirectoryPicker() && (
                          <button
                            type="button"
                            onClick={() => void onConnectWritablePrimary()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/40 bg-[#E6EBF1] px-3 py-2 text-xs font-medium text-[#2563EB] hover:bg-[#2563EB]/10 dark:bg-[#1A1C20] dark:text-[#60A5FA]"
                          >
                            <HardDriveDownload className="h-3.5 w-3.5" />
                            Activar escritura directa en carpeta destino
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            const targetId = activeMatch.id;
                            onMarkReplacedManually(
                              targetId,
                              `Sustituida manualmente por ${activeMatch.replacementPhoto.name}`
                            );
                            setShowReplacePanel(false);
                            showReplacedAndAdvance(targetId);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-2 text-xs font-medium text-[#47505E] hover:text-[#14171F] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Ya la sustituí
                        </button>
                      </div>

                      <div className="rounded-md border border-[#C1C9D6] bg-[#D7DCE4] p-2.5 font-mono text-[11px] break-all text-[#14171F] select-all dark:border-[#282B33] dark:bg-[#121316] dark:text-[#D5D9E2]">
                        {singleCmd}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Forensic row profile comparison */}
              <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-4 dark:border-[#282B33] dark:bg-[#1A1C20]">
                <RowProfileChart
                  primary={activeMatch.problemPhoto}
                  secondary={activeMatch.replacementPhoto}
                />
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-10 text-center text-sm text-[#47505E] dark:border-[#282B33] dark:bg-[#1A1C20] dark:text-[#9BA1AE]">
              Todas las coincidencias han sido descartadas. Activa "Ver descartados" o escanea otro
              disco en el Paso 2.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function CompareCard({
  label,
  record,
  imageUrl,
  zoom100,
  filenameExactMatch,
  replacedVisual = false,
}: {
  label: string;
  record: PhotoFileRecord;
  imageUrl: string | null;
  zoom100: boolean;
  filenameExactMatch: boolean;
  replacedVisual?: boolean;
}) {
  const healthCls = replacedVisual
    ? 'text-[#16A34A] dark:text-[#4ADE80]'
    : record.health === 'sana'
      ? 'text-[#16A34A] dark:text-[#4ADE80]'
      : record.health === 'sospechosa'
        ? 'text-[#D97706] dark:text-[#FBBF24]'
        : 'text-[#DC2626] dark:text-[#F87171]';

  return (
    <div className="flex h-[548px] flex-col rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] dark:border-[#282B33] dark:bg-[#1A1C20]">
      <div className="flex h-[60px] shrink-0 items-center justify-between gap-2 border-b border-[#C1C9D6] px-4 py-2 dark:border-[#282B33]">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]" title={label}>
            {label}
          </p>
          <p
            className={`mt-1 block w-fit max-w-full truncate rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
              filenameExactMatch
                ? 'bg-[#16A34A] text-white dark:bg-[#15803D] dark:text-white'
                : 'bg-[#DC2626] text-white dark:bg-[#B91C1C] dark:text-white'
            }`}
            title={record.relativePath}
          >
            {record.relativePath}
          </p>
        </div>
        <span className={`text-xs font-semibold shrink-0 ${healthCls}`}>
          {replacedVisual ? 'Sustituida' : formatHealthLabel(record.health)}
        </span>
      </div>

      <div
        className={`photo-canvas-bg relative flex h-[300px] w-full shrink-0 items-center justify-center border-b border-[#C1C9D6] dark:border-[#282B33] ${
          zoom100 ? 'overflow-auto' : 'overflow-hidden'
        } ${replacedVisual ? 'ring-2 ring-inset ring-[#16A34A] dark:ring-[#4ADE80]' : ''}`}
      >
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={record.relativePath}
            referrerPolicy="no-referrer"
            className={zoom100 ? 'max-w-none' : 'h-full w-full object-contain'}
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-xs text-[#9BA1AE]">
            <FileWarning className="h-7 w-7 text-[#DC2626]" />
            <span>No decodificable</span>
          </div>
        )}
        {replacedVisual && (
          <span className="pointer-events-none absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded-md bg-[#16A34A]/95 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm">
            <Check className="h-3.5 w-3.5" />
            Sustituida
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3.5 text-xs">
        <div className="flex shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap font-mono text-[11px] text-[#14171F] dark:text-[#E2E6EE] tabular-nums">
          <span className="truncate">{formatResolution(record.width, record.height)}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0">{formatBytes(record.size)}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0">{record.format}</span>
        </div>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto border-t border-[#C1C9D6] pt-2 pr-1 dark:border-[#282B33]">
          {record.findings.map((f, idx) => (
            <div key={`${f.code}-${idx}`} className="flex items-start gap-1.5 text-[11px]">
              {f.severity === 'error' ? (
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#DC2626] dark:text-[#F87171]" />
              ) : f.severity === 'warning' ? (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D97706] dark:text-[#FBBF24]" />
              ) : (
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#16A34A] dark:text-[#4ADE80]" />
              )}
              <span className="text-[#47505E] dark:text-[#C5CAD6]">{f.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
