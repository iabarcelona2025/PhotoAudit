import { ChangeEvent, FormEvent, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Cloud,
  Database,
  FileSearch,
  FolderPlus,
  HardDrive,
  History,
  LogIn,
  MailCheck,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  parseBatchPresetJson,
  SavedBackupBatchPreset,
} from '../engine/batchPresetStore';
import {
  BrowserFileListAdapter,
  NativeDirectoryAdapter,
  pickNativeDirectory,
  supportsDirectoryPicker,
} from '../engine/fsAdapter';
import { useAuth } from '../firebase/authContext';
import {
  AuditHistoryEventData,
  AuditHistoryEventType,
  CloudSavedAnalysisData,
  CreateRecoverySessionInput,
  DEFAULT_SESSION_MATCH_SETTINGS,
  RecoverySessionData,
  RecoverySessionDisk,
  RecoverySessionMatchSettings,
  RecoverySessionPrimaryDisk,
  UpdateRecoverySessionPatch,
  UserProfileData,
} from '../firebase/userWorkspaceStore';

interface AccountWorkspaceViewProps {
  profile: UserProfileData | null;
  recoverySessions: RecoverySessionData[];
  activeSessionId: string | null;
  savedAnalyses: CloudSavedAnalysisData[];
  auditHistory: AuditHistoryEventData[];
  savedBatchPresets: SavedBackupBatchPreset[];
  isLoadingWorkspace: boolean;
  // Current workspace snapshot so user can create a session directly from active folders
  currentPrimaryLabel: string | null;
  currentPrimaryRootPath: string;
  currentPrimaryKind: 'native' | 'browser_input' | 'none';
  currentRecoveryDisks: RecoverySessionDisk[];
  currentMatchSettings: RecoverySessionMatchSettings;
  onOpenAuthModal: () => void;
  onCreateSession: (input: CreateRecoverySessionInput) => Promise<void>;
  onUpdateSession: (sessionId: string, patch: UpdateRecoverySessionPatch) => Promise<void>;
  onDeleteSession: (sessionId: string) => Promise<void>;
  onActivateSession: (sessionId: string, jumpToStep: 'analizar' | 'buscar') => Promise<void>;
  onSyncActiveSession: () => Promise<void>;
  onLoadSavedAnalysis: (analysisId: string, jumpToStep2?: boolean) => void;
  onDeleteSavedAnalysis: (analysisId: string) => Promise<void>;
  onLoadBatchPreset: (presetId: string) => Promise<void>;
  onDeleteHistoryEvent: (eventId: string) => Promise<void>;
  onRefreshWorkspace: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'alert' | 'error') => void;
}

type AccountSectionTab = 'sesiones' | 'historico' | 'analisis';
type HistoryFilter = 'all' | AuditHistoryEventType;

function formatDateTimeEs(iso: string): string {
  try {
    return new Date(iso).toLocaleString('es-ES', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function eventTypeBadge(type: AuditHistoryEventType): { label: string; colorClass: string } {
  switch (type) {
    case 'step1_scan':
      return {
        label: 'Auditoría Paso 1',
        colorClass: 'text-[#2563EB] bg-[#2563EB]/10 dark:text-[#60A5FA] dark:bg-[#2563EB]/20',
      };
    case 'step2_scan':
      return {
        label: 'Búsqueda Paso 2',
        colorClass: 'text-[#7C3AED] bg-[#7C3AED]/10 dark:text-[#C4B5FD] dark:bg-[#7C3AED]/20',
      };
    case 'replacement_applied':
      return {
        label: 'Sustitución',
        colorClass: 'text-[#16A34A] bg-[#16A34A]/10 dark:text-[#4ADE80] dark:bg-[#16A34A]/20',
      };
    case 'analysis_imported':
      return {
        label: 'Importación',
        colorClass: 'text-[#0284C7] bg-[#0284C7]/10 dark:text-[#38BDF8] dark:bg-[#0284C7]/20',
      };
    case 'preset_saved':
      return {
        label: 'Lote guardado',
        colorClass: 'text-[#D97706] bg-[#D97706]/10 dark:text-[#FBBF24] dark:bg-[#D97706]/20',
      };
    case 'session_saved':
      return {
        label: 'Sesión',
        colorClass: 'text-[#0F766E] bg-[#0F766E]/10 dark:text-[#5EEAD4] dark:bg-[#0F766E]/20',
      };
  }
}

export function AccountWorkspaceView({
  profile,
  recoverySessions,
  activeSessionId,
  savedAnalyses,
  auditHistory,
  savedBatchPresets,
  isLoadingWorkspace,
  currentPrimaryLabel,
  currentPrimaryRootPath,
  currentPrimaryKind,
  currentRecoveryDisks,
  currentMatchSettings,
  onOpenAuthModal,
  onCreateSession,
  onUpdateSession,
  onDeleteSession,
  onActivateSession,
  onSyncActiveSession,
  onLoadSavedAnalysis,
  onDeleteSavedAnalysis,
  onLoadBatchPreset,
  onDeleteHistoryEvent,
  onRefreshWorkspace,
  onToast,
}: AccountWorkspaceViewProps) {
  const { user, authReady, isVerified, resendVerificationEmail, refreshVerificationStatus } =
    useAuth();

  const [section, setSection] = useState<AccountSectionTab>('sesiones');
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [verifyingCheck, setVerifyingCheck] = useState(false);

  // New / Edit Session Composer State
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [sessionName, setSessionName] = useState('');
  const [sessionNotes, setSessionNotes] = useState('');
  const [primaryDisk, setPrimaryDisk] = useState<RecoverySessionPrimaryDisk>({
    label: '',
    rootPath: '',
    kind: 'none',
  });
  const [recoveryDisks, setRecoveryDisks] = useState<RecoverySessionDisk[]>([]);
  const [sessionMatchSettings, setSessionMatchSettings] = useState<RecoverySessionMatchSettings>({
    ...DEFAULT_SESSION_MATCH_SETTINGS,
  });
  const [manualRecoveryLabel, setManualRecoveryLabel] = useState('');
  const [manualRecoveryPath, setManualRecoveryPath] = useState('');
  const [selectedPresetId, setSelectedPresetId] = useState('');
  const [savingSession, setSavingSession] = useState(false);

  // Inline quick rename & 2-click delete confirmation
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const primaryInputRef = useRef<HTMLInputElement | null>(null);
  const recoveryInputRef = useRef<HTMLInputElement | null>(null);
  const presetFileInputRef = useRef<HTMLInputElement | null>(null);

  const hasNativePicker = supportsDirectoryPicker();
  const activeSession = recoverySessions.find((s) => s.id === activeSessionId) ?? null;
  const effectiveSelectedPresetId =
    savedBatchPresets.some((p) => p.id === selectedPresetId)
      ? selectedPresetId
      : (savedBatchPresets[0]?.id ?? '');

  const openNewSessionComposer = (prefillFromCurrentWorkspace: boolean) => {
    setEditingSessionId(null);
    if (prefillFromCurrentWorkspace) {
      setSessionName(
        currentPrimaryLabel
          ? `Recuperación ${currentPrimaryLabel}`
          : 'Nueva sesión de recuperación'
      );
      setSessionNotes('');
      setPrimaryDisk({
        label: currentPrimaryLabel ?? '',
        rootPath: currentPrimaryRootPath,
        kind: currentPrimaryLabel ? currentPrimaryKind : 'none',
      });
      setRecoveryDisks(currentRecoveryDisks);
      setSessionMatchSettings({ ...currentMatchSettings });
    } else {
      setSessionName('');
      setSessionNotes('');
      setPrimaryDisk({ label: '', rootPath: '', kind: 'none' });
      setRecoveryDisks([]);
      setSessionMatchSettings({ ...currentMatchSettings });
    }
    setManualRecoveryLabel('');
    setManualRecoveryPath('');
    setComposerOpen(true);
  };

  const openEditSessionComposer = (sess: RecoverySessionData) => {
    setEditingSessionId(sess.id);
    setSessionName(sess.name);
    setSessionNotes(sess.notes);
    setPrimaryDisk({ ...sess.primaryDisk });
    setRecoveryDisks(sess.recoveryDisks.map((d) => ({ ...d })));
    setSessionMatchSettings({ ...sess.matchSettings });
    setManualRecoveryLabel('');
    setManualRecoveryPath('');
    setComposerOpen(true);
  };

  const handlePickPrimaryForSession = async () => {
    if (!hasNativePicker) {
      primaryInputRef.current?.click();
      return;
    }
    try {
      const adapter = await pickNativeDirectory('photoaudit-session-primary');
      setPrimaryDisk({
        label: adapter.label,
        rootPath: primaryDisk.rootPath,
        kind: 'native',
        handle: adapter instanceof NativeDirectoryAdapter ? adapter.getRootHandle() : undefined,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      onToast(err instanceof Error ? err.message : 'No se pudo seleccionar la carpeta.', 'error');
    }
  };

  const handlePickPrimaryInput = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const adapter = new BrowserFileListAdapter(files);
      setPrimaryDisk({
        label: adapter.label,
        rootPath: primaryDisk.rootPath,
        kind: 'browser_input',
      });
    }
    e.target.value = '';
  };

  const handlePickRecoveryForSession = async () => {
    if (!hasNativePicker) {
      recoveryInputRef.current?.click();
      return;
    }
    try {
      const adapter = await pickNativeDirectory('photoaudit-session-recovery');
      const handle =
        adapter instanceof NativeDirectoryAdapter ? adapter.getRootHandle() : undefined;
      setRecoveryDisks((prev) => {
        if (prev.some((d) => d.label === adapter.label)) return prev;
        return [
          ...prev,
          {
            label: adapter.label,
            rootPath: '',
            kind: 'native',
            handle,
          },
        ];
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      onToast(
        err instanceof Error ? err.message : 'No se pudo seleccionar el disco de recuperación.',
        'error'
      );
    }
  };

  const handlePickRecoveryInput = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const adapter = new BrowserFileListAdapter(files);
      setRecoveryDisks((prev) => {
        if (prev.some((d) => d.label === adapter.label)) return prev;
        return [
          ...prev,
          {
            label: adapter.label,
            rootPath: '',
            kind: 'browser_input',
          },
        ];
      });
    }
    e.target.value = '';
  };

  const handleAddManualRecoveryDisk = () => {
    const cleanLabel = manualRecoveryLabel.trim();
    if (!cleanLabel) return;
    setRecoveryDisks((prev) => {
      if (prev.some((d) => d.label === cleanLabel)) return prev;
      return [
        ...prev,
        {
          label: cleanLabel,
          rootPath: manualRecoveryPath.trim(),
          kind: hasNativePicker ? 'native' : 'browser_input',
        },
      ];
    });
    setManualRecoveryLabel('');
    setManualRecoveryPath('');
  };

  const mergePresetFoldersIntoDisks = (
    existing: RecoverySessionDisk[],
    folders: SavedBackupBatchPreset['folders'],
    mode: 'merge' | 'replace'
  ): RecoverySessionDisk[] => {
    const mapped: RecoverySessionDisk[] = folders.map((f) => ({
      label: f.label,
      rootPath: f.rootPath,
      kind: f.kind,
      handle: f.handle,
    }));
    if (mode === 'replace') return mapped;

    const next = existing.map((d) => ({ ...d }));
    for (const incoming of mapped) {
      const idx = next.findIndex((d) => d.label === incoming.label);
      if (idx >= 0) {
        next[idx] = {
          ...next[idx],
          rootPath: next[idx].rootPath || incoming.rootPath,
          kind: incoming.handle ? 'native' : next[idx].kind,
          handle: next[idx].handle ?? incoming.handle,
        };
      } else {
        next.push(incoming);
      }
    }
    return next;
  };

  const handleLoadPresetIntoComposer = (mode: 'merge' | 'replace') => {
    const preset = savedBatchPresets.find((p) => p.id === effectiveSelectedPresetId);
    if (!preset) return;
    setRecoveryDisks((prev) => mergePresetFoldersIntoDisks(prev, preset.folders, mode));
    const handlesCount = preset.folders.filter((f) => Boolean(f.handle)).length;
    onToast(
      mode === 'replace'
        ? `Lote "${preset.name}" cargado (${preset.folders.length} ${preset.folders.length === 1 ? 'disco' : 'discos'}${handlesCount > 0 ? `, ${handlesCount} con acceso directo` : ''}).`
        : `Discos del lote "${preset.name}" añadidos a la sesión.`
    );
  };

  const handleImportPresetJsonToComposer = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseBatchPresetJson(text, file.name);
      setRecoveryDisks((prev) =>
        mergePresetFoldersIntoDisks(prev, parsed.folders, prev.length === 0 ? 'replace' : 'merge')
      );
      onToast(
        `Lote "${parsed.name}" importado en la sesión (${parsed.folders.length} ${parsed.folders.length === 1 ? 'carpeta' : 'carpetas'}).`
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'No se pudo importar el archivo de lote (.json).',
        'error'
      );
    }
  };

  const openNewSessionWithPreset = (preset: SavedBackupBatchPreset) => {
    setEditingSessionId(null);
    setSessionName(
      currentPrimaryLabel
        ? `${currentPrimaryLabel} · ${preset.name}`
        : `Sesión ${preset.name}`
    );
    setSessionNotes('');
    setPrimaryDisk({
      label: currentPrimaryLabel ?? '',
      rootPath: currentPrimaryRootPath,
      kind: currentPrimaryLabel ? currentPrimaryKind : 'none',
    });
    setRecoveryDisks(mergePresetFoldersIntoDisks([], preset.folders, 'replace'));
    setSessionMatchSettings({ ...currentMatchSettings });
    setManualRecoveryLabel('');
    setManualRecoveryPath('');
    setSection('sesiones');
    setComposerOpen(true);
  };

  const handleApplyPresetToActiveSession = async (preset: SavedBackupBatchPreset) => {
    if (!activeSession || !isVerified) return;
    const nextDisks = mergePresetFoldersIntoDisks([], preset.folders, 'replace');
    await onUpdateSession(activeSession.id, {
      recoveryDisks: nextDisks,
    });
    onToast(
      `Lote "${preset.name}" cargado en la sesión activa "${activeSession.name}" (${nextDisks.length} ${nextDisks.length === 1 ? 'disco' : 'discos'}).`
    );
  };

  const handleSaveSessionForm = async (e: FormEvent) => {
    e.preventDefault();
    const cleanName = sessionName.trim();
    if (!cleanName) {
      onToast('Pon un nombre a la sesión de recuperación.', 'error');
      return;
    }
    setSavingSession(true);
    try {
      const cleanPrimary: RecoverySessionPrimaryDisk = {
        label: primaryDisk.label.trim(),
        rootPath: primaryDisk.rootPath.trim(),
        kind: primaryDisk.label.trim()
          ? primaryDisk.kind === 'native'
            ? 'native'
            : 'browser_input'
          : 'none',
        handle: primaryDisk.handle,
      };

      if (editingSessionId) {
        await onUpdateSession(editingSessionId, {
          name: cleanName,
          notes: sessionNotes.trim(),
          primaryDisk: cleanPrimary,
          recoveryDisks,
          matchSettings: sessionMatchSettings,
        });
      } else {
        await onCreateSession({
          name: cleanName,
          notes: sessionNotes.trim(),
          primaryDisk: cleanPrimary,
          recoveryDisks,
          matchSettings: sessionMatchSettings,
        });
      }
      setComposerOpen(false);
      setEditingSessionId(null);
    } finally {
      setSavingSession(false);
    }
  };

  const handleConfirmInlineRename = async (sessionId: string) => {
    const nextName = renameDraft.trim();
    if (!nextName) return;
    await onUpdateSession(sessionId, { name: nextName });
    setRenamingId(null);
    setRenameDraft('');
  };

  const handleCheckVerification = async () => {
    setVerifyingCheck(true);
    try {
      const verified = await refreshVerificationStatus();
      if (verified) {
        onToast('¡Correo verificado! Tu cuenta en la nube ya está activa.');
        await onRefreshWorkspace();
      } else {
        onToast(
          'Tu correo aún figura como pendiente. Revisa tu bandeja de entrada o carpeta de spam.',
          'alert'
        );
      }
    } finally {
      setVerifyingCheck(false);
    }
  };

  if (!authReady) {
    return (
      <div className="mx-auto max-w-[1100px] px-4 py-12 text-center text-sm text-[#47505E] dark:text-[#9BA1AE]">
        Comprobando tu sesión…
      </div>
    );
  }

  // Signed-out empty state
  if (!user) {
    return (
      <div className="mx-auto max-w-[960px] px-4 py-10 sm:px-6">
        <div className="rounded-2xl border border-[#C1C9D6] bg-[#E6EBF1] p-8 shadow-xs dark:border-[#262930] dark:bg-[#1A1C20]">
          <div className="max-w-xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#2563EB] dark:text-[#60A5FA]">
              Espacio personal por cuenta
            </p>
            <h1 className="mt-2 font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-[#14171F] dark:text-[#F1F3F5]">
              Organiza tus discos en sesiones de recuperación
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-[#47505E] dark:text-[#9BA1AE]">
              Inicia sesión con tu correo electrónico o con Google para guardar tus sesiones de
              recuperación (qué disco duro analizar y cuáles son tus discos de respaldo), renombrarlas
              o borrarlas, y conservar tu histórico personal de auditorías y sustituciones.
            </p>
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-[#C1C9D6] bg-[#D7DCE4] p-4 dark:border-[#262930] dark:bg-[#14161A]">
              <HardDrive className="h-5 w-5 text-[#2563EB] dark:text-[#60A5FA]" />
              <h2 className="mt-2.5 text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                Sesiones de recuperación
              </h2>
              <p className="mt-1 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                Memoriza el disco duro a auditar y todos tus discos de recuperación con nombre
                propio.
              </p>
            </div>
            <div className="rounded-xl border border-[#C1C9D6] bg-[#D7DCE4] p-4 dark:border-[#262930] dark:bg-[#14161A]">
              <History className="h-5 w-5 text-[#2563EB] dark:text-[#60A5FA]" />
              <h2 className="mt-2.5 text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                Histórico personalizado
              </h2>
              <p className="mt-1 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                Registro automático de cada carpeta auditada, búsqueda en batch y foto sustituida.
              </p>
            </div>
            <div className="rounded-xl border border-[#C1C9D6] bg-[#D7DCE4] p-4 dark:border-[#262930] dark:bg-[#14161A]">
              <ShieldCheck className="h-5 w-5 text-[#16A34A] dark:text-[#4ADE80]" />
              <h2 className="mt-2.5 text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                Privacidad intacta
              </h2>
              <p className="mt-1 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                Tus fotografías nunca salen de tu ordenador; solo guardamos metadatos, huellas y
                configuraciones.
              </p>
            </div>
          </div>

          <div className="mt-7">
            <button
              type="button"
              onClick={onOpenAuthModal}
              className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1D4ED8]"
            >
              <LogIn className="h-4 w-4" />
              Iniciar sesión o crear cuenta
            </button>
          </div>
        </div>
      </div>
    );
  }

  const filteredHistory =
    historyFilter === 'all'
      ? auditHistory
      : auditHistory.filter((ev) => ev.eventType === historyFilter);

  return (
    <div className="mx-auto max-w-[1320px] px-4 py-6 sm:px-6 space-y-6">
      {/* Hidden webkitdirectory inputs for non-FSA browsers */}
      <input
        ref={primaryInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={handlePickPrimaryInput}
      />
      <input
        ref={recoveryInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={handlePickRecoveryInput}
      />
      <input
        ref={presetFileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => void handleImportPresetJsonToComposer(e)}
      />

      {/* Account Header Summary */}
      <section className="rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] p-5 dark:border-[#262930] dark:bg-[#1A1C20]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#2563EB] font-display text-base font-bold text-white">
              {(user.displayName || user.email || 'U').charAt(0).toUpperCase()}
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#14171F] dark:text-[#F1F3F5]">
                {user.displayName || user.email?.split('@')[0] || 'Mi cuenta'}
              </h1>
              <p className="text-xs text-[#47505E] dark:text-[#9BA1AE]">
                {user.email} · {recoverySessions.length}{' '}
                {recoverySessions.length === 1 ? 'sesión' : 'sesiones'} ·{' '}
                {profile?.totalAudits ?? 0} auditorías · {profile?.totalReplacements ?? 0}{' '}
                sustituciones
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isLoadingWorkspace}
              onClick={() => void onRefreshWorkspace()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] px-3 py-2 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] disabled:opacity-50 dark:border-[#282B33] dark:bg-[#16181C] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoadingWorkspace ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
            <button
              type="button"
              disabled={!isVerified}
              onClick={() => openNewSessionComposer(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
              Nueva sesión de recuperación
            </button>
          </div>
        </div>

        {/* Email verification notice for email/password signups */}
        {!isVerified && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D97706]/40 bg-[#D97706]/10 px-4 py-3 text-xs text-[#92400E] dark:border-[#FBBF24]/35 dark:bg-[#D97706]/15 dark:text-[#FDE68A]">
            <div className="flex items-start gap-2.5">
              <MailCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">Verifica tu correo electrónico para guardar en la nube</p>
                <p className="mt-0.5 opacity-90">
                  Hemos enviado un enlace a <strong className="font-mono">{user.email}</strong>.
                  Ábrelo y pulsa «Ya lo verifiqué» para activar tus sesiones e histórico.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const res = await resendVerificationEmail();
                  onToast(
                    res.ok
                      ? 'Correo de verificación reenviado.'
                      : (res.error ?? 'No se pudo reenviar el correo.'),
                    res.ok ? 'ok' : 'error'
                  );
                }}
                className="rounded-md border border-current/30 px-2.5 py-1.5 text-[11px] font-semibold hover:bg-black/5 dark:hover:bg-white/5"
              >
                Reenviar correo
              </button>
              <button
                type="button"
                disabled={verifyingCheck}
                onClick={() => void handleCheckVerification()}
                className="rounded-md bg-[#D97706] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#B45309] disabled:opacity-50"
              >
                {verifyingCheck ? 'Comprobando…' : 'Ya lo verifiqué'}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#C1C9D6] pb-2 dark:border-[#262930]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSection('sesiones')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              section === 'sesiones'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#47505E] hover:bg-[#F5F8FC] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:bg-[#1A1C20] dark:hover:text-[#F1F3F5]'
            }`}
          >
            <HardDrive className="h-3.5 w-3.5" />
            Sesiones de recuperación ({recoverySessions.length})
          </button>
          <button
            type="button"
            onClick={() => setSection('historico')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              section === 'historico'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#47505E] hover:bg-[#F5F8FC] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:bg-[#1A1C20] dark:hover:text-[#F1F3F5]'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            Histórico ({auditHistory.length})
          </button>
          <button
            type="button"
            onClick={() => setSection('analisis')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              section === 'analisis'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#47505E] hover:bg-[#F5F8FC] hover:text-[#14171F] dark:text-[#9BA1AE] dark:hover:bg-[#1A1C20] dark:hover:text-[#F1F3F5]'
            }`}
          >
            <Cloud className="h-3.5 w-3.5" />
            Análisis y lotes guardados ({savedAnalyses.length + savedBatchPresets.length})
          </button>
        </div>

        {activeSession && section === 'sesiones' && (
          <button
            type="button"
            disabled={!isVerified}
            onClick={() => void onSyncActiveSession()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/35 bg-[#2563EB]/10 px-3 py-1.5 text-xs font-semibold text-[#2563EB] hover:bg-[#2563EB]/15 disabled:opacity-45 dark:text-[#60A5FA]"
          >
            <Save className="h-3.5 w-3.5" />
            Guardar carpetas actuales en «{activeSession.name}»
          </button>
        )}
      </div>

      {/* SECTION 1: RECOVERY SESSIONS */}
      {section === 'sesiones' && (
        <div className="space-y-5">
          {/* Quick create bar from current workspace */}
          {!composerOpen && (currentPrimaryLabel || currentRecoveryDisks.length > 0) && isVerified && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#2563EB]/30 bg-[#2563EB]/6 px-4 py-3 text-xs dark:border-[#3B82F6]/30 dark:bg-[#2563EB]/10">
              <div className="flex items-center gap-2.5 text-[#14171F] dark:text-[#F1F3F5]">
                <Database className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#60A5FA]" />
                <span>
                  Tienes carpetas abiertas en el espacio de trabajo (
                  <strong>{currentPrimaryLabel ?? 'Sin disco principal'}</strong> ·{' '}
                  <strong>{currentRecoveryDisks.length}</strong> de recuperación). ¿Quieres
                  guardarlas como una nueva sesión?
                </span>
              </div>
              <button
                type="button"
                onClick={() => openNewSessionComposer(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
              >
                <Save className="h-3.5 w-3.5" />
                Crear sesión desde carpetas actuales
              </button>
            </div>
          )}

          {/* Create / Edit Session Form */}
          {composerOpen && (
            <form
              onSubmit={(e) => void handleSaveSessionForm(e)}
              className="rounded-xl border border-[#2563EB]/40 bg-[#E6EBF1] p-5 shadow-sm dark:border-[#3B82F6]/40 dark:bg-[#1A1C20]"
            >
              <div className="flex items-center justify-between gap-3 border-b border-[#C1C9D6] pb-3 dark:border-[#262930]">
                <h2 className="font-display text-base font-bold text-[#14171F] dark:text-[#F1F3F5]">
                  {editingSessionId
                    ? 'Editar sesión de recuperación'
                    : 'Nueva sesión de recuperación'}
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setComposerOpen(false);
                    setEditingSessionId(null);
                  }}
                  className="rounded-md p-1 text-[#47505E] hover:bg-[#CED5DF] dark:text-[#9BA1AE] dark:hover:bg-[#23262D]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#14171F] dark:text-[#E5E7EB]">
                    Nombre de la sesión *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={sessionName}
                    onChange={(e) => setSessionName(e.target.value)}
                    placeholder="Ej: Disco WD 4TB Familia 2018-2025"
                    className="w-full rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#14171F] dark:text-[#E5E7EB]">
                    Notas (opcional)
                  </label>
                  <input
                    type="text"
                    maxLength={400}
                    value={sessionNotes}
                    onChange={(e) => setSessionNotes(e.target.value)}
                    placeholder="Ej: Disco gris en cajón despacho · copias en NAS y Toshiba"
                    className="w-full rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  />
                </div>
              </div>

              {/* Primary disk selector */}
              <div className="mt-4 rounded-xl border border-[#C1C9D6] bg-[#D7DCE4] p-4 dark:border-[#262930] dark:bg-[#14161A]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#60A5FA]">
                      Disco duro principal a analizar (Paso 1)
                    </h3>
                    <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                      Elige la carpeta o escribe el nombre/ruta del disco que contiene las fotos a
                      revisar.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handlePickPrimaryForSession()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-1.5 text-xs font-semibold text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                  >
                    <FolderPlus className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                    Elegir carpeta del disco
                  </button>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    maxLength={180}
                    value={primaryDisk.label}
                    onChange={(e) =>
                      setPrimaryDisk((prev) => ({
                        ...prev,
                        label: e.target.value,
                        kind: e.target.value.trim()
                          ? prev.kind === 'native'
                            ? 'native'
                            : 'browser_input'
                          : 'none',
                      }))
                    }
                    placeholder="Nombre del disco/carpeta (ej: Fotos_WD_4TB)"
                    className="rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  />
                  <input
                    type="text"
                    maxLength={300}
                    value={primaryDisk.rootPath}
                    onChange={(e) =>
                      setPrimaryDisk((prev) => ({ ...prev, rootPath: e.target.value }))
                    }
                    placeholder="Ruta base opcional (ej: D:\Fotos o /Volumes/WD4TB)"
                    className="rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 font-mono text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  />
                </div>
              </div>

              {/* Recovery disks selector */}
              <div className="mt-4 rounded-xl border border-[#C1C9D6] bg-[#D7DCE4] p-4 dark:border-[#262930] dark:bg-[#14161A]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#16A34A] dark:text-[#4ADE80]">
                      Discos y carpetas de recuperación (Paso 2) — {recoveryDisks.length}
                    </h3>
                    <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                      Añade todos los discos duros o copias de seguridad donde PicReplant buscará
                      repuestos sanos en batch.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => presetFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                    >
                      <Upload className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                      Importar lote (.json)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePickRecoveryForSession()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-1.5 text-xs font-semibold text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5] dark:hover:bg-[#23262D]"
                    >
                      <FolderPlus className="h-3.5 w-3.5 text-[#16A34A] dark:text-[#4ADE80]" />
                      Añadir carpeta desde disco
                    </button>
                  </div>
                </div>

                {/* Load from saved Step 2 batch presets */}
                {savedBatchPresets.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#16A34A]/30 bg-[#E6EBF1] p-2.5 dark:border-[#4ADE80]/25 dark:bg-[#1A1C20]">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#15803D] dark:text-[#4ADE80]">
                      <Database className="h-3.5 w-3.5 shrink-0" />
                      <span>Cargar lote guardado:</span>
                    </div>
                    <select
                      aria-label="Seleccionar lote guardado de discos"
                      value={effectiveSelectedPresetId}
                      onChange={(e) => setSelectedPresetId(e.target.value)}
                      className="min-w-[200px] flex-1 rounded-md border border-[#B2BCCA] bg-[#F4F7FB] px-2.5 py-1.5 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                    >
                      {savedBatchPresets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.name} ({preset.folders.length}{' '}
                          {preset.folders.length === 1 ? 'carpeta' : 'carpetas'})
                        </option>
                      ))}
                    </select>
                    {recoveryDisks.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => handleLoadPresetIntoComposer('replace')}
                        className="rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#15803D]"
                      >
                        Cargar discos en sesión
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleLoadPresetIntoComposer('merge')}
                          className="rounded-md bg-[#16A34A] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#15803D]"
                        >
                          Añadir lote
                        </button>
                        <button
                          type="button"
                          onClick={() => handleLoadPresetIntoComposer('replace')}
                          className="rounded-md border border-[#B2BCCA] bg-[#F4F7FB] px-2.5 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#CED5DF] dark:border-[#323640] dark:bg-[#23262D] dark:text-[#F1F3F5] dark:hover:bg-[#2C313A]"
                        >
                          Sustituir lista
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Manual entry row for disconnected disks */}
                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    type="text"
                    maxLength={180}
                    value={manualRecoveryLabel}
                    onChange={(e) => setManualRecoveryLabel(e.target.value)}
                    placeholder="O escribir nombre de disco (ej: Backup_Toshiba_2TB)"
                    className="min-w-[200px] flex-1 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  />
                  <input
                    type="text"
                    maxLength={300}
                    value={manualRecoveryPath}
                    onChange={(e) => setManualRecoveryPath(e.target.value)}
                    placeholder="Ruta opcional (ej: E:\Backups)"
                    className="min-w-[180px] flex-1 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 font-mono text-xs text-[#14171F] outline-none focus:border-[#2563EB] dark:border-[#323640] dark:bg-[#121316] dark:text-[#F1F3F5]"
                  />
                  <button
                    type="button"
                    onClick={handleAddManualRecoveryDisk}
                    disabled={!manualRecoveryLabel.trim()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#B2BCCA] bg-[#E6EBF1] px-3 py-2 text-xs font-semibold text-[#14171F] hover:bg-[#CED5DF] disabled:opacity-40 dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#F1F3F5]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Añadir
                  </button>
                </div>

                {recoveryDisks.length > 0 && (
                  <ul className="mt-3 divide-y divide-[#C1C9D6] rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] dark:divide-[#262930] dark:border-[#262930] dark:bg-[#1A1C20]">
                    {recoveryDisks.map((disk, idx) => (
                      <li
                        key={`${disk.label}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                            {disk.label}
                          </span>
                          {disk.handle && (
                            <span className="ml-2 text-[10px] font-medium text-[#16A34A] dark:text-[#4ADE80]">
                              · Acceso directo memorizado
                            </span>
                          )}
                          <input
                            type="text"
                            maxLength={300}
                            value={disk.rootPath}
                            onChange={(e) =>
                              setRecoveryDisks((prev) =>
                                prev.map((it, i) =>
                                  i === idx ? { ...it, rootPath: e.target.value } : it
                                )
                              )
                            }
                            placeholder="Ruta base opcional (ej: E:\Copia)"
                            className="mt-1 block w-full rounded border border-transparent bg-transparent py-0.5 font-mono text-[11px] text-[#47505E] outline-none hover:border-[#C1C9D6] focus:border-[#2563EB] focus:bg-[#D7DCE4] dark:text-[#9BA1AE] dark:hover:border-[#282B33] dark:focus:bg-[#121316]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setRecoveryDisks((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={`Quitar ${disk.label}`}
                          className="rounded p-1 text-[#8A92A0] hover:bg-[#DC2626]/10 hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Per-session matching rules (govern Step 2 when session is active) */}
              <div className="mt-4 rounded-xl border border-[#2563EB]/30 bg-[#D7DCE4] p-4 dark:border-[#3B82F6]/30 dark:bg-[#14161A]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#60A5FA]">
                      Criterios de búsqueda propios de esta sesión
                    </h3>
                    <p className="text-[11px] text-[#47505E] dark:text-[#9BA1AE]">
                      Al activar esta sesión, estas propiedades mandarán automáticamente en el Paso 2.
                    </p>
                  </div>
                  {(sessionMatchSettings.maxDHashDistance !==
                    DEFAULT_SESSION_MATCH_SETTINGS.maxDHashDistance ||
                    sessionMatchSettings.minReplacementScalePercent !==
                      DEFAULT_SESSION_MATCH_SETTINGS.minReplacementScalePercent ||
                    sessionMatchSettings.matchByFilename !==
                      DEFAULT_SESSION_MATCH_SETTINGS.matchByFilename) && (
                    <button
                      type="button"
                      onClick={() =>
                        setSessionMatchSettings({ ...DEFAULT_SESSION_MATCH_SETTINGS })
                      }
                      className="rounded-md border border-[#B2BCCA] bg-[#E6EBF1] px-2.5 py-1 text-[11px] font-medium text-[#47505E] hover:text-[#14171F] dark:border-[#323640] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
                    >
                      Restablecer recomendados
                    </button>
                  )}
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3 text-xs md:grid-cols-3">
                  {/* 1. Visual similarity minimum % */}
                  <div className="space-y-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] p-3 dark:border-[#282B33] dark:bg-[#1A1C20]">
                    {(() => {
                      const simPct = Math.round(
                        ((64 - sessionMatchSettings.maxDHashDistance) / 64) * 100
                      );
                      return (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor="session-dhash"
                              className="font-semibold text-[#14171F] dark:text-[#F1F3F5]"
                            >
                              Similitud visual mínima
                            </label>
                            <span className="font-mono font-semibold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
                              ≥ {simPct} % (≤ {sessionMatchSettings.maxDHashDistance} bits)
                            </span>
                          </div>
                          <input
                            id="session-dhash"
                            type="range"
                            min={70}
                            max={97}
                            step={1}
                            value={Math.min(97, Math.max(70, simPct))}
                            onChange={(e) => {
                              const pct = Number(e.target.value);
                              const dist = Math.max(
                                2,
                                Math.min(19, Math.round((64 * (100 - pct)) / 100))
                              );
                              setSessionMatchSettings((prev) => ({
                                ...prev,
                                maxDHashDistance: dist,
                                maxTopDHashDistance: Math.max(2, dist - 1),
                              }));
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

                  {/* 2. Minimum replacement resolution scale */}
                  <div className="space-y-1.5 rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] p-3 dark:border-[#282B33] dark:bg-[#1A1C20]">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="session-min-scale"
                        className="font-semibold text-[#14171F] dark:text-[#F1F3F5]"
                      >
                        Tamaño mínimo del repuesto
                      </label>
                      <span className="font-mono font-semibold tabular-nums text-[#2563EB] dark:text-[#60A5FA]">
                        {sessionMatchSettings.minReplacementScalePercent === 0
                          ? 'Cualquier tamaño'
                          : `≥ ${sessionMatchSettings.minReplacementScalePercent} %`}
                      </span>
                    </div>
                    <input
                      id="session-min-scale"
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={sessionMatchSettings.minReplacementScalePercent}
                      onChange={(e) =>
                        setSessionMatchSettings((prev) => ({
                          ...prev,
                          minReplacementScalePercent: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-[#2563EB]"
                    />
                    <div className="flex justify-between font-mono text-[10px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                      <span>0 % Cualquiera</span>
                      <span>25 % Recomendada</span>
                      <span>100 % Igual o mayor</span>
                    </div>
                  </div>

                  {/* 3. Match by filename & same extension */}
                  <div className="flex items-center rounded-lg border border-[#C1C9D6] bg-[#E6EBF1] p-3 dark:border-[#282B33] dark:bg-[#1A1C20]">
                    <label className="flex cursor-pointer items-start gap-2 text-[#14171F] dark:text-[#F1F3F5]">
                      <input
                        type="checkbox"
                        checked={sessionMatchSettings.matchByFilename}
                        onChange={(e) =>
                          setSessionMatchSettings((prev) => ({
                            ...prev,
                            matchByFilename: e.target.checked,
                          }))
                        }
                        className="mt-0.5 accent-[#2563EB]"
                      />
                      <span className="font-medium leading-snug">
                        Coincidir también por nombre de fichero y misma extensión (útil si el archivo roto no abre)
                      </span>
                    </label>
                  </div>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setComposerOpen(false);
                    setEditingSessionId(null);
                  }}
                  className="rounded-lg border border-[#C1C9D6] px-4 py-2 text-xs font-medium text-[#47505E] hover:text-[#14171F] dark:border-[#282B33] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingSession || !sessionName.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingSession
                    ? 'Guardando…'
                    : editingSessionId
                      ? 'Guardar cambios'
                      : 'Crear sesión'}
                </button>
              </div>
            </form>
          )}

          {/* Sessions Grid */}
          {recoverySessions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#B2BCCA] bg-[#E6EBF1] p-10 text-center dark:border-[#2E323C] dark:bg-[#1A1C20]">
              <HardDrive className="mx-auto h-9 w-9 text-[#8A92A0]" />
              <h3 className="mt-3 font-display text-base font-bold text-[#14171F] dark:text-[#F1F3F5]">
                Aún no tienes sesiones de recuperación
              </h3>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#47505E] dark:text-[#9BA1AE]">
                Crea tu primera sesión para memorizar qué disco duro tienes que auditar y en qué
                discos de recuperación buscarás tus fotos sanas.
              </p>
              <button
                type="button"
                disabled={!isVerified}
                onClick={() => openNewSessionComposer(Boolean(currentPrimaryLabel))}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-45"
              >
                <Plus className="h-3.5 w-3.5" />
                Crear mi primera sesión
              </button>
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {recoverySessions.map((sess) => {
                const isActive = sess.id === activeSessionId;
                const isRenaming = renamingId === sess.id;
                const isConfirmDelete = confirmDeleteId === sess.id;

                return (
                  <article
                    key={sess.id}
                    className={`rounded-xl border p-5 transition-colors ${
                      isActive
                        ? 'border-[#2563EB] bg-[#E4ECF7] ring-1 ring-[#2563EB]/25 dark:border-[#60A5FA] dark:bg-[#273144] dark:ring-[#60A5FA]/25'
                        : 'border-[#B6C5DC] bg-[#EFF3F8] dark:border-[#394356] dark:bg-[#242A36]'
                    }`}
                  >
                    {/* Header + inline rename */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              maxLength={120}
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleConfirmInlineRename(sess.id);
                                } else if (e.key === 'Escape') {
                                  setRenamingId(null);
                                }
                              }}
                              className="w-full rounded-md border border-[#2563EB] bg-[#E6EBF1] px-2.5 py-1 text-sm font-semibold text-[#14171F] outline-none dark:bg-[#121316] dark:text-[#F1F3F5]"
                            />
                            <button
                              type="button"
                              onClick={() => void handleConfirmInlineRename(sess.id)}
                              aria-label="Guardar nombre"
                              className="rounded-md bg-[#2563EB] p-1.5 text-white hover:bg-[#1D4ED8]"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingId(null)}
                              aria-label="Cancelar renombrado"
                              className="rounded-md border border-[#C1C9D6] p-1.5 text-[#47505E] dark:border-[#282B33]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate font-display text-base font-bold text-[#14171F] dark:text-[#F1F3F5]">
                              {sess.name}
                            </h3>
                            {isActive && (
                              <span className="rounded bg-[#2563EB]/12 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#2563EB] dark:bg-[#2563EB]/25 dark:text-[#93C5FD]">
                                Activa
                              </span>
                            )}
                          </div>
                        )}
                        {sess.notes && !isRenaming && (
                          <p className="mt-1 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                            {sess.notes}
                          </p>
                        )}
                        <p className="mt-1 flex items-center gap-1 text-[11px] text-[#8A92A0]">
                          <Clock className="h-3 w-3" />
                          Actualizada {formatDateTimeEs(sess.updatedAtIso)}
                        </p>
                      </div>

                      {!isRenaming && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={!isVerified}
                            title="Renombrar sesión"
                            onClick={() => {
                              setRenamingId(sess.id);
                              setRenameDraft(sess.name);
                              setConfirmDeleteId(null);
                            }}
                            className="rounded-lg p-1.5 text-[#47505E] hover:bg-[#CED5DF] hover:text-[#14171F] disabled:opacity-40 dark:text-[#9BA1AE] dark:hover:bg-[#23262D] dark:hover:text-[#F1F3F5]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          {isConfirmDelete ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  await onDeleteSession(sess.id);
                                  setConfirmDeleteId(null);
                                }}
                                className="rounded-md bg-[#DC2626] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#B91C1C]"
                              >
                                Borrar
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded-md border border-[#C1C9D6] px-2 py-1 text-[11px] text-[#47505E] dark:border-[#282B33] dark:text-[#9BA1AE]"
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={!isVerified}
                              title="Borrar sesión"
                              onClick={() => setConfirmDeleteId(sess.id)}
                              className="rounded-lg p-1.5 text-[#47505E] hover:bg-[#DC2626]/10 hover:text-[#DC2626] disabled:opacity-40 dark:text-[#9BA1AE] dark:hover:text-[#F87171]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Memorized disks */}
                    <div className="mt-4 space-y-2.5">
                      <div className="rounded-lg border border-[#C8D4E6] bg-[#F4F7FB] px-3 py-2.5 dark:border-[#343D4E] dark:bg-[#1D222D]">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#60A5FA]">
                          Disco a analizar (Paso 1)
                        </p>
                        {sess.primaryDisk.label ? (
                          <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                            <span className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                              {sess.primaryDisk.label}
                            </span>
                            {sess.primaryDisk.rootPath && (
                              <span className="truncate font-mono text-[11px] text-[#47505E] dark:text-[#B4BCCB]">
                                {sess.primaryDisk.rootPath}
                              </span>
                            )}
                          </div>
                        ) : (
                          <p className="mt-1 text-xs italic text-[#7B8494] dark:text-[#9BA6B9]">
                            Sin disco principal asignado todavía
                          </p>
                        )}
                      </div>

                      <div className="rounded-lg border border-[#C8D4E6] bg-[#F4F7FB] px-3 py-2.5 dark:border-[#343D4E] dark:bg-[#1D222D]">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#16A34A] dark:text-[#4ADE80]">
                          Discos de recuperación ({sess.recoveryDisks.length})
                        </p>
                        {sess.recoveryDisks.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {sess.recoveryDisks.map((disk, idx) => (
                              <span
                                key={`${disk.label}-${idx}`}
                                title={disk.rootPath || disk.label}
                                className="inline-flex items-center gap-1 rounded-md border border-[#B6C5DC] bg-[#E7EDF6] px-2 py-1 text-[11px] font-medium text-[#14171F] dark:border-[#424D63] dark:bg-[#2B3343] dark:text-[#EEF2F8]"
                              >
                                <HardDrive className="h-3 w-3 text-[#16A34A] dark:text-[#4ADE80]" />
                                {disk.label}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-1 text-xs italic text-[#7B8494] dark:text-[#9BA6B9]">
                            Sin discos de recuperación añadidos
                          </p>
                        )}
                      </div>
                      <div className="rounded-lg border border-[#C8D4E6] bg-[#F4F7FB] px-3 py-2 dark:border-[#343D4E] dark:bg-[#1D222D]">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#4A5568] dark:text-[#A9B4C7]">
                          Criterios de búsqueda (mandan al activar)
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[#14171F] tabular-nums dark:text-[#E5E7EB]">
                          <span>
                            Similitud:{' '}
                            <strong className="text-[#2563EB] dark:text-[#60A5FA]">
                              ≥ {Math.round(((64 - sess.matchSettings.maxDHashDistance) / 64) * 100)} %
                            </strong>
                          </span>
                          <span aria-hidden="true" className="text-[#8A92A0]">·</span>
                          <span>
                            Tamaño:{' '}
                            <strong className="text-[#2563EB] dark:text-[#60A5FA]">
                              {sess.matchSettings.minReplacementScalePercent === 0
                                ? 'Cualquiera'
                                : `≥ ${sess.matchSettings.minReplacementScalePercent} %`}
                            </strong>
                          </span>
                          <span aria-hidden="true" className="text-[#8A92A0]">·</span>
                          <span>
                            Nombre y ext.:{' '}
                            <strong
                              className={
                                sess.matchSettings.matchByFilename
                                  ? 'text-[#16A34A] dark:text-[#4ADE80]'
                                  : 'text-[#8A92A0]'
                              }
                            >
                              {sess.matchSettings.matchByFilename ? 'Sí' : 'No'}
                            </strong>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Stats & Actions */}
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#C8D4E6] pt-3.5 dark:border-[#343D4E]">
                      <div className="flex items-center gap-3 text-[11px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                        <span>
                          Analizadas:{' '}
                          <strong className="font-mono text-[#14171F] dark:text-[#F1F3F5]">
                            {sess.lastAnalyzedCount}
                          </strong>
                        </span>
                        <span>
                          Errores:{' '}
                          <strong className="font-mono text-[#DC2626] dark:text-[#F87171]">
                            {sess.lastProblemCount}
                          </strong>
                        </span>
                        <span>
                          Sustituidas:{' '}
                          <strong className="font-mono text-[#16A34A] dark:text-[#4ADE80]">
                            {sess.lastReplacedCount}
                          </strong>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={!isVerified}
                          onClick={() => openEditSessionComposer(sess)}
                          className="rounded-lg border border-[#B6C5DC] bg-[#F4F7FB] px-2.5 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#F5F8FC] disabled:opacity-40 dark:border-[#424D63] dark:bg-[#2B3343] dark:text-[#F1F3F5] dark:hover:bg-[#333D50]"
                        >
                          Editar sesión
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void onActivateSession(
                              sess.id,
                              sess.recoveryDisks.length > 0 && !sess.primaryDisk.label
                                ? 'buscar'
                                : 'analizar'
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
                        >
                          <Play className="h-3.5 w-3.5" />
                          Activar sesión
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: CHRONOLOGICAL AUDIT HISTORY */}
      {section === 'historico' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                ['all', 'Todo'],
                ['step1_scan', 'Auditorías'],
                ['step2_scan', 'Búsquedas'],
                ['replacement_applied', 'Sustituciones'],
                ['session_saved', 'Sesiones'],
                ['preset_saved', 'Lotes'],
              ] as Array<[HistoryFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setHistoryFilter(key)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  historyFilter === key
                    ? 'border-[#2563EB] bg-[#2563EB]/10 text-[#2563EB] dark:text-[#60A5FA]'
                    : 'border-[#C1C9D6] bg-[#E6EBF1] text-[#47505E] hover:text-[#14171F] dark:border-[#262930] dark:bg-[#1A1C20] dark:text-[#9BA1AE] dark:hover:text-[#F1F3F5]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {filteredHistory.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#B2BCCA] bg-[#E6EBF1] p-10 text-center dark:border-[#2E323C] dark:bg-[#1A1C20]">
              <History className="mx-auto h-8 w-8 text-[#8A92A0]" />
              <p className="mt-2.5 text-sm font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                Sin registros en este filtro todavía
              </p>
              <p className="mt-1 text-xs text-[#47505E] dark:text-[#9BA1AE]">
                Cada análisis, búsqueda en respaldo, sustitución o sesión que guardes quedará
                registrada automáticamente aquí.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#C1C9D6] rounded-xl border border-[#C1C9D6] bg-[#E6EBF1] dark:divide-[#262930] dark:border-[#262930] dark:bg-[#1A1C20]">
              {filteredHistory.map((ev) => {
                const badge = eventTypeBadge(ev.eventType);
                return (
                  <div
                    key={ev.id}
                    className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${badge.colorClass}`}
                        >
                          {badge.label}
                        </span>
                        <span className="text-xs font-semibold text-[#14171F] dark:text-[#F1F3F5]">
                          {ev.title}
                        </span>
                        <span className="text-[11px] text-[#8A92A0]">
                          · {formatDateTimeEs(ev.createdAtIso)}
                        </span>
                      </div>
                      {ev.summary && (
                        <p className="text-xs text-[#47505E] dark:text-[#9BA1AE]">{ev.summary}</p>
                      )}
                      {ev.folderPath && (
                        <p className="truncate font-mono text-[11px] text-[#8A92A0]">
                          {ev.folderPath}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="flex items-center gap-2.5 font-mono text-[11px] text-[#47505E] tabular-nums dark:text-[#9BA1AE]">
                        {ev.filesCount > 0 && <span>{ev.filesCount} arch.</span>}
                        {ev.problemsCount > 0 && (
                          <span className="text-[#DC2626] dark:text-[#F87171]">
                            {ev.problemsCount} err.
                          </span>
                        )}
                        {ev.matchesCount > 0 && (
                          <span className="text-[#2563EB] dark:text-[#60A5FA]">
                            {ev.matchesCount} rep.
                          </span>
                        )}
                        {ev.replacedCount > 0 && (
                          <span className="text-[#16A34A] dark:text-[#4ADE80]">
                            {ev.replacedCount} sust.
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={!isVerified}
                        title="Eliminar entrada del histórico"
                        onClick={() => void onDeleteHistoryEvent(ev.id)}
                        className="rounded p-1 text-[#8A92A0] hover:bg-[#DC2626]/10 hover:text-[#DC2626] disabled:opacity-35"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: SAVED CLOUD ANALYSES & BATCH PRESETS */}
      {section === 'analisis' && (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Saved Step 1 Analyses */}
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 font-display text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
              <FileSearch className="h-4 w-4 text-[#2563EB] dark:text-[#60A5FA]" />
              Análisis del Paso 1 guardados ({savedAnalyses.length})
            </h2>

            {savedAnalyses.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#B2BCCA] bg-[#E6EBF1] p-6 text-center text-xs text-[#47505E] dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#9BA1AE]">
                Cuando completes un análisis con fotos dañadas o pulses «Guardar en mi cuenta»,
                aparecerá aquí para reanudarlo sin volver a escanear.
              </div>
            ) : (
              <div className="space-y-3">
                {savedAnalyses.map((an) => (
                  <div
                    key={an.id}
                    className="rounded-xl border border-[#B6C5DC] bg-[#EFF3F8] p-4 dark:border-[#394356] dark:bg-[#242A36]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                          {an.primaryLabel}
                        </h3>
                        {an.primaryRootPath && (
                          <p className="truncate font-mono text-[11px] text-[#47505E] dark:text-[#A9B4C7]">
                            {an.primaryRootPath}
                          </p>
                        )}
                        <p className="mt-1 text-[11px] text-[#47505E] tabular-nums dark:text-[#B4BCCB]">
                          {formatDateTimeEs(an.updatedAtIso)} · {an.totalAnalyzedCount} analizadas ·{' '}
                          <span className="font-semibold text-[#DC2626] dark:text-[#F87171]">
                            {an.problemCount} con errores
                          </span>
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!isVerified}
                        onClick={() => void onDeleteSavedAnalysis(an.id)}
                        title="Eliminar análisis guardado"
                        className="rounded p-1.5 text-[#7B8494] hover:bg-[#DC2626]/10 hover:text-[#DC2626] dark:text-[#9BA6B9] dark:hover:text-[#F87171]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onLoadSavedAnalysis(an.id, false)}
                        className="rounded-lg border border-[#B6C5DC] bg-[#F4F7FB] px-3 py-1.5 text-xs font-semibold text-[#14171F] hover:bg-[#F5F8FC] dark:border-[#424D63] dark:bg-[#2B3343] dark:text-[#F1F3F5] dark:hover:bg-[#333D50]"
                      >
                        Cargar en Paso 1
                      </button>
                      <button
                        type="button"
                        onClick={() => onLoadSavedAnalysis(an.id, true)}
                        className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
                      >
                        Ir directo al Paso 2
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Saved Step 2 Batch Presets */}
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 font-display text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
              <Database className="h-4 w-4 text-[#16A34A] dark:text-[#4ADE80]" />
              Lotes de carpetas del Paso 2 ({savedBatchPresets.length})
            </h2>

            {savedBatchPresets.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#B2BCCA] bg-[#E6EBF1] p-6 text-center text-xs text-[#47505E] dark:border-[#2E323C] dark:bg-[#1A1C20] dark:text-[#9BA1AE]">
                Los lotes de carpetas que guardes en el Paso 2 también se sincronizan
                automáticamente con tu cuenta.
              </div>
            ) : (
              <div className="space-y-3">
                {savedBatchPresets.map((preset) => (
                  <div
                    key={preset.id}
                    className="rounded-xl border border-[#B6C5DC] bg-[#EFF3F8] p-4 dark:border-[#394356] dark:bg-[#242A36]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-sm font-bold text-[#14171F] dark:text-[#F1F3F5]">
                          {preset.name}
                        </h3>
                        <p className="mt-0.5 text-[11px] text-[#47505E] dark:text-[#B4BCCB]">
                          {preset.folders.length}{' '}
                          {preset.folders.length === 1 ? 'carpeta' : 'carpetas'} ·{' '}
                          {formatDateTimeEs(preset.savedAt)}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {preset.folders.map((f, idx) => (
                            <span
                              key={`${f.label}-${idx}`}
                              className="rounded border border-[#C8D4E6] bg-[#F4F7FB] px-2 py-0.5 text-[11px] text-[#4A5568] dark:border-[#343D4E] dark:bg-[#1D222D] dark:text-[#CBD5E1]"
                            >
                              {f.label}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void onLoadBatchPreset(preset.id)}
                        className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
                      >
                        Cargar en Paso 2
                      </button>
                      {activeSession && isVerified && (
                        <button
                          type="button"
                          onClick={() => void handleApplyPresetToActiveSession(preset)}
                          className="rounded-lg border border-[#16A34A]/45 bg-[#16A34A]/10 px-3 py-1.5 text-xs font-semibold text-[#15803D] hover:bg-[#16A34A]/20 dark:border-[#4ADE80]/40 dark:text-[#4ADE80]"
                        >
                          Cargar en sesión activa ({activeSession.name})
                        </button>
                      )}
                      {isVerified && (
                        <button
                          type="button"
                          onClick={() => openNewSessionWithPreset(preset)}
                          className="rounded-lg border border-[#B6C5DC] bg-[#F4F7FB] px-3 py-1.5 text-xs font-medium text-[#14171F] hover:bg-[#E7EDF6] dark:border-[#424D63] dark:bg-[#2B3343] dark:text-[#F1F3F5] dark:hover:bg-[#333D50]"
                        >
                          Crear sesión con este lote
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
