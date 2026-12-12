import { getExtension } from './fsAdapter';
import {
  BandAnalysisResult,
  FileEntryRef,
  FolderOrigin,
  ForensicFinding,
  HealthStatus,
  ImageFormatKind,
  PhotoFileRecord,
  RowProfileBin,
  ScanConfig,
} from './types';

const RAW_TIFF_EXTS = new Set([
  'cr2',
  'nef',
  'arw',
  'dng',
  'orf',
  'rw2',
  'pef',
  'srw',
  'tif',
  'tiff',
  'raf',
]);

const RAW_MP4_EXTS = new Set(['cr3', 'heic', 'heif']);

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(hashBuffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function detectFormat(bytes: Uint8Array, ext: string): ImageFormatKind {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'JPEG';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'PNG';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'WEBP';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'GIF';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'BMP';
  }
  // ISO BMFF / MP4 container (CR3, HEIC, HEIF): 'ftyp' at offset 4..7
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'RAW-MP4';
  }
  // TIFF-based RAW (II 42, MM 42, RW2 II 0x55, ORF II RO/RS)
  if (
    bytes.length >= 8 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && (bytes[2] === 0x2a || bytes[2] === 0x55 || bytes[2] === 0x52)) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return 'RAW-TIFF';
  }

  // Fallback by extension if header is damaged
  if (ext === 'jpg' || ext === 'jpeg') return 'JPEG';
  if (ext === 'png') return 'PNG';
  if (ext === 'webp') return 'WEBP';
  if (ext === 'gif') return 'GIF';
  if (ext === 'bmp') return 'BMP';
  if (RAW_MP4_EXTS.has(ext)) return 'RAW-MP4';
  if (RAW_TIFF_EXTS.has(ext)) return 'RAW-TIFF';
  return 'DESCONOCIDO';
}

function checkJpegEof(bytes: Uint8Array): { soiOk: boolean; eoiOk: boolean; trailingZeros: number } {
  const soiOk = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
  // Walk backwards skipping optional trailing 0x00 / 0xFF padding up to 512 bytes
  let end = bytes.length - 1;
  let trailingZeros = 0;
  const minLimit = Math.max(1, bytes.length - 512);
  while (end > minLimit && (bytes[end] === 0x00 || bytes[end] === 0xff)) {
    if (bytes[end] === 0x00) trailingZeros++;
    end--;
  }
  let eoiOk = false;
  if (end >= 1 && bytes[end - 1] === 0xff && bytes[end] === 0xd9) {
    eoiOk = true;
  } else {
    // Also check last 64 bytes in case of small EXIF/APP trailing block
    const scanStart = Math.max(0, bytes.length - 64);
    for (let i = bytes.length - 2; i >= scanStart; i--) {
      if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
        eoiOk = true;
        break;
      }
    }
  }
  return { soiOk, eoiOk, trailingZeros };
}

function checkPngStructure(bytes: Uint8Array): {
  sigOk: boolean;
  iendOk: boolean;
  headerDims: { width: number; height: number } | null;
} {
  const sigOk =
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;

  let headerDims: { width: number; height: number } | null = null;
  if (
    sigOk &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0 && width < 65536 && height < 65536) {
      headerDims = { width, height };
    }
  }

  // Standard IEND chunk: 00 00 00 00 49 45 4E 44 AE 42 60 82
  let iendOk = false;
  const scanStart = Math.max(0, bytes.length - 64);
  for (let i = bytes.length - 8; i >= scanStart; i--) {
    if (
      bytes[i] === 0x49 &&
      bytes[i + 1] === 0x45 &&
      bytes[i + 2] === 0x4e &&
      bytes[i + 3] === 0x44 &&
      bytes[i + 4] === 0xae &&
      bytes[i + 5] === 0x42 &&
      bytes[i + 6] === 0x60 &&
      bytes[i + 7] === 0x82
    ) {
      iendOk = true;
      break;
    }
  }

  return { sigOk, iendOk, headerDims };
}

function parseJpegHeaderDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) break;
    const len = (bytes[offset] << 8) | bytes[offset + 1];
    if (len < 2 || offset + len > bytes.length) break;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && len >= 7) {
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      if (width > 0 && height > 0) return { width, height };
    }
    offset += len;
  }
  return null;
}

function checkWebpStructure(bytes: Uint8Array): { ok: boolean; detail: string } {
  if (bytes.length < 16) return { ok: false, detail: 'Archivo WebP demasiado corto' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true) + 8;
  if (bytes.length < riffSize) {
    return {
      ok: false,
      detail: `WebP truncado: cabecera declara ${riffSize} B pero el archivo tiene ${bytes.length} B`,
    };
  }
  return { ok: true, detail: 'Contenedor RIFF/WEBP completo' };
}

function checkRawTiffStructure(bytes: Uint8Array): { ok: boolean; detail: string } {
  if (bytes.length < 16) return { ok: false, detail: 'Cabecera TIFF incompleta' };
  const isLE = bytes[0] === 0x49 && bytes[1] === 0x49;
  const isBE = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!isLE && !isBE) {
    return { ok: false, detail: 'Firma de orden de bytes TIFF (II/MM) ausente o corrupta' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(2, isLE);
  const validMagic = magic === 42 || magic === 0x0055 || magic === 0x4f52 || magic === 0x5352;
  if (!validMagic) {
    return { ok: false, detail: `Identificador TIFF inválido (0x${magic.toString(16)})` };
  }
  const ifdOffset = view.getUint32(4, isLE);
  if (ifdOffset < 8 || ifdOffset >= bytes.length) {
    return {
      ok: false,
      detail: `Puntero IFD fuera de rango (${ifdOffset} vs ${bytes.length} B)`,
    };
  }
  return {
    ok: true,
    detail: `Estructura TIFF válida (${isLE ? 'Little-Endian II*' : 'Big-Endian MM*'}, IFD en byte ${ifdOffset})`,
  };
}

function checkRawMp4Structure(bytes: Uint8Array): { ok: boolean; detail: string; brand: string } {
  if (bytes.length < 16) {
    return { ok: false, detail: 'Contenedor ISO BMFF/MP4 demasiado corto', brand: '' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isFtyp =
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  if (!isFtyp) {
    return { ok: false, detail: 'Falta caja inicial ftyp del contenedor MP4/RAW', brand: '' };
  }
  const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).trim();

  // Walk top-level boxes to check container truncation
  let offset = 0;
  let boxCount = 0;
  while (offset + 8 <= bytes.length && boxCount < 128) {
    let size = view.getUint32(offset, false);
    if (size === 1 && offset + 16 <= bytes.length) {
      // 64-bit extended size (read low 32 bits safely if high is 0)
      const hi = view.getUint32(offset + 8, false);
      const lo = view.getUint32(offset + 12, false);
      size = hi === 0 ? lo : bytes.length - offset;
    } else if (size === 0) {
      size = bytes.length - offset;
    }
    if (size < 8 || offset + size > bytes.length) {
      return {
        ok: false,
        detail: `Contenedor MP4/ISO (${brand}) truncado en la caja #${boxCount + 1} (offset ${offset})`,
        brand,
      };
    }
    offset += size;
    boxCount++;
  }

  return {
    ok: true,
    detail: `Contenedor ISO/MP4 íntegro (marca "${brand}", ${boxCount} cajas verificadas)`,
    brand,
  };
}

/**
 * Extracts the largest complete embedded JPEG stream (`FF D8 FF ... FF D9`)
 * inside a RAW TIFF or MP4/CR3 container.
 */
export function extractLargestEmbeddedJpeg(bytes: Uint8Array): ArrayBuffer | null {
  let bestStart = -1;
  let bestEnd = -1;
  let bestLen = 0;

  // Limit search to first 24 MB to keep large RAW files snappy
  const maxScan = Math.min(bytes.length - 4, 24 * 1024 * 1024);

  for (let i = 12; i < maxScan; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      // Verify marker byte after FF D8 FF is a standard JPEG marker (E0..EF, DB, C0, C4)
      const m = bytes[i + 3];
      if (
        (m >= 0xe0 && m <= 0xef) ||
        m === 0xdb ||
        m === 0xc0 ||
        m === 0xc4 ||
        m === 0xfe
      ) {
        // Find matching FF D9 (scan ahead up to 12 MB)
        const searchEnd = Math.min(bytes.length - 1, i + 12 * 1024 * 1024);
        for (let j = i + 4; j < searchEnd; j++) {
          if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
            const candidateLen = j + 2 - i;
            if (candidateLen > bestLen && candidateLen >= 1024) {
              bestLen = candidateLen;
              bestStart = i;
              bestEnd = j + 2;
            }
            // Jump past this embedded JPEG stream
            i = j + 1;
            break;
          }
        }
      }
    }
  }

  if (bestStart >= 0 && bestEnd > bestStart) {
    return bytes.slice(bestStart, bestEnd).buffer;
  }
  return null;
}

async function decodeImageSource(
  blob: Blob
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void } | null> {
  // Prefer createImageBitmap for speed & non-DOM decoding
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to <img> decoding fallback
    }
  }

  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function computeDHashFromCanvas(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  cropTopHalf: boolean
): string {
  const c = document.createElement('canvas');
  c.width = 9;
  c.height = 8;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '0000000000000000';

  const sy = 0;
  const sh = cropTopHalf ? Math.max(4, Math.floor(srcHeight * 0.5)) : srcHeight;
  ctx.drawImage(source, 0, sy, srcWidth, sh, 0, 0, 9, 8);
  const data = ctx.getImageData(0, 0, 9, 8).data;

  const gray = new Float32Array(72);
  for (let i = 0; i < 72; i++) {
    const o = i * 4;
    gray[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  }

  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = gray[y * 9 + x];
      const right = gray[y * 9 + x + 1];
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

function analyzeHorizontalBands(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  minBandPercent: number
): BandAnalysisResult {
  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
  const w = Math.max(24, Math.round(srcWidth * scale));
  const h = Math.max(24, Math.round(srcHeight * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      hasSuspiciousBand: false,
      flatRowPercent: 0,
      largestContiguousPercent: 0,
      bandStartPercent: 0,
      bandEndPercent: 0,
      profile: [],
    };
  }

  ctx.drawImage(source, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const rowMean = new Float32Array(h);
  const rowStd = new Float32Array(h);
  const rowChroma = new Float32Array(h);
  const rowFlat = new Uint8Array(h);

  for (let y = 0; y < h; y++) {
    let sumL = 0;
    let sumL2 = 0;
    let sumChroma = 0;
    const rowStart = y * w * 4;
    for (let x = 0; x < w; x++) {
      const o = rowStart + x * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      sumL += luma;
      sumL2 += luma * luma;
      sumChroma += chroma;
    }
    const mean = sumL / w;
    const variance = Math.max(0, sumL2 / w - mean * mean);
    const std = Math.sqrt(variance);
    const avgChroma = sumChroma / w;

    rowMean[y] = mean;
    rowStd[y] = std;
    rowChroma[y] = avgChroma;

    // A row is flat/gray if horizontal stdDev is tiny AND (low saturation OR ultra-flat solid fill)
    const isGrayOrFlat = (std < 3.5 && avgChroma < 10) || std < 1.3;
    rowFlat[y] = isGrayOrFlat ? 1 : 0;
  }

  // Require consecutive flat rows to also share almost identical luminance (true solid strip, not smooth gradient)
  const solidStripFlag = new Uint8Array(h);
  let flatCount = 0;
  let bestRunLen = 0;
  let bestRunStart = 0;
  let curRunLen = 0;
  let curRunStart = 0;

  for (let y = 0; y < h; y++) {
    const similarToPrev = y === 0 ? true : Math.abs(rowMean[y] - rowMean[y - 1]) < 2.4;
    if (rowFlat[y] === 1 && (curRunLen === 0 || similarToPrev)) {
      if (curRunLen === 0) curRunStart = y;
      curRunLen++;
    } else {
      if (curRunLen > bestRunLen) {
        bestRunLen = curRunLen;
        bestRunStart = curRunStart;
      }
      curRunLen = rowFlat[y] === 1 ? 1 : 0;
      curRunStart = y;
    }
  }
  if (curRunLen > bestRunLen) {
    bestRunLen = curRunLen;
    bestRunStart = curRunStart;
  }

  // Mark rows inside qualifying contiguous runs (>= 6% of height)
  let runStart = 0;
  while (runStart < h) {
    if (rowFlat[runStart] === 0) {
      runStart++;
      continue;
    }
    let runEnd = runStart + 1;
    while (
      runEnd < h &&
      rowFlat[runEnd] === 1 &&
      Math.abs(rowMean[runEnd] - rowMean[runEnd - 1]) < 2.4
    ) {
      runEnd++;
    }
    const runLen = runEnd - runStart;
    if (runLen / h >= 0.06) {
      for (let k = runStart; k < runEnd; k++) {
        solidStripFlag[k] = 1;
        flatCount++;
      }
    }
    runStart = runEnd;
  }

  const flatRowPercent = Math.round((flatCount / h) * 1000) / 10;
  const largestContiguousPercent = Math.round((bestRunLen / h) * 1000) / 10;
  const bandStartPercent = Math.round((bestRunStart / h) * 100);
  const bandEndPercent = Math.round(((bestRunStart + bestRunLen) / h) * 100);

  // Downsample row stats into 48 clean bins for the forensic profile chart
  const bins = 48;
  const profile: RowProfileBin[] = [];
  for (let b = 0; b < bins; b++) {
    const y0 = Math.floor((b / bins) * h);
    const y1 = Math.max(y0 + 1, Math.floor(((b + 1) / bins) * h));
    let mL = 0;
    let mS = 0;
    let mC = 0;
    let flatHits = 0;
    const count = y1 - y0;
    for (let y = y0; y < y1; y++) {
      mL += rowMean[y];
      mS += rowStd[y];
      mC += rowChroma[y];
      flatHits += solidStripFlag[y];
    }
    profile.push({
      yRatio: b / (bins - 1),
      meanLuma: Math.round(mL / count),
      stdDev: Math.round((mS / count) * 10) / 10,
      chroma: Math.round((mC / count) * 10) / 10,
      isFlatBand: flatHits / count >= 0.5,
    });
  }

  const hasSuspiciousBand = largestContiguousPercent >= minBandPercent;

  return {
    hasSuspiciousBand,
    flatRowPercent,
    largestContiguousPercent,
    bandStartPercent,
    bandEndPercent,
    profile,
  };
}

function createThumbnailDataUrl(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number
): string {
  const maxSide = 320;
  const scale = Math.min(1, maxSide / Math.max(srcWidth, srcHeight));
  const w = Math.max(1, Math.round(srcWidth * scale));
  const h = Math.max(1, Math.round(srcHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(source, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.82);
}

export async function analyzePhotoFile(
  entry: FileEntryRef,
  origin: FolderOrigin,
  sourceLabel: string,
  buffer: ArrayBuffer,
  config: ScanConfig
): Promise<PhotoFileRecord> {
  const bytes = new Uint8Array(buffer);
  const ext = getExtension(entry.name);
  const format = detectFormat(bytes, ext);
  const findings: ForensicFinding[] = [];
  const sha256 = await computeSha256Hex(buffer);

  let eofMarkerOk: boolean | null = null;
  let rawContainerOk: boolean | null = null;
  let embeddedPreviewFound: boolean | null = null;
  let decodeBlob: Blob | null = null;
  let fallbackDims: { width: number; height: number } | null = null;

  if (bytes.length < 32) {
    findings.push({
      code: 'FILE_TOO_SMALL',
      severity: 'error',
      label: 'Archivo vacío o truncado',
      detail: `Solo contiene ${bytes.length} bytes.`,
    });
  }

  if (format === 'JPEG') {
    const jpegCheck = checkJpegEof(bytes);
    fallbackDims = parseJpegHeaderDimensions(bytes);
    if (!jpegCheck.soiOk) {
      eofMarkerOk = false;
      findings.push({
        code: 'JPG_NO_SOI',
        severity: 'error',
        label: 'Falta cabecera JPEG (FF D8)',
        detail: 'El inicio del archivo no coincide con una firma JPEG válida.',
      });
    } else if (!jpegCheck.eoiOk) {
      eofMarkerOk = false;
      findings.push({
        code: 'JPG_NO_EOI',
        severity: 'error',
        label: 'Falta fin de archivo JPEG (FF D9)',
        detail: 'El flujo JPEG está truncado antes del marcador de cierre FF D9.',
      });
    } else {
      eofMarkerOk = true;
      findings.push({
        code: 'JPG_OK',
        severity: 'ok',
        label: 'Marcadores JPEG íntegros (FF D8 · FF D9)',
        detail:
          jpegCheck.trailingZeros > 0
            ? `Cierre FF D9 presente (${jpegCheck.trailingZeros} bytes de relleno final).`
            : 'Cabecera y fin de archivo FF D9 verificados.',
      });
    }
    decodeBlob = new Blob([buffer], { type: 'image/jpeg' });
  } else if (format === 'PNG') {
    const pngCheck = checkPngStructure(bytes);
    fallbackDims = pngCheck.headerDims;
    if (!pngCheck.sigOk) {
      eofMarkerOk = false;
      findings.push({
        code: 'PNG_NO_SIG',
        severity: 'error',
        label: 'Firma PNG inválida',
        detail: 'Los primeros 8 bytes no corresponden al encabezado PNG.',
      });
    } else if (!pngCheck.iendOk) {
      eofMarkerOk = false;
      findings.push({
        code: 'PNG_NO_IEND',
        severity: 'error',
        label: 'Falta bloque final PNG (IEND)',
        detail: 'El archivo PNG está incompleto; falta el bloque IEND y su CRC.',
      });
    } else {
      eofMarkerOk = true;
      findings.push({
        code: 'PNG_OK',
        severity: 'ok',
        label: 'Estructura PNG completa (IEND verificado)',
        detail: 'Cabecera PNG y bloque final IEND presentes.',
      });
    }
    decodeBlob = new Blob([buffer], { type: 'image/png' });
  } else if (format === 'WEBP') {
    const webp = checkWebpStructure(bytes);
    eofMarkerOk = webp.ok;
    findings.push({
      code: webp.ok ? 'WEBP_OK' : 'WEBP_TRUNCATED',
      severity: webp.ok ? 'ok' : 'error',
      label: webp.ok ? 'Contenedor WebP completo' : 'WebP truncado',
      detail: webp.detail,
    });
    decodeBlob = new Blob([buffer], { type: 'image/webp' });
  } else if (format === 'RAW-TIFF') {
    const tiff = checkRawTiffStructure(bytes);
    rawContainerOk = tiff.ok;
    findings.push({
      code: tiff.ok ? 'RAW_TIFF_OK' : 'RAW_TIFF_BAD',
      severity: tiff.ok ? 'ok' : 'error',
      label: tiff.ok ? 'Contenedor RAW/TIFF válido' : 'Cabecera RAW/TIFF dañada',
      detail: tiff.detail,
    });

    const embedded = extractLargestEmbeddedJpeg(bytes);
    if (embedded) {
      embeddedPreviewFound = true;
      findings.push({
        code: 'RAW_PREVIEW_OK',
        severity: 'ok',
        label: 'Preview JPEG embebido extraído',
        detail: `Vista previa interna JPEG de ${Math.round(embedded.byteLength / 1024)} KB decodificada.`,
      });
      decodeBlob = new Blob([embedded], { type: 'image/jpeg' });
    } else {
      embeddedPreviewFound = false;
      findings.push({
        code: 'RAW_NO_PREVIEW',
        severity: 'warning',
        label: 'Sin preview JPEG embebido',
        detail: 'No se encontró un flujo JPEG completo (FF D8...FF D9) dentro del RAW.',
      });
      // Attempt native decode anyway (e.g., standard TIFF in Safari or future browsers)
      decodeBlob = new Blob([buffer], { type: 'image/tiff' });
    }
  } else if (format === 'RAW-MP4') {
    const mp4 = checkRawMp4Structure(bytes);
    rawContainerOk = mp4.ok;
    findings.push({
      code: mp4.ok ? 'RAW_MP4_OK' : 'RAW_MP4_BAD',
      severity: mp4.ok ? 'ok' : 'error',
      label: mp4.ok ? 'Contenedor RAW/MP4 (ftyp) válido' : 'Contenedor RAW/MP4 dañado',
      detail: mp4.detail,
    });

    const embedded = extractLargestEmbeddedJpeg(bytes);
    if (embedded) {
      embeddedPreviewFound = true;
      findings.push({
        code: 'RAW_PREVIEW_OK',
        severity: 'ok',
        label: 'Preview JPEG embebido extraído',
        detail: `Vista previa JPEG interna de ${Math.round(embedded.byteLength / 1024)} KB localizada.`,
      });
      decodeBlob = new Blob([embedded], { type: 'image/jpeg' });
    } else {
      embeddedPreviewFound = false;
      findings.push({
        code: 'RAW_NO_PREVIEW',
        severity: 'warning',
        label: 'Sin preview JPEG embebido',
        detail: 'El contenedor ISO/MP4 no expone una vista previa JPEG decodificable.',
      });
      decodeBlob = new Blob([buffer]);
    }
  } else {
    decodeBlob = new Blob([buffer]);
  }

  // Decode visual bitmap
  let decodesOk = false;
  let width = fallbackDims?.width ?? 0;
  let height = fallbackDims?.height ?? 0;
  let dHash: string | null = null;
  let dHashTop: string | null = null;
  let bandAnalysis: BandAnalysisResult | null = null;
  let thumbnailUrl: string | null = null;

  if (decodeBlob) {
    const decoded = await decodeImageSource(decodeBlob);
    if (decoded && decoded.width > 0 && decoded.height > 0) {
      try {
        decodesOk = true;
        width = decoded.width;
        height = decoded.height;
        dHash = computeDHashFromCanvas(decoded.source, width, height, false);
        dHashTop = computeDHashFromCanvas(decoded.source, width, height, true);
        bandAnalysis = analyzeHorizontalBands(
          decoded.source,
          width,
          height,
          config.flatBandMinPercent
        );
        thumbnailUrl = createThumbnailDataUrl(decoded.source, width, height);

        if (bandAnalysis.hasSuspiciousBand) {
          findings.push({
            code: 'FLAT_GRAY_BAND',
            severity: 'warning',
            label: `Franja horizontal plana/gris (${bandAnalysis.largestContiguousPercent}%)`,
            detail: `Detectada banda uniforme entre el ${bandAnalysis.bandStartPercent}% y el ${bandAnalysis.bandEndPercent}% de la altura.`,
          });
        } else {
          findings.push({
            code: 'DECODE_OK',
            severity: 'ok',
            label: 'Decodificación visual sin franjas anómalas',
            detail: `${width} × ${height} px renderizados correctamente.`,
          });
        }
      } finally {
        decoded.cleanup();
      }
    } else {
      decodesOk = false;
      // For RAW containers without embedded preview, if container itself is valid, mark warning rather than hard decode crash
      const isValidRawWithoutPreview =
        (format === 'RAW-TIFF' || format === 'RAW-MP4') && rawContainerOk === true && embeddedPreviewFound === false;
      findings.push({
        code: isValidRawWithoutPreview ? 'RAW_UNPREVIEWABLE' : 'DECODE_FAIL',
        severity: isValidRawWithoutPreview ? 'warning' : 'error',
        label: isValidRawWithoutPreview
          ? 'RAW sin vista previa decodificable en navegador'
          : 'Error al decodificar la imagen',
        detail: isValidRawWithoutPreview
          ? 'El contenedor binario parece válido pero no incluye JPEG embebido para inspección visual.'
          : 'El navegador no pudo renderizar los píxeles de este archivo.',
      });
    }
  }

  // Final health verdict
  const hasError = findings.some((f) => f.severity === 'error');
  const hasWarning = findings.some((f) => f.severity === 'warning');
  let health: HealthStatus = 'sana';
  if (hasError || (!decodesOk && !(rawContainerOk === true && embeddedPreviewFound === false))) {
    health = 'dañada';
  } else if (hasWarning || bandAnalysis?.hasSuspiciousBand) {
    health = 'sospechosa';
  }

  return {
    id: `${origin}:${sourceLabel}:${entry.relativePath}`,
    origin,
    sourceLabel,
    name: entry.name,
    relativePath: entry.relativePath,
    size: entry.size,
    lastModified: entry.lastModified,
    format,
    extension: ext,
    width,
    height,
    decodesOk,
    eofMarkerOk,
    rawContainerOk,
    embeddedPreviewFound,
    health,
    findings,
    bandAnalysis,
    sha256,
    dHash,
    dHashTop,
    thumbnailUrl,
  };
}
