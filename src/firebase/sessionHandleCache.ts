import { FSADirectoryHandle } from '../engine/fsAdapter';

const IDB_NAME = 'photoaudit_user_handles_v1';
const IDB_STORE = 'directory_handles';

export interface CachedSessionHandles {
  cacheKey: string;
  primaryHandle?: FSADirectoryHandle;
  recoveryHandles: Record<string, FSADirectoryHandle>;
  updatedAt: string;
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'cacheKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('No se pudo abrir IndexedDB'));
  });
}

export async function saveCachedHandles(
  scopeKey: string,
  primaryHandle: FSADirectoryHandle | undefined,
  recoveryHandles: Record<string, FSADirectoryHandle>
): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const record: CachedSessionHandles = {
        cacheKey: scopeKey,
        primaryHandle,
        recoveryHandles,
        updatedAt: new Date().toISOString(),
      };
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('No se pudieron guardar los accesos locales'));
    });
    db.close();
  } catch {
    // Ignore local handle caching errors cleanly (cross-device or non-FSA browsers)
  }
}

export async function getCachedHandles(scopeKey: string): Promise<CachedSessionHandles | null> {
  try {
    const db = await openHandleDb();
    const result = await new Promise<CachedSessionHandles | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(scopeKey);
      req.onsuccess = () => resolve((req.result as CachedSessionHandles | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('No se pudieron leer los accesos locales'));
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}

export async function deleteCachedHandles(scopeKey: string): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(scopeKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('No se pudo borrar la caché local'));
    });
    db.close();
  } catch {
    // Ignore cleanup errors
  }
}
