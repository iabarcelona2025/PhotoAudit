import { ExifShotFingerprint, ImageFormatKind } from './types';

function readAsciiSafe(bytes: Uint8Array, start: number, maxLen: number): string {
  const end = Math.min(bytes.length, start + maxLen);
  let out = '';
  for (let i = start; i < end; i++) {
    const ch = bytes[i];
    if (ch === 0) break;
    if (ch >= 32 && ch <= 126) {
      out += String.fromCharCode(ch);
    }
  }
  return out.trim();
}

function parseTiffExifBlock(
  bytes: Uint8Array,
  tiffStart: number,
  tiffLen: number
): ExifShotFingerprint | null {
  if (tiffStart < 0 || tiffLen < 16 || tiffStart + tiffLen > bytes.length) return null;

  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  const isLE = b0 === 0x49 && b1 === 0x49;
  const isBE = b0 === 0x4d && b1 === 0x4d;
  if (!isLE && !isBE) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset + tiffStart, tiffLen);
  const magic = view.getUint16(2, isLE);
  if (magic !== 42 && magic !== 0x55 && magic !== 0x4f52 && magic !== 0x5352) return null;

  const ifd0Offset = view.getUint32(4, isLE);
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiffLen) return null;

  const typeSizes: Record<number, number> = {
    1: 1,
    2: 1,
    3: 2,
    4: 4,
    5: 8,
    7: 1,
    9: 4,
    10: 8,
    13: 4,
  };

  let make = '';
  let model = '';
  let dateTimeOriginal = '';
  let dateTimeDigitized = '';
  let dateTimeFallback = '';
  let subSec = '';
  let exposureTime: number | undefined;
  let fNumber: number | undefined;
  let iso: number | undefined;
  let focalLength: number | undefined;

  const visited = new Set<number>();

  const readStringValue = (count: number, valFieldOff: number): string => {
    if (count <= 0 || count > 256) return '';
    if (count <= 4) {
      return readAsciiSafe(bytes, tiffStart + valFieldOff, count);
    }
    const ptr = view.getUint32(valFieldOff, isLE);
    if (ptr + count > tiffLen) return '';
    return readAsciiSafe(bytes, tiffStart + ptr, count);
  };

  const readRationalValue = (type: number, valFieldOff: number): number | undefined => {
    if (type !== 5 && type !== 10) return undefined;
    const ptr = view.getUint32(valFieldOff, isLE);
    if (ptr + 8 > tiffLen) return undefined;
    const num = type === 5 ? view.getUint32(ptr, isLE) : view.getInt32(ptr, isLE);
    const den = type === 5 ? view.getUint32(ptr + 4, isLE) : view.getInt32(ptr + 4, isLE);
    if (den === 0) return undefined;
    const val = num / den;
    return Number.isFinite(val) && val > 0 ? val : undefined;
  };

  const readShortOrLong = (type: number, count: number, valFieldOff: number): number | undefined => {
    if (count < 1) return undefined;
    if (type === 3) {
      if (count <= 2) return view.getUint16(valFieldOff, isLE);
      const ptr = view.getUint32(valFieldOff, isLE);
      if (ptr + 2 <= tiffLen) return view.getUint16(ptr, isLE);
    } else if (type === 4 || type === 13) {
      if (count === 1) return view.getUint32(valFieldOff, isLE);
      const ptr = view.getUint32(valFieldOff, isLE);
      if (ptr + 4 <= tiffLen) return view.getUint32(ptr, isLE);
    }
    return undefined;
  };

  const walkIfd = (ifdOff: number, depth: number) => {
    if (depth > 3 || visited.has(ifdOff) || ifdOff < 8 || ifdOff + 2 > tiffLen) return;
    visited.add(ifdOff);

    const entryCount = view.getUint16(ifdOff, isLE);
    if (entryCount === 0 || entryCount > 256) return;

    for (let i = 0; i < entryCount; i++) {
      const eOff = ifdOff + 2 + i * 12;
      if (eOff + 12 > tiffLen) break;

      const tag = view.getUint16(eOff, isLE);
      const type = view.getUint16(eOff + 2, isLE);
      const count = view.getUint32(eOff + 4, isLE);
      const valOff = eOff + 8;

      if (!typeSizes[type]) continue;

      if (tag === 0x010f && type === 2 && !make) {
        make = readStringValue(count, valOff);
      } else if (tag === 0x0110 && type === 2 && !model) {
        model = readStringValue(count, valOff);
      } else if (tag === 0x0132 && type === 2 && !dateTimeFallback) {
        dateTimeFallback = readStringValue(count, valOff);
      } else if (tag === 0x9003 && type === 2 && !dateTimeOriginal) {
        dateTimeOriginal = readStringValue(count, valOff);
      } else if (tag === 0x9004 && type === 2 && !dateTimeDigitized) {
        dateTimeDigitized = readStringValue(count, valOff);
      } else if ((tag === 0x9291 || tag === 0x9290) && type === 2 && !subSec) {
        subSec = readStringValue(count, valOff);
      } else if (tag === 0x829a && exposureTime === undefined) {
        exposureTime = readRationalValue(type, valOff);
      } else if (tag === 0x829d && fNumber === undefined) {
        fNumber = readRationalValue(type, valOff);
      } else if (tag === 0x8827 && iso === undefined) {
        const v = readShortOrLong(type, count, valOff);
        if (v && v >= 25 && v <= 1_000_000) iso = v;
      } else if (tag === 0x920a && focalLength === undefined) {
        focalLength = readRationalValue(type, valOff);
      } else if (tag === 0x8769 && (type === 4 || type === 3 || type === 13)) {
        const subOff = readShortOrLong(type, count, valOff);
        if (subOff && subOff >= 8 && subOff + 2 <= tiffLen) {
          walkIfd(subOff, depth + 1);
        }
      }
    }
  };

  walkIfd(ifd0Offset, 0);

  const chosenDate = normalizeExifDate(dateTimeOriginal || dateTimeDigitized || dateTimeFallback);
  if (!chosenDate) return null;

  return {
    dateTimeOriginal: chosenDate,
    subSec: subSec.replace(/[^0-9]/g, '') || undefined,
    make: make.toLowerCase().trim() || undefined,
    model: model.toLowerCase().replace(/\s+/g, ' ').trim() || undefined,
    exposureTime: exposureTime !== undefined ? Math.round(exposureTime * 1_000_000) / 1_000_000 : undefined,
    fNumber: fNumber !== undefined ? Math.round(fNumber * 100) / 100 : undefined,
    iso,
    focalLength: focalLength !== undefined ? Math.round(focalLength * 10) / 10 : undefined,
  };
}

function normalizeExifDate(raw: string): string {
  const m = /(\d{4})[:\-](\d{2})[:\-](\d{2})\s+(\d{2}):(\d{2}):(\d{2})/.exec(raw);
  if (!m) return '';
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const min = Number(m[5]);
  const sec = Number(m[6]);
  if (
    year < 1990 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    min > 59 ||
    sec > 59
  ) {
    return '';
  }
  return `${m[1]}:${m[2]}:${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

export function parseExifDateToLocalMs(exifDate: string | undefined): number | null {
  if (!exifDate) return null;
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(exifDate);
  if (!m) return null;
  const ms = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
    0
  ).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const KNOWN_CAMERA_MAKES = [
  'canon',
  'nikon',
  'sony',
  'fujifilm',
  'olympus',
  'panasonic',
  'pentax',
  'leica',
  'apple',
  'samsung',
  'dji',
  'gopro',
  'hasselblad',
  'sigma',
  'ricoh',
  'kodak',
  'om digital',
];

/**
 * Last-resort raw ASCII scan in the first 512 KB for files whose byte-0 TIFF/JPEG header
 * is corrupted (UNKNOWN_MAGIC_HEADER), rescuing surviving EXIF timestamps and camera brand.
 */
function extractRawAsciiExifFallback(bytes: Uint8Array): ExifShotFingerprint | null {
  const scanLen = Math.min(bytes.length, 512 * 1024);
  if (scanLen < 64) return null;

  let foundDate = '';
  const limit = scanLen - 19;
  for (let i = 0; i <= limit; i++) {
    // Fast-check '19' or '20' followed by two digits and ':' at +4, ':' at +7, ' ' at +10, ':' at +13, ':' at +16
    const b0 = bytes[i];
    if (b0 !== 0x31 && b0 !== 0x32) continue;
    if (
      bytes[i + 4] === 0x3a &&
      bytes[i + 7] === 0x3a &&
      bytes[i + 10] === 0x20 &&
      bytes[i + 13] === 0x3a &&
      bytes[i + 16] === 0x3a
    ) {
      const candidate = readAsciiSafe(bytes, i, 19);
      const norm = normalizeExifDate(candidate);
      if (norm) {
        foundDate = norm;
        break;
      }
    }
  }

  if (!foundDate) return null;

  // Build lowercase printable ASCII extract from first 64 KB to detect surviving camera make
  const metaScanLen = Math.min(bytes.length, 64 * 1024);
  let text = '';
  for (let i = 0; i < metaScanLen; i++) {
    const ch = bytes[i];
    text += ch >= 32 && ch <= 126 ? String.fromCharCode(ch).toLowerCase() : ' ';
  }

  let detectedMake: string | undefined;
  for (const make of KNOWN_CAMERA_MAKES) {
    if (text.includes(make)) {
      detectedMake = make;
      break;
    }
  }

  return {
    dateTimeOriginal: foundDate,
    make: detectedMake,
  };
}

/**
 * Extracts EXIF capture metadata (capture timestamp, subseconds, camera model, exposure settings)
 * from JPEG, RAW-TIFF (CR2/NEF/ARW/DNG/...), PNG, WebP, CR3/HEIC, or partially corrupted files.
 */
export function extractExifShotFingerprint(
  bytes: Uint8Array,
  format: ImageFormatKind
): ExifShotFingerprint | null {
  if (bytes.length < 32) return null;

  // 1. TIFF-based RAW/TIFF: header begins right at byte 0
  if (format === 'RAW-TIFF') {
    const direct = parseTiffExifBlock(bytes, 0, Math.min(bytes.length, 4 * 1024 * 1024));
    if (direct) return direct;
  }

  // 2. JPEG APP1 Exif\0\0 segment
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let off = 2;
    const limit = Math.min(bytes.length, 512 * 1024);
    while (off + 4 < limit) {
      if (bytes[off] !== 0xff) break;
      while (off < limit && bytes[off] === 0xff) off++;
      if (off >= limit) break;
      const marker = bytes[off++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (off + 2 > bytes.length) break;
      const len = (bytes[off] << 8) | bytes[off + 1];
      if (len < 2 || off + len > bytes.length) break;
      if (
        marker === 0xe1 &&
        len >= 16 &&
        bytes[off + 2] === 0x45 && // E
        bytes[off + 3] === 0x78 && // x
        bytes[off + 4] === 0x69 && // i
        bytes[off + 5] === 0x66 && // f
        bytes[off + 6] === 0x00 &&
        bytes[off + 7] === 0x00
      ) {
        const res = parseTiffExifBlock(bytes, off + 8, len - 8);
        if (res) return res;
      }
      off += len;
    }
  }

  // 3. Fallback signature scan in first 512 KB for 'Exif\0\0' followed by II* or MM*
  // Works for PNG eXIf, WebP EXIF, CR3/HEIC, RAF, and partially damaged files
  const scanEnd = Math.min(bytes.length - 20, 512 * 1024);
  for (let i = 0; i < scanEnd; i++) {
    if (
      bytes[i] === 0x45 &&
      bytes[i + 1] === 0x78 &&
      bytes[i + 2] === 0x69 &&
      bytes[i + 3] === 0x66 &&
      bytes[i + 4] === 0x00 &&
      bytes[i + 5] === 0x00
    ) {
      const tStart = i + 6;
      const b0 = bytes[tStart];
      const b1 = bytes[tStart + 1];
      if ((b0 === 0x49 && b1 === 0x49) || (b0 === 0x4d && b1 === 0x4d)) {
        const res = parseTiffExifBlock(bytes, tStart, Math.min(bytes.length - tStart, 256 * 1024));
        if (res) return res;
      }
    }
  }

  // 4. Raw ASCII EXIF rescue when byte-0 TIFF/JPEG header is corrupted (e.g. UNKNOWN_MAGIC_HEADER)
  return extractRawAsciiExifFallback(bytes);
}

/**
 * Extracts embedded JPEG streams (`FF D8 FF ... FF D9`) inside a file
 * (such as EXIF IFD1 160x120 thumbnails or secondary RAW previews), and falls back
 * to truncated `FF D8 FF` slices if no closing `FF D9` survived, for visual recovery
 * when the main image fails to decode.
 */
export function extractFallbackEmbeddedJpegs(bytes: Uint8Array): ArrayBuffer[] {
  const streams: Array<{ start: number; end: number; len: number }> = [];
  const truncatedStarts: number[] = [];
  const maxScan = Math.min(bytes.length - 4, 24 * 1024 * 1024);

  for (let i = 2; i < maxScan; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      const m = bytes[i + 3];
      if (
        (m >= 0xe0 && m <= 0xef) ||
        m === 0xdb ||
        m === 0xc0 ||
        m === 0xc4 ||
        m === 0xfe
      ) {
        let foundEnd = false;
        const searchEnd = Math.min(bytes.length - 1, i + 8 * 1024 * 1024);
        for (let j = i + 4; j < searchEnd; j++) {
          if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
            const len = j + 2 - i;
            if (len >= 512) {
              streams.push({ start: i, end: j + 2, len });
            }
            i = j + 1;
            foundEnd = true;
            break;
          }
        }
        if (!foundEnd && truncatedStarts.length < 3 && i < 8 * 1024 * 1024) {
          truncatedStarts.push(i);
        }
        if (streams.length >= 8) break;
      }
    }
  }

  if (streams.length > 0) {
    // Try larger previews first, then fall back to smaller IFD1 EXIF thumbnails
    streams.sort((a, b) => b.len - a.len);
    return streams.slice(0, 5).map((s) => bytes.slice(s.start, s.end).buffer);
  }

  // Fallback for truncated embedded JPEGs without closing FF D9 (some browsers can still decode partial rows)
  return truncatedStarts.map((start) => {
    const end = Math.min(bytes.length, start + 512 * 1024);
    return bytes.slice(start, end).buffer;
  });
}

/**
 * Computes pure pixel grids from a surviving internal EXIF thumbnail, automatically
 * cropping pure-black horizontal letterbox bars (e.g. 160x120 Canon IFD1 thumbnails
 * wrapping a 3:2 photo) so it compares cleanly against full-frame healthy photos.
 */
export function computeTrimmedThumbPixelGrids(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number
): { pixelLuma16: number[]; pixelRgb8: number[] } {
  const probeW = Math.min(160, Math.max(16, srcWidth));
  const probeH = Math.min(120, Math.max(16, srcHeight));

  let cropTop = 0;
  let cropBottom = srcHeight;

  const cProbe = document.createElement('canvas');
  cProbe.width = probeW;
  cProbe.height = probeH;
  try {
    const pCtx = cProbe.getContext('2d', { willReadFrequently: true });
    if (pCtx) {
      pCtx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, probeW, probeH);
      const data = pCtx.getImageData(0, 0, probeW, probeH).data;
      const isBlackRow = (y: number): boolean => {
        let maxLum = 0;
        let sumLum = 0;
        const rowOff = y * probeW * 4;
        for (let x = 0; x < probeW; x++) {
          const o = rowOff + x * 4;
          const lum = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
          if (lum > maxLum) maxLum = lum;
          sumLum += lum;
        }
        return sumLum / probeW < 6 && maxLum < 16;
      };

      const maxTrim = Math.floor(probeH * 0.22);
      let topRows = 0;
      while (topRows < maxTrim && isBlackRow(topRows)) topRows++;
      let botRows = 0;
      while (botRows < maxTrim && isBlackRow(probeH - 1 - botRows)) botRows++;

      // Only trim symmetric/near-symmetric black letterbox bars (classic 4:3 -> 3:2 EXIF thumbnail padding)
      if (topRows >= 4 && botRows >= 4 && Math.abs(topRows - botRows) <= 4) {
        cropTop = Math.round((topRows / probeH) * srcHeight);
        cropBottom = srcHeight - Math.round((botRows / probeH) * srcHeight);
      }
    }
  } finally {
    cProbe.width = 0;
    cProbe.height = 0;
  }

  const cropH = Math.max(8, cropBottom - cropTop);
  const pixelLuma16: number[] = [];
  const pixelRgb8: number[] = [];

  const c16 = document.createElement('canvas');
  c16.width = 16;
  c16.height = 16;
  try {
    const ctx = c16.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, cropTop, srcWidth, cropH, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      for (let i = 0; i < 256; i++) {
        const o = i * 4;
        pixelLuma16.push(Math.round(0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2]));
      }
    }
  } finally {
    c16.width = 0;
    c16.height = 0;
  }

  const c8 = document.createElement('canvas');
  c8.width = 8;
  c8.height = 8;
  try {
    const ctx = c8.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, cropTop, srcWidth, cropH, 0, 0, 8, 8);
      const data = ctx.getImageData(0, 0, 8, 8).data;
      for (let i = 0; i < 64; i++) {
        const o = i * 4;
        pixelRgb8.push(data[o], data[o + 1], data[o + 2]);
      }
    }
  } finally {
    c8.width = 0;
    c8.height = 0;
  }

  return { pixelLuma16, pixelRgb8 };
}

const CHUNK_SIZE = 4096;
const CHUNK_SAMPLE_OFFSETS = [
  16 * 1024,
  32 * 1024,
  64 * 1024,
  128 * 1024,
  256 * 1024,
  512 * 1024,
  1024 * 1024,
  2 * 1024 * 1024,
  4 * 1024 * 1024,
  6 * 1024 * 1024,
  8 * 1024 * 1024,
  12 * 1024 * 1024,
];

function fnv1a64Hex(bytes: Uint8Array, start: number, len: number): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const end = start + len;
  for (let i = start; i < end; i++) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function isChunkHighEntropy(bytes: Uint8Array, start: number, len: number): boolean {
  const seen = new Uint8Array(256);
  let distinct = 0;
  let zeros = 0;
  let ffs = 0;
  const end = start + len;
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    if (b === 0x00) zeros++;
    else if (b === 0xff) ffs++;
    if (seen[b] === 0) {
      seen[b] = 1;
      distinct++;
    }
  }
  // Reject dead/zeroed/repetitive blocks and static header padding
  if (zeros / len > 0.45 || ffs / len > 0.45) return false;
  return distinct >= 96;
}

/**
 * Computes fast 64-bit hashes of deterministic high-entropy 4 KB blocks deep inside the file
 * (starting at >= 16 KB to stay clear of camera static header tables).
 * Allows exact bit-for-bit identification of partially corrupted files even when undecodable
 * and renamed with a different name and extension.
 */
export function computeBinaryChunkHashes(bytes: Uint8Array): string[] {
  if (bytes.length < 24 * 1024) return [];
  const hashes: string[] = [];

  for (const offset of CHUNK_SAMPLE_OFFSETS) {
    if (offset + CHUNK_SIZE > bytes.length) break;
    if (isChunkHighEntropy(bytes, offset, CHUNK_SIZE)) {
      hashes.push(`${offset}:${fnv1a64Hex(bytes, offset, CHUNK_SIZE)}`);
    }
  }

  return hashes;
}
