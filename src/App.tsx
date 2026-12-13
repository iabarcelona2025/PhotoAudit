import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { AccountWorkspaceView } from './components/AccountWorkspaceView';
import { AuthModal } from './components/AuthModal';
import {
  BatchConflictDecision,
  BatchConflictModal,
  BatchConflictPrompt,
} from './components/BatchConflictModal';
import { ReplacementsStudioView } from './components/ReplacementsStudioView';
import { Step1AnalyzerView } from './components/Step1AnalyzerView';
import { Step2BackupHunterView } from './components/Step2BackupHunterView';
import { ActiveView, TopBar } from './components/TopBar';
import { UserGuideView } from './components/UserGuideView';
import { WorkspaceToolbar } from './components/WorkspaceToolbar';
import { useAuth } from './firebase/authContext';
import {
  AuditHistoryEventData,
  CloudSavedAnalysisData,
  createRecoverySession,
  CreateRecoverySessionInput,
  deleteAuditHistoryEvent,
  deleteCloudBatchPreset,
  deleteRecoverySession,
  deleteSavedAnalysis,
  ensureUserProfile,
  hydrateCloudAnalysisToRecords,
  listAuditHistory,
  listCloudBatchPresets,
  listRecoverySessions,
  listSavedAnalyses,
  logAuditHistoryEvent,
  LogAuditHistoryInput,
  RecoverySessionData,
  RecoverySessionDisk,
  saveAnalysisToCloud,
  saveCloudBatchPreset,
  updateRecoverySession,
  UpdateRecoverySessionPatch,
  updateUserProfileStats,
  updateUserThemePreference,
  UserProfileData,
} from './firebase/userWorkspaceStore';
import { parseImportedAnalysisFile } from './engine/analysisArchive';
import {
  buildBatchPresetJson,
  deleteBatchPreset,
  listSavedBatchPresets,
  parseBatchPresetJson,
  saveBatchPreset,
  SavedBackupBatchFolder,
  SavedBackupBatchPreset,
} from './engine/batchPresetStore';
import { buildProblemListText, triggerTextDownload } from './engine/csvExport';
import { createSyntheticDemoDisks } from './engine/demoGenerator';
import { analyzePhotoFile } from './engine/forensicAnalyzer';
import { composeDisplayFolderPath } from './engine/format';
import {
  BrowserFileListAdapter,
  ensureReadPermission,
  isSameDirectoryAdapter,
  NativeDirectoryAdapter,
  pickNativeDirectory,
  supportsDirectoryPicker,
  VirtualDirectoryAdapter,
} from './engine/fsAdapter';
import {
  analyzeBatchCandidateControversy,
  executeSafeReplacementOnDisk,
  findMatchesForBackupCandidate,
  isUsableHealthyBackup,
  pickBestCandidatePerProblem,
} from './engine/replacementMatcher';
import { ScanEtaTracker } from './engine/scanEta';
import {
  BackupBatchQueueItem,
  DirectoryAdapter,
  PhotoFileRecord,
  ReplacementCandidate,
  ScanConfig,
  ScanProgress,
  SKIP_QUARANTINE_DIRS,
} from './engine/types';

const STORAGE_CATALOG_KEY = 'photoaudit_step1_catalog_v1';

const DEFAULT_CONFIG: ScanConfig = {
  detectGrayBands: true,
  flatBandMinPercent: 12,
  detectPossibleThumbnails: true,
  thumbnailMaxEdgePx: 600,
  thumbnailMaxSizeKb: 35,
  checkMetadataHeaders: true,
  matchByFilename: true,
  maxDHashDistance: 10,
  maxTopDHashDistance: 9,
  minReplacementScalePercent: 25,
};

const IDLE_PROGRESS: ScanProgress = {
  phase: 'idle',
  message: '',
  current: 0,
  total: 0,
  skippedQuarantine: 0,
  healthyCount: 0,
  suspectCount: 0,
  damagedCount: 0,
  matchesFoundLive: 0,
  isRescan: false,
  etaFinishAtMs: null,
  etaConfidence: 'warming',
  filesPerSec: null,
};

interface ToastNotice {
  id: number;
  tone: 'ok' | 'alert' | 'error';
  text: string;
  matchId?: string;
}

interface PersistedCatalog {
  primaryLabel: string;
  primaryRootPath?: string;
  problemPhotos: PhotoFileRecord[];
}

function loadSavedCatalog(): PersistedCatalog | null {
  try {
    const raw = localStorage.getItem(STORAGE_CATALOG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedCatalog;
    if (parsed && typeof parsed.primaryLabel === 'string' && Array.isArray(parsed.problemPhotos)) {
      return parsed;
    }
  } catch {
    // Ignore invalid storage data
  }
  return null;
}

function saveProblemCatalog(
  primaryLabel: string,
  problemPhotos: PhotoFileRecord[],
  primaryRootPath = ''
): void {
  try {
    localStorage.setItem(
      STORAGE_CATALOG_KEY,
      JSON.stringify({ primaryLabel, primaryRootPath, problemPhotos })
    );
  } catch {
    // Fallback without thumbnails if storage quota is tight
    try {
      const compact = problemPhotos.map((p) => ({ ...p, thumbnailUrl: null }));
      localStorage.setItem(
        STORAGE_CATALOG_KEY,
        JSON.stringify({ primaryLabel, primaryRootPath, problemPhotos: compact })
      );
    } catch {
      // Ignore storage quota errors cleanly
    }
  }
}

async function readFileBufferWithRetry(
  adapter: DirectoryAdapter,
  relativePath: string
): Promise<ArrayBuffer> {
  try {
    return await adapter.readFileBuffer(relativePath);
  } catch {
    await new Promise((r) => setTimeout(r, 45));
    return adapter.readFileBuffer(relativePath);
  }
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem('photoaudit_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // Ignore storage errors
    }
    return 'dark';
  });
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const [activeView, setActiveView] = useState<ActiveView>('analizar');
  const [config, setConfig] = useState<ScanConfig>(DEFAULT_CONFIG);

  // Step 1 state (primary device)
  const [primaryAdapter, setPrimaryAdapter] = useState<DirectoryAdapter | null>(null);
  const [primaryLabel, setPrimaryLabel] = useState<string | null>(() => loadSavedCatalog()?.primaryLabel ?? null);
  const [primaryRootPath, setPrimaryRootPath] = useState<string>(() => loadSavedCatalog()?.primaryRootPath ?? '');
  const [primaryPhotos, setPrimaryPhotos] = useState<PhotoFileRecord[]>(
    () => loadSavedCatalog()?.problemPhotos ?? []
  );
  const [step1Progress, setStep1Progress] = useState<ScanProgress>(IDLE_PROGRESS);
  const [step1Error, setStep1Error] = useState<string | null>(null);

  // Step 2 & 3 state (secondary backup disks & found replacements)
  const [backupAdaptersByLabel, setBackupAdaptersByLabel] = useState<
    Record<string, DirectoryAdapter>
  >({});
  const [scannedBackupLabels, setScannedBackupLabels] = useState<string[]>([]);
  const [backupRootPaths, setBackupRootPaths] = useState<Record<string, string>>({});
  const [step2Progress, setStep2Progress] = useState<ScanProgress>(IDLE_PROGRESS);
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [sameFolderWarning, setSameFolderWarning] = useState<{
    adapter: DirectoryAdapter;
    label: string;
    exactOsMatch: boolean;
  } | null>(null);
  const [replacements, setReplacements] = useState<ReplacementCandidate[]>([]);
  const replacementsRef = useRef<ReplacementCandidate[]>([]);
  replacementsRef.current = replacements;
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const [busyMatchId, setBusyMatchId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [batchConflict, setBatchConflict] = useState<BatchConflictPrompt | null>(null);
  const batchConflictResolverRef = useRef<((decision: BatchConflictDecision) => void) | null>(
    null
  );

  // Step 2 sequential batch folder queue & saved batch presets (IndexedDB + JSON)
  const [backupQueue, setBackupQueue] = useState<BackupBatchQueueItem[]>([]);
  const backupQueueRef = useRef<BackupBatchQueueItem[]>([]);
  backupQueueRef.current = backupQueue;
  const [savedBatchPresets, setSavedBatchPresets] = useState<SavedBackupBatchPreset[]>([]);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const isBatchRunningRef = useRef(false);
  const batchCancelRef = useRef(false);

  // Optional simulated backup disk ready for Step 2 when user runs Simulation
  const simBackupRef = useRef<VirtualDirectoryAdapter | null>(null);
  const [hasSimBackup, setHasSimBackup] = useState(false);

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const abortStep1Ref = useRef<AbortController | null>(null);
  const abortStep2Ref = useRef<AbortController | null>(null);
  const primaryRootPathRef = useRef(primaryRootPath);
  primaryRootPathRef.current = primaryRootPath;

  // Firebase Auth & per-user cloud workspace state
  const { user, authReady, isVerified, signOutUser } = useAuth();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [userProfile, setUserProfile] = useState<UserProfileData | null>(null);
  const userProfileRef = useRef<UserProfileData | null>(null);
  userProfileRef.current = userProfile;
  const [recoverySessions, setRecoverySessions] = useState<RecoverySessionData[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = activeSessionId;
  const [savedAnalyses, setSavedAnalyses] = useState<CloudSavedAnalysisData[]>([]);
  const [auditHistory, setAuditHistory] = useState<AuditHistoryEventData[]>([]);
  const [isLoadingCloudWorkspace, setIsLoadingCloudWorkspace] = useState(false);

  const activeRecoverySession = useMemo(
    () => recoverySessions.find((s) => s.id === activeSessionId) ?? null,
    [recoverySessions, activeSessionId]
  );

  // When a recovery session is active, its matching criteria always take precedence over Step 2 defaults
  const effectiveConfig = useMemo<ScanConfig>(() => {
    if (!activeRecoverySession) return config;
    const ms = activeRecoverySession.matchSettings;
    return {
      ...config,
      maxDHashDistance: ms.maxDHashDistance,
      maxTopDHashDistance: ms.maxTopDHashDistance,
      minReplacementScalePercent: ms.minReplacementScalePercent,
      matchByFilename: ms.matchByFilename,
    };
  }, [activeRecoverySession, config]);

  const configRef = useRef(effectiveConfig);
  configRef.current = effectiveConfig;
  const sessionMatchSaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (sessionMatchSaveTimerRef.current !== null) {
        window.clearTimeout(sessionMatchSaveTimerRef.current);
      }
    };
  }, []);

  const loadCloudWorkspace = useCallback(async () => {
    if (!authReady) return;
    if (!user) {
      setUserProfile(null);
      setRecoverySessions([]);
      setActiveSessionId(null);
      setSavedAnalyses([]);
      setAuditHistory([]);
      const localPresets = await listSavedBatchPresets();
      setSavedBatchPresets(localPresets);
      return;
    }

    setIsLoadingCloudWorkspace(true);
    try {
      const profile = await ensureUserProfile(user, themeRef.current);
      setUserProfile(profile);
      if (profile) {
        const [sessions, cloudPresets, analyses, history] = await Promise.all([
          listRecoverySessions(user.uid),
          listCloudBatchPresets(user.uid),
          listSavedAnalyses(user.uid),
          listAuditHistory(user.uid),
        ]);
        setRecoverySessions(sessions);
        setSavedBatchPresets(cloudPresets);
        setSavedAnalyses(analyses);
        setAuditHistory(history);
      } else {
        // Signed in via email/password but not yet verified: keep local presets until verified
        const localPresets = await listSavedBatchPresets();
        setSavedBatchPresets(localPresets);
      }
    } catch (err) {
      console.error('Error loading user workspace:', err);
    } finally {
      setIsLoadingCloudWorkspace(false);
    }
  }, [authReady, user]);

  useEffect(() => {
    void loadCloudWorkspace();
  }, [loadCloudWorkspace, isVerified]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('photoaudit_theme', theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const showToast = useCallback(
    (text: string, tone: 'ok' | 'alert' | 'error' = 'ok', matchId?: string) => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToast({ id, tone, text, matchId });
      window.setTimeout(() => {
        setToast((curr) => (curr && curr.id === id ? null : curr));
      }, tone === 'alert' ? 6000 : 4200);
    },
    []
  );

  const recordCloudActivity = useCallback(
    async (
      event: LogAuditHistoryInput,
      statDelta?: { audits?: number; replacements?: number }
    ) => {
      if (!user || !isVerified) return;
      try {
        if (!userProfileRef.current) {
          const ensured = await ensureUserProfile(user, themeRef.current);
          setUserProfile(ensured);
          userProfileRef.current = ensured;
        }
        if (!userProfileRef.current) return;

        const logged = await logAuditHistoryEvent(user.uid, event);
        setAuditHistory((prev) => [logged, ...prev].slice(0, 100));

        if (statDelta && ((statDelta.audits ?? 0) > 0 || (statDelta.replacements ?? 0) > 0)) {
          const nextAudits = userProfileRef.current.totalAudits + (statDelta.audits ?? 0);
          const nextReplacements =
            userProfileRef.current.totalReplacements + (statDelta.replacements ?? 0);
          await updateUserProfileStats(user.uid, nextAudits, nextReplacements);
          setUserProfile((prev) =>
            prev
              ? { ...prev, totalAudits: nextAudits, totalReplacements: nextReplacements }
              : prev
          );
        }
      } catch (err) {
        console.error('Could not record cloud activity:', err);
      }
    },
    [isVerified, user]
  );

  const problemPhotos = useMemo(
    () => primaryPhotos.filter((p) => p.health === 'dañada' || p.health === 'sospechosa'),
    [primaryPhotos]
  );

  const activeReplacements = useMemo(
    () => replacements.filter((r) => r.status !== 'discarded'),
    [replacements]
  );

  const coveredProblemCount = useMemo(
    () => new Set(activeReplacements.map((r) => r.problemPhoto.id)).size,
    [activeReplacements]
  );

  const pendingReplacementsCount = useMemo(
    () => replacements.filter((r) => r.status === 'pending').length,
    [replacements]
  );

  const isAnyScanning =
    step1Progress.phase === 'listing' ||
    step1Progress.phase === 'analyzing' ||
    step2Progress.phase === 'listing' ||
    step2Progress.phase === 'analyzing' ||
    isBatchRunning;

  const handleSelectView = useCallback(
    (view: ActiveView) => {
      if (view === 'repuestos' && isAnyScanning) {
        showToast(
          'Espera a que termine el análisis de la carpeta antes de comparar los repuestos.',
          'alert'
        );
        return;
      }
      setActiveView(view);
    },
    [isAnyScanning, showToast]
  );

  // Step 1: Scan a single folder on the primary device
  const runPrimaryScan = useCallback(
    async (adapter: DirectoryAdapter, activeConfig: ScanConfig, isRescan = false) => {
      abortStep1Ref.current?.abort();
      const controller = new AbortController();
      abortStep1Ref.current = controller;
      const signal = controller.signal;

      const isSamePrimaryLabel = primaryLabel === adapter.label;
      const effectiveRootPath = isSamePrimaryLabel ? primaryRootPathRef.current : '';
      setPrimaryAdapter(adapter);
      setPrimaryLabel(adapter.label);
      if (!isSamePrimaryLabel) {
        setPrimaryRootPath('');
      }
      setPrimaryPhotos([]);
      setStep1Error(null);
      setReplacements([]);
      setScannedBackupLabels([]);
      setBackupRootPaths({});
      setBackupAdaptersByLabel({});
      setActiveMatchId(null);

      setStep1Progress({
        ...IDLE_PROGRESS,
        phase: 'listing',
        isRescan,
        etaFinishAtMs: null,
        message: isRescan
          ? `Releyendo fotos en "${adapter.label}"…`
          : `Analizando carpeta "${adapter.label}" por primera vez…`,
      });

      try {
        const { files, skippedQuarantineCount } = await adapter.listPhotoFiles(
          SKIP_QUARANTINE_DIRS,
          signal
        );

        if (files.length === 0) {
          setPrimaryPhotos([]);
          setStep1Progress({
            ...IDLE_PROGRESS,
            phase: 'done',
            isRescan,
            etaFinishAtMs: null,
            message: 'No se encontraron imágenes compatibles en esta carpeta.',
            skippedQuarantine: skippedQuarantineCount,
          });
          showToast('No se encontraron fotografías compatibles en la carpeta elegida.', 'error');
          return;
        }

        const results: PhotoFileRecord[] = [];
        let healthy = 0;
        let suspect = 0;
        let damaged = 0;
        const etaTracker = new ScanEtaTracker(files);
        etaTracker.start();
        let lastProgressCommitMs = 0;
        let lastYieldMs = performance.now();

        setStep1Progress({
          phase: 'analyzing',
          message: `Analizando: ${files[0].relativePath}`,
          current: 0,
          total: files.length,
          skippedQuarantine: skippedQuarantineCount,
          healthyCount: 0,
          suspectCount: 0,
          damagedCount: 0,
          matchesFoundLive: 0,
          isRescan,
          etaFinishAtMs: null,
          etaConfidence: 'warming',
          filesPerSec: null,
        });

        for (let i = 0; i < files.length; i++) {
          if (signal.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
          const entry = files[i];

          let foundProblemThisStep = false;
          try {
            const buf = await readFileBufferWithRetry(adapter, entry.relativePath);
            const rec = await analyzePhotoFile(entry, 'PRIMARY', adapter.label, buf, activeConfig);
            results.push(rec);
            if (rec.health === 'sana') {
              healthy++;
            } else if (rec.health === 'sospechosa') {
              suspect++;
              foundProblemThisStep = true;
            } else {
              damaged++;
              foundProblemThisStep = true;
            }
          } catch (err) {
            damaged++;
            foundProblemThisStep = true;
            results.push({
              id: `PRIMARY:${adapter.label}:${entry.relativePath}`,
              origin: 'PRIMARY',
              sourceLabel: adapter.label,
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
                  label: 'No se pudo leer el archivo',
                  detail: err instanceof Error ? err.message : 'Error de lectura en disco.',
                },
              ],
              bandAnalysis: null,
              sha256: `err-${entry.relativePath}`,
              dHash: null,
              dHashTop: null,
              thumbnailUrl: null,
            });
          }

          if ((i + 1) % 3 === 0 || performance.now() - lastYieldMs >= 45) {
            await new Promise((r) => setTimeout(r, 0));
            lastYieldMs = performance.now();
          }

          const eta = etaTracker.recordFileDone(i);
          const nowPerf = performance.now();

          if (foundProblemThisStep || i < 20 || (i + 1) % 3 === 0 || i === files.length - 1) {
            setPrimaryPhotos([...results]);
          }

          if (
            nowPerf - lastProgressCommitMs >= 85 ||
            foundProblemThisStep ||
            i < 4 ||
            i === files.length - 1
          ) {
            lastProgressCommitMs = nowPerf;
            const nextEntry = files[i + 1];
            setStep1Progress({
              phase: 'analyzing',
              message: nextEntry
                ? `Analizando: ${nextEntry.relativePath}`
                : `Finalizando análisis de "${adapter.label}"…`,
              current: i + 1,
              total: files.length,
              skippedQuarantine: skippedQuarantineCount,
              healthyCount: healthy,
              suspectCount: suspect,
              damagedCount: damaged,
              matchesFoundLive: 0,
              isRescan,
              etaFinishAtMs: eta.etaFinishAtMs,
              etaConfidence: eta.confidence,
              filesPerSec: eta.filesPerSec,
            });
          }
        }

        // Sort so damaged appear first, then suspect, then healthy
        const rank = { dañada: 0, sospechosa: 1, sana: 2 } as const;
        results.sort((a, b) => {
          const d = rank[a.health] - rank[b.health];
          return d !== 0 ? d : a.relativePath.localeCompare(b.relativePath, 'es');
        });

        setPrimaryPhotos(results);
        const problems = results.filter((p) => p.health !== 'sana');
        saveProblemCatalog(adapter.label, problems, effectiveRootPath);

        setStep1Progress({
          phase: 'done',
          message: `Análisis completado en "${adapter.label}"`,
          current: files.length,
          total: files.length,
          skippedQuarantine: skippedQuarantineCount,
          healthyCount: healthy,
          suspectCount: suspect,
          damagedCount: damaged,
          matchesFoundLive: 0,
        });

        showToast(
          problems.length > 0
            ? `Análisis finalizado: ${problems.length} ficheros con problemas encontrados.`
            : `Análisis finalizado: las ${healthy} fotos están sanas.`
        );

        // Persist audit event, saved analysis snapshot, and active recovery session counters
        if (user && isVerified) {
          void recordCloudActivity(
            {
              eventType: 'step1_scan',
              title: `Auditoría de "${adapter.label}"`,
              summary:
                problems.length > 0
                  ? `${files.length} fotos revisadas · ${damaged} dañadas, ${suspect} sospechosas, ${healthy} sanas.`
                  : `${files.length} fotos revisadas · todas sanas.`,
              folderLabel: adapter.label,
              folderPath: composeDisplayFolderPath(effectiveRootPath, adapter.label),
              filesCount: files.length,
              problemsCount: problems.length,
            },
            { audits: 1 }
          );

          if (problems.length > 0) {
            void saveAnalysisToCloud(user.uid, adapter.label, effectiveRootPath, results)
              .then((saved) => {
                setSavedAnalyses((prev) => [saved, ...prev.filter((a) => a.id !== saved.id)]);
              })
              .catch((err) => console.error('Auto-save analysis failed:', err));
          }

          const currentSessId = activeSessionIdRef.current;
          if (currentSessId) {
            const existingSess = recoverySessions.find((s) => s.id === currentSessId);
            if (existingSess) {
              const nextPrimary = {
                label: adapter.label,
                rootPath: effectiveRootPath,
                kind:
                  adapter.kind === 'native'
                    ? ('native' as const)
                    : ('browser_input' as const),
                handle:
                  adapter instanceof NativeDirectoryAdapter
                    ? adapter.getRootHandle()
                    : undefined,
              };
              void updateRecoverySession(user.uid, currentSessId, {
                primaryDisk: nextPrimary,
                recoveryDisks: existingSess.recoveryDisks,
                lastAnalyzedCount: files.length,
                lastProblemCount: problems.length,
                lastReplacedCount: existingSess.lastReplacedCount,
              })
                .then(() => {
                  setRecoverySessions((prev) =>
                    prev.map((s) =>
                      s.id === currentSessId
                        ? {
                            ...s,
                            primaryDisk: nextPrimary,
                            lastAnalyzedCount: files.length,
                            lastProblemCount: problems.length,
                            updatedAtIso: new Date().toISOString(),
                            updatedAtMs: Date.now(),
                          }
                        : s
                    )
                  );
                })
                .catch((err) => console.error('Session counter sync failed:', err));
            }
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          setStep1Progress((p) => ({
            ...p,
            phase: 'cancelled',
            message: 'Análisis cancelado.',
          }));
          return;
        }
        const msg = err instanceof Error ? err.message : 'Error durante el análisis.';
        setStep1Error(msg);
        setStep1Progress((p) => ({ ...p, phase: 'error', errorMessage: msg }));
      }
    },
    [isVerified, primaryLabel, recordCloudActivity, recoverySessions, showToast, user]
  );

  // Step 2: Scan a secondary disk/folder and emit REAL-TIME alerts for healthy replacements
  const runBackupScan = useCallback(
    async (
      adapter: DirectoryAdapter,
      activeConfig: ScanConfig,
      bypassSameFolderCheck = false,
      isRescan = false,
      options?: {
        labelOverride?: string;
        suppressEmptyToast?: boolean;
        suppressSameFolderBanner?: boolean;
      }
    ): Promise<{
      status: 'done' | 'skipped' | 'cancelled' | 'error';
      filesScanned: number;
      matchesFound: number;
      note?: string;
    }> => {
      if (problemPhotos.length === 0) {
        return { status: 'skipped', filesScanned: 0, matchesFound: 0, note: 'Sin fotos con errores' };
      }

      const effectiveLabel = options?.labelOverride?.trim() || adapter.label;

      abortStep2Ref.current?.abort();
      const controller = new AbortController();
      abortStep2Ref.current = controller;
      const signal = controller.signal;

      setStep2Error(null);
      if (!options?.suppressSameFolderBanner) {
        setSameFolderWarning(null);
      }

      // 1. OS-level exact same directory check (FileSystemDirectoryHandle.isSameEntry)
      if (!bypassSameFolderCheck) {
        const sameByHandle = await isSameDirectoryAdapter(primaryAdapter, adapter);
        if (sameByHandle) {
          if (!options?.suppressSameFolderBanner) {
            setSameFolderWarning({
              adapter,
              label: effectiveLabel,
              exactOsMatch: true,
            });
            setStep2Progress(IDLE_PROGRESS);
          }
          showToast(
            `Aviso: "${effectiveLabel}" es la misma carpeta analizada en el Paso 1. Omitida.`,
            'error'
          );
          return {
            status: 'skipped',
            filesScanned: 0,
            matchesFound: 0,
            note: 'Misma carpeta que el Paso 1',
          };
        }
      }

      setStep2Progress({
        ...IDLE_PROGRESS,
        phase: 'listing',
        isRescan,
        etaFinishAtMs: null,
        message: isRescan
          ? `Reanalizando segundo dispositivo "${effectiveLabel}"…`
          : `Analizando segundo dispositivo "${effectiveLabel}"…`,
      });

      try {
        const { files, skippedQuarantineCount } = await adapter.listPhotoFiles(
          SKIP_QUARANTINE_DIRS,
          signal
        );

        // 2. Cross-browser signature check (catches same folder in Brave/Safari/Firefox or reloaded sessions)
        if (!bypassSameFolderCheck && primaryPhotos.length > 0 && files.length > 0) {
          const primarySigSet = new Set(
            primaryPhotos.map((p) => `${p.relativePath}|${p.size}|${p.lastModified}`)
          );
          let exactOverlap = 0;
          for (const f of files) {
            if (primarySigSet.has(`${f.relativePath}|${f.size}|${f.lastModified}`)) {
              exactOverlap++;
            }
          }
          const minTotal = Math.min(files.length, primaryPhotos.length);
          const overlapRatio = minTotal > 0 ? exactOverlap / minTotal : 0;
          const sameLabel =
            Boolean(primaryLabel) &&
            primaryLabel!.trim().toLowerCase() === effectiveLabel.trim().toLowerCase();

          const looksLikeSameFolder =
            (sameLabel && (overlapRatio >= 0.8 || exactOverlap >= Math.min(5, minTotal))) ||
            (files.length === primaryPhotos.length &&
              files.length >= 2 &&
              exactOverlap === files.length);

          if (looksLikeSameFolder) {
            if (!options?.suppressSameFolderBanner) {
              setSameFolderWarning({
                adapter,
                label: effectiveLabel,
                exactOsMatch: false,
              });
              setStep2Progress(IDLE_PROGRESS);
            }
            showToast(
              `Aviso: "${effectiveLabel}" parece ser la misma carpeta que analizaste en el Paso 1. Omitida.`,
              'error'
            );
            return {
              status: 'skipped',
              filesScanned: 0,
              matchesFound: 0,
              note: 'Parece ser la misma carpeta del Paso 1',
            };
          }
        }

        // Clear previous replacement results for this backup folder so the list wipes clean and refills live
        setReplacements((prev) => prev.filter((m) => m.backupSourceLabel !== effectiveLabel));
        setActiveMatchId((curr) =>
          curr && curr.includes(`::${effectiveLabel}::`) ? null : curr
        );

        setBackupAdaptersByLabel((prev) => ({ ...prev, [effectiveLabel]: adapter }));
        setScannedBackupLabels((prev) =>
          prev.includes(effectiveLabel) ? prev : [...prev, effectiveLabel]
        );

        if (files.length === 0) {
          setStep2Progress({
            ...IDLE_PROGRESS,
            phase: 'done',
            message: `No se encontraron imágenes en "${effectiveLabel}".`,
            skippedQuarantine: skippedQuarantineCount,
          });
          if (!options?.suppressEmptyToast) {
            showToast(`No se encontraron fotos compatibles en "${effectiveLabel}".`, 'error');
          }
          return {
            status: 'done',
            filesScanned: 0,
            matchesFound: 0,
            note: 'Sin fotos compatibles',
          };
        }

        let healthy = 0;
        let suspect = 0;
        let damaged = 0;
        let matchesFoundLive = 0;
        const seenCandidateIds = new Set<string>();
        const etaTracker = new ScanEtaTracker(files);
        etaTracker.start();
        let lastProgressCommitMs = 0;
        let lastYieldMs = performance.now();

        setStep2Progress({
          phase: 'analyzing',
          message: `Buscando repuestos en "${effectiveLabel}": ${files[0].relativePath}`,
          current: 0,
          total: files.length,
          skippedQuarantine: skippedQuarantineCount,
          healthyCount: 0,
          suspectCount: 0,
          damagedCount: 0,
          matchesFoundLive: 0,
          isRescan,
          etaFinishAtMs: null,
          etaConfidence: 'warming',
          filesPerSec: null,
        });

        for (let i = 0; i < files.length; i++) {
          if (signal.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
          const entry = files[i];
          let foundNewMatchThisStep = false;

          try {
            const buf = await readFileBufferWithRetry(adapter, entry.relativePath);
            const rec = await analyzePhotoFile(entry, 'BACKUP', effectiveLabel, buf, activeConfig);

            if (isUsableHealthyBackup(rec)) {
              healthy++;
              const hits = findMatchesForBackupCandidate(rec, problemPhotos, activeConfig);

              if (hits.length > 0) {
                for (const hit of hits) {
                  const candidateId = `${hit.problemPhoto.id}::${effectiveLabel}::${rec.relativePath}`;
                  const newMatch: ReplacementCandidate = {
                    id: candidateId,
                    problemPhoto: hit.problemPhoto,
                    replacementPhoto: rec,
                    backupSourceLabel: effectiveLabel,
                    matchMethod: hit.matchMethod,
                    hammingDistance: hit.hammingDistance,
                    status: 'pending',
                    foundAt: new Date().toISOString(),
                  };

                  if (!seenCandidateIds.has(candidateId)) {
                    seenCandidateIds.add(candidateId);
                    foundNewMatchThisStep = true;
                    setReplacements((prev) => {
                      if (prev.some((existing) => existing.id === candidateId)) {
                        return prev;
                      }
                      return [newMatch, ...prev];
                    });
                    matchesFoundLive++;
                    setActiveMatchId((curr) => curr ?? candidateId);
                    showToast(
                      `¡Repuesto sano encontrado para ${hit.problemPhoto.name} en ${effectiveLabel}!`,
                      'alert',
                      candidateId
                    );
                  }
                }
              }
            } else if (rec.health === 'sospechosa') {
              suspect++;
            } else {
              damaged++;
            }
          } catch {
            damaged++;
          }

          if ((i + 1) % 3 === 0 || performance.now() - lastYieldMs >= 45) {
            await new Promise((r) => setTimeout(r, 0));
            lastYieldMs = performance.now();
          }

          const eta = etaTracker.recordFileDone(i);
          const nowPerf = performance.now();

          if (
            nowPerf - lastProgressCommitMs >= 85 ||
            foundNewMatchThisStep ||
            i < 4 ||
            i === files.length - 1
          ) {
            lastProgressCommitMs = nowPerf;
            const nextEntry = files[i + 1];
            setStep2Progress({
              phase: 'analyzing',
              message: nextEntry
                ? `Buscando repuestos en "${effectiveLabel}": ${nextEntry.relativePath}`
                : `Finalizando búsqueda en "${effectiveLabel}"…`,
              current: i + 1,
              total: files.length,
              skippedQuarantine: skippedQuarantineCount,
              healthyCount: healthy,
              suspectCount: suspect,
              damagedCount: damaged,
              matchesFoundLive,
              isRescan,
              etaFinishAtMs: eta.etaFinishAtMs,
              etaConfidence: eta.confidence,
              filesPerSec: eta.filesPerSec,
            });
          }
        }

        setStep2Progress({
          phase: 'done',
          message: `Búsqueda finalizada en "${effectiveLabel}"`,
          current: files.length,
          total: files.length,
          skippedQuarantine: skippedQuarantineCount,
          healthyCount: healthy,
          suspectCount: suspect,
          damagedCount: damaged,
          matchesFoundLive,
        });

        if (matchesFoundLive === 0 && !options?.suppressEmptyToast) {
          showToast(
            `Escaneo de "${effectiveLabel}" completado sin nuevos repuestos sanos.`
          );
        }

        if (!options?.suppressEmptyToast) {
          void recordCloudActivity({
            eventType: 'step2_scan',
            title: `Búsqueda en "${effectiveLabel}"`,
            summary:
              matchesFoundLive > 0
                ? `${files.length} archivos escaneados · ${matchesFoundLive} repuestos sanos encontrados.`
                : `${files.length} archivos escaneados sin nuevos repuestos.`,
            folderLabel: effectiveLabel,
            folderPath: backupRootPaths[effectiveLabel] ?? '',
            filesCount: files.length,
            matchesCount: matchesFoundLive,
          });
        }

        return {
          status: 'done',
          filesScanned: files.length,
          matchesFound: matchesFoundLive,
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          setStep2Progress((p) => ({
            ...p,
            phase: 'cancelled',
            message: 'Búsqueda en segundo disco cancelada.',
          }));
          return { status: 'cancelled', filesScanned: 0, matchesFound: 0, note: 'Cancelado' };
        }
        const msg = err instanceof Error ? err.message : 'Error al escanear el segundo disco.';
        setStep2Error(msg);
        setStep2Progress((p) => ({ ...p, phase: 'error', errorMessage: msg }));
        return { status: 'error', filesScanned: 0, matchesFound: 0, note: msg };
      }
    },
    [
      backupRootPaths,
      problemPhotos,
      primaryAdapter,
      primaryLabel,
      primaryPhotos,
      recordCloudActivity,
      showToast,
    ]
  );

  // Queue helper: deduplicates exact OS directory handles and disambiguates colliding leaf folder names
  const enqueueBackupAdapter = useCallback(
    async (adapter: DirectoryAdapter) => {
      for (const existing of backupQueueRef.current) {
        if (
          (existing.status === 'queued' || existing.status === 'scanning') &&
          (await isSameDirectoryAdapter(existing.adapter, adapter))
        ) {
          showToast(`La carpeta "${existing.label}" ya está en la cola de búsqueda.`);
          return;
        }
      }

      const usedLabels = new Set<string>([
        ...backupQueueRef.current.map((item) => item.label),
        ...Object.keys(backupAdaptersByLabel),
      ]);

      let uniqueLabel = adapter.label;
      if (usedLabels.has(uniqueLabel)) {
        // Reuse existing label only if it is the exact same OS folder already scanned earlier
        const prevSame = backupAdaptersByLabel[uniqueLabel];
        const isSamePrev = prevSame ? await isSameDirectoryAdapter(prevSame, adapter) : false;
        if (!isSamePrev) {
          let suffix = 2;
          while (usedLabels.has(`${adapter.label} (${suffix})`)) suffix++;
          uniqueLabel = `${adapter.label} (${suffix})`;
        }
      }

      const nextItem: BackupBatchQueueItem = {
        id: `batch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        label: uniqueLabel,
        adapter,
        status: 'queued',
        filesScanned: 0,
        matchesFound: 0,
      };

      const nextQueue = [...backupQueueRef.current, nextItem];
      backupQueueRef.current = nextQueue;
      setBackupQueue(nextQueue);
      showToast(
        isBatchRunningRef.current
          ? `"${uniqueLabel}" añadida a la cola activa (se analizará automáticamente al terminar la actual).`
          : `"${uniqueLabel}" añadida a la cola por lotes (${nextQueue.filter((i) => i.status === 'queued').length} en espera).`
      );
    },
    [backupAdaptersByLabel, showToast]
  );

  const handleEnqueueNativeBackup = useCallback(async () => {
    setStep2Error(null);
    try {
      const adapter = await pickNativeDirectory('photoaudit-backup-batch-dir');
      await enqueueBackupAdapter(adapter);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setStep2Error(err instanceof Error ? err.message : 'No se pudo añadir la carpeta a la cola.');
    }
  }, [enqueueBackupAdapter]);

  const handleEnqueueUniversalBackup = useCallback(
    (files: FileList) => {
      const adapter = new BrowserFileListAdapter(files);
      void enqueueBackupAdapter(adapter);
    },
    [enqueueBackupAdapter]
  );

  const handleRemoveQueuedBackup = useCallback((id: string) => {
    setBackupQueue((prev) => {
      const next = prev.filter((item) => !(item.id === id && item.status !== 'scanning'));
      backupQueueRef.current = next;
      return next;
    });
  }, []);

  const handleClearBackupQueue = useCallback(() => {
    setBackupQueue((prev) => {
      const next = prev.filter((item) => item.status === 'scanning');
      backupQueueRef.current = next;
      return next;
    });
  }, []);

  const handleStartBackupBatch = useCallback(async () => {
    if (isBatchRunningRef.current || problemPhotos.length === 0) return;
    if (!backupQueueRef.current.some((item) => item.status === 'queued')) return;

    isBatchRunningRef.current = true;
    batchCancelRef.current = false;
    setIsBatchRunning(true);
    setStep2Error(null);
    setSameFolderWarning(null);

    let foldersProcessed = 0;
    let totalBatchMatches = 0;

    try {
      while (!batchCancelRef.current) {
        const nextItem = backupQueueRef.current.find((item) => item.status === 'queued');
        if (!nextItem) break;

        if (!nextItem.adapter) {
          setBackupQueue((prev) => {
            const next = prev.map((it) =>
              it.id === nextItem.id
                ? { ...it, status: 'skipped' as const, note: 'Requiere reconectar carpeta' }
                : it
            );
            backupQueueRef.current = next;
            return next;
          });
          continue;
        }

        setBackupQueue((prev) => {
          const next = prev.map((it) =>
            it.id === nextItem.id ? { ...it, status: 'scanning' as const, note: undefined } : it
          );
          backupQueueRef.current = next;
          return next;
        });

        const outcome = await runBackupScan(
          nextItem.adapter,
          configRef.current,
          false,
          false,
          {
            labelOverride: nextItem.label,
            suppressEmptyToast: true,
            suppressSameFolderBanner: true,
          }
        );

        foldersProcessed++;
        totalBatchMatches += outcome.matchesFound;

        setBackupQueue((prev) => {
          const next = prev.map((it) =>
            it.id === nextItem.id
              ? {
                  ...it,
                  status: outcome.status,
                  filesScanned: outcome.filesScanned,
                  matchesFound: outcome.matchesFound,
                  note: outcome.note,
                }
              : it
          );
          backupQueueRef.current = next;
          return next;
        });

        if (outcome.status === 'cancelled' || batchCancelRef.current) {
          setBackupQueue((prev) => {
            const next = prev.map((it) =>
              it.status === 'queued'
                ? { ...it, status: 'cancelled' as const, note: 'Cancelado' }
                : it
            );
            backupQueueRef.current = next;
            return next;
          });
          break;
        }
      }

      if (!batchCancelRef.current && foldersProcessed > 0) {
        showToast(
          totalBatchMatches > 0
            ? `Lote completado: ${foldersProcessed} ${foldersProcessed === 1 ? 'carpeta analizada' : 'carpetas analizadas'} · ${totalBatchMatches} ${totalBatchMatches === 1 ? 'repuesto sano encontrado' : 'repuestos sanos encontrados'}.`
            : `Lote completado: ${foldersProcessed} ${foldersProcessed === 1 ? 'carpeta analizada' : 'carpetas analizadas'} sin nuevos repuestos sanos.`
        );
        void recordCloudActivity({
          eventType: 'step2_scan',
          title: `Búsqueda por lotes (${foldersProcessed} ${foldersProcessed === 1 ? 'carpeta' : 'carpetas'})`,
          summary:
            totalBatchMatches > 0
              ? `${foldersProcessed} carpetas procesadas en secuencia · ${totalBatchMatches} repuestos sanos encontrados.`
              : `${foldersProcessed} carpetas procesadas sin nuevos repuestos.`,
          folderLabel: backupQueueRef.current.map((i) => i.label).join(', ').slice(0, 180),
          matchesCount: totalBatchMatches,
        });
      }
    } finally {
      isBatchRunningRef.current = false;
      setIsBatchRunning(false);
    }
  }, [problemPhotos.length, recordCloudActivity, runBackupScan, showToast]);

  const handleRescanAllBackups = useCallback(() => {
    if (isBatchRunningRef.current) return;
    const items: BackupBatchQueueItem[] = [];
    for (const label of scannedBackupLabels) {
      const adapter = backupAdaptersByLabel[label];
      if (!adapter) continue;
      items.push({
        id: `rescan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        label,
        adapter,
        status: 'queued',
        filesScanned: 0,
        matchesFound: 0,
      });
    }
    if (items.length === 0) return;
    backupQueueRef.current = items;
    setBackupQueue(items);
    void handleStartBackupBatch();
  }, [scannedBackupLabels, backupAdaptersByLabel, handleStartBackupBatch]);

  const handleCancelStep2Scan = useCallback(() => {
    batchCancelRef.current = true;
    abortStep2Ref.current?.abort();
  }, []);

  const handleSaveBatchPreset = useCallback(
    async (presetName: string) => {
      const folders: SavedBackupBatchFolder[] = [];
      const seenLabels = new Set<string>();

      if (backupQueueRef.current.length > 0) {
        for (const item of backupQueueRef.current) {
          if (seenLabels.has(item.label)) continue;
          seenLabels.add(item.label);
          const nativeHandle =
            item.adapter instanceof NativeDirectoryAdapter
              ? item.adapter.getRootHandle()
              : undefined;
          folders.push({
            label: item.label,
            rootPath: item.rootPath ?? backupRootPaths[item.label] ?? '',
            kind: item.adapter?.kind === 'native' || nativeHandle ? 'native' : 'browser_input',
            handle: nativeHandle,
          });
        }
      } else {
        for (const lbl of scannedBackupLabels) {
          if (seenLabels.has(lbl)) continue;
          seenLabels.add(lbl);
          const adapter = backupAdaptersByLabel[lbl];
          const nativeHandle =
            adapter instanceof NativeDirectoryAdapter ? adapter.getRootHandle() : undefined;
          folders.push({
            label: lbl,
            rootPath: backupRootPaths[lbl] ?? '',
            kind: adapter?.kind === 'native' || nativeHandle ? 'native' : 'browser_input',
            handle: nativeHandle,
          });
        }
      }

      if (folders.length === 0) {
        showToast('Añade al menos una carpeta al lote antes de guardarlo.', 'error');
        return;
      }

      try {
        const saved =
          user && isVerified
            ? await saveCloudBatchPreset(user.uid, presetName, folders)
            : await saveBatchPreset(presetName, folders);
        setSavedBatchPresets((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);
        const withHandles = folders.filter((f) => Boolean(f.handle)).length;
        showToast(
          withHandles === folders.length
            ? `Lote "${saved.name}" guardado${user && isVerified ? ' en tu cuenta' : ''} (${folders.length} ${folders.length === 1 ? 'carpeta' : 'carpetas'} con acceso directo recordado).`
            : `Lote "${saved.name}" guardado${user && isVerified ? ' en tu cuenta' : ''} (${folders.length} ${folders.length === 1 ? 'carpeta' : 'carpetas'}).`
        );
        if (user && isVerified) {
          void recordCloudActivity({
            eventType: 'preset_saved',
            title: `Lote guardado: "${saved.name}"`,
            summary: `${folders.length} ${folders.length === 1 ? 'carpeta' : 'carpetas'}: ${folders.map((f) => f.label).join(', ')}`,
            folderLabel: saved.name,
            filesCount: folders.length,
          });
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'No se pudo guardar el lote de carpetas.',
          'error'
        );
      }
    },
    [
      backupAdaptersByLabel,
      backupRootPaths,
      isVerified,
      recordCloudActivity,
      scannedBackupLabels,
      showToast,
      user,
    ]
  );

  const handleLoadBatchPreset = useCallback(
    async (presetId: string) => {
      if (isBatchRunningRef.current) return;
      const preset = savedBatchPresets.find((p) => p.id === presetId);
      if (!preset) return;

      const restoredItems: BackupBatchQueueItem[] = [];
      const nextRootPaths: Record<string, string> = {};
      let readyCount = 0;
      let reconnectCount = 0;

      for (const folder of preset.folders) {
        let adapter: DirectoryAdapter | null = null;
        let needsReconnect = false;

        if (folder.handle) {
          const granted = await ensureReadPermission(folder.handle);
          if (granted) {
            adapter = new NativeDirectoryAdapter(folder.handle);
            readyCount++;
          } else {
            needsReconnect = true;
            reconnectCount++;
          }
        } else {
          const liveExisting = backupAdaptersByLabel[folder.label];
          if (liveExisting) {
            adapter = liveExisting;
            readyCount++;
          } else {
            needsReconnect = true;
            reconnectCount++;
          }
        }

        if (folder.rootPath) {
          nextRootPaths[folder.label] = folder.rootPath;
        }

        restoredItems.push({
          id: `loaded_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          label: folder.label,
          adapter,
          status: 'queued',
          filesScanned: 0,
          matchesFound: 0,
          rootPath: folder.rootPath,
          needsReconnect,
          note: needsReconnect ? 'Pulsa Reconectar para volver a darle acceso' : undefined,
        });
      }

      if (Object.keys(nextRootPaths).length > 0) {
        setBackupRootPaths((prev) => ({ ...prev, ...nextRootPaths }));
      }
      backupQueueRef.current = restoredItems;
      setBackupQueue(restoredItems);

      if (reconnectCount === 0) {
        showToast(
          `Lote "${preset.name}" cargado (${readyCount} ${readyCount === 1 ? 'carpeta lista' : 'carpetas listas'}). Pulsa «Iniciar lote» para buscar.`
        );
      } else if (readyCount > 0) {
        showToast(
          `Lote "${preset.name}" cargado: ${readyCount} listas y ${reconnectCount} pendientes de reconectar.`
        );
      } else {
        showToast(
          `Lote "${preset.name}" cargado (${reconnectCount} ${reconnectCount === 1 ? 'carpeta requiere' : 'carpetas requieren'} pulsar Reconectar por seguridad del navegador).`
        );
      }
    },
    [backupAdaptersByLabel, savedBatchPresets, showToast]
  );

  const handleReconnectBatchItem = useCallback(
    async (itemId: string, files?: FileList) => {
      try {
        const adapter: DirectoryAdapter = files
          ? new BrowserFileListAdapter(files)
          : await pickNativeDirectory('photoaudit-backup-reconnect-dir');

        setBackupQueue((prev) => {
          const next = prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  adapter,
                  status: 'queued' as const,
                  needsReconnect: false,
                  note: undefined,
                }
              : it
          );
          backupQueueRef.current = next;
          return next;
        });

        const matched = backupQueueRef.current.find((i) => i.id === itemId);
        showToast(`Carpeta "${matched?.label ?? adapter.label}" reconectada y lista en la cola.`);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        showToast(
          err instanceof Error ? err.message : 'No se pudo reconectar la carpeta.',
          'error'
        );
      }
    },
    [showToast]
  );

  const handleDeleteBatchPreset = useCallback(
    async (presetId: string) => {
      const target = savedBatchPresets.find((p) => p.id === presetId);
      if (user && isVerified) {
        await deleteCloudBatchPreset(user.uid, presetId);
      } else {
        await deleteBatchPreset(presetId);
      }
      setSavedBatchPresets((prev) => prev.filter((p) => p.id !== presetId));
      showToast(target ? `Lote "${target.name}" eliminado.` : 'Lote eliminado.');
    },
    [isVerified, savedBatchPresets, showToast, user]
  );

  const handleExportBatchPreset = useCallback(
    (presetId: string) => {
      const preset = savedBatchPresets.find((p) => p.id === presetId);
      if (!preset) return;
      const stamp = new Date().toISOString().slice(0, 10);
      const safeName =
        preset.name
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 40) || 'lote';
      triggerTextDownload(
        buildBatchPresetJson(preset),
        `lote_carpetas_${safeName}_${stamp}.json`,
        'application/json;charset=utf-8;'
      );
      showToast(`Lote "${preset.name}" exportado como .json.`);
    },
    [savedBatchPresets, showToast]
  );

  const handleImportBatchPresetFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = parseBatchPresetJson(text, file.name);
        const saved =
          user && isVerified
            ? await saveCloudBatchPreset(user.uid, parsed.name, parsed.folders, parsed.id)
            : await saveBatchPreset(parsed.name, parsed.folders, parsed.id);
        setSavedBatchPresets((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);

        // Load directly into the batch queue ready for quick reconnect
        const nextRootPaths: Record<string, string> = {};
        const restoredItems: BackupBatchQueueItem[] = saved.folders.map((folder) => {
          const liveExisting = backupAdaptersByLabel[folder.label] ?? null;
          if (folder.rootPath) nextRootPaths[folder.label] = folder.rootPath;
          return {
            id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            label: folder.label,
            adapter: liveExisting,
            status: 'queued',
            filesScanned: 0,
            matchesFound: 0,
            rootPath: folder.rootPath,
            needsReconnect: !liveExisting,
            note: liveExisting ? undefined : 'Pulsa Reconectar para darle acceso',
          };
        });

        if (Object.keys(nextRootPaths).length > 0) {
          setBackupRootPaths((prev) => ({ ...prev, ...nextRootPaths }));
        }
        backupQueueRef.current = restoredItems;
        setBackupQueue(restoredItems);
        showToast(
          `Lote "${saved.name}" importado (${saved.folders.length} ${saved.folders.length === 1 ? 'carpeta' : 'carpetas'}).`
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'No se pudo importar el archivo de lote.';
        setStep2Error(msg);
        showToast(msg, 'error');
      }
    },
    [backupAdaptersByLabel, isVerified, showToast, user]
  );

  const handleSelectUniversalPrimary = useCallback(
    (files: FileList) => {
      simBackupRef.current = null;
      setHasSimBackup(false);
      const adapter = new BrowserFileListAdapter(files);
      void runPrimaryScan(adapter, config);
    },
    [config, runPrimaryScan]
  );

  const handleSelectNativePrimary = useCallback(async () => {
    setStep1Error(null);
    try {
      const adapter = await pickNativeDirectory('photoaudit-primary-dir');
      simBackupRef.current = null;
      setHasSimBackup(false);
      await runPrimaryScan(adapter, config);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setStep1Error(err instanceof Error ? err.message : 'No se pudo abrir la carpeta.');
    }
  }, [config, runPrimaryScan]);

  const handleSelectUniversalBackup = useCallback(
    (files: FileList) => {
      const adapter = new BrowserFileListAdapter(files);
      void runBackupScan(adapter, configRef.current);
    },
    [runBackupScan]
  );

  const handleSelectNativeBackup = useCallback(async () => {
    setStep2Error(null);
    try {
      const adapter = await pickNativeDirectory('photoaudit-backup-dir');
      await runBackupScan(adapter, configRef.current);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setStep2Error(err instanceof Error ? err.message : 'No se pudo abrir el segundo disco.');
    }
  }, [runBackupScan]);

  const handleLoadSimulation = useCallback(async () => {
    setStep1Error(null);
    try {
      const { primary, backup } = await createSyntheticDemoDisks();
      simBackupRef.current = backup;
      setHasSimBackup(true);
      setActiveView('analizar');
      await runPrimaryScan(primary, configRef.current);
    } catch (err) {
      setStep1Error(
        err instanceof Error ? err.message : 'No se pudo cargar la simulación de prueba.'
      );
    }
  }, [runPrimaryScan]);

  const handleRunSimulationBackup = useCallback(() => {
    if (!simBackupRef.current) return;
    void runBackupScan(simBackupRef.current, configRef.current);
  }, [runBackupScan]);

  const handleRescanPrimary = useCallback(() => {
    if (!primaryAdapter) return;
    void runPrimaryScan(primaryAdapter, configRef.current, true);
  }, [primaryAdapter, runPrimaryScan]);

  const handleRescanBackup = useCallback(
    (targetLabel?: string) => {
      const label = targetLabel ?? scannedBackupLabels[scannedBackupLabels.length - 1];
      if (!label) return;
      const adapter = backupAdaptersByLabel[label];
      if (!adapter) return;
      // Clear previous matches for this backup folder immediately so the list empties and refills live
      setReplacements((prev) => prev.filter((m) => m.backupSourceLabel !== label));
      setActiveMatchId((curr) => (curr && curr.includes(`::${label}::`) ? null : curr));
      void runBackupScan(adapter, configRef.current, false, true, { labelOverride: label });
    },
    [scannedBackupLabels, backupAdaptersByLabel, runBackupScan]
  );

  const handleResetConfig = useCallback(() => {
    setConfig(DEFAULT_CONFIG);
    showToast('Parámetros restablecidos a valores recomendados.');
  }, [showToast]);

  const handleConfirmMatch = useCallback(
    (id: string) => {
      setReplacements((prev) =>
        prev.map((m) =>
          m.id === id
            ? { ...m, status: 'confirmed', actionNote: 'Confirmado para sustitución' }
            : m
        )
      );
      showToast('Repuesto confirmado.');
    },
    [showToast]
  );

  const handleDiscardMatch = useCallback(
    (id: string) => {
      setReplacements((prev) =>
        prev.map((m) =>
          m.id === id
            ? { ...m, status: 'discarded', actionNote: 'Coincidencia descartada' }
            : m
        )
      );
      showToast('Coincidencia descartada.');
    },
    [showToast]
  );

  const handleReplaceOnDisk = useCallback(
    async (match: ReplacementCandidate, keepQuarantineBackup = true): Promise<boolean> => {
      if (match.status === 'replaced_on_disk') return false;

      const backupAdapter = backupAdaptersByLabel[match.backupSourceLabel];
      if (!backupAdapter) {
        showToast(
          `No está conectado el disco origen "${match.backupSourceLabel}". Vuelve a seleccionarlo en el Paso 2.`,
          'error'
        );
        return false;
      }

      setBusyMatchId(match.id);
      try {
        let targetPrimary = primaryAdapter;
        if (!targetPrimary || !targetPrimary.canWrite) {
          if (!supportsDirectoryPicker()) {
            showToast(
              'Tu navegador actual bloquea la escritura directa en disco. Usa Chrome o Edge para sustitución automática en 1 clic.',
              'error'
            );
            return false;
          }
          const nativeAdapter = await pickNativeDirectory('photoaudit-primary-dir');
          setPrimaryAdapter(nativeAdapter);
          targetPrimary = nativeAdapter;
        }

        const note = await executeSafeReplacementOnDisk(
          match,
          targetPrimary,
          backupAdapter,
          keepQuarantineBackup
        );
        setReplacements((prev) =>
          prev.map((m) => {
            if (m.id === match.id) {
              return { ...m, status: 'replaced_on_disk', actionNote: note };
            }
            if (
              m.problemPhoto.id === match.problemPhoto.id &&
              m.status !== 'replaced_on_disk' &&
              m.status !== 'discarded'
            ) {
              return {
                ...m,
                status: 'discarded',
                actionNote: 'Foto ya sustituida con otro repuesto',
              };
            }
            return m;
          })
        );
        showToast(
          keepQuarantineBackup
            ? `Sustituida automáticamente "${match.problemPhoto.name}" (respaldo en _cuarentena/).`
            : `Sustituida automáticamente "${match.problemPhoto.name}" en su carpeta.`
        );
        void recordCloudActivity(
          {
            eventType: 'replacement_applied',
            title: `Foto sustituida: ${match.problemPhoto.name}`,
            summary: `Repuesto sano copiado desde "${match.backupSourceLabel}"${keepQuarantineBackup ? ' (copia original en _cuarentena/).' : '.'}`,
            folderLabel: primaryLabel ?? match.problemPhoto.sourceLabel,
            folderPath: match.problemPhoto.relativePath,
            replacedCount: 1,
          },
          { replacements: 1 }
        );
        if (user && isVerified && activeSessionIdRef.current) {
          const currSess = recoverySessions.find((s) => s.id === activeSessionIdRef.current);
          if (currSess) {
            const nextRep = currSess.lastReplacedCount + 1;
            void updateRecoverySession(user.uid, currSess.id, {
              primaryDisk: currSess.primaryDisk,
              recoveryDisks: currSess.recoveryDisks,
              lastAnalyzedCount: currSess.lastAnalyzedCount,
              lastProblemCount: currSess.lastProblemCount,
              lastReplacedCount: nextRep,
            })
              .then(() => {
                setRecoverySessions((prev) =>
                  prev.map((s) =>
                    s.id === currSess.id ? { ...s, lastReplacedCount: nextRep } : s
                  )
                );
              })
              .catch(() => {});
          }
        }
        return true;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return false;
        showToast(
          err instanceof Error ? err.message : 'Error al sustituir el archivo en disco.',
          'error'
        );
        return false;
      } finally {
        setBusyMatchId(null);
      }
    },
    [
      backupAdaptersByLabel,
      isVerified,
      primaryAdapter,
      primaryLabel,
      recordCloudActivity,
      recoverySessions,
      showToast,
      user,
    ]
  );

  const handleReplaceBatchOnDisk = useCallback(
    async (matches: ReplacementCandidate[], keepQuarantineBackup = true) => {
      const eligibleRaw = matches.filter(
        (m) => m.status !== 'replaced_on_disk' && m.status !== 'discarded'
      );
      const eligible = pickBestCandidatePerProblem(eligibleRaw);
      if (eligible.length === 0) return;

      let targetPrimary = primaryAdapter;
      try {
        if (!targetPrimary || !targetPrimary.canWrite) {
          if (!supportsDirectoryPicker()) {
            showToast(
              'Tu navegador actual bloquea la escritura directa en disco. Usa Chrome o Edge para sustitución en lote automática.',
              'error'
            );
            return;
          }
          const nativeAdapter = await pickNativeDirectory('photoaudit-primary-dir');
          setPrimaryAdapter(nativeAdapter);
          targetPrimary = nativeAdapter;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        showToast(
          err instanceof Error ? err.message : 'No se pudo obtener permiso de escritura en destino.',
          'error'
        );
        return;
      }

      let succeeded = 0;
      let failed = 0;
      let skipped = 0;
      let cancelledByUser = false;

      const askUserToResolveConflict = (
        prompt: BatchConflictPrompt
      ): Promise<BatchConflictDecision> =>
        new Promise<BatchConflictDecision>((resolve) => {
          batchConflictResolverRef.current = resolve;
          setBatchConflict(prompt);
        });

      for (let i = 0; i < eligible.length; i++) {
        let chosenMatch = eligible[i];
        setBusyMatchId(chosenMatch.id);
        setBatchProgress({
          current: i + 1,
          total: eligible.length,
          currentName: chosenMatch.problemPhoto.name,
        });

        // Check all active sibling candidates for this damaged photo to see if there is a controversy
        const activeSiblings = replacementsRef.current.filter(
          (r) =>
            r.problemPhoto.id === chosenMatch.problemPhoto.id &&
            r.status !== 'replaced_on_disk' &&
            r.status !== 'discarded'
        );
        if (activeSiblings.length >= 2) {
          const analysis = analyzeBatchCandidateControversy(activeSiblings);
          if (analysis.hasControversy) {
            setActiveMatchId(analysis.recommended.id);
            const decision = await askUserToResolveConflict({
              problemPhoto: chosenMatch.problemPhoto,
              candidates: analysis.distinctCandidates,
              recommendedId: analysis.recommended.id,
              reason: analysis.reason,
              batchIndex: i + 1,
              batchTotal: eligible.length,
            });
            setBatchConflict(null);
            batchConflictResolverRef.current = null;

            if (decision.action === 'cancel_batch') {
              cancelledByUser = true;
              break;
            }
            if (decision.action === 'skip') {
              skipped++;
              continue;
            }
            chosenMatch = decision.candidate;
            setBusyMatchId(chosenMatch.id);
          } else {
            chosenMatch = analysis.recommended;
          }
        }

        const backupAdapter = backupAdaptersByLabel[chosenMatch.backupSourceLabel];
        if (!backupAdapter) {
          failed++;
          continue;
        }

        try {
          const note = await executeSafeReplacementOnDisk(
            chosenMatch,
            targetPrimary,
            backupAdapter,
            keepQuarantineBackup
          );
          succeeded++;
          setReplacements((prev) =>
            prev.map((m) => {
              if (m.id === chosenMatch.id) {
                return { ...m, status: 'replaced_on_disk', actionNote: note };
              }
              if (
                m.problemPhoto.id === chosenMatch.problemPhoto.id &&
                m.status !== 'replaced_on_disk' &&
                m.status !== 'discarded'
              ) {
                return {
                  ...m,
                  status: 'discarded',
                  actionNote: 'Foto ya sustituida en lote con el repuesto elegido',
                };
              }
              return m;
            })
          );
        } catch {
          failed++;
        }
      }

      setBatchConflict(null);
      batchConflictResolverRef.current = null;
      setBusyMatchId(null);
      setBatchProgress(null);

      if (cancelledByUser) {
        showToast(
          `Lote detenido: ${succeeded} sustituidas${skipped > 0 ? ` · ${skipped} omitidas` : ''}${failed > 0 ? ` · ${failed} con error` : ''}.`
        );
      } else if (succeeded > 0 && failed === 0) {
        showToast(
          skipped > 0
            ? `Lote completado: ${succeeded} sustituidas · ${skipped} omitidas${keepQuarantineBackup ? ' (respaldo en _cuarentena/)' : ''}.`
            : keepQuarantineBackup
              ? `Lote completado: ${succeeded} fotos copiadas y sustituidas (respaldo en _cuarentena/).`
              : `Lote completado: ${succeeded} fotos copiadas y sustituidas en disco.`
        );
      } else if (succeeded > 0 && failed > 0) {
        showToast(
          `Lote finalizado: ${succeeded} sustituidas${skipped > 0 ? ` · ${skipped} omitidas` : ''} · ${failed} con error.`,
          'error'
        );
      } else if (skipped > 0 && failed === 0) {
        showToast(`Lote finalizado: ${skipped} fotos omitidas sin modificar.`);
      } else {
        showToast(
          `No se pudo sustituir ninguna foto del lote (${failed} errores).`,
          'error'
        );
      }

      if (succeeded > 0) {
        void recordCloudActivity(
          {
            eventType: 'replacement_applied',
            title: `Sustitución en lote (${succeeded} ${succeeded === 1 ? 'foto' : 'fotos'})`,
            summary:
              failed > 0
                ? `${succeeded} fotos sustituidas en disco · ${failed} con error.`
                : `${succeeded} fotos dañadas sustituidas por copias sanas.`,
            folderLabel: primaryLabel ?? '',
            replacedCount: succeeded,
          },
          { replacements: succeeded }
        );
        if (user && isVerified && activeSessionIdRef.current) {
          const currSess = recoverySessions.find((s) => s.id === activeSessionIdRef.current);
          if (currSess) {
            const nextRep = currSess.lastReplacedCount + succeeded;
            void updateRecoverySession(user.uid, currSess.id, {
              primaryDisk: currSess.primaryDisk,
              recoveryDisks: currSess.recoveryDisks,
              lastAnalyzedCount: currSess.lastAnalyzedCount,
              lastProblemCount: currSess.lastProblemCount,
              lastReplacedCount: nextRep,
            })
              .then(() => {
                setRecoverySessions((prev) =>
                  prev.map((s) =>
                    s.id === currSess.id ? { ...s, lastReplacedCount: nextRep } : s
                  )
                );
              })
              .catch(() => {});
          }
        }
      }
    },
    [
      backupAdaptersByLabel,
      isVerified,
      primaryAdapter,
      primaryLabel,
      recordCloudActivity,
      recoverySessions,
      showToast,
      user,
    ]
  );

  const handleMarkReplacedManually = useCallback(
    (id: string, note: string) => {
      const target = replacements.find((r) => r.id === id);
      setReplacements((prev) =>
        prev.map((m) =>
          m.id === id ? { ...m, status: 'replaced_on_disk', actionNote: note } : m
        )
      );
      showToast('Foto marcada como sustituida.');
      if (target) {
        void recordCloudActivity(
          {
            eventType: 'replacement_applied',
            title: `Marcada sustituida: ${target.problemPhoto.name}`,
            summary: note,
            folderLabel: primaryLabel ?? target.problemPhoto.sourceLabel,
            folderPath: target.problemPhoto.relativePath,
            replacedCount: 1,
          },
          { replacements: 1 }
        );
      }
    },
    [primaryLabel, recordCloudActivity, replacements, showToast]
  );

  const handleConnectWritablePrimary = useCallback(async () => {
    try {
      const adapter = await pickNativeDirectory('photoaudit-primary-dir');
      setPrimaryAdapter(adapter);
      showToast(`Permiso de escritura concedido en "${adapter.label}". Ya puedes sustituir en disco directamente.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast(
        err instanceof Error ? err.message : 'No se pudo conectar la carpeta con permiso de escritura.',
        'error'
      );
    }
  }, [showToast]);

  const handleClearSession = useCallback(() => {
    abortStep1Ref.current?.abort();
    batchCancelRef.current = true;
    abortStep2Ref.current?.abort();
    setPrimaryAdapter(null);
    setPrimaryLabel(null);
    setPrimaryRootPath('');
    setPrimaryPhotos([]);
    setStep1Progress(IDLE_PROGRESS);
    setStep2Progress(IDLE_PROGRESS);
    setReplacements([]);
    setScannedBackupLabels([]);
    setBackupRootPaths({});
    setBackupAdaptersByLabel({});
    backupQueueRef.current = [];
    setBackupQueue([]);
    setActiveMatchId(null);
    simBackupRef.current = null;
    setHasSimBackup(false);
    setActiveView('analizar');
    try {
      localStorage.removeItem(STORAGE_CATALOG_KEY);
    } catch {
      // Ignore storage errors
    }
    setStep1Error(null);
    setStep2Error(null);
    setSameFolderWarning(null);
    showToast('Análisis limpiado.');
  }, [showToast]);

  const handleClearBackupSearch = useCallback(() => {
    batchCancelRef.current = true;
    abortStep2Ref.current?.abort();
    setStep2Progress(IDLE_PROGRESS);
    setStep2Error(null);
    setSameFolderWarning(null);
    setReplacements([]);
    setScannedBackupLabels([]);
    setBackupRootPaths({});
    setBackupAdaptersByLabel({});
    backupQueueRef.current = [];
    setBackupQueue([]);
    setActiveMatchId(null);
    showToast('Búsqueda en discos secundarios limpiada.');
  }, [showToast]);

  const handleChangePrimaryRootPath = useCallback(
    (nextPath: string) => {
      setPrimaryRootPath(nextPath);
      if (primaryLabel) {
        saveProblemCatalog(primaryLabel, problemPhotos, nextPath);
      }
    },
    [primaryLabel, problemPhotos]
  );

  const handleImportAnalysisFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const imported = parseImportedAnalysisFile(text, file.name);

        abortStep1Ref.current?.abort();
        batchCancelRef.current = true;
        abortStep2Ref.current?.abort();
        setPrimaryAdapter(null);
        setPrimaryLabel(imported.primaryLabel);
        setPrimaryRootPath(imported.primaryRootPath);
        setPrimaryPhotos(imported.problemPhotos);
        setStep1Progress({
          ...IDLE_PROGRESS,
          phase: 'done',
          message: `Análisis importado de "${imported.primaryLabel}"`,
          current: imported.problemPhotos.length,
          total: imported.problemPhotos.length,
          damagedCount: imported.problemPhotos.filter((p) => p.health === 'dañada').length,
          suspectCount: imported.problemPhotos.filter((p) => p.health === 'sospechosa').length,
        });
        setStep2Progress(IDLE_PROGRESS);
        setReplacements([]);
        setScannedBackupLabels([]);
        setBackupRootPaths({});
        setBackupAdaptersByLabel({});
        backupQueueRef.current = [];
        setBackupQueue([]);
        setActiveMatchId(null);
        simBackupRef.current = null;
        setHasSimBackup(false);
        setStep1Error(null);
        setStep2Error(null);
        setSameFolderWarning(null);
        saveProblemCatalog(
          imported.primaryLabel,
          imported.problemPhotos,
          imported.primaryRootPath
        );

        const count = imported.problemPhotos.length;
        showToast(
          imported.hasFullFingerprints
            ? `Análisis importado (${count} ${count === 1 ? 'foto' : 'fotos'} con problemas de "${imported.primaryLabel}") con huellas completas. Ya puedes ir directo al Paso 2.`
            : `CSV importado (${count} ${count === 1 ? 'foto' : 'fotos'} con problemas de "${imported.primaryLabel}"). Este CSV antiguo no incluye huellas de píxeles; buscará por SHA-256, tamaño exacto y nombre.`
        );
        void recordCloudActivity({
          eventType: 'analysis_imported',
          title: `Análisis importado: "${imported.primaryLabel}"`,
          summary: `${count} fotos con errores cargadas desde archivo .${imported.sourceFormat}.`,
          folderLabel: imported.primaryLabel,
          folderPath: imported.primaryRootPath,
          problemsCount: count,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'No se pudo importar el archivo de análisis.';
        setStep1Error(msg);
        showToast(msg, 'error');
      }
    },
    [recordCloudActivity, showToast]
  );

  // -------------------------------------------------------------------------
  // Per-user Recovery Sessions, Saved Analyses & History handlers
  // -------------------------------------------------------------------------
  const collectCurrentRecoveryDisks = useCallback((): RecoverySessionDisk[] => {
    const disks: RecoverySessionDisk[] = [];
    const seen = new Set<string>();
    if (backupQueueRef.current.length > 0) {
      for (const item of backupQueueRef.current) {
        if (seen.has(item.label)) continue;
        seen.add(item.label);
        const handle =
          item.adapter instanceof NativeDirectoryAdapter
            ? item.adapter.getRootHandle()
            : undefined;
        disks.push({
          label: item.label,
          rootPath: item.rootPath ?? backupRootPaths[item.label] ?? '',
          kind: item.adapter?.kind === 'native' || handle ? 'native' : 'browser_input',
          handle,
        });
      }
    } else {
      for (const lbl of scannedBackupLabels) {
        if (seen.has(lbl)) continue;
        seen.add(lbl);
        const adapter = backupAdaptersByLabel[lbl];
        const handle =
          adapter instanceof NativeDirectoryAdapter ? adapter.getRootHandle() : undefined;
        disks.push({
          label: lbl,
          rootPath: backupRootPaths[lbl] ?? '',
          kind: adapter?.kind === 'native' || handle ? 'native' : 'browser_input',
          handle,
        });
      }
    }
    return disks;
  }, [backupAdaptersByLabel, backupRootPaths, scannedBackupLabels]);

  const handleCreateRecoverySession = useCallback(
    async (input: CreateRecoverySessionInput) => {
      if (!user || !isVerified) {
        showToast('Inicia sesión y verifica tu correo para guardar sesiones.', 'error');
        return;
      }
      try {
        if (!userProfileRef.current) {
          const ensured = await ensureUserProfile(user, theme);
          setUserProfile(ensured);
          userProfileRef.current = ensured;
        }
        const created = await createRecoverySession(user.uid, input);
        setRecoverySessions((prev) => [created, ...prev]);
        setActiveSessionId(created.id);
        showToast(`Sesión de recuperación "${created.name}" creada.`);
        void recordCloudActivity({
          eventType: 'session_saved',
          title: `Sesión creada: "${created.name}"`,
          summary: `Disco principal: ${created.primaryDisk.label || 'sin definir'} · ${created.recoveryDiskCount} ${created.recoveryDiskCount === 1 ? 'disco' : 'discos'} de recuperación.`,
          folderLabel: created.primaryDisk.label || created.name,
          folderPath: created.primaryDisk.rootPath,
        });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'No se pudo crear la sesión de recuperación.',
          'error'
        );
      }
    },
    [isVerified, recordCloudActivity, showToast, theme, user]
  );

  const syncRecoveryDisksToStep2Queue = useCallback(
    async (disks: RecoverySessionDisk[]): Promise<{ total: number; readyCount: number }> => {
      const nextRootPaths: Record<string, string> = {};
      const restoredQueue: BackupBatchQueueItem[] = [];
      let readyCount = 0;

      for (const disk of disks) {
        let adapter: DirectoryAdapter | null = null;
        let needsReconnect = false;
        if (disk.handle) {
          const granted = await ensureReadPermission(disk.handle);
          if (granted) {
            adapter = new NativeDirectoryAdapter(disk.handle);
            readyCount++;
          } else {
            needsReconnect = true;
          }
        } else if (backupAdaptersByLabel[disk.label]) {
          adapter = backupAdaptersByLabel[disk.label];
          readyCount++;
        } else {
          needsReconnect = true;
        }
        if (disk.rootPath) nextRootPaths[disk.label] = disk.rootPath;
        restoredQueue.push({
          id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          label: disk.label,
          adapter,
          status: 'queued',
          filesScanned: 0,
          matchesFound: 0,
          rootPath: disk.rootPath,
          needsReconnect,
          note: needsReconnect ? 'Pulsa Reconectar para volver a darle acceso' : undefined,
        });
      }

      if (Object.keys(nextRootPaths).length > 0) {
        setBackupRootPaths((prev) => ({ ...prev, ...nextRootPaths }));
      }
      backupQueueRef.current = restoredQueue;
      setBackupQueue(restoredQueue);
      return { total: restoredQueue.length, readyCount };
    },
    [backupAdaptersByLabel]
  );

  const handleUpdateRecoverySession = useCallback(
    async (sessionId: string, patch: UpdateRecoverySessionPatch) => {
      if (!user || !isVerified) return;
      try {
        await updateRecoverySession(user.uid, sessionId, patch);
        setRecoverySessions((prev) =>
          prev
            .map((s) =>
              s.id === sessionId
                ? {
                    ...s,
                    name: patch.name !== undefined ? patch.name : s.name,
                    notes: patch.notes !== undefined ? patch.notes : s.notes,
                    primaryDisk:
                      patch.primaryDisk !== undefined ? patch.primaryDisk : s.primaryDisk,
                    recoveryDisks:
                      patch.recoveryDisks !== undefined ? patch.recoveryDisks : s.recoveryDisks,
                    recoveryDiskCount:
                      patch.recoveryDisks !== undefined
                        ? patch.recoveryDisks.length
                        : s.recoveryDiskCount,
                    lastAnalyzedCount:
                      patch.lastAnalyzedCount !== undefined
                        ? patch.lastAnalyzedCount
                        : s.lastAnalyzedCount,
                    lastProblemCount:
                      patch.lastProblemCount !== undefined
                        ? patch.lastProblemCount
                        : s.lastProblemCount,
                    lastReplacedCount:
                      patch.lastReplacedCount !== undefined
                        ? patch.lastReplacedCount
                        : s.lastReplacedCount,
                    matchSettings:
                      patch.matchSettings !== undefined ? patch.matchSettings : s.matchSettings,
                    updatedAtIso: new Date().toISOString(),
                    updatedAtMs: Date.now(),
                  }
                : s
            )
            .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        );
        if (
          patch.recoveryDisks !== undefined &&
          sessionId === activeSessionIdRef.current &&
          !isBatchRunningRef.current
        ) {
          await syncRecoveryDisksToStep2Queue(patch.recoveryDisks);
        }
        showToast(
          patch.name && Object.keys(patch).length === 1
            ? `Sesión renombrada a "${patch.name}".`
            : 'Sesión de recuperación actualizada.'
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'No se pudo actualizar la sesión.',
          'error'
        );
      }
    },
    [isVerified, showToast, syncRecoveryDisksToStep2Queue, user]
  );

  const handleDeleteRecoverySession = useCallback(
    async (sessionId: string) => {
      if (!user || !isVerified) return;
      const target = recoverySessions.find((s) => s.id === sessionId);
      try {
        await deleteRecoverySession(user.uid, sessionId);
        setRecoverySessions((prev) => prev.filter((s) => s.id !== sessionId));
        setActiveSessionId((curr) => (curr === sessionId ? null : curr));
        showToast(target ? `Sesión "${target.name}" borrada.` : 'Sesión borrada.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'No se pudo borrar la sesión.', 'error');
      }
    },
    [isVerified, recoverySessions, showToast, user]
  );

  const handleActivateRecoverySession = useCallback(
    async (sessionId: string, jumpToStep: 'analizar' | 'buscar') => {
      const sess = recoverySessions.find((s) => s.id === sessionId);
      if (!sess) return;

      setActiveSessionId(sess.id);

      // Restore primary disk metadata + native handle if cached on this browser
      if (sess.primaryDisk.label) {
        setPrimaryLabel(sess.primaryDisk.label);
        setPrimaryRootPath(sess.primaryDisk.rootPath);
        if (sess.primaryDisk.handle) {
          const granted = await ensureReadPermission(sess.primaryDisk.handle);
          if (granted) {
            setPrimaryAdapter(new NativeDirectoryAdapter(sess.primaryDisk.handle));
          } else {
            setPrimaryAdapter(null);
          }
        } else {
          setPrimaryAdapter(null);
        }
      }

      // Restore all recovery disks into Step 2 batch queue
      const { total, readyCount } = await syncRecoveryDisksToStep2Queue(sess.recoveryDisks);
      setActiveView(jumpToStep);

      const simPct = Math.round(((64 - sess.matchSettings.maxDHashDistance) / 64) * 100);
      showToast(
        total > 0
          ? `Sesión "${sess.name}" activada (${readyCount}/${total} discos listos · Similitud ≥ ${simPct}%).`
          : `Sesión "${sess.name}" activada (Similitud ≥ ${simPct}%).`
      );
    },
    [recoverySessions, showToast, syncRecoveryDisksToStep2Queue]
  );

  // Step 2 matching control updates: when a session is active, update & debounce-save that session's own properties
  const handleUpdateStep2Config = useCallback(
    (patch: Partial<ScanConfig>) => {
      const hasMatchField =
        patch.maxDHashDistance !== undefined ||
        patch.maxTopDHashDistance !== undefined ||
        patch.minReplacementScalePercent !== undefined ||
        patch.matchByFilename !== undefined;

      if (!activeRecoverySession || !hasMatchField) {
        setConfig((prev) => ({ ...prev, ...patch }));
        return;
      }

      const nextMatchSettings = {
        maxDHashDistance:
          patch.maxDHashDistance ?? activeRecoverySession.matchSettings.maxDHashDistance,
        maxTopDHashDistance:
          patch.maxTopDHashDistance ?? activeRecoverySession.matchSettings.maxTopDHashDistance,
        minReplacementScalePercent:
          patch.minReplacementScalePercent ??
          activeRecoverySession.matchSettings.minReplacementScalePercent,
        matchByFilename:
          patch.matchByFilename ?? activeRecoverySession.matchSettings.matchByFilename,
      };

      const targetSessionId = activeRecoverySession.id;
      setRecoverySessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId ? { ...s, matchSettings: nextMatchSettings } : s
        )
      );

      // Update any non-matching keys in global config if present
      setConfig((prev) => ({ ...prev, ...patch }));

      // Debounce-persist to Firestore so slider drags perform a single write
      if (user && isVerified) {
        if (sessionMatchSaveTimerRef.current !== null) {
          window.clearTimeout(sessionMatchSaveTimerRef.current);
        }
        const uid = user.uid;
        sessionMatchSaveTimerRef.current = window.setTimeout(() => {
          sessionMatchSaveTimerRef.current = null;
          void updateRecoverySession(uid, targetSessionId, {
            matchSettings: nextMatchSettings,
          }).catch(() => {
            // Silently ignore transient offline debounce failure; UI retains latest state
          });
        }, 1200);
      }
    },
    [activeRecoverySession, isVerified, user]
  );

  const handleSyncActiveSessionFromWorkspace = useCallback(async () => {
    if (!user || !isVerified || !activeSessionId) return;
    const current = recoverySessions.find((s) => s.id === activeSessionId);
    if (!current) return;

    const currentDisks = collectCurrentRecoveryDisks();
    const nextPrimary = primaryLabel
      ? {
          label: primaryLabel,
          rootPath: primaryRootPath,
          kind:
            primaryAdapter?.kind === 'native'
              ? ('native' as const)
              : ('browser_input' as const),
          handle:
            primaryAdapter instanceof NativeDirectoryAdapter
              ? primaryAdapter.getRootHandle()
              : current.primaryDisk.handle,
        }
      : current.primaryDisk;

    await handleUpdateRecoverySession(current.id, {
      primaryDisk: nextPrimary,
      recoveryDisks: currentDisks.length > 0 ? currentDisks : current.recoveryDisks,
      lastAnalyzedCount: primaryPhotos.length > 0 ? primaryPhotos.length : current.lastAnalyzedCount,
      lastProblemCount: problemPhotos.length > 0 ? problemPhotos.length : current.lastProblemCount,
      lastReplacedCount: current.lastReplacedCount,
    });
  }, [
    activeSessionId,
    collectCurrentRecoveryDisks,
    handleUpdateRecoverySession,
    isVerified,
    primaryAdapter,
    primaryLabel,
    primaryPhotos.length,
    primaryRootPath,
    problemPhotos.length,
    recoverySessions,
    user,
  ]);

  const handleSaveCurrentAnalysisToCloud = useCallback(async () => {
    if (!user || !isVerified) {
      setAuthModalOpen(true);
      return;
    }
    if (!primaryLabel || problemPhotos.length === 0) return;
    try {
      if (!userProfileRef.current) {
        const ensured = await ensureUserProfile(user, theme);
        setUserProfile(ensured);
        userProfileRef.current = ensured;
      }
      const saved = await saveAnalysisToCloud(
        user.uid,
        primaryLabel,
        primaryRootPath,
        primaryPhotos
      );
      setSavedAnalyses((prev) => [saved, ...prev.filter((a) => a.id !== saved.id)]);
      showToast(
        saved.truncatedCount > 0
          ? `Análisis guardado en tu cuenta (${saved.problemItems.length} de ${saved.problemCount} fotos con errores; usa .json para el respaldo completo).`
          : `Análisis de "${saved.primaryLabel}" guardado en tu cuenta personal.`
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'No se pudo guardar el análisis en tu cuenta.',
        'error'
      );
    }
  }, [isVerified, primaryLabel, primaryPhotos, primaryRootPath, problemPhotos.length, showToast, theme, user]);

  const handleLoadSavedAnalysis = useCallback(
    (analysisId: string, jumpToStep2 = false) => {
      const target = savedAnalyses.find((a) => a.id === analysisId);
      if (!target) return;
      const hydrated = hydrateCloudAnalysisToRecords(target);
      if (hydrated.length === 0) {
        showToast('Este análisis guardado no contiene fotos con errores.', 'alert');
        return;
      }
      abortStep1Ref.current?.abort();
      batchCancelRef.current = true;
      abortStep2Ref.current?.abort();
      setPrimaryAdapter(null);
      setPrimaryLabel(target.primaryLabel);
      setPrimaryRootPath(target.primaryRootPath);
      setPrimaryPhotos(hydrated);
      setStep1Progress({
        ...IDLE_PROGRESS,
        phase: 'done',
        message: `Análisis cargado desde tu cuenta: "${target.primaryLabel}"`,
        current: hydrated.length,
        total: hydrated.length,
        damagedCount: target.damagedCount,
        suspectCount: target.suspectCount,
      });
      setReplacements([]);
      setActiveMatchId(null);
      saveProblemCatalog(target.primaryLabel, hydrated, target.primaryRootPath);
      setActiveView(jumpToStep2 ? 'buscar' : 'analizar');
      showToast(
        `Análisis "${target.primaryLabel}" cargado (${hydrated.length} fotos con errores).`
      );
    },
    [savedAnalyses, showToast]
  );

  const handleDeleteSavedAnalysis = useCallback(
    async (analysisId: string) => {
      if (!user || !isVerified) return;
      await deleteSavedAnalysis(user.uid, analysisId);
      setSavedAnalyses((prev) => prev.filter((a) => a.id !== analysisId));
      showToast('Análisis eliminado de tu cuenta.');
    },
    [isVerified, showToast, user]
  );

  const handleDeleteHistoryEvent = useCallback(
    async (eventId: string) => {
      if (!user || !isVerified) return;
      await deleteAuditHistoryEvent(user.uid, eventId);
      setAuditHistory((prev) => prev.filter((e) => e.id !== eventId));
    },
    [isVerified, user]
  );

  const handleSignOut = useCallback(async () => {
    await signOutUser();
    setActiveSessionId(null);
    showToast('Sesión cerrada.');
  }, [showToast, signOutUser]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      if (user && isVerified && userProfileRef.current) {
        void updateUserThemePreference(user.uid, next).catch(() => {});
      }
      return next;
    });
  }, [isVerified, user]);

  const activeSession = useMemo(
    () => recoverySessions.find((s) => s.id === activeSessionId) ?? null,
    [activeSessionId, recoverySessions]
  );

  const primaryDisplayPath = useMemo(
    () => (primaryLabel ? composeDisplayFolderPath(primaryRootPath, primaryLabel) : null),
    [primaryLabel, primaryRootPath]
  );

  const handleQuickDownloadList = useCallback(() => {
    if (problemPhotos.length === 0) return;
    const content = buildProblemListText(problemPhotos, 'names', primaryRootPath, primaryLabel) + '\n';
    const stamp = new Date().toISOString().slice(0, 10);
    triggerTextDownload(content, `ficheros_con_errores_${stamp}.txt`);
    showToast(`Lista descargada (${problemPhotos.length} ficheros).`);
  }, [problemPhotos, primaryRootPath, primaryLabel, showToast]);

  return (
    <div className="min-h-screen bg-[#D7DCE4] text-[#14171F] transition-colors duration-150 dark:bg-[#121316] dark:text-[#F1F3F5]">
      <TopBar
        activeView={activeView}
        onSelectView={handleSelectView}
        problemCount={problemPhotos.length}
        replacementsCount={activeReplacements.length}
        pendingReplacementsCount={pendingReplacementsCount}
        sessionsCount={recoverySessions.length}
        userEmail={user?.email ?? null}
        userDisplayName={user?.displayName ?? userProfile?.displayName ?? null}
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onSignOut={() => void handleSignOut()}
        onDownloadProblemList={handleQuickDownloadList}
        onLoadSimulation={() => void handleLoadSimulation()}
        isBusy={isAnyScanning}
        isCompareLocked={isAnyScanning}
      />

      <WorkspaceToolbar
        theme={theme}
        onToggleTheme={handleToggleTheme}
        primaryDisplayPath={primaryDisplayPath}
        totalPrimary={primaryPhotos.length}
        problemCount={problemPhotos.length}
        coveredProblemCount={coveredProblemCount}
        replacementsCount={activeReplacements.length}
        activeSessionName={activeSession?.name ?? null}
        onJumpSessions={() => setActiveView('cuenta')}
        onSyncActiveSession={
          activeSession && isVerified
            ? () => void handleSyncActiveSessionFromWorkspace()
            : undefined
        }
        onJumpReplacements={() => handleSelectView('repuestos')}
        onClearSession={handleClearSession}
        hasSessionData={Boolean(primaryLabel || primaryPhotos.length > 0)}
        isCompareLocked={isAnyScanning}
      />

      <main className="pb-16">
        {activeView === 'analizar' && (
          <Step1AnalyzerView
            sourceLabel={primaryLabel}
            rootPath={primaryRootPath}
            onChangeRootPath={handleChangePrimaryRootPath}
            canRescan={Boolean(primaryAdapter)}
            photos={primaryPhotos}
            config={config}
            progress={step1Progress}
            errorBanner={step1Error}
            onUpdateConfig={(patch) => setConfig((prev) => ({ ...prev, ...patch }))}
            onResetConfig={handleResetConfig}
            onRescan={handleRescanPrimary}
            onClearAnalysis={handleClearSession}
            onSelectUniversalFiles={handleSelectUniversalPrimary}
            onSelectNativeFolder={() => void handleSelectNativePrimary()}
            onImportAnalysisFile={(file) => void handleImportAnalysisFile(file)}
            onLoadSimulation={() => void handleLoadSimulation()}
            onCancelScan={() => abortStep1Ref.current?.abort()}
            onGoToStep2={() => setActiveView('buscar')}
            canSaveToAccount={Boolean(user && isVerified)}
            onSaveAnalysisToAccount={() => void handleSaveCurrentAnalysisToCloud()}
            onToast={(m) => showToast(m)}
          />
        )}

        {activeView === 'buscar' && (
          <Step2BackupHunterView
            primaryLabel={primaryLabel}
            primaryDisplayPath={primaryDisplayPath}
            problemPhotos={problemPhotos}
            replacements={replacements}
            scannedBackupLabels={scannedBackupLabels}
            rescanableBackupLabels={scannedBackupLabels.filter((lbl) =>
              Boolean(backupAdaptersByLabel[lbl])
            )}
            backupRootPaths={backupRootPaths}
            onChangeBackupRootPath={(label, path) =>
              setBackupRootPaths((prev) => ({ ...prev, [label]: path }))
            }
            config={effectiveConfig}
            activeSessionName={activeRecoverySession?.name ?? null}
            onOpenSessions={() => setActiveView('cuenta')}
            progress={step2Progress}
            errorBanner={step2Error}
            sameFolderWarning={
              sameFolderWarning
                ? {
                    label: sameFolderWarning.label,
                    exactOsMatch: sameFolderWarning.exactOsMatch,
                  }
                : null
            }
            onDismissSameFolderWarning={() => setSameFolderWarning(null)}
            onForceScanSameFolder={() => {
              if (!sameFolderWarning) return;
              const adapterToScan = sameFolderWarning.adapter;
              setSameFolderWarning(null);
              void runBackupScan(adapterToScan, configRef.current, true);
            }}
            hasSimulationBackup={hasSimBackup}
            backupQueue={backupQueue}
            savedBatchPresets={savedBatchPresets}
            isBatchRunning={isBatchRunning}
            onUpdateConfig={handleUpdateStep2Config}
            onSelectUniversalBackup={handleSelectUniversalBackup}
            onSelectNativeBackup={() => void handleSelectNativeBackup()}
            onEnqueueNativeBackup={() => void handleEnqueueNativeBackup()}
            onEnqueueUniversalBackup={handleEnqueueUniversalBackup}
            onRemoveQueuedBackup={handleRemoveQueuedBackup}
            onClearBackupQueue={handleClearBackupQueue}
            onStartBackupBatch={() => void handleStartBackupBatch()}
            onSaveBatchPreset={(name) => void handleSaveBatchPreset(name)}
            onLoadBatchPreset={(id) => void handleLoadBatchPreset(id)}
            onReconnectBatchItem={(id, files) => void handleReconnectBatchItem(id, files)}
            onDeleteBatchPreset={(id) => void handleDeleteBatchPreset(id)}
            onExportBatchPreset={handleExportBatchPreset}
            onImportBatchPresetFile={(file) => void handleImportBatchPresetFile(file)}
            onRescanBackup={handleRescanBackup}
            onRescanAllBackups={handleRescanAllBackups}
            onRunSimulationBackup={handleRunSimulationBackup}
            onClearBackupSearch={handleClearBackupSearch}
            onCancelScan={handleCancelStep2Scan}
            onGoToStep1={() => setActiveView('analizar')}
            onInspectReplacement={(id) => {
              if (isAnyScanning) return;
              setActiveMatchId(id);
              setActiveView('repuestos');
            }}
            onOpenReplacementsView={() => handleSelectView('repuestos')}
          />
        )}

        {activeView === 'repuestos' && (
          <ReplacementsStudioView
            primaryLabel={primaryDisplayPath ?? primaryLabel}
            primaryAdapter={primaryAdapter}
            backupAdaptersByLabel={backupAdaptersByLabel}
            backupRootPaths={backupRootPaths}
            replacements={replacements}
            activeMatchId={activeMatchId}
            busyMatchId={busyMatchId}
            batchProgress={batchProgress}
            onSelectMatch={(id) => setActiveMatchId(id)}
            onConfirmMatch={handleConfirmMatch}
            onDiscardMatch={handleDiscardMatch}
            onReplaceOnDisk={handleReplaceOnDisk}
            onReplaceBatchOnDisk={handleReplaceBatchOnDisk}
            onMarkReplacedManually={handleMarkReplacedManually}
            onConnectWritablePrimary={handleConnectWritablePrimary}
            onGoToStep2={() => setActiveView('buscar')}
            onToast={(m) => showToast(m)}
          />
        )}

        {activeView === 'cuenta' && (
          <AccountWorkspaceView
            profile={userProfile}
            recoverySessions={recoverySessions}
            activeSessionId={activeSessionId}
            savedAnalyses={savedAnalyses}
            auditHistory={auditHistory}
            savedBatchPresets={savedBatchPresets}
            isLoadingWorkspace={isLoadingCloudWorkspace}
            currentPrimaryLabel={primaryLabel}
            currentPrimaryRootPath={primaryRootPath}
            currentPrimaryKind={
              primaryLabel
                ? primaryAdapter?.kind === 'native'
                  ? 'native'
                  : 'browser_input'
                : 'none'
            }
            currentRecoveryDisks={collectCurrentRecoveryDisks()}
            currentMatchSettings={{
              maxDHashDistance: effectiveConfig.maxDHashDistance,
              maxTopDHashDistance: effectiveConfig.maxTopDHashDistance,
              minReplacementScalePercent: effectiveConfig.minReplacementScalePercent,
              matchByFilename: effectiveConfig.matchByFilename,
            }}
            onOpenAuthModal={() => setAuthModalOpen(true)}
            onCreateSession={handleCreateRecoverySession}
            onUpdateSession={handleUpdateRecoverySession}
            onDeleteSession={handleDeleteRecoverySession}
            onActivateSession={handleActivateRecoverySession}
            onSyncActiveSession={handleSyncActiveSessionFromWorkspace}
            onLoadSavedAnalysis={handleLoadSavedAnalysis}
            onDeleteSavedAnalysis={handleDeleteSavedAnalysis}
            onLoadBatchPreset={async (presetId) => {
              await handleLoadBatchPreset(presetId);
              setActiveView('buscar');
            }}
            onDeleteHistoryEvent={handleDeleteHistoryEvent}
            onRefreshWorkspace={loadCloudWorkspace}
            onToast={showToast}
          />
        )}

        {activeView === 'guia' && (
          <UserGuideView
            onGoToStep1={() => setActiveView('analizar')}
            onGoToStep2={() => setActiveView('buscar')}
            onGoToSessions={() => setActiveView('cuenta')}
            onLoadSimulation={() => void handleLoadSimulation()}
          />
        )}
      </main>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={(msg) => showToast(msg)}
      />

      <BatchConflictModal
        conflict={batchConflict}
        primaryAdapter={primaryAdapter}
        backupAdaptersByLabel={backupAdaptersByLabel}
        onDecide={(decision) => {
          const resolve = batchConflictResolverRef.current;
          batchConflictResolverRef.current = null;
          setBatchConflict(null);
          resolve?.(decision);
        }}
      />

      {/* Live Toast / Real-time Replacement Alert */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-3 rounded-lg border px-4 py-3 text-xs font-medium shadow-lg ${
            toast.tone === 'error'
              ? 'border-[#DC2626]/50 bg-[#E6EBF1] text-[#DC2626] dark:bg-[#1E1517] dark:text-[#FCA5A5]'
              : toast.tone === 'alert'
                ? 'border-[#2563EB]/60 bg-[#E6EBF1] text-[#14171F] dark:bg-[#161D2B] dark:text-[#F1F3F5]'
                : 'border-[#C1C9D6] bg-[#E6EBF1] text-[#14171F] dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#F1F3F5]'
          }`}
        >
          {toast.tone === 'alert' && (
            <BellRing className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
          )}
          <span className="flex-1">{toast.text}</span>
          {toast.matchId && !isAnyScanning && (
            <button
              type="button"
              onClick={() => {
                setActiveMatchId(toast.matchId!);
                setActiveView('repuestos');
                setToast(null);
              }}
              className="rounded-md bg-[#2563EB] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1D4ED8] whitespace-nowrap shrink-0"
            >
              Ver
            </button>
          )}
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
