import { APP_VERSION } from '../version';
import { FSADirectoryHandle } from './fsAdapter';

export interface SavedBackupBatchFolder {
  label: string;
  rootPath: string;
  kind: 'native' | 'browser_input';
  handle?: FSADirectoryHandle;
}

export interface SavedBackupBatchPreset {
  id: string;
  name: string;
  savedAt: string;
  folders: SavedBackupBatchFolder[];
}

const IDB_NAME = 'photoaudit_presets_db_v1';
const IDB_STORE = 'batch_presets';
const FALLBACK_LS_KEY = 'photoaudit_batch_presets_fallback_v1';

function openPresetDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('No se pudo abrir IndexedDB'));
  });
}

function readFallbackLocalStorage(): SavedBackupBatchPreset[] {
  try {
    const raw = localStorage.getItem(FALLBACK_LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as SavedBackupBatchPreset[];
  } catch {
    return [];
  }
}

function writeFallbackLocalStorage(presets: SavedBackupBatchPreset[]): void {
  try {
    const stripped = presets.map((p) => ({
      ...p,
      folders: p.folders.map(({ handle: _omit, ...rest }) => rest),
    }));
    localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(stripped));
  } catch {
    // Ignore storage quota errors
  }
}

export async function listSavedBatchPresets(): Promise<SavedBackupBatchPreset[]> {
  try {
    const db = await openPresetDb();
    const items = await new Promise<SavedBackupBatchPreset[]>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result as SavedBackupBatchPreset[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Error al leer lotes guardados'));
    });
    db.close();
    return items.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch {
    return readFallbackLocalStorage().sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }
}

export async function saveBatchPreset(
  name: string,
  folders: SavedBackupBatchFolder[],
  existingId?: string
): Promise<SavedBackupBatchPreset> {
  const cleanName = name.trim() || `Lote (${folders.length} carpetas)`;
  const preset: SavedBackupBatchPreset = {
    id: existingId ?? `preset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName,
    savedAt: new Date().toISOString(),
    folders,
  };

  try {
    const db = await openPresetDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(preset);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('No se pudo guardar el lote'));
    });
    db.close();
    return preset;
  } catch {
    // Fallback without native handles if IndexedDB is blocked
    const current = readFallbackLocalStorage().filter((p) => p.id !== preset.id);
    writeFallbackLocalStorage([preset, ...current]);
    return preset;
  }
}

export async function deleteBatchPreset(id: string): Promise<void> {
  try {
    const db = await openPresetDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('No se pudo eliminar el lote'));
    });
    db.close();
  } catch {
    const current = readFallbackLocalStorage().filter((p) => p.id !== id);
    writeFallbackLocalStorage(current);
  }
}

export function buildBatchPresetJson(preset: SavedBackupBatchPreset): string {
  const payload = {
    schema: 'photoaudit_batch_preset_v1',
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    name: preset.name,
    savedAt: preset.savedAt,
    folders: preset.folders.map((f) => ({
      label: f.label,
      rootPath: f.rootPath,
      kind: f.kind,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseBatchPresetJson(rawText: string, fileName: string): SavedBackupBatchPreset {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new Error('El archivo de lote está vacío.');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    throw new Error('El archivo no es un JSON válido de lote de carpetas.');
  }

  if (!Array.isArray(parsed.folders) || parsed.folders.length === 0) {
    throw new Error('Este archivo JSON no contiene carpetas guardadas de un lote.');
  }

  const folders: SavedBackupBatchFolder[] = [];
  for (const item of parsed.folders) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const label = typeof obj.label === 'string' ? obj.label.trim() : '';
    if (!label) continue;
    folders.push({
      label,
      rootPath: typeof obj.rootPath === 'string' ? obj.rootPath.trim() : '',
      kind: obj.kind === 'native' ? 'native' : 'browser_input',
    });
  }

  if (folders.length === 0) {
    throw new Error('No se encontraron carpetas válidas dentro del archivo importado.');
  }

  const fallbackName = fileName
    .replace(/\.json$/i, '')
    .replace(/^lote_carpetas_/i, '')
    .replace(/_\d{4}-\d{2}-\d{2}$/, '')
    .trim();

  return {
    id: `preset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name:
      typeof parsed.name === 'string' && parsed.name.trim()
        ? parsed.name.trim()
        : fallbackName || `Lote importado (${folders.length})`,
    savedAt:
      typeof parsed.savedAt === 'string' && parsed.savedAt.trim()
        ? parsed.savedAt
        : new Date().toISOString(),
    folders,
  };
}
