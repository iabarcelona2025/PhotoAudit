import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { AuditLogView } from './components/AuditLogView';
import { ComparisonTableView } from './components/ComparisonTableView';
import { DecisionStudioView } from './components/DecisionStudioView';
import { FolderSetupView } from './components/FolderSetupView';
import { ActiveTab, TopBar } from './components/TopBar';
import { WorkspaceStats, WorkspaceToolbar } from './components/WorkspaceToolbar';
import {
  buildAuditLogCsv,
  buildComparisonCsv,
  triggerCsvDownload,
} from './engine/csvExport';
import { createSyntheticDemoWorkspace } from './engine/demoGenerator';
import { executeGroupDecision, importMiOnlyToLab } from './engine/fileOperations';
import { analyzePhotoFile } from './engine/forensicAnalyzer';
import { pickNativeDirectory } from './engine/fsAdapter';
import { matchLabAndMiPhotos } from './engine/matcher';
import {
  AuditLogEntry,
  ComparisonGroup,
  DecisionAction,
  DirectoryAdapter,
  PhotoFileRecord,
  QUARANTINE_LAB_DIR,
  QUARANTINE_MI_DIR,
  ScanConfig,
  ScanProgress,
} from './engine/types';

const DEFAULT_CONFIG: ScanConfig = {
  mode: 'copiar',
  matchByFilename: false,
  maxDHashDistance: 10,
  maxTopDHashDistance: 9,
  flatBandMinPercent: 14,
  thumbnailResolutionRatio: 1.25,
  thumbnailSizeRatio: 1.4,
};

const IDLE_PROGRESS: ScanProgress = {
  phase: 'idle',
  message: '',
  current: 0,
  total: 0,
  skippedQuarantineLab: 0,
  skippedQuarantineMi: 0,
};

interface ToastNotice {
  id: number;
  tone: 'ok' | 'error';
  text: string;
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem('lab_mi_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // Ignore storage access errors
    }
    return 'dark';
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('carpetas');
  const [labAdapter, setLabAdapter] = useState<DirectoryAdapter | null>(null);
  const [miAdapter, setMiAdapter] = useState<DirectoryAdapter | null>(null);
  const [config, setConfig] = useState<ScanConfig>(DEFAULT_CONFIG);
  const [progress, setProgress] = useState<ScanProgress>(IDLE_PROGRESS);
  const [pickerError, setPickerError] = useState<string | null>(null);

  const [groups, setGroups] = useState<ComparisonGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [isBatchImporting, setIsBatchImporting] = useState(false);
  const [toast, setToast] = useState<ToastNotice | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('lab_mi_theme', theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

  const showToast = useCallback((text: string, tone: 'ok' | 'error' = 'ok') => {
    const id = Date.now();
    setToast({ id, tone, text });
    window.setTimeout(() => {
      setToast((curr) => (curr && curr.id === id ? null : curr));
    }, 4500);
  }, []);

  const stats: WorkspaceStats | null = useMemo(() => {
    if (groups.length === 0) return null;
    let totalLab = 0;
    let totalMi = 0;
    let pendingDecisions = 0;
    let damagedLab = 0;
    let suspectLab = 0;
    let thumbnailsLab = 0;
    let onlyMi = 0;

    for (const g of groups) {
      if (g.lab) {
        totalLab++;
        if (g.lab.health === 'dañada') damagedLab++;
        if (g.lab.health === 'sospechosa') suspectLab++;
      }
      if (g.mi) totalMi++;
      if (g.requiresDecision && g.decision === 'pending') pendingDecisions++;
      if (g.alertKind === 'possible_lab_thumbnail') thumbnailsLab++;
      if (g.alertKind === 'only_mi' && g.decision !== 'imported_to_lab') onlyMi++;
    }

    return {
      totalLab,
      totalMi,
      pendingDecisions,
      damagedLab,
      suspectLab,
      thumbnailsLab,
      onlyMi,
    };
  }, [groups]);

  const pendingCount = stats?.pendingDecisions ?? 0;

  const isScanning =
    progress.phase === 'listing' ||
    progress.phase === 'analyzing_lab' ||
    progress.phase === 'analyzing_mi' ||
    progress.phase === 'matching';

  const handlePickLab = useCallback(async () => {
    setPickerError(null);
    try {
      const adapter = await pickNativeDirectory('lab-recovery-dir');
      setLabAdapter(adapter);
      showToast(`Carpeta LAB seleccionada: ${adapter.label}`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo abrir el selector de carpeta LAB.';
      setPickerError(msg);
    }
  }, [showToast]);

  const handlePickMi = useCallback(async () => {
    setPickerError(null);
    try {
      const adapter = await pickNativeDirectory('mi-backup-dir');
      setMiAdapter(adapter);
      showToast(`Carpeta MI seleccionada: ${adapter.label}`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo abrir el selector de carpeta MI.';
      setPickerError(msg);
    }
  }, [showToast]);

  const runScan = useCallback(
    async (
      targetLab: DirectoryAdapter,
      targetMi: DirectoryAdapter,
      activeConfig: ScanConfig
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const signal = controller.signal;

      setPickerError(null);
      setProgress({
        phase: 'listing',
        message: 'Recorriendo carpetas LAB y MI (omitiendo cuarentenas)…',
        current: 0,
        total: 0,
        skippedQuarantineLab: 0,
        skippedQuarantineMi: 0,
      });

      try {
        const [labList, miList] = await Promise.all([
          targetLab.listPhotoFiles([QUARANTINE_LAB_DIR], signal),
          targetMi.listPhotoFiles([QUARANTINE_MI_DIR], signal),
        ]);

        const totalFiles = labList.files.length + miList.files.length;
        if (totalFiles === 0) {
          setGroups([]);
          setActiveGroupId(null);
          setProgress({
            phase: 'done',
            message: 'No se encontraron imágenes compatibles en LAB ni en MI.',
            current: 0,
            total: 0,
            skippedQuarantineLab: labList.skippedQuarantineCount,
            skippedQuarantineMi: miList.skippedQuarantineCount,
          });
          return;
        }

        const labRecords: PhotoFileRecord[] = [];
        const miRecords: PhotoFileRecord[] = [];
        let processed = 0;

        for (const entry of labList.files) {
          if (signal.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
          setProgress({
            phase: 'analyzing_lab',
            message: `Analizando LAB: ${entry.relativePath}`,
            current: processed,
            total: totalFiles,
            skippedQuarantineLab: labList.skippedQuarantineCount,
            skippedQuarantineMi: miList.skippedQuarantineCount,
          });

          try {
            const buf = await targetLab.readFileBuffer(entry.relativePath);
            const rec = await analyzePhotoFile(entry, 'LAB', buf, activeConfig);
            labRecords.push(rec);
          } catch (err) {
            labRecords.push({
              id: `LAB:${entry.relativePath}`,
              origin: 'LAB',
              name: entry.name,
              relativePath: entry.relativePath,
              size: entry.size,
              lastModified: entry.lastModified,
              format: 'DESCONOCIDO',
              extension: '',
              width: 0,
              height: 0,
              decodesOk: false,
              eofMarkerOk: false,
              rawContainerOk: null,
              embeddedPreviewFound: null,
              health: 'dañada',
              findings: [
                {
                  code: 'READ_ERROR',
                  severity: 'error',
                  label: 'Error de lectura del archivo',
                  detail: err instanceof Error ? err.message : 'No se pudo leer el archivo.',
                },
              ],
              bandAnalysis: null,
              sha256: `err-${entry.relativePath}`,
              dHash: null,
              dHashTop: null,
              thumbnailUrl: null,
            });
          }

          processed++;
          if (processed % 3 === 0) {
            await new Promise((r) => setTimeout(r, 0));
          }
        }

        for (const entry of miList.files) {
          if (signal.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
          setProgress({
            phase: 'analyzing_mi',
            message: `Analizando MI: ${entry.relativePath}`,
            current: processed,
            total: totalFiles,
            skippedQuarantineLab: labList.skippedQuarantineCount,
            skippedQuarantineMi: miList.skippedQuarantineCount,
          });

          try {
            const buf = await targetMi.readFileBuffer(entry.relativePath);
            const rec = await analyzePhotoFile(entry, 'MI', buf, activeConfig);
            miRecords.push(rec);
          } catch (err) {
            miRecords.push({
              id: `MI:${entry.relativePath}`,
              origin: 'MI',
              name: entry.name,
              relativePath: entry.relativePath,
              size: entry.size,
              lastModified: entry.lastModified,
              format: 'DESCONOCIDO',
              extension: '',
              width: 0,
              height: 0,
              decodesOk: false,
              eofMarkerOk: false,
              rawContainerOk: null,
              embeddedPreviewFound: null,
              health: 'dañada',
              findings: [
                {
                  code: 'READ_ERROR',
                  severity: 'error',
                  label: 'Error de lectura del archivo',
                  detail: err instanceof Error ? err.message : 'No se pudo leer el archivo.',
                },
              ],
              bandAnalysis: null,
              sha256: `err-${entry.relativePath}`,
              dHash: null,
              dHashTop: null,
              thumbnailUrl: null,
            });
          }

          processed++;
          if (processed % 3 === 0) {
            await new Promise((r) => setTimeout(r, 0));
          }
        }

        setProgress({
          phase: 'matching',
          message: 'Agrupando por SHA-256, dHash, mitad superior y nombre…',
          current: totalFiles,
          total: totalFiles,
          skippedQuarantineLab: labList.skippedQuarantineCount,
          skippedQuarantineMi: miList.skippedQuarantineCount,
        });

        await new Promise((r) => setTimeout(r, 0));
        const matched = matchLabAndMiPhotos(labRecords, miRecords, activeConfig);
        const firstPending = matched.find((g) => g.requiresDecision && g.decision === 'pending');
        const pendingTotal = matched.filter(
          (g) => g.requiresDecision && g.decision === 'pending'
        ).length;

        setGroups(matched);
        setActiveGroupId(firstPending?.id ?? matched[0]?.id ?? null);
        setProgress({
          phase: 'done',
          message:
            pendingTotal > 0
              ? `Análisis completado · Pausado con ${pendingTotal} casos para decidir`
              : `Análisis completado · ${matched.length} grupos sin conflictos pendientes`,
          current: totalFiles,
          total: totalFiles,
          skippedQuarantineLab: labList.skippedQuarantineCount,
          skippedQuarantineMi: miList.skippedQuarantineCount,
        });

        setLogs((prev) => [
          {
            id: `SCAN-${Date.now().toString(36)}`,
            timestamp: new Date().toISOString(),
            action: 'scan_summary',
            summary: `Escaneo completado: ${labRecords.length} en LAB, ${miRecords.length} en MI, ${pendingTotal} pausadas para decisión (omitidas en cuarentena: ${labList.skippedQuarantineCount} LAB / ${miList.skippedQuarantineCount} MI).`,
            status: 'ok',
          },
          ...prev,
        ]);

        // Automatic pause on Decision Studio when cases require user review
        if (firstPending) {
          setActiveTab('decisiones');
          showToast(
            `Pausa interactiva: ${pendingTotal} ${pendingTotal === 1 ? 'foto requiere' : 'fotos requieren'} tu decisión.`
          );
        } else {
          setActiveTab('tabla');
          showToast('Escaneo finalizado sin conflictos pendientes.');
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          setProgress((p) => ({
            ...p,
            phase: 'cancelled',
            message: 'Análisis cancelado por el usuario.',
          }));
          return;
        }
        const msg = err instanceof Error ? err.message : 'Error inesperado durante el análisis.';
        setProgress((p) => ({
          ...p,
          phase: 'error',
          message: 'El análisis se detuvo por un error.',
          errorMessage: msg,
        }));
        showToast(msg, 'error');
      }
    },
    [showToast]
  );

  const handleStartScan = useCallback(() => {
    if (!labAdapter || !miAdapter) return;
    void runScan(labAdapter, miAdapter, config);
  }, [labAdapter, miAdapter, config, runScan]);

  const handleLoadSimulation = useCallback(async () => {
    setPickerError(null);
    try {
      const { lab, mi } = await createSyntheticDemoWorkspace();
      setLabAdapter(lab);
      setMiAdapter(mi);
      await runScan(lab, mi, config);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'No se pudo generar el entorno de simulación.';
      setPickerError(msg);
    }
  }, [config, runScan]);

  const handleCancelScan = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleDecide = useCallback(
    async (group: ComparisonGroup, action: DecisionAction) => {
      if (!labAdapter || !miAdapter) return;
      setBusyGroupId(group.id);
      try {
        const result = await executeGroupDecision(
          group,
          action,
          config.mode,
          labAdapter,
          miAdapter
        );

        let nextPendingId: string | null = null;
        setGroups((prev) => {
          const updated = prev.map((item) =>
            item.id === group.id
              ? {
                  ...item,
                  decision: result.newDecision,
                  decisionNote: result.decisionNote,
                  resolvedAt: new Date().toISOString(),
                }
              : item
          );
          const next = updated.find(
            (item) => item.id !== group.id && item.requiresDecision && item.decision === 'pending'
          );
          nextPendingId = next?.id ?? null;
          return updated;
        });

        setLogs((prev) => [...result.logs.reverse(), ...prev]);
        setActiveGroupId(nextPendingId);

        const labelMap: Record<DecisionAction, string> = {
          replace_lab: `LAB sustituida con MI (original respaldado en LAB/${QUARANTINE_LAB_DIR}/).`,
          keep_lab:
            config.mode === 'mover'
              ? `LAB mantenida · copia MI movida a MI/${QUARANTINE_MI_DIR}/.`
              : 'LAB mantenida · MI intacta.',
          untouched: 'Par marcado como sin tocar.',
          skip: 'Caso saltado para revisión posterior.',
        };
        showToast(labelMap[action]);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'No se pudo ejecutar la operación en disco.';
        setLogs((prev) => [
          {
            id: `ERR-${Date.now().toString(36)}`,
            timestamp: new Date().toISOString(),
            action: 'error',
            summary: msg,
            sourcePath: group.lab?.relativePath ?? group.mi?.relativePath,
            status: 'error',
          },
          ...prev,
        ]);
        showToast(msg, 'error');
      } finally {
        setBusyGroupId(null);
      }
    },
    [labAdapter, miAdapter, config.mode, showToast]
  );

  const handleImportSingleMi = useCallback(
    async (group: ComparisonGroup) => {
      if (!labAdapter || !miAdapter) return;
      setBusyGroupId(group.id);
      try {
        const result = await importMiOnlyToLab(group, config.mode, labAdapter, miAdapter);
        setGroups((prev) =>
          prev.map((item) =>
            item.id === group.id
              ? {
                  ...item,
                  decision: result.newDecision,
                  decisionNote: result.decisionNote,
                  resolvedAt: new Date().toISOString(),
                }
              : item
          )
        );
        setLogs((prev) => [...result.logs.reverse(), ...prev]);
        showToast(result.decisionNote);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Error al traer la fotografía desde MI.';
        showToast(msg, 'error');
      } finally {
        setBusyGroupId(null);
      }
    },
    [labAdapter, miAdapter, config.mode, showToast]
  );

  const handleImportAllMiOnly = useCallback(
    async (targets: ComparisonGroup[]) => {
      if (!labAdapter || !miAdapter || targets.length === 0) return;
      setIsBatchImporting(true);
      let okCount = 0;
      const newLogs: AuditLogEntry[] = [];
      const doneMap = new Map<string, string>();

      try {
        for (const group of targets) {
          const result = await importMiOnlyToLab(group, config.mode, labAdapter, miAdapter);
          doneMap.set(group.id, result.decisionNote);
          newLogs.push(...result.logs);
          okCount++;
        }

        setGroups((prev) =>
          prev.map((item) => {
            const note = doneMap.get(item.id);
            if (!note) return item;
            return {
              ...item,
              decision: 'imported_to_lab',
              decisionNote: note,
              resolvedAt: new Date().toISOString(),
            };
          })
        );
        setLogs((prev) => [...newLogs.reverse(), ...prev]);
        showToast(
          `${okCount} ${okCount === 1 ? 'foto traída' : 'fotos traídas'} a LAB/_desde_MI/ manteniendo subcarpetas.`
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Error durante la importación por lote desde MI.';
        showToast(msg, 'error');
      } finally {
        setIsBatchImporting(false);
      }
    },
    [labAdapter, miAdapter, config.mode, showToast]
  );

  const handleExportComparisonCsv = useCallback(
    (rows: ComparisonGroup[], suffix = 'comparacion_completa') => {
      if (rows.length === 0) return;
      const csv = buildComparisonCsv(rows);
      const stamp = new Date().toISOString().slice(0, 10);
      triggerCsvDownload(csv, `LAB_vs_MI_${suffix}_${stamp}.csv`);
      showToast(`CSV exportado (${rows.length} filas).`);
    },
    [showToast]
  );

  const handleExportLogsCsv = useCallback(() => {
    if (logs.length === 0) return;
    const csv = buildAuditLogCsv(logs);
    const stamp = new Date().toISOString().slice(0, 10);
    triggerCsvDownload(csv, `LAB_vs_MI_registro_${stamp}.csv`);
    showToast(`Registro CSV exportado (${logs.length} eventos).`);
  }, [logs, showToast]);

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-[#14171F] transition-colors duration-150 dark:bg-[#121316] dark:text-[#F1F3F5]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        pendingCount={pendingCount}
        totalGroups={groups.length}
        logCount={logs.length}
        canStartScan={Boolean(labAdapter && miAdapter)}
        isScanning={isScanning}
        onStartScan={handleStartScan}
        onExportCsv={() => handleExportComparisonCsv(groups, 'comparacion_completa')}
      />

      <WorkspaceToolbar
        mode={config.mode}
        onChangeMode={(mode) => setConfig((prev) => ({ ...prev, mode }))}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        stats={stats}
        isSimulation={labAdapter?.kind === 'virtual'}
        onJumpPending={() => {
          const next = groups.find((g) => g.requiresDecision && g.decision === 'pending');
          if (next) setActiveGroupId(next.id);
          setActiveTab('decisiones');
        }}
      />

      <main className="pb-16">
        {activeTab === 'carpetas' && (
          <FolderSetupView
            labAdapter={labAdapter}
            miAdapter={miAdapter}
            config={config}
            progress={progress}
            pickerError={pickerError}
            hasResults={groups.length > 0}
            onPickLab={() => void handlePickLab()}
            onPickMi={() => void handlePickMi()}
            onLoadSimulation={() => void handleLoadSimulation()}
            onUpdateConfig={(patch) => setConfig((prev) => ({ ...prev, ...patch }))}
            onStartScan={handleStartScan}
            onCancelScan={handleCancelScan}
            onOpenDecisionQueue={() => {
              const next = groups.find((g) => g.requiresDecision && g.decision === 'pending');
              if (next) setActiveGroupId(next.id);
              setActiveTab('decisiones');
            }}
            onOpenTable={() => setActiveTab('tabla')}
            pendingCount={pendingCount}
          />
        )}

        {activeTab === 'decisiones' && (
          <DecisionStudioView
            groups={groups}
            activeGroupId={activeGroupId}
            onSelectGroup={(id) => setActiveGroupId(id)}
            labAdapter={labAdapter}
            miAdapter={miAdapter}
            mode={config.mode}
            busyGroupId={busyGroupId}
            onDecide={handleDecide}
            onImportMiOnly={handleImportSingleMi}
            onGoToTable={() => setActiveTab('tabla')}
          />
        )}

        {activeTab === 'tabla' && (
          <ComparisonTableView
            groups={groups}
            busyGroupId={busyGroupId}
            isBatchImporting={isBatchImporting}
            onInspectGroup={(id) => {
              setActiveGroupId(id);
              setActiveTab('decisiones');
            }}
            onImportSingleMi={handleImportSingleMi}
            onImportAllMiOnly={handleImportAllMiOnly}
            onExportCsv={handleExportComparisonCsv}
          />
        )}

        {activeTab === 'registro' && (
          <AuditLogView
            logs={logs}
            labAdapter={labAdapter}
            miAdapter={miAdapter}
            onExportLogsCsv={handleExportLogsCsv}
          />
        )}
      </main>

      {/* Non-intrusive toast feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-3 rounded-lg border px-4 py-3 text-xs font-medium shadow-lg ${
            toast.tone === 'error'
              ? 'border-[#DC2626]/50 bg-[#FFFFFF] text-[#DC2626] dark:bg-[#1E1517] dark:text-[#FCA5A5]'
              : 'border-[#E2E5EC] bg-[#FFFFFF] text-[#14171F] dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#F1F3F5]'
          }`}
        >
          <span>{toast.text}</span>
          <button
            type="button"
            aria-label="Cerrar aviso"
            onClick={() => setToast(null)}
            className="shrink-0 opacity-65 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
