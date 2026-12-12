import {
  DirectoryAdapter,
  FileEntryRef,
  SUPPORTED_IMAGE_EXTENSIONS,
} from './types';

// Local ambient definitions for File System Access API so strict TypeScript compiles cleanly
export interface FSAFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: BufferSource | Blob | string): Promise<void>;
    close(): Promise<void>;
  }>;
}

export interface FSADirectoryHandle {
  kind: 'directory';
  name: string;
  entries(): AsyncIterableIterator<[string, FSAFileHandle | FSADirectoryHandle]>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FSADirectoryHandle>;
  getFileHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FSAFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  queryPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      id?: string;
      mode?: 'read' | 'readwrite';
      startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
    }) => Promise<FSADirectoryHandle>;
  }
}

export function supportsDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export function isEmbeddedIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0 || idx === filename.length - 1) return '';
  return filename.slice(idx + 1).toLowerCase();
}

export function isSupportedPhotoName(filename: string): boolean {
  if (!filename || filename.startsWith('.')) return false;
  return SUPPORTED_IMAGE_EXTENSIONS.has(getExtension(filename));
}

/**
 * Sanitizes a relative POSIX path into safe path segments,
 * preventing traversal (`..`, `.`, empty segments, or backslashes).
 */
export function sanitizePathSegments(relativePath: string): string[] {
  const raw = relativePath.replace(/\\/g, '/').split('/');
  const clean: string[] = [];
  for (const part of raw) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..') {
      continue;
    }
    // Strip control chars and unsafe characters while keeping Spanish accents & standard names
    const safe = trimmed.replace(/[<>:"|?*\x00-\x1f]/g, '_');
    if (safe) clean.push(safe);
  }
  if (clean.length === 0) {
    throw new Error(`Ruta inválida o vacía: "${relativePath}"`);
  }
  return clean;
}

export function joinSafePath(...parts: string[]): string {
  return parts
    .flatMap((p) => sanitizePathSegments(p))
    .join('/');
}

export async function ensureReadWritePermission(
  handle: FSADirectoryHandle
): Promise<boolean> {
  try {
    if (typeof handle.queryPermission === 'function') {
      const current = await handle.queryPermission({ mode: 'readwrite' });
      if (current === 'granted') return true;
    }
    if (typeof handle.requestPermission === 'function') {
      const next = await handle.requestPermission({ mode: 'readwrite' });
      return next === 'granted';
    }
    return true;
  } catch {
    return false;
  }
}

export async function pickNativeDirectory(
  pickerId: string
): Promise<NativeDirectoryAdapter> {
  if (!supportsDirectoryPicker() || !window.showDirectoryPicker) {
    throw new Error(
      'Este navegador no soporta File System Access API (showDirectoryPicker). Usa Chrome o Edge en escritorio, o prueba con el modo de simulación.'
    );
  }
  const handle = await window.showDirectoryPicker({
    id: pickerId,
    mode: 'readwrite',
    startIn: 'pictures',
  });
  const granted = await ensureReadWritePermission(handle);
  if (!granted) {
    throw new Error(
      `No se concedieron permisos de lectura/escritura sobre la carpeta "${handle.name}".`
    );
  }
  return new NativeDirectoryAdapter(handle);
}

export class NativeDirectoryAdapter implements DirectoryAdapter {
  public readonly kind = 'native' as const;
  public readonly label: string;
  private readonly root: FSADirectoryHandle;

  constructor(root: FSADirectoryHandle) {
    this.root = root;
    this.label = root.name;
  }

  async listPhotoFiles(
    skipTopDirs: string[],
    signal?: AbortSignal
  ): Promise<{ files: FileEntryRef[]; skippedQuarantineCount: number }> {
    const skipSet = new Set(skipTopDirs.map((s) => s.toLowerCase()));
    const files: FileEntryRef[] = [];
    let skippedQuarantineCount = 0;

    const countFilesRecursive = async (dir: FSADirectoryHandle): Promise<number> => {
      let count = 0;
      for await (const [, entry] of dir.entries()) {
        if (signal?.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
        if (entry.kind === 'directory') {
          count += await countFilesRecursive(entry);
        } else if (isSupportedPhotoName(entry.name)) {
          count += 1;
        }
      }
      return count;
    };

    const walk = async (dir: FSADirectoryHandle, prefix: string, depth: number) => {
      for await (const [name, entry] of dir.entries()) {
        if (signal?.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');

        if (entry.kind === 'directory') {
          // Always skip quarantine folders at root (or matching exact folder name anywhere)
          if (skipSet.has(name.toLowerCase())) {
            skippedQuarantineCount += await countFilesRecursive(entry);
            continue;
          }
          if (depth === 0 && name.startsWith('.')) {
            continue;
          }
          const nextPrefix = prefix ? `${prefix}/${name}` : name;
          await walk(entry, nextPrefix, depth + 1);
        } else if (isSupportedPhotoName(name)) {
          const file = await entry.getFile();
          const relativePath = prefix ? `${prefix}/${name}` : name;
          files.push({
            relativePath,
            name,
            size: file.size,
            lastModified: file.lastModified,
          });
        }
      }
    };

    await walk(this.root, '', 0);
    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'es'));
    return { files, skippedQuarantineCount };
  }

  private async resolveFileHandle(
    relativePath: string,
    create: boolean
  ): Promise<{ parent: FSADirectoryHandle; fileHandle: FSAFileHandle; fileName: string }> {
    const segments = sanitizePathSegments(relativePath);
    const fileName = segments[segments.length - 1];
    let dir = this.root;
    for (let i = 0; i < segments.length - 1; i++) {
      dir = await dir.getDirectoryHandle(segments[i], { create });
    }
    const fileHandle = await dir.getFileHandle(fileName, { create });
    return { parent: dir, fileHandle, fileName };
  }

  async readFileBuffer(relativePath: string): Promise<ArrayBuffer> {
    const { fileHandle } = await this.resolveFileHandle(relativePath, false);
    const file = await fileHandle.getFile();
    return file.arrayBuffer();
  }

  async readFileBlob(relativePath: string): Promise<Blob> {
    const { fileHandle } = await this.resolveFileHandle(relativePath, false);
    return fileHandle.getFile();
  }

  async exists(relativePath: string): Promise<boolean> {
    try {
      await this.resolveFileHandle(relativePath, false);
      return true;
    } catch {
      return false;
    }
  }

  async writeFileBuffer(relativePath: string, data: ArrayBuffer): Promise<void> {
    const { fileHandle } = await this.resolveFileHandle(relativePath, true);
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(new Uint8Array(data));
    } finally {
      await writable.close();
    }
  }

  async deleteFile(relativePath: string): Promise<void> {
    const segments = sanitizePathSegments(relativePath);
    const fileName = segments[segments.length - 1];
    let dir = this.root;
    for (let i = 0; i < segments.length - 1; i++) {
      dir = await dir.getDirectoryHandle(segments[i], { create: false });
    }
    await dir.removeEntry(fileName);
  }

  async getFileSize(relativePath: string): Promise<number> {
    const { fileHandle } = await this.resolveFileHandle(relativePath, false);
    const file = await fileHandle.getFile();
    return file.size;
  }
}

interface VirtualFileEntry {
  data: ArrayBuffer;
  lastModified: number;
  mimeType: string;
}

/**
 * In-memory DirectoryAdapter implementing the exact same contract as NativeDirectoryAdapter,
 * enabling realistic binary testing of quarantine moves, rescans, and corruption checks.
 */
export class VirtualDirectoryAdapter implements DirectoryAdapter {
  public readonly kind = 'virtual' as const;
  public readonly label: string;
  private readonly store = new Map<string, VirtualFileEntry>();

  constructor(label: string, initialFiles?: Array<{ path: string; data: ArrayBuffer; lastModified?: number; mimeType?: string }>) {
    this.label = label;
    if (initialFiles) {
      for (const f of initialFiles) {
        const clean = joinSafePath(f.path);
        this.store.set(clean, {
          data: f.data.slice(0),
          lastModified: f.lastModified ?? Date.now(),
          mimeType: f.mimeType ?? 'application/octet-stream',
        });
      }
    }
  }

  async listPhotoFiles(
    skipTopDirs: string[],
    signal?: AbortSignal
  ): Promise<{ files: FileEntryRef[]; skippedQuarantineCount: number }> {
    const skipSet = new Set(skipTopDirs.map((s) => s.toLowerCase()));
    const files: FileEntryRef[] = [];
    let skippedQuarantineCount = 0;

    for (const [relativePath, entry] of this.store.entries()) {
      if (signal?.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
      const segments = relativePath.split('/');
      const name = segments[segments.length - 1];
      const insideSkipped = segments
        .slice(0, -1)
        .some((seg) => skipSet.has(seg.toLowerCase()));

      if (insideSkipped) {
        if (isSupportedPhotoName(name)) {
          skippedQuarantineCount += 1;
        }
        continue;
      }

      if (!isSupportedPhotoName(name)) continue;

      files.push({
        relativePath,
        name,
        size: entry.data.byteLength,
        lastModified: entry.lastModified,
      });
    }

    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'es'));
    return { files, skippedQuarantineCount };
  }

  async readFileBuffer(relativePath: string): Promise<ArrayBuffer> {
    const key = joinSafePath(relativePath);
    const entry = this.store.get(key);
    if (!entry) throw new Error(`Archivo no encontrado: ${relativePath}`);
    return entry.data.slice(0);
  }

  async readFileBlob(relativePath: string): Promise<Blob> {
    const key = joinSafePath(relativePath);
    const entry = this.store.get(key);
    if (!entry) throw new Error(`Archivo no encontrado: ${relativePath}`);
    return new Blob([entry.data], { type: entry.mimeType });
  }

  async exists(relativePath: string): Promise<boolean> {
    return this.store.has(joinSafePath(relativePath));
  }

  async writeFileBuffer(relativePath: string, data: ArrayBuffer): Promise<void> {
    const key = joinSafePath(relativePath);
    const ext = getExtension(key);
    const mimeType =
      ext === 'png'
        ? 'image/png'
        : ext === 'webp'
          ? 'image/webp'
          : 'image/jpeg';
    this.store.set(key, {
      data: data.slice(0),
      lastModified: Date.now(),
      mimeType,
    });
  }

  async deleteFile(relativePath: string): Promise<void> {
    this.store.delete(joinSafePath(relativePath));
  }

  async getFileSize(relativePath: string): Promise<number> {
    const key = joinSafePath(relativePath);
    const entry = this.store.get(key);
    if (!entry) throw new Error(`Archivo no encontrado: ${relativePath}`);
    return entry.data.byteLength;
  }

  /** Helper for inspecting quarantine contents in simulation mode */
  listAllPaths(): string[] {
    return Array.from(this.store.keys()).sort((a, b) => a.localeCompare(b, 'es'));
  }
}
