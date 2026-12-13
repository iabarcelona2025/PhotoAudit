import {
  DirectoryAdapter,
  FileEntryRef,
  SUPPORTED_IMAGE_EXTENSIONS,
} from './types';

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
  isSameEntry?: (other: FSADirectoryHandle) => Promise<boolean>;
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
  if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
    return false;
  }
  try {
    return window.self === window.top;
  } catch {
    return false;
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

export function sanitizePathSegments(relativePath: string): string[] {
  const raw = relativePath.replace(/\\/g, '/').split('/');
  const clean: string[] = [];
  for (const part of raw) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..') continue;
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

export async function ensureReadPermission(
  handle: FSADirectoryHandle
): Promise<boolean> {
  try {
    if (typeof handle.queryPermission === 'function') {
      const current = await handle.queryPermission({ mode: 'read' });
      if (current === 'granted') return true;
    }
    if (typeof handle.requestPermission === 'function') {
      const next = await handle.requestPermission({ mode: 'read' });
      return next === 'granted';
    }
    return true;
  } catch {
    return false;
  }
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
      'Este navegador no tiene activada la API nativa showDirectoryPicker. Usa el botón principal "Elegir carpeta" (compatible con Brave, Safari, Firefox y Chrome).'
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
      `No se concedieron permisos de lectura/escritura sobre "${handle.name}".`
    );
  }
  return new NativeDirectoryAdapter(handle);
}

/**
 * Universal read-only DirectoryAdapter backed by <input type="file" webkitdirectory />.
 * Works immediately in Brave, Safari, Firefox, Chrome, and Edge without browser flags.
 */
export class BrowserFileListAdapter implements DirectoryAdapter {
  public readonly kind = 'browser_input' as const;
  public readonly canWrite = false;
  public readonly label: string;
  private readonly filesByPath = new Map<string, File>();

  constructor(fileList: FileList) {
    const files = Array.from(fileList);
    const firstRel = files[0]?.webkitRelativePath || '';
    const rootSegment = firstRel.includes('/') ? firstRel.split('/')[0] : 'Carpeta seleccionada';
    this.label = rootSegment;

    for (const file of files) {
      const rawRel = file.webkitRelativePath || file.name;
      // Strip top-level root folder name so relative paths match NativeDirectoryAdapter
      const parts = rawRel.replace(/\\/g, '/').split('/').filter(Boolean);
      const relWithoutRoot =
        parts.length > 1 && parts[0] === rootSegment ? parts.slice(1).join('/') : parts.join('/');
      if (relWithoutRoot) {
        this.filesByPath.set(relWithoutRoot, file);
      }
    }
  }

  async listPhotoFiles(
    skipDirs: string[],
    signal?: AbortSignal
  ): Promise<{ files: FileEntryRef[]; skippedQuarantineCount: number }> {
    const skipSet = new Set(skipDirs.map((s) => s.toLowerCase()));
    const files: FileEntryRef[] = [];
    let skippedQuarantineCount = 0;

    for (const [relativePath, file] of this.filesByPath.entries()) {
      if (signal?.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
      const segments = relativePath.split('/');
      const name = segments[segments.length - 1];

      const insideSkipped = segments
        .slice(0, -1)
        .some((seg) => skipSet.has(seg.toLowerCase()));
      if (insideSkipped) {
        if (isSupportedPhotoName(name)) skippedQuarantineCount++;
        continue;
      }

      if (segments.some((seg) => seg.startsWith('.'))) continue;
      if (!isSupportedPhotoName(name)) continue;

      files.push({
        relativePath,
        name,
        size: file.size,
        lastModified: file.lastModified,
      });
    }

    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'es'));
    return { files, skippedQuarantineCount };
  }

  async readFileBuffer(relativePath: string): Promise<ArrayBuffer> {
    const file = this.filesByPath.get(relativePath);
    if (!file) throw new Error(`Archivo no encontrado: ${relativePath}`);
    return file.arrayBuffer();
  }

  async readFileBlob(relativePath: string): Promise<Blob> {
    const file = this.filesByPath.get(relativePath);
    if (!file) throw new Error(`Archivo no encontrado: ${relativePath}`);
    return file;
  }

  async exists(relativePath: string): Promise<boolean> {
    return this.filesByPath.has(relativePath);
  }

  async writeFileBuffer(): Promise<void> {
    throw new Error('El selector universal funciona en modo solo lectura.');
  }

  async deleteFile(): Promise<void> {
    throw new Error('El selector universal funciona en modo solo lectura.');
  }

  async getFileSize(relativePath: string): Promise<number> {
    const file = this.filesByPath.get(relativePath);
    if (!file) throw new Error(`Archivo no encontrado: ${relativePath}`);
    return file.size;
  }
}

export class NativeDirectoryAdapter implements DirectoryAdapter {
  public readonly kind = 'native' as const;
  public readonly canWrite = true;
  public readonly label: string;
  private readonly root: FSADirectoryHandle;

  constructor(root: FSADirectoryHandle) {
    this.root = root;
    this.label = root.name;
  }

  getRootHandle(): FSADirectoryHandle {
    return this.root;
  }

  async listPhotoFiles(
    skipDirs: string[],
    signal?: AbortSignal
  ): Promise<{ files: FileEntryRef[]; skippedQuarantineCount: number }> {
    const skipSet = new Set(skipDirs.map((s) => s.toLowerCase()));
    const files: FileEntryRef[] = [];
    let skippedQuarantineCount = 0;

    const countRecursive = async (dir: FSADirectoryHandle): Promise<number> => {
      let count = 0;
      for await (const [, entry] of dir.entries()) {
        if (signal?.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
        if (entry.kind === 'directory') {
          count += await countRecursive(entry);
        } else if (isSupportedPhotoName(entry.name)) {
          count += 1;
        }
      }
      return count;
    };

    const walk = async (dir: FSADirectoryHandle, prefix: string) => {
      for await (const [name, entry] of dir.entries()) {
        if (signal?.aborted) throw new DOMException('Escaneo cancelado', 'AbortError');
        if (entry.kind === 'directory') {
          if (skipSet.has(name.toLowerCase())) {
            skippedQuarantineCount += await countRecursive(entry);
            continue;
          }
          if (name.startsWith('.')) continue;
          const nextPrefix = prefix ? `${prefix}/${name}` : name;
          await walk(entry, nextPrefix);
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

    await walk(this.root, '');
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
    const ok = await ensureReadWritePermission(this.root);
    if (!ok) {
      throw new Error(`El navegador denegó el permiso de escritura en "${this.label}".`);
    }
    const { fileHandle } = await this.resolveFileHandle(relativePath, true);
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(new Uint8Array(data));
    } finally {
      await writable.close();
    }
  }

  async deleteFile(relativePath: string): Promise<void> {
    const ok = await ensureReadWritePermission(this.root);
    if (!ok) {
      throw new Error(`El navegador denegó el permiso de escritura en "${this.label}".`);
    }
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

  async isSameDirectory(other: NativeDirectoryAdapter): Promise<boolean> {
    if (this === other) return true;
    try {
      if (typeof this.root.isSameEntry === 'function') {
        return await this.root.isSameEntry(other.root);
      }
    } catch {
      // Ignore permission or browser errors
    }
    return false;
  }
}

export async function isSameDirectoryAdapter(
  a: DirectoryAdapter | null,
  b: DirectoryAdapter | null
): Promise<boolean> {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a instanceof NativeDirectoryAdapter && b instanceof NativeDirectoryAdapter) {
    return a.isSameDirectory(b);
  }
  return false;
}

interface VirtualFileEntry {
  data: ArrayBuffer;
  lastModified: number;
  mimeType: string;
}

export class VirtualDirectoryAdapter implements DirectoryAdapter {
  public readonly kind = 'virtual' as const;
  public readonly canWrite = true;
  public readonly label: string;
  private readonly store = new Map<string, VirtualFileEntry>();

  constructor(
    label: string,
    initialFiles?: Array<{ path: string; data: ArrayBuffer; lastModified?: number; mimeType?: string }>
  ) {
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
    skipDirs: string[],
    signal?: AbortSignal
  ): Promise<{ files: FileEntryRef[]; skippedQuarantineCount: number }> {
    const skipSet = new Set(skipDirs.map((s) => s.toLowerCase()));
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
        if (isSupportedPhotoName(name)) skippedQuarantineCount++;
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
}
