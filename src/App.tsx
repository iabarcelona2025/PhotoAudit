import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { ReplacementsStudioView } from './components/ReplacementsStudioView';
import { Step1AnalyzerView } from './components/Step1AnalyzerView';
import { Step2BackupHunterView } from './components/Step2BackupHunterView';
import { ActiveView, TopBar } from './components/TopBar';
import { WorkspaceToolbar } from './components/WorkspaceToolbar';
import { parseImportedAnalysisFile } from './engine/analysisArchive';
import { buildProblemListText, triggerTextDownload } from './engine/csvExport';
import { createSyntheticDemoDisks } from './engine/demoGenerator';
import { analyzePhotoFile } from './engine/forensicAnalyzer';
import { composeDisplayFolderPath } from './engine/format';
import {
  BrowserFileListAdapter,
  isSameDirectoryAdapter,
  pickNativeDirectory,
  supportsDirectoryPicker,
  VirtualDirectoryAdapter,
} from './engine/fsAdapter';
import {
  executeSafeReplacementOnDisk,
  findMatchesForBackupCandidate,
  isUsableHealthyBackup,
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
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const [busyMatchId, setBusyMatchId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
    currentName: string;
  } | null>(null);

  // Step 2 sequential batch folder queue
  const [backupQueue, setBackupQueue] = useState<BackupBatchQueueItem[]>([]);
  const backupQueueRef = useRef<BackupBatchQueueItem[]>([]);
  backupQueueRef.current = backupQueue;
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
  const configRef = useRef(config);
  configRef.current = config;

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

  const problemPhotos = useMemo(
    () => primaryPhotos.filter((p) => p.health === 'dañada' || p.health === 'sospechosa'),
    [primaryPhotos]
  );

  const activeReplacements = useMemo(
    () => replacements.filter((r) => r.status !== 'discarded'),
    [replacements]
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

        for (let i = 0; i < files.length; i++) {
          if (signal.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
          const entry = files[i];
          const fileStartMs = performance.now();

          setStep1Progress({
            phase: 'analyzing',
            message: `Analizando: ${entry.relativePath}`,
            current: i,
            total: files.length,
            skippedQuarantine: skippedQuarantineCount,
            healthyCount: healthy,
            suspectCount: suspect,
            damagedCount: damaged,
            matchesFoundLive: 0,
            isRescan,
            etaFinishAtMs: etaTracker.getCurrentEtaFinishAtMs(),
          });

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

          etaTracker.recordFileDone(i, performance.now() - fileStartMs);

          if (foundProblemThisStep || i < 20 || (i + 1) % 3 === 0 || i === files.length - 1) {
            setPrimaryPhotos([...results]);
          }

          if ((i + 1) % 3 === 0) {
            await new Promise((r) => setTimeout(r, 0));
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
    [primaryLabel, showToast]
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

        for (let i = 0; i < files.length; i++) {
          if (signal.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
          const entry = files[i];
          const fileStartMs = performance.now();

          setStep2Progress({
            phase: 'analyzing',
            message: `Buscando repuestos en "${effectiveLabel}": ${entry.relativePath}`,
            current: i,
            total: files.length,
            skippedQuarantine: skippedQuarantineCount,
            healthyCount: healthy,
            suspectCount: suspect,
            damagedCount: damaged,
            matchesFoundLive,
            isRescan,
            etaFinishAtMs: etaTracker.getCurrentEtaFinishAtMs(),
          });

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

          etaTracker.recordFileDone(i, performance.now() - fileStartMs);

          if ((i + 1) % 3 === 0) {
            await new Promise((r) => setTimeout(r, 0));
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
    [problemPhotos, primaryAdapter, primaryLabel, primaryPhotos, showToast]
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
      }
    } finally {
      isBatchRunningRef.current = false;
      setIsBatchRunning(false);
    }
  }, [problemPhotos.length, runBackupScan, showToast]);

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
      void runBackupScan(adapter, config);
    },
    [config, runBackupScan]
  );

  const handleSelectNativeBackup = useCallback(async () => {
    setStep2Error(null);
    try {
      const adapter = await pickNativeDirectory('photoaudit-backup-dir');
      await runBackupScan(adapter, config);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setStep2Error(err instanceof Error ? err.message : 'No se pudo abrir el segundo disco.');
    }
  }, [config, runBackupScan]);

  const handleLoadSimulation = useCallback(async () => {
    setStep1Error(null);
    try {
      const { primary, backup } = await createSyntheticDemoDisks();
      simBackupRef.current = backup;
      setHasSimBackup(true);
      setActiveView('analizar');
      await runPrimaryScan(primary, config);
    } catch (err) {
      setStep1Error(
        err instanceof Error ? err.message : 'No se pudo cargar la simulación de prueba.'
      );
    }
  }, [config, runPrimaryScan]);

  const handleRunSimulationBackup = useCallback(() => {
    if (!simBackupRef.current) return;
    void runBackupScan(simBackupRef.current, config);
  }, [config, runBackupScan]);

  const handleRescanPrimary = useCallback(() => {
    if (!primaryAdapter) return;
    void runPrimaryScan(primaryAdapter, config, true);
  }, [primaryAdapter, config, runPrimaryScan]);

  const handleRescanBackup = useCallback(
    (targetLabel?: string) => {
      const label = targetLabel ?? scannedBackupLabels[scannedBackupLabels.length - 1];
      if (!label) return;
      const adapter = backupAdaptersByLabel[label];
      if (!adapter) return;
      // Clear previous matches for this backup folder immediately so the list empties and refills live
      setReplacements((prev) => prev.filter((m) => m.backupSourceLabel !== label));
      setActiveMatchId((curr) => (curr && curr.includes(`::${label}::`) ? null : curr));
      void runBackupScan(adapter, config, false, true, { labelOverride: label });
    },
    [scannedBackupLabels, backupAdaptersByLabel, config, runBackupScan]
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
          prev.map((m) =>
            m.id === match.id
              ? { ...m, status: 'replaced_on_disk', actionNote: note }
              : m
          )
        );
        showToast(
          keepQuarantineBackup
            ? `Sustituida automáticamente "${match.problemPhoto.name}" (respaldo en _cuarentena/).`
            : `Sustituida automáticamente "${match.problemPhoto.name}" en su carpeta.`
        );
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
    [primaryAdapter, backupAdaptersByLabel, showToast]
  );

  const handleReplaceBatchOnDisk = useCallback(
    async (matches: ReplacementCandidate[], keepQuarantineBackup = true) => {
      const eligible = matches.filter(
        (m) => m.status !== 'replaced_on_disk' && m.status !== 'discarded'
      );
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

      for (let i = 0; i < eligible.length; i++) {
        const match = eligible[i];
        setBusyMatchId(match.id);
        setBatchProgress({
          current: i + 1,
          total: eligible.length,
          currentName: match.problemPhoto.name,
        });

        const backupAdapter = backupAdaptersByLabel[match.backupSourceLabel];
        if (!backupAdapter) {
          failed++;
          continue;
        }

        try {
          const note = await executeSafeReplacementOnDisk(
            match,
            targetPrimary,
            backupAdapter,
            keepQuarantineBackup
          );
          succeeded++;
          setReplacements((prev) =>
            prev.map((m) =>
              m.id === match.id
                ? { ...m, status: 'replaced_on_disk', actionNote: note }
                : m
            )
          );
        } catch {
          failed++;
        }
      }

      setBusyMatchId(null);
      setBatchProgress(null);

      if (succeeded > 0 && failed === 0) {
        showToast(
          keepQuarantineBackup
            ? `Lote completado: ${succeeded} fotos copiadas y sustituidas (respaldo en _cuarentena/).`
            : `Lote completado: ${succeeded} fotos copiadas y sustituidas en disco.`
        );
      } else if (succeeded > 0 && failed > 0) {
        showToast(
          `Lote finalizado: ${succeeded} sustituidas · ${failed} con error.`,
          'error'
        );
      } else {
        showToast(
          `No se pudo sustituir ninguna foto del lote (${failed} errores).`,
          'error'
        );
      }
    },
    [primaryAdapter, backupAdaptersByLabel, showToast]
  );

  const handleMarkReplacedManually = useCallback(
    (id: string, note: string) => {
      setReplacements((prev) =>
        prev.map((m) =>
          m.id === id ? { ...m, status: 'replaced_on_disk', actionNote: note } : m
        )
      );
      showToast('Foto marcada como sustituida.');
    },
    [showToast]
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
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'No se pudo importar el archivo de análisis.';
        setStep1Error(msg);
        showToast(msg, 'error');
      }
    },
    [showToast]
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
    <div className="min-h-screen bg-[#F6F7F9] text-[#14171F] transition-colors duration-150 dark:bg-[#121316] dark:text-[#F1F3F5]">
      <TopBar
        activeView={activeView}
        onSelectView={handleSelectView}
        problemCount={problemPhotos.length}
        replacementsCount={activeReplacements.length}
        pendingReplacementsCount={pendingReplacementsCount}
        onDownloadProblemList={handleQuickDownloadList}
        onLoadSimulation={() => void handleLoadSimulation()}
        isBusy={isAnyScanning}
        isCompareLocked={isAnyScanning}
      />

      <WorkspaceToolbar
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        primaryDisplayPath={primaryDisplayPath}
        totalPrimary={primaryPhotos.length}
        problemCount={problemPhotos.length}
        replacementsCount={activeReplacements.length}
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
            config={config}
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
              void runBackupScan(adapterToScan, config, true);
            }}
            hasSimulationBackup={hasSimBackup}
            backupQueue={backupQueue}
            isBatchRunning={isBatchRunning}
            onUpdateConfig={(patch) => setConfig((prev) => ({ ...prev, ...patch }))}
            onSelectUniversalBackup={handleSelectUniversalBackup}
            onSelectNativeBackup={() => void handleSelectNativeBackup()}
            onEnqueueNativeBackup={() => void handleEnqueueNativeBackup()}
            onEnqueueUniversalBackup={handleEnqueueUniversalBackup}
            onRemoveQueuedBackup={handleRemoveQueuedBackup}
            onClearBackupQueue={handleClearBackupQueue}
            onStartBackupBatch={() => void handleStartBackupBatch()}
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
      </main>

      {/* Live Toast / Real-time Replacement Alert */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-3 rounded-lg border px-4 py-3 text-xs font-medium shadow-lg ${
            toast.tone === 'error'
              ? 'border-[#DC2626]/50 bg-[#FFFFFF] text-[#DC2626] dark:bg-[#1E1517] dark:text-[#FCA5A5]'
              : toast.tone === 'alert'
                ? 'border-[#2563EB]/60 bg-[#FFFFFF] text-[#14171F] dark:bg-[#161D2B] dark:text-[#F1F3F5]'
                : 'border-[#E2E5EC] bg-[#FFFFFF] text-[#14171F] dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#F1F3F5]'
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
