import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { SavedBackupBatchFolder, SavedBackupBatchPreset } from '../engine/batchPresetStore';
import { FSADirectoryHandle } from '../engine/fsAdapter';
import { ForensicFinding, ImageFormatKind, PhotoFileRecord } from '../engine/types';
import { db, handleFirestoreError, OperationType } from './client';
import { deleteCachedHandles, getCachedHandles, saveCachedHandles } from './sessionHandleCache';

// ---------------------------------------------------------------------------
// Volumetric constants synchronized verbatim with firebase-blueprint.json
// ---------------------------------------------------------------------------
const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_ID_LEN = 128;
const MAX_NAME_LEN = 120;
const MAX_LABEL_LEN = 180;
const MAX_PATH_LEN = 300;
const MAX_NOTES_LEN = 400;
const MAX_TITLE_LEN = 160;
const MAX_SUMMARY_LEN = 400;
const MAX_FOLDERS = 50;
const MAX_PROBLEM_ITEMS = 120;

function sanitizeStr(value: string | null | undefined, maxLen: number): string {
  return (value ?? '').trim().slice(0, maxLen);
}

function sanitizeNonNegInt(value: number | null | undefined, maxVal = 500000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(maxVal, Math.floor(value)));
}

export function generateSafeDocId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'doc';
  const rand = Math.random().toString(36).slice(2, 9);
  const id = `${cleanPrefix}_${Date.now()}_${rand}`.slice(0, MAX_ID_LEN);
  return ID_REGEX.test(id) ? id : `doc_${Date.now()}`;
}

function sanitizeExistingId(rawId: string | undefined, prefix: string): string {
  if (rawId && rawId.length >= 1 && rawId.length <= MAX_ID_LEN && ID_REGEX.test(rawId)) {
    return rawId;
  }
  return generateSafeDocId(prefix);
}

function timestampToIso(val: unknown): { iso: string; ms: number } {
  if (val instanceof Timestamp) {
    const d = val.toDate();
    return { iso: d.toISOString(), ms: d.getTime() };
  }
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: unknown }).toDate === 'function') {
    const d = (val as { toDate: () => Date }).toDate();
    return { iso: d.toISOString(), ms: d.getTime() };
  }
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (!Number.isNaN(parsed)) return { iso: val, ms: parsed };
  }
  const now = new Date();
  return { iso: now.toISOString(), ms: now.getTime() };
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export interface UserProfileData {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  theme: 'dark' | 'light';
  totalAudits: number;
  totalReplacements: number;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface RecoverySessionPrimaryDisk {
  label: string;
  rootPath: string;
  kind: 'native' | 'browser_input' | 'none';
  handle?: FSADirectoryHandle;
}

export interface RecoverySessionDisk {
  label: string;
  rootPath: string;
  kind: 'native' | 'browser_input';
  handle?: FSADirectoryHandle;
}

export interface RecoverySessionMatchSettings {
  maxDHashDistance: number;
  maxTopDHashDistance: number;
  minReplacementScalePercent: number;
  matchByFilename: boolean;
}

export const DEFAULT_SESSION_MATCH_SETTINGS: RecoverySessionMatchSettings = {
  maxDHashDistance: 10,
  maxTopDHashDistance: 9,
  minReplacementScalePercent: 25,
  matchByFilename: true,
};

export function sanitizeSessionMatchSettings(
  raw: Partial<RecoverySessionMatchSettings> | Record<string, unknown> | null | undefined
): RecoverySessionMatchSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SESSION_MATCH_SETTINGS };
  }
  const rawDist = typeof raw.maxDHashDistance === 'number' && Number.isFinite(raw.maxDHashDistance)
    ? Math.round(raw.maxDHashDistance)
    : DEFAULT_SESSION_MATCH_SETTINGS.maxDHashDistance;
  const maxDHashDistance = Math.max(2, Math.min(19, rawDist));

  const rawTopDist =
    typeof raw.maxTopDHashDistance === 'number' && Number.isFinite(raw.maxTopDHashDistance)
      ? Math.round(raw.maxTopDHashDistance)
      : Math.max(2, maxDHashDistance - 1);
  const maxTopDHashDistance = Math.max(2, Math.min(19, rawTopDist));

  const rawScale =
    typeof raw.minReplacementScalePercent === 'number' &&
    Number.isFinite(raw.minReplacementScalePercent)
      ? Math.round(raw.minReplacementScalePercent)
      : DEFAULT_SESSION_MATCH_SETTINGS.minReplacementScalePercent;
  const minReplacementScalePercent = Math.max(0, Math.min(100, rawScale));

  const matchByFilename =
    typeof raw.matchByFilename === 'boolean'
      ? raw.matchByFilename
      : DEFAULT_SESSION_MATCH_SETTINGS.matchByFilename;

  return {
    maxDHashDistance,
    maxTopDHashDistance,
    minReplacementScalePercent,
    matchByFilename,
  };
}

export interface RecoverySessionData {
  id: string;
  userId: string;
  name: string;
  notes: string;
  primaryDisk: RecoverySessionPrimaryDisk;
  recoveryDisks: RecoverySessionDisk[];
  recoveryDiskCount: number;
  lastAnalyzedCount: number;
  lastProblemCount: number;
  lastReplacedCount: number;
  matchSettings: RecoverySessionMatchSettings;
  createdAtIso: string;
  updatedAtIso: string;
  updatedAtMs: number;
}

export interface CompactProblemPhotoItem {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  lastModified: number;
  format: string;
  extension: string;
  width: number;
  height: number;
  decodesOk: boolean;
  health: 'dañada' | 'sospechosa';
  sha256: string;
  dHash?: string;
  dHashTop?: string;
  findingLabels: string[];
  exifDate?: string;
  exifModel?: string;
  binaryChunkHashes?: string[];
}

export interface CloudSavedAnalysisData {
  id: string;
  userId: string;
  primaryLabel: string;
  primaryRootPath: string;
  totalAnalyzedCount: number;
  healthyCount: number;
  suspectCount: number;
  damagedCount: number;
  problemCount: number;
  truncatedCount: number;
  problemItems: CompactProblemPhotoItem[];
  createdAtIso: string;
  updatedAtIso: string;
  updatedAtMs: number;
}

export type AuditHistoryEventType =
  | 'step1_scan'
  | 'step2_scan'
  | 'replacement_applied'
  | 'analysis_imported'
  | 'preset_saved'
  | 'session_saved';

export interface AuditHistoryEventData {
  id: string;
  userId: string;
  eventType: AuditHistoryEventType;
  title: string;
  summary: string;
  folderLabel: string;
  folderPath: string;
  filesCount: number;
  problemsCount: number;
  matchesCount: number;
  replacedCount: number;
  createdAtIso: string;
  createdAtMs: number;
}

// ---------------------------------------------------------------------------
// 1. User Profile (Master Source of Truth)
// ---------------------------------------------------------------------------
export async function ensureUserProfile(
  user: User,
  preferredTheme: 'dark' | 'light'
): Promise<UserProfileData | null> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const d = snap.data();
      const created = timestampToIso(d.createdAt);
      const updated = timestampToIso(d.updatedAt);
      return {
        uid: String(d.uid ?? user.uid),
        email: String(d.email ?? user.email ?? ''),
        displayName: String(d.displayName ?? user.displayName ?? ''),
        photoURL: String(d.photoURL ?? user.photoURL ?? ''),
        theme: d.theme === 'light' ? 'light' : 'dark',
        totalAudits: sanitizeNonNegInt(d.totalAudits, 1000000),
        totalReplacements: sanitizeNonNegInt(d.totalReplacements, 10000000),
        createdAtIso: created.iso,
        updatedAtIso: updated.iso,
      };
    }

    if (!user.emailVerified) {
      return null;
    }

    const email = sanitizeStr(user.email || 'usuario@photoaudit.local', 254);
    const displayName = sanitizeStr(user.displayName || email.split('@')[0], MAX_NAME_LEN);
    const photoURL = sanitizeStr(user.photoURL, 500);

    await setDoc(ref, {
      uid: user.uid,
      email,
      displayName,
      photoURL,
      theme: preferredTheme,
      totalAudits: 0,
      totalReplacements: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const nowIso = new Date().toISOString();
    return {
      uid: user.uid,
      email,
      displayName,
      photoURL,
      theme: preferredTheme,
      totalAudits: 0,
      totalReplacements: 0,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateUserProfileStats(
  uid: string,
  nextTotalAudits: number,
  nextTotalReplacements: number
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      totalAudits: sanitizeNonNegInt(nextTotalAudits, 1000000),
      totalReplacements: sanitizeNonNegInt(nextTotalReplacements, 10000000),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateUserThemePreference(
  uid: string,
  theme: 'dark' | 'light'
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      theme,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// 2. Named Recovery Sessions (/users/{uid}/recoverySessions/{sessionId})
// ---------------------------------------------------------------------------
function sessionCacheKey(uid: string, sessionId: string): string {
  return `session::${uid}::${sessionId}`;
}

export async function listRecoverySessions(uid: string): Promise<RecoverySessionData[]> {
  const path = `users/${uid}/recoverySessions`;
  try {
    const q = query(
      collection(db, 'users', uid, 'recoverySessions'),
      where('userId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const results: RecoverySessionData[] = [];

    for (const docSnap of snap.docs) {
      const d = docSnap.data();
      const created = timestampToIso(d.createdAt);
      const updated = timestampToIso(d.updatedAt);
      const cached = await getCachedHandles(sessionCacheKey(uid, docSnap.id));

      const rawPrimary = (d.primaryDisk ?? {}) as Record<string, unknown>;
      const primaryKind =
        rawPrimary.kind === 'native' || rawPrimary.kind === 'browser_input'
          ? rawPrimary.kind
          : 'none';
      const primaryDisk: RecoverySessionPrimaryDisk = {
        label: sanitizeStr(String(rawPrimary.label ?? ''), MAX_LABEL_LEN),
        rootPath: sanitizeStr(String(rawPrimary.rootPath ?? ''), MAX_PATH_LEN),
        kind: primaryKind,
        handle: cached?.primaryHandle,
      };

      const rawRecovery = Array.isArray(d.recoveryDisks) ? d.recoveryDisks : [];
      const recoveryDisks: RecoverySessionDisk[] = rawRecovery
        .slice(0, MAX_FOLDERS)
        .map((item) => {
          const obj = (item ?? {}) as Record<string, unknown>;
          const label = sanitizeStr(String(obj.label ?? ''), MAX_LABEL_LEN);
          return {
            label,
            rootPath: sanitizeStr(String(obj.rootPath ?? ''), MAX_PATH_LEN),
            kind: obj.kind === 'native' ? ('native' as const) : ('browser_input' as const),
            handle: cached?.recoveryHandles?.[label],
          };
        })
        .filter((f) => f.label.length > 0);

      results.push({
        id: docSnap.id,
        userId: String(d.userId ?? uid),
        name: sanitizeStr(String(d.name ?? 'Sesión sin nombre'), MAX_NAME_LEN) || 'Sesión',
        notes: sanitizeStr(String(d.notes ?? ''), MAX_NOTES_LEN),
        primaryDisk,
        recoveryDisks,
        recoveryDiskCount: recoveryDisks.length,
        lastAnalyzedCount: sanitizeNonNegInt(d.lastAnalyzedCount),
        lastProblemCount: sanitizeNonNegInt(d.lastProblemCount),
        lastReplacedCount: sanitizeNonNegInt(d.lastReplacedCount),
        matchSettings: sanitizeSessionMatchSettings(
          d.matchSettings as Record<string, unknown> | undefined
        ),
        createdAtIso: created.iso,
        updatedAtIso: updated.iso,
        updatedAtMs: updated.ms,
      });
    }

    return results.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export interface CreateRecoverySessionInput {
  name: string;
  notes?: string;
  primaryDisk: RecoverySessionPrimaryDisk;
  recoveryDisks: RecoverySessionDisk[];
  matchSettings?: RecoverySessionMatchSettings;
  lastAnalyzedCount?: number;
  lastProblemCount?: number;
  lastReplacedCount?: number;
}

export async function createRecoverySession(
  uid: string,
  input: CreateRecoverySessionInput
): Promise<RecoverySessionData> {
  const sessionId = generateSafeDocId('sess');
  const path = `users/${uid}/recoverySessions/${sessionId}`;

  const cleanName = sanitizeStr(input.name, MAX_NAME_LEN) || 'Sesión de recuperación';
  const cleanNotes = sanitizeStr(input.notes, MAX_NOTES_LEN);
  const cleanPrimary: RecoverySessionPrimaryDisk = {
    label: sanitizeStr(input.primaryDisk.label, MAX_LABEL_LEN),
    rootPath: sanitizeStr(input.primaryDisk.rootPath, MAX_PATH_LEN),
    kind: input.primaryDisk.label
      ? input.primaryDisk.kind === 'native'
        ? 'native'
        : 'browser_input'
      : 'none',
    handle: input.primaryDisk.handle,
  };

  const cleanRecovery: RecoverySessionDisk[] = [];
  const seenLabels = new Set<string>();
  const recoveryHandleMap: Record<string, FSADirectoryHandle> = {};

  for (const disk of input.recoveryDisks.slice(0, MAX_FOLDERS)) {
    const label = sanitizeStr(disk.label, MAX_LABEL_LEN);
    if (!label || seenLabels.has(label)) continue;
    seenLabels.add(label);
    cleanRecovery.push({
      label,
      rootPath: sanitizeStr(disk.rootPath, MAX_PATH_LEN),
      kind: disk.kind === 'native' ? 'native' : 'browser_input',
      handle: disk.handle,
    });
    if (disk.handle) {
      recoveryHandleMap[label] = disk.handle;
    }
  }

  const lastAnalyzedCount = sanitizeNonNegInt(input.lastAnalyzedCount);
  const lastProblemCount = sanitizeNonNegInt(input.lastProblemCount);
  const lastReplacedCount = sanitizeNonNegInt(input.lastReplacedCount);
  const cleanMatchSettings = sanitizeSessionMatchSettings(input.matchSettings);

  try {
    await setDoc(doc(db, 'users', uid, 'recoverySessions', sessionId), {
      id: sessionId,
      userId: uid,
      name: cleanName,
      notes: cleanNotes,
      primaryDisk: {
        label: cleanPrimary.label,
        rootPath: cleanPrimary.rootPath,
        kind: cleanPrimary.kind,
      },
      recoveryDisks: cleanRecovery.map(({ handle: _omit, ...rest }) => rest),
      recoveryDiskCount: cleanRecovery.length,
      lastAnalyzedCount,
      lastProblemCount,
      lastReplacedCount,
      matchSettings: cleanMatchSettings,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await saveCachedHandles(sessionCacheKey(uid, sessionId), cleanPrimary.handle, recoveryHandleMap);

    const now = new Date();
    return {
      id: sessionId,
      userId: uid,
      name: cleanName,
      notes: cleanNotes,
      primaryDisk: cleanPrimary,
      recoveryDisks: cleanRecovery,
      recoveryDiskCount: cleanRecovery.length,
      lastAnalyzedCount,
      lastProblemCount,
      lastReplacedCount,
      matchSettings: cleanMatchSettings,
      createdAtIso: now.toISOString(),
      updatedAtIso: now.toISOString(),
      updatedAtMs: now.getTime(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export interface UpdateRecoverySessionPatch {
  name?: string;
  notes?: string;
  primaryDisk?: RecoverySessionPrimaryDisk;
  recoveryDisks?: RecoverySessionDisk[];
  matchSettings?: RecoverySessionMatchSettings;
  lastAnalyzedCount?: number;
  lastProblemCount?: number;
  lastReplacedCount?: number;
}

export async function updateRecoverySession(
  uid: string,
  sessionId: string,
  patch: UpdateRecoverySessionPatch
): Promise<void> {
  const path = `users/${uid}/recoverySessions/${sessionId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (patch.name !== undefined) {
    payload.name = sanitizeStr(patch.name, MAX_NAME_LEN) || 'Sesión de recuperación';
  }
  if (patch.notes !== undefined) {
    payload.notes = sanitizeStr(patch.notes, MAX_NOTES_LEN);
  }

  let primaryHandleToCache: FSADirectoryHandle | undefined;
  let recoveryHandlesToCache: Record<string, FSADirectoryHandle> | undefined;

  if (patch.primaryDisk !== undefined) {
    const cleanLabel = sanitizeStr(patch.primaryDisk.label, MAX_LABEL_LEN);
    payload.primaryDisk = {
      label: cleanLabel,
      rootPath: sanitizeStr(patch.primaryDisk.rootPath, MAX_PATH_LEN),
      kind: cleanLabel
        ? patch.primaryDisk.kind === 'native'
          ? 'native'
          : 'browser_input'
        : 'none',
    };
    primaryHandleToCache = patch.primaryDisk.handle;
  }

  if (patch.recoveryDisks !== undefined) {
    const deduped: Array<{ label: string; rootPath: string; kind: 'native' | 'browser_input' }> = [];
    const seen = new Set<string>();
    recoveryHandlesToCache = {};
    for (const d of patch.recoveryDisks.slice(0, MAX_FOLDERS)) {
      const label = sanitizeStr(d.label, MAX_LABEL_LEN);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      deduped.push({
        label,
        rootPath: sanitizeStr(d.rootPath, MAX_PATH_LEN),
        kind: d.kind === 'native' ? 'native' : 'browser_input',
      });
      if (d.handle) recoveryHandlesToCache[label] = d.handle;
    }
    payload.recoveryDisks = deduped;
    payload.recoveryDiskCount = deduped.length;
  }

  if (patch.lastAnalyzedCount !== undefined) {
    payload.lastAnalyzedCount = sanitizeNonNegInt(patch.lastAnalyzedCount);
  }
  if (patch.lastProblemCount !== undefined) {
    payload.lastProblemCount = sanitizeNonNegInt(patch.lastProblemCount);
  }
  if (patch.lastReplacedCount !== undefined) {
    payload.lastReplacedCount = sanitizeNonNegInt(patch.lastReplacedCount);
  }
  if (patch.matchSettings !== undefined) {
    payload.matchSettings = sanitizeSessionMatchSettings(patch.matchSettings);
  }

  try {
    await updateDoc(doc(db, 'users', uid, 'recoverySessions', sessionId), payload);

    if (patch.primaryDisk !== undefined || patch.recoveryDisks !== undefined) {
      const existingCache = await getCachedHandles(sessionCacheKey(uid, sessionId));
      await saveCachedHandles(
        sessionCacheKey(uid, sessionId),
        patch.primaryDisk !== undefined ? primaryHandleToCache : existingCache?.primaryHandle,
        patch.recoveryDisks !== undefined
          ? (recoveryHandlesToCache ?? {})
          : (existingCache?.recoveryHandles ?? {})
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteRecoverySession(uid: string, sessionId: string): Promise<void> {
  const path = `users/${uid}/recoverySessions/${sessionId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'recoverySessions', sessionId));
    await deleteCachedHandles(sessionCacheKey(uid, sessionId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// 3. Per-User Cloud Batch Presets (/users/{uid}/batchPresets/{presetId})
// ---------------------------------------------------------------------------
function presetCacheKey(uid: string, presetId: string): string {
  return `preset::${uid}::${presetId}`;
}

export async function listCloudBatchPresets(uid: string): Promise<SavedBackupBatchPreset[]> {
  const path = `users/${uid}/batchPresets`;
  try {
    const q = query(
      collection(db, 'users', uid, 'batchPresets'),
      where('userId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const items: Array<{ preset: SavedBackupBatchPreset; ms: number }> = [];

    for (const docSnap of snap.docs) {
      const d = docSnap.data();
      const updated = timestampToIso(d.updatedAt ?? d.createdAt);
      const cached = await getCachedHandles(presetCacheKey(uid, docSnap.id));
      const rawFolders = Array.isArray(d.folders) ? d.folders : [];
      const folders: SavedBackupBatchFolder[] = rawFolders
        .slice(0, MAX_FOLDERS)
        .map((f) => {
          const obj = (f ?? {}) as Record<string, unknown>;
          const label = sanitizeStr(String(obj.label ?? ''), MAX_LABEL_LEN);
          return {
            label,
            rootPath: sanitizeStr(String(obj.rootPath ?? ''), MAX_PATH_LEN),
            kind: obj.kind === 'native' ? ('native' as const) : ('browser_input' as const),
            handle: cached?.recoveryHandles?.[label],
          };
        })
        .filter((f) => f.label.length > 0);

      if (folders.length === 0) continue;
      items.push({
        ms: updated.ms,
        preset: {
          id: docSnap.id,
          name: sanitizeStr(String(d.name ?? 'Lote'), MAX_NAME_LEN) || 'Lote',
          savedAt: updated.iso,
          folders,
        },
      });
    }

    return items.sort((a, b) => b.ms - a.ms).map((x) => x.preset);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveCloudBatchPreset(
  uid: string,
  name: string,
  folders: SavedBackupBatchFolder[],
  existingId?: string
): Promise<SavedBackupBatchPreset> {
  const presetId = sanitizeExistingId(existingId, 'preset');
  const path = `users/${uid}/batchPresets/${presetId}`;

  const cleanFolders: SavedBackupBatchFolder[] = [];
  const seen = new Set<string>();
  const handleMap: Record<string, FSADirectoryHandle> = {};

  for (const f of folders.slice(0, MAX_FOLDERS)) {
    const label = sanitizeStr(f.label, MAX_LABEL_LEN);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    cleanFolders.push({
      label,
      rootPath: sanitizeStr(f.rootPath, MAX_PATH_LEN),
      kind: f.kind === 'native' ? 'native' : 'browser_input',
      handle: f.handle,
    });
    if (f.handle) handleMap[label] = f.handle;
  }

  if (cleanFolders.length === 0) {
    throw new Error('Debes incluir al menos una carpeta válida para guardar el lote.');
  }

  const cleanName =
    sanitizeStr(name, MAX_NAME_LEN) || `Lote (${cleanFolders.length} carpetas)`;

  try {
    const ref = doc(db, 'users', uid, 'batchPresets', presetId);
    const existingSnap = existingId ? await getDoc(ref) : null;
    if (existingSnap?.exists()) {
      await updateDoc(ref, {
        name: cleanName,
        folders: cleanFolders.map(({ handle: _omit, ...rest }) => rest),
        folderCount: cleanFolders.length,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        id: presetId,
        userId: uid,
        name: cleanName,
        folders: cleanFolders.map(({ handle: _omit, ...rest }) => rest),
        folderCount: cleanFolders.length,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await saveCachedHandles(presetCacheKey(uid, presetId), undefined, handleMap);

    return {
      id: presetId,
      name: cleanName,
      savedAt: new Date().toISOString(),
      folders: cleanFolders,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteCloudBatchPreset(uid: string, presetId: string): Promise<void> {
  const path = `users/${uid}/batchPresets/${presetId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'batchPresets', presetId));
    await deleteCachedHandles(presetCacheKey(uid, presetId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// 4. Saved Step 1 Analyses (/users/{uid}/savedAnalyses/{analysisId})
// ---------------------------------------------------------------------------
function toCompactProblemItem(photo: PhotoFileRecord): CompactProblemPhotoItem {
  const item: CompactProblemPhotoItem = {
    id: sanitizeStr(photo.id, 300) || `p_${Date.now()}`,
    name: sanitizeStr(photo.name, 200) || 'foto',
    relativePath: sanitizeStr(photo.relativePath, 400) || sanitizeStr(photo.name, 200) || 'foto',
    size: sanitizeNonNegInt(photo.size, Number.MAX_SAFE_INTEGER),
    lastModified: sanitizeNonNegInt(photo.lastModified, Number.MAX_SAFE_INTEGER),
    format: sanitizeStr(photo.format, 32) || 'DESCONOCIDO',
    extension: sanitizeStr(photo.extension, 16),
    width: sanitizeNonNegInt(photo.width, 100000),
    height: sanitizeNonNegInt(photo.height, 100000),
    decodesOk: Boolean(photo.decodesOk),
    health: photo.health === 'sospechosa' ? 'sospechosa' : 'dañada',
    sha256: sanitizeStr(photo.sha256, 128),
    findingLabels: (photo.findings ?? [])
      .slice(0, 12)
      .map((f) => sanitizeStr(f.label, 160))
      .filter(Boolean),
  };

  if (photo.dHash) item.dHash = sanitizeStr(photo.dHash, 64);
  if (photo.dHashTop) item.dHashTop = sanitizeStr(photo.dHashTop, 64);
  if (photo.exifShot?.dateTimeOriginal) {
    item.exifDate = sanitizeStr(photo.exifShot.dateTimeOriginal, 40);
  }
  if (photo.exifShot?.model) {
    item.exifModel = sanitizeStr(photo.exifShot.model, 120);
  }
  if (Array.isArray(photo.binaryChunkHashes) && photo.binaryChunkHashes.length > 0) {
    item.binaryChunkHashes = photo.binaryChunkHashes
      .slice(0, 16)
      .map((h) => sanitizeStr(h, 64))
      .filter(Boolean);
  }

  return item;
}

export async function listSavedAnalyses(uid: string): Promise<CloudSavedAnalysisData[]> {
  const path = `users/${uid}/savedAnalyses`;
  try {
    const q = query(
      collection(db, 'users', uid, 'savedAnalyses'),
      where('userId', '==', uid),
      limit(40)
    );
    const snap = await getDocs(q);
    const items: CloudSavedAnalysisData[] = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      const created = timestampToIso(d.createdAt);
      const updated = timestampToIso(d.updatedAt ?? d.createdAt);
      return {
        id: docSnap.id,
        userId: String(d.userId ?? uid),
        primaryLabel: sanitizeStr(String(d.primaryLabel ?? 'Carpeta'), MAX_LABEL_LEN) || 'Carpeta',
        primaryRootPath: sanitizeStr(String(d.primaryRootPath ?? ''), MAX_PATH_LEN),
        totalAnalyzedCount: sanitizeNonNegInt(d.totalAnalyzedCount),
        healthyCount: sanitizeNonNegInt(d.healthyCount),
        suspectCount: sanitizeNonNegInt(d.suspectCount),
        damagedCount: sanitizeNonNegInt(d.damagedCount),
        problemCount: sanitizeNonNegInt(d.problemCount),
        truncatedCount: sanitizeNonNegInt(d.truncatedCount),
        problemItems: Array.isArray(d.problemItems)
          ? (d.problemItems as CompactProblemPhotoItem[])
          : [],
        createdAtIso: created.iso,
        updatedAtIso: updated.iso,
        updatedAtMs: updated.ms,
      };
    });

    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveAnalysisToCloud(
  uid: string,
  primaryLabel: string,
  primaryRootPath: string,
  allPhotos: PhotoFileRecord[]
): Promise<CloudSavedAnalysisData> {
  const analysisId = generateSafeDocId('anl');
  const path = `users/${uid}/savedAnalyses/${analysisId}`;

  const cleanLabel = sanitizeStr(primaryLabel, MAX_LABEL_LEN) || 'Carpeta analizada';
  const cleanRoot = sanitizeStr(primaryRootPath, MAX_PATH_LEN);
  const problemPhotos = allPhotos.filter((p) => p.health !== 'sana');
  const healthyCount = allPhotos.filter((p) => p.health === 'sana').length;
  const suspectCount = problemPhotos.filter((p) => p.health === 'sospechosa').length;
  const damagedCount = problemPhotos.filter((p) => p.health === 'dañada').length;

  const compactItems = problemPhotos.slice(0, MAX_PROBLEM_ITEMS).map(toCompactProblemItem);
  const truncatedCount = Math.max(0, problemPhotos.length - compactItems.length);

  try {
    await setDoc(doc(db, 'users', uid, 'savedAnalyses', analysisId), {
      id: analysisId,
      userId: uid,
      primaryLabel: cleanLabel,
      primaryRootPath: cleanRoot,
      totalAnalyzedCount: sanitizeNonNegInt(allPhotos.length),
      healthyCount: sanitizeNonNegInt(healthyCount),
      suspectCount: sanitizeNonNegInt(suspectCount),
      damagedCount: sanitizeNonNegInt(damagedCount),
      problemCount: sanitizeNonNegInt(problemPhotos.length),
      truncatedCount: sanitizeNonNegInt(truncatedCount),
      problemItems: compactItems,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const now = new Date();
    return {
      id: analysisId,
      userId: uid,
      primaryLabel: cleanLabel,
      primaryRootPath: cleanRoot,
      totalAnalyzedCount: allPhotos.length,
      healthyCount,
      suspectCount,
      damagedCount,
      problemCount: problemPhotos.length,
      truncatedCount,
      problemItems: compactItems,
      createdAtIso: now.toISOString(),
      updatedAtIso: now.toISOString(),
      updatedAtMs: now.getTime(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteSavedAnalysis(uid: string, analysisId: string): Promise<void> {
  const path = `users/${uid}/savedAnalyses/${analysisId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'savedAnalyses', analysisId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

const VALID_FORMATS = new Set<ImageFormatKind>([
  'JPEG',
  'PNG',
  'WEBP',
  'GIF',
  'BMP',
  'RAW-TIFF',
  'RAW-MP4',
  'RAW-RAF',
  'DESCONOCIDO',
]);

export function hydrateCloudAnalysisToRecords(analysis: CloudSavedAnalysisData): PhotoFileRecord[] {
  return analysis.problemItems.map((item) => {
    const findings: ForensicFinding[] = (item.findingLabels ?? []).map((label, idx) => ({
      code: `CLOUD_SAVED_${idx + 1}`,
      severity: item.health === 'dañada' ? 'error' : 'warning',
      category: 'container',
      label,
      detail: 'Registro recuperado desde tu análisis guardado en la cuenta.',
    }));

    const fmt = VALID_FORMATS.has(item.format as ImageFormatKind)
      ? (item.format as ImageFormatKind)
      : 'DESCONOCIDO';

    return {
      id: item.id,
      origin: 'PRIMARY',
      sourceLabel: analysis.primaryLabel,
      name: item.name,
      relativePath: item.relativePath,
      size: item.size,
      lastModified: item.lastModified,
      format: fmt,
      extension: item.extension,
      width: item.width,
      height: item.height,
      decodesOk: item.decodesOk,
      eofMarkerOk: null,
      rawContainerOk: null,
      embeddedPreviewFound: null,
      health: item.health,
      findings,
      bandAnalysis: null,
      sha256: item.sha256,
      dHash: item.dHash ?? null,
      dHashTop: item.dHashTop ?? null,
      exifShot: item.exifDate
        ? {
            dateTimeOriginal: item.exifDate,
            model: item.exifModel,
          }
        : null,
      binaryChunkHashes: item.binaryChunkHashes ?? null,
      thumbnailUrl: null,
    };
  });
}

// ---------------------------------------------------------------------------
// 5. Chronological Audit History (/users/{uid}/auditHistory/{eventId})
// ---------------------------------------------------------------------------
export async function listAuditHistory(uid: string): Promise<AuditHistoryEventData[]> {
  const path = `users/${uid}/auditHistory`;
  try {
    const q = query(
      collection(db, 'users', uid, 'auditHistory'),
      where('userId', '==', uid),
      limit(100)
    );
    const snap = await getDocs(q);
    const items: AuditHistoryEventData[] = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      const created = timestampToIso(d.createdAt);
      return {
        id: docSnap.id,
        userId: String(d.userId ?? uid),
        eventType: (d.eventType as AuditHistoryEventType) ?? 'step1_scan',
        title: sanitizeStr(String(d.title ?? 'Actividad'), MAX_TITLE_LEN) || 'Actividad',
        summary: sanitizeStr(String(d.summary ?? ''), MAX_SUMMARY_LEN),
        folderLabel: sanitizeStr(String(d.folderLabel ?? ''), MAX_LABEL_LEN),
        folderPath: sanitizeStr(String(d.folderPath ?? ''), MAX_PATH_LEN),
        filesCount: sanitizeNonNegInt(d.filesCount),
        problemsCount: sanitizeNonNegInt(d.problemsCount),
        matchesCount: sanitizeNonNegInt(d.matchesCount),
        replacedCount: sanitizeNonNegInt(d.replacedCount),
        createdAtIso: created.iso,
        createdAtMs: created.ms,
      };
    });

    return items.sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export interface LogAuditHistoryInput {
  eventType: AuditHistoryEventType;
  title: string;
  summary: string;
  folderLabel?: string;
  folderPath?: string;
  filesCount?: number;
  problemsCount?: number;
  matchesCount?: number;
  replacedCount?: number;
}

export async function logAuditHistoryEvent(
  uid: string,
  input: LogAuditHistoryInput
): Promise<AuditHistoryEventData> {
  const eventId = generateSafeDocId('evt');
  const path = `users/${uid}/auditHistory/${eventId}`;

  const cleanTitle = sanitizeStr(input.title, MAX_TITLE_LEN) || 'Evento de auditoría';
  const cleanSummary = sanitizeStr(input.summary, MAX_SUMMARY_LEN);
  const cleanLabel = sanitizeStr(input.folderLabel, MAX_LABEL_LEN);
  const cleanPath = sanitizeStr(input.folderPath, MAX_PATH_LEN);
  const filesCount = sanitizeNonNegInt(input.filesCount);
  const problemsCount = sanitizeNonNegInt(input.problemsCount);
  const matchesCount = sanitizeNonNegInt(input.matchesCount);
  const replacedCount = sanitizeNonNegInt(input.replacedCount);

  try {
    await setDoc(doc(db, 'users', uid, 'auditHistory', eventId), {
      id: eventId,
      userId: uid,
      eventType: input.eventType,
      title: cleanTitle,
      summary: cleanSummary,
      folderLabel: cleanLabel,
      folderPath: cleanPath,
      filesCount,
      problemsCount,
      matchesCount,
      replacedCount,
      createdAt: serverTimestamp(),
    });

    const now = new Date();
    return {
      id: eventId,
      userId: uid,
      eventType: input.eventType,
      title: cleanTitle,
      summary: cleanSummary,
      folderLabel: cleanLabel,
      folderPath: cleanPath,
      filesCount,
      problemsCount,
      matchesCount,
      replacedCount,
      createdAtIso: now.toISOString(),
      createdAtMs: now.getTime(),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteAuditHistoryEvent(uid: string, eventId: string): Promise<void> {
  const path = `users/${uid}/auditHistory/${eventId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'auditHistory', eventId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
