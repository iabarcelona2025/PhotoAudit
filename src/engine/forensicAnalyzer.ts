import { getExtension } from './fsAdapter';
import {
  computeBinaryChunkHashes,
  computeTrimmedThumbPixelGrids,
  extractExifShotFingerprint,
  extractFallbackEmbeddedJpegs,
} from './forensicFingerprints';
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
]);

const RAW_MP4_EXTS = new Set(['cr3', 'heic', 'heif']);

// Precomputed IEEE 802.3 CRC-32 lookup table for exact PNG chunk validation
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array, start: number, length: number): number {
  let crc = 0xffffffff;
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(hashBuffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  const end = Math.min(bytes.length, start + len);
  let out = '';
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function expectedFormatFromExtension(ext: string): ImageFormatKind {
  if (ext === 'jpg' || ext === 'jpeg') return 'JPEG';
  if (ext === 'png') return 'PNG';
  if (ext === 'webp') return 'WEBP';
  if (ext === 'gif') return 'GIF';
  if (ext === 'bmp') return 'BMP';
  if (ext === 'raf') return 'RAW-RAF';
  if (RAW_MP4_EXTS.has(ext)) return 'RAW-MP4';
  if (RAW_TIFF_EXTS.has(ext)) return 'RAW-TIFF';
  return 'DESCONOCIDO';
}

function detectMagicFormat(bytes: Uint8Array): ImageFormatKind | null {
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
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'GIF';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'BMP';
  }
  if (bytes.length >= 16 && readAscii(bytes, 0, 15) === 'FUJIFILMCCD-RAW') {
    return 'RAW-RAF';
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
    ((bytes[0] === 0x49 &&
      bytes[1] === 0x49 &&
      (bytes[2] === 0x2a || bytes[2] === 0x55 || bytes[2] === 0x52)) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return 'RAW-TIFF';
  }
  return null;
}

/**
 * Checks if a file is overwhelmingly filled with a single repeated dead byte (0x00 or 0xFF),
 * typical of wiped/recovered bad disk sectors.
 */
function checkConstantFillFile(bytes: Uint8Array): { isDead: boolean; fillByte: number } {
  if (bytes.length < 64) return { isDead: false, fillByte: 0 };
  const sampleTarget = Math.min(bytes.length, 65536);
  const step = Math.max(1, Math.floor(bytes.length / sampleTarget));
  let zeroCount = 0;
  let ffCount = 0;
  let sampled = 0;
  for (let i = 0; i < bytes.length; i += step) {
    const b = bytes[i];
    if (b === 0x00) zeroCount++;
    else if (b === 0xff) ffCount++;
    sampled++;
  }
  if (zeroCount / sampled >= 0.98) return { isDead: true, fillByte: 0x00 };
  if (ffCount / sampled >= 0.98) return { isDead: true, fillByte: 0xff };
  return { isDead: false, fillByte: 0 };
}

/**
 * Known vendor/camera extension tags whose non-standard offsets or internal layouts
 * should not trigger false-positive out-of-bounds warnings on healthy camera files.
 */
const EXIF_VENDOR_QUIRK_TAGS = new Set<number>([
  0x927c, // MakerNote (Nikon/Canon/Sony/Fuji often use internal relative offsets)
  0xea1c, // Microsoft Windows XML/EXIF Padding
  0xc4a5, // Epson PrintIM
  0x02bc, // Embedded XMP packet inside TIFF
  0x8649, // Photoshop ImageSourceData
]);

/** Standard ASCII EXIF tags whose values should never contain binary control corruption */
const EXIF_ASCII_SANITY_TAGS = new Set<number>([
  0x010f, // Make
  0x0110, // Model
  0x0131, // Software
  0x0132, // DateTime
  0x9003, // DateTimeOriginal
  0x9004, // DateTimeDigitized
]);

/**
 * Validates a TIFF-formatted EXIF payload (used by JPEG APP1, PNG eXIf, and WebP EXIF).
 * Walks IFD0, ExifIFD (0x8769), GPS IFD (0x8825), Interop IFD (0xA005), and IFD1 (thumbnail)
 * with cycle protection, strict segment-bound verification, vendor-quirk whitelisting,
 * zeroed-table detection, orientation range validation, and ASCII control-byte sanity checks.
 */
function validateExifTiffPayload(
  bytes: Uint8Array,
  tiffStart: number,
  tiffLen: number
): { ok: boolean; severity: 'warning' | 'error'; detail: string; entryCount: number } {
  if (tiffLen < 8 || tiffStart + tiffLen > bytes.length) {
    return {
      ok: false,
      severity: 'error',
      detail: `Cabecera TIFF de metadatos EXIF truncada (${tiffLen} B).`,
      entryCount: 0,
    };
  }

  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  const isLE = b0 === 0x49 && b1 === 0x49;
  const isBE = b0 === 0x4d && b1 === 0x4d;
  if (!isLE && !isBE) {
    return {
      ok: false,
      severity: 'error',
      detail: `Orden de bytes EXIF inválido (0x${b0.toString(16).padStart(2, '0')}${b1
        .toString(16)
        .padStart(2, '0')} en lugar de II/MM).`,
      entryCount: 0,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset + tiffStart, tiffLen);
  const magic = view.getUint16(2, isLE);
  if (magic !== 42) {
    return {
      ok: false,
      severity: 'error',
      detail: `Identificador TIFF en EXIF corrupto (valor ${magic}, se esperaba 42).`,
      entryCount: 0,
    };
  }

  const ifd0Offset = view.getUint32(4, isLE);
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiffLen) {
    return {
      ok: false,
      severity: 'error',
      detail: `Puntero IFD0 de metadatos EXIF fuera de rango (offset ${ifd0Offset} en bloque de ${tiffLen} B).`,
      entryCount: 0,
    };
  }

  const typeSizeTable: Record<number, number> = {
    1: 1, // BYTE
    2: 1, // ASCII
    3: 2, // SHORT
    4: 4, // LONG
    5: 8, // RATIONAL
    6: 1, // SBYTE
    7: 1, // UNDEFINED
    8: 2, // SSHORT
    9: 4, // SLONG
    10: 8, // SRATIONAL
    11: 4, // FLOAT
    12: 8, // DOUBLE
    13: 4, // IFD pointer
  };

  const visitedIfds = new Set<number>();
  let totalEntries = 0;
  let invalidTypes = 0;
  let outOfBoundsValues = 0;
  let asciiControlErrors = 0;
  let invalidOrientation = false;
  let firstWarningDetail = '';

  const checkAsciiBytes = (offsetInTiff: number, count: number): boolean => {
    const checkLen = Math.min(count, 64);
    for (let k = 0; k < checkLen; k++) {
      const ch = bytes[tiffStart + offsetInTiff + k];
      if (ch === 0x00) break; // NUL terminator ends ASCII string cleanly
      if ((ch >= 0x01 && ch <= 0x08) || ch === 0x0b || ch === 0x0c || (ch >= 0x0e && ch <= 0x1f) || ch === 0x7f) {
        return false;
      }
    }
    return true;
  };

  const inspectIfd = (
    ifdOffset: number,
    ifdName: string,
    depth: number
  ): { fatalDetail: string | null; nextIfdOffset: number } => {
    if (depth > 3) return { fatalDetail: null, nextIfdOffset: 0 };
    if (visitedIfds.has(ifdOffset)) {
      return {
        fatalDetail: `Bucle infinito detectado en los punteros de metadatos EXIF (${ifdName} en offset ${ifdOffset}).`,
        nextIfdOffset: 0,
      };
    }
    if (ifdOffset < 8 || ifdOffset + 2 > tiffLen) {
      return {
        fatalDetail: `Puntero ${ifdName} de metadatos EXIF fuera de rango (offset ${ifdOffset} en bloque de ${tiffLen} B).`,
        nextIfdOffset: 0,
      };
    }
    visitedIfds.add(ifdOffset);

    const entryCount = view.getUint16(ifdOffset, isLE);
    if (entryCount > 512) {
      return {
        fatalDetail: `Número de etiquetas EXIF anómalo en ${ifdName} (${entryCount} entradas).`,
        nextIfdOffset: 0,
      };
    }

    const tableEnd = ifdOffset + 2 + entryCount * 12;
    if (tableEnd > tiffLen) {
      return {
        fatalDetail: `Tabla ${ifdName} de metadatos EXIF truncada (${entryCount} etiquetas requieren hasta byte ${tableEnd}, bloque de ${tiffLen} B).`,
        nextIfdOffset: 0,
      };
    }

    totalEntries += entryCount;
    let zeroedEntries = 0;
    let subExifPtr = 0;
    let subGpsPtr = 0;
    let subInteropPtr = 0;
    let thumbOffset = -1;
    let thumbLen = -1;

    for (let i = 0; i < entryCount; i++) {
      const eOff = ifdOffset + 2 + i * 12;
      const tag = view.getUint16(eOff, isLE);
      const tagType = view.getUint16(eOff + 2, isLE);
      const count = view.getUint32(eOff + 4, isLE);

      if (tag === 0x0000 && tagType === 0 && count === 0) {
        zeroedEntries++;
        continue;
      }

      const typeSize = typeSizeTable[tagType];
      if (!typeSize) {
        invalidTypes++;
        if (!firstWarningDetail) {
          firstWarningDetail = `Etiqueta 0x${tag.toString(16).toUpperCase()} en ${ifdName} con tipo TIFF inválido (${tagType}).`;
        }
        continue;
      }

      const byteSize = count * typeSize;
      // Guard against 32-bit overflow or impossible tag sizes
      if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
        outOfBoundsValues++;
        if (!firstWarningDetail) {
          firstWarningDetail = `Etiqueta 0x${tag.toString(16).toUpperCase()} en ${ifdName} declara tamaño corrupto (${count} elementos).`;
        }
        continue;
      }

      const isVendorQuirk = EXIF_VENDOR_QUIRK_TAGS.has(tag);

      if (byteSize > 4) {
        const valueOffset = view.getUint32(eOff + 8, isLE);
        if (valueOffset < 8 || valueOffset + byteSize > tiffLen) {
          if (!isVendorQuirk) {
            outOfBoundsValues++;
            if (!firstWarningDetail) {
              firstWarningDetail = `Etiqueta EXIF 0x${tag.toString(16).toUpperCase()} en ${ifdName} apunta fuera del bloque (${valueOffset}+${byteSize} B > ${tiffLen} B).`;
            }
          }
        } else if (tagType === 2 && EXIF_ASCII_SANITY_TAGS.has(tag) && count > 0) {
          if (!checkAsciiBytes(valueOffset, count)) {
            asciiControlErrors++;
            if (!firstWarningDetail) {
              firstWarningDetail = `Campo de texto EXIF 0x${tag.toString(16).toUpperCase()} en ${ifdName} contiene bytes binarios corruptos.`;
            }
          }
        }
      } else {
        // Inline value (<= 4 bytes)
        if (tagType === 2 && EXIF_ASCII_SANITY_TAGS.has(tag) && count > 0) {
          if (!checkAsciiBytes(eOff + 8, count)) {
            asciiControlErrors++;
          }
        }

        const inlineVal =
          tagType === 3 && count === 1
            ? view.getUint16(eOff + 8, isLE)
            : (tagType === 4 || tagType === 13) && count === 1
              ? view.getUint32(eOff + 8, isLE)
              : -1;

        if (ifdName === 'IFD0' && tag === 0x0112 && inlineVal >= 0) {
          if (inlineVal < 1 || inlineVal > 8) {
            invalidOrientation = true;
            if (!firstWarningDetail) {
              firstWarningDetail = `Etiqueta EXIF Orientation inválida (valor ${inlineVal}, rango válido 1–8).`;
            }
          }
        }
        if (ifdName === 'IFD0' && tag === 0x8769 && inlineVal > 0) subExifPtr = inlineVal;
        if (ifdName === 'IFD0' && tag === 0x8825 && inlineVal > 0) subGpsPtr = inlineVal;
        if (ifdName === 'ExifIFD' && tag === 0xa005 && inlineVal > 0) subInteropPtr = inlineVal;
        if (ifdName === 'IFD1' && tag === 0x0201 && inlineVal > 0) thumbOffset = inlineVal;
        if (ifdName === 'IFD1' && tag === 0x0202 && inlineVal > 0) thumbLen = inlineVal;
      }
    }

    if (zeroedEntries >= 2 || (entryCount > 0 && zeroedEntries === entryCount)) {
      return {
        fatalDetail: `Tabla ${ifdName} de metadatos EXIF con ${zeroedEntries} entradas puestas a cero (corrupción de cabecera).`,
        nextIfdOffset: 0,
      };
    }

    if (ifdName === 'IFD1' && thumbOffset > 0 && thumbLen > 0) {
      if (thumbOffset < 8 || thumbOffset + thumbLen > tiffLen) {
        return {
          fatalDetail: `Miniatura embebida en IFD1 de EXIF truncada (offset ${thumbOffset} + ${thumbLen} B supera ${tiffLen} B).`,
          nextIfdOffset: 0,
        };
      }
    }

    // Recursively validate standard sub-IFDs referenced from IFD0 / ExifIFD
    if (subExifPtr > 0) {
      const subRes = inspectIfd(subExifPtr, 'ExifIFD', depth + 1);
      if (subRes.fatalDetail) return subRes;
    }
    if (subGpsPtr > 0) {
      const subRes = inspectIfd(subGpsPtr, 'GPS-IFD', depth + 1);
      if (subRes.fatalDetail) return subRes;
    }
    if (subInteropPtr > 0) {
      const subRes = inspectIfd(subInteropPtr, 'InteropIFD', depth + 1);
      if (subRes.fatalDetail) return subRes;
    }

    const nextIfdOffset = tableEnd + 4 <= tiffLen ? view.getUint32(tableEnd, isLE) : 0;
    return { fatalDetail: null, nextIfdOffset };
  };

  const ifd0Res = inspectIfd(ifd0Offset, 'IFD0', 0);
  if (ifd0Res.fatalDetail) {
    return {
      ok: false,
      severity: 'error',
      detail: ifd0Res.fatalDetail,
      entryCount: totalEntries,
    };
  }

  // Validate IFD1 (thumbnail directory) if linked from IFD0
  if (ifd0Res.nextIfdOffset > 0) {
    if (ifd0Res.nextIfdOffset < 8 || ifd0Res.nextIfdOffset + 2 > tiffLen) {
      return {
        ok: false,
        severity: 'error',
        detail: `Puntero IFD1 de metadatos EXIF fuera de rango (offset ${ifd0Res.nextIfdOffset} en bloque de ${tiffLen} B).`,
        entryCount: totalEntries,
      };
    }
    const ifd1Res = inspectIfd(ifd0Res.nextIfdOffset, 'IFD1', 1);
    if (ifd1Res.fatalDetail) {
      return {
        ok: false,
        severity: 'error',
        detail: ifd1Res.fatalDetail,
        entryCount: totalEntries,
      };
    }
  }

  const totalTagAnomalies = invalidTypes + outOfBoundsValues + asciiControlErrors;
  if (totalTagAnomalies >= 3) {
    return {
      ok: false,
      severity: 'error',
      detail: `Metadatos EXIF gravemente corruptos (${invalidTypes} tipos inválidos, ${outOfBoundsValues} punteros fuera de rango${
        asciiControlErrors > 0 ? `, ${asciiControlErrors} cadenas binarias` : ''
      }). ${firstWarningDetail}`,
      entryCount: totalEntries,
    };
  }
  if (invalidTypes > 0) {
    return {
      ok: false,
      severity: 'warning',
      detail: `Metadatos EXIF con ${invalidTypes} tipo(s) de etiqueta TIFF inválidos. ${firstWarningDetail}`,
      entryCount: totalEntries,
    };
  }
  if (outOfBoundsValues > 0) {
    return {
      ok: false,
      severity: 'warning',
      detail: `Metadatos EXIF con ${outOfBoundsValues} puntero(s) de valor fuera de los límites del segmento. ${firstWarningDetail}`,
      entryCount: totalEntries,
    };
  }
  if (asciiControlErrors > 0 || invalidOrientation) {
    return {
      ok: false,
      severity: 'warning',
      detail: firstWarningDetail || 'Valores anómalos detectados en etiquetas EXIF estándar.',
      entryCount: totalEntries,
    };
  }

  return {
    ok: true,
    severity: 'warning',
    detail: `Cabecera EXIF íntegra (${isLE ? 'II' : 'MM'}, ${totalEntries} etiquetas verificadas en ${visitedIfds.size} IFD).`,
    entryCount: totalEntries,
  };
}

function validateXmpPayload(
  bytes: Uint8Array,
  start: number,
  len: number
): { ok: boolean; detail: string } {
  if (len < 16 || start + len > bytes.length) {
    return { ok: false, detail: 'Segmento de metadatos XMP demasiado corto o truncado.' };
  }
  const inspectLen = Math.min(len, 4096);
  const head = readAscii(bytes, start, inspectLen);
  const headLower = head.toLowerCase();
  let nullBytes = 0;
  let badCtrlBytes = 0;
  for (let i = 0; i < inspectLen; i++) {
    const b = bytes[start + i];
    if (b === 0x00) {
      nullBytes++;
    } else if ((b >= 0x01 && b <= 0x08) || b === 0x0b || b === 0x0c || (b >= 0x0e && b <= 0x1f)) {
      badCtrlBytes++;
    }
  }
  if (nullBytes > inspectLen * 0.25) {
    return { ok: false, detail: 'Metadatos XMP rellenos de bytes nulos o corruptos.' };
  }
  if (badCtrlBytes >= 4) {
    return {
      ok: false,
      detail: `Metadatos XMP contienen ${badCtrlBytes} bytes de control binarios inválidos dentro del XML.`,
    };
  }
  if (
    !headLower.includes('<') ||
    (!headLower.includes('xmp') && !headLower.includes('rdf') && !headLower.includes('<?xpacket'))
  ) {
    return { ok: false, detail: 'Cabecera XMP sin estructura XML/RDF reconocible.' };
  }

  // Check tail of full XMP payload to catch truncated XML packets
  const tailLen = Math.min(len, 1024);
  const tailLower = readAscii(bytes, start + len - tailLen, tailLen).toLowerCase();
  const hasOpeningWrapper =
    headLower.includes('<x:xmpmeta') || headLower.includes('<rdf:rdf') || headLower.includes('<?xpacket begin');
  const hasClosingWrapper =
    tailLower.includes('</x:xmpmeta>') ||
    tailLower.includes('</rdf:rdf>') ||
    tailLower.includes('<?xpacket end');
  if (hasOpeningWrapper && !hasClosingWrapper) {
    return {
      ok: false,
      detail: 'Paquete XML de metadatos XMP truncado (falta la etiqueta de cierre).',
    };
  }

  return { ok: true, detail: 'Estructura XML de metadatos XMP válida.' };
}

function validateIccChunk(
  bytes: Uint8Array,
  segStart: number,
  segLen: number
): { ok: boolean; seq: number; total: number; detail: string } {
  // After "ICC_PROFILE\0" (12 bytes): byte 12 = seqNo (1..N), byte 13 = totalChunks
  if (segLen < 14 || segStart + segLen > bytes.length) {
    return { ok: false, seq: 0, total: 0, detail: 'Cabecera de perfil de color ICC truncada.' };
  }
  const seq = bytes[segStart + 12];
  const total = bytes[segStart + 13];
  if (seq === 0 || total === 0 || seq > total) {
    return {
      ok: false,
      seq,
      total,
      detail: `Secuencia de perfil ICC inválida (bloque ${seq}/${total}).`,
    };
  }
  const iccDataStart = segStart + 14;
  const iccDataLen = segLen - 14;
  if (seq === 1) {
    if (total === 1 && iccDataLen < 128) {
      return {
        ok: false,
        seq,
        total,
        detail: `Cabecera ICC incompleta (${iccDataLen} B; el estándar requiere al menos 128 B).`,
      };
    }
    if (iccDataLen >= 40) {
      const sig = readAscii(bytes, iccDataStart + 36, 4);
      if (sig !== 'acsp') {
        return {
          ok: false,
          seq,
          total,
          detail: `Firma de perfil ICC corrupta ("${sig.replace(/[^\x20-\x7e]/g, '?')}" en lugar de "acsp").`,
        };
      }
      const iccView = new DataView(bytes.buffer, bytes.byteOffset + iccDataStart, iccDataLen);
      const declaredSize = iccView.getUint32(0, false);
      if (declaredSize < 128) {
        return {
          ok: false,
          seq,
          total,
          detail: `Tamaño declarado en cabecera ICC inválido (${declaredSize} B).`,
        };
      }
      if (total === 1 && declaredSize > iccDataLen + 4) {
        return {
          ok: false,
          seq,
          total,
          detail: `Perfil de color ICC truncado (declara ${declaredSize} B pero el bloque solo contiene ${iccDataLen} B).`,
        };
      }
    }
  }
  return { ok: true, seq, total, detail: `Perfil ICC verificado (bloque ${seq}/${total}).` };
}

/** Validates internal quantization tables inside a JPEG DQT (0xFFDB) segment */
function validateJpegDqtSegment(
  bytes: Uint8Array,
  payloadStart: number,
  payloadLen: number
): { ok: boolean; detail: string } {
  if (payloadLen < 65) {
    return { ok: false, detail: `Segmento DQT demasiado corto (${payloadLen} B).` };
  }
  let p = payloadStart;
  const end = payloadStart + payloadLen;
  while (p < end) {
    const pqTq = bytes[p++];
    const pq = pqTq >> 4;
    const tq = pqTq & 0x0f;
    if ((pq !== 0 && pq !== 1) || tq > 3) {
      return {
        ok: false,
        detail: `Parámetros DQT inválidos (precisión Pq=${pq}, identificador Tq=${tq}).`,
      };
    }
    const tableBytes = pq === 0 ? 64 : 128;
    if (p + tableBytes > end) {
      return {
        ok: false,
        detail: `Tabla de cuantización DQT #${tq} truncada (faltan ${p + tableBytes - end} B).`,
      };
    }
    p += tableBytes;
  }
  return { ok: true, detail: 'Tablas DQT válidas.' };
}

/** Validates internal Huffman tables inside a JPEG DHT (0xFFC4) segment */
function validateJpegDhtSegment(
  bytes: Uint8Array,
  payloadStart: number,
  payloadLen: number
): { ok: boolean; detail: string } {
  if (payloadLen < 17) {
    return { ok: false, detail: `Segmento DHT demasiado corto (${payloadLen} B).` };
  }
  let p = payloadStart;
  const end = payloadStart + payloadLen;
  while (p < end) {
    if (p + 17 > end) {
      return { ok: false, detail: 'Cabecera de tabla Huffman (DHT) truncada.' };
    }
    const tcTh = bytes[p++];
    const tc = tcTh >> 4;
    const th = tcTh & 0x0f;
    if ((tc !== 0 && tc !== 1) || th > 3) {
      return {
        ok: false,
        detail: `Identificador de tabla Huffman inválido (clase Tc=${tc}, índice Th=${th}).`,
      };
    }
    let symbolCount = 0;
    for (let k = 0; k < 16; k++) {
      symbolCount += bytes[p++];
    }
    if (symbolCount > 256 || p + symbolCount > end) {
      return {
        ok: false,
        detail: `Tabla Huffman DHT (Tc=${tc}, Th=${th}) corrupta o truncada (${symbolCount} símbolos declarados).`,
      };
    }
    p += symbolCount;
  }
  return { ok: true, detail: 'Tablas DHT válidas.' };
}

/** Validates Photoshop 8BIM resource blocks inside APP13 (0xFFED) */
function validateApp13IptcSegment(
  bytes: Uint8Array,
  payloadStart: number,
  payloadLen: number
): { ok: boolean; detail: string } {
  // Header "Photoshop 3.0\0" is 14 bytes
  let p = payloadStart + 14;
  const end = payloadStart + payloadLen;
  let blocks = 0;
  while (p + 4 <= end && blocks < 128) {
    const sig = readAscii(bytes, p, 4);
    if (sig !== '8BIM' && sig !== '8B64' && sig !== 'PHUT' && sig !== 'DCSR') {
      // Some tools pad trailing nulls after 8BIM blocks
      if (bytes[p] === 0x00) break;
      return {
        ok: false,
        detail: `Firma de bloque IPTC/Photoshop inválida ("${sig.replace(/[^\x20-\x7e]/g, '?')}" en bloque #${blocks + 1}).`,
      };
    }
    p += 4;
    if (p + 3 > end) {
      return { ok: false, detail: 'Bloque de metadatos Photoshop/IPTC truncado.' };
    }
    p += 2; // Resource ID
    const nameLen = bytes[p++];
    const paddedNameLen = nameLen + ((nameLen + 1) % 2 === 1 ? 1 : 0);
    p += paddedNameLen;
    if (p + 4 > end) {
      return { ok: false, detail: 'Longitud de bloque Photoshop/IPTC truncada.' };
    }
    const resSize =
      ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
    p += 4;
    if (p + resSize > end) {
      return {
        ok: false,
        detail: `Bloque de metadatos Photoshop/IPTC truncado (declara ${resSize} B y excede el segmento APP13).`,
      };
    }
    p += resSize + (resSize % 2);
    blocks++;
  }
  return { ok: true, detail: `Metadatos IPTC/Photoshop verificados (${blocks} bloques).` };
}

interface JpegDeepReport {
  soiOk: boolean;
  eoiOk: boolean;
  headerDims: { width: number; height: number } | null;
  findings: ForensicFinding[];
}

/**
 * Deep JPEG parser covering:
 * - SOI / EOI markers
 * - Marker segment synchronization & bounds
 * - Strict coding tables validation (APP0 JFIF, SOF, DQT, DHT, SOS)
 * - Deep metadata headers (APP1 EXIF IFD0/ExifIFD/GPS/Interop/IFD1, APP1 XMP, APP2 multi-chunk ICC, APP13 IPTC/8BIM)
 * - Entropy-coded scan bitstream (illegal unescaped markers, dead zero blocks)
 */
function inspectJpegDeep(bytes: Uint8Array, isEmbeddedPreview = false): JpegDeepReport {
  const findings: ForensicFinding[] = [];
  const prefix = isEmbeddedPreview ? 'Preview embebido: ' : '';

  const soiOk = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
  if (!soiOk) {
    findings.push({
      code: 'JPG_NO_SOI',
      severity: 'error',
      category: 'container',
      label: `${prefix}Falta cabecera JPEG (FF D8)`,
      detail: 'El inicio del archivo no coincide con una firma JPEG válida.',
    });
    return { soiOk: false, eoiOk: false, headerDims: null, findings };
  }

  let offset = 2;
  let hasSof = false;
  let isArithmeticCoding = false;
  let isLosslessSof = false;
  let hasDqt = false;
  let hasDht = false;
  let hasSos = false;
  let eoiOk = false;
  let headerDims: { width: number; height: number } | null = null;
  let exifChecked = 0;
  let exifErrors = 0;
  let xmpErrors = 0;
  let iccErrors = 0;
  let iccDeclaredTotal = 0;
  const iccSeenSeqs = new Set<number>();
  let invalidEntropyMarkers = 0;
  let firstInvalidEntropyMarker = '';
  let maxZeroRunInEntropy = 0;
  let truncatedSegment = false;
  let syncNoiseBeforeSos = false;

  const parseSegmentHeader = (): boolean => {
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) {
        syncNoiseBeforeSos = true;
        // Try to resync to next 0xFF
        while (offset < bytes.length && bytes[offset] !== 0xff) offset++;
        if (offset >= bytes.length) return false;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) return false;

      const marker = bytes[offset++];
      if (marker === 0x00) continue;
      if (marker === 0xd9) {
        eoiOk = true;
        return false;
      }
      // Standalone markers without length
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;

      if (offset + 2 > bytes.length) {
        truncatedSegment = true;
        return false;
      }
      const len = (bytes[offset] << 8) | bytes[offset + 1];
      if (len < 2 || offset + len > bytes.length) {
        truncatedSegment = true;
        findings.push({
          code: 'JPG_SEGMENT_TRUNCATED',
          severity: 'error',
          category: 'encoding',
          label: `${prefix}Segmento JPEG truncado (0xFF${marker.toString(16).toUpperCase()})`,
          detail: `El marcador en el byte ${offset - 2} declara ${len} B pero excede el tamaño del archivo (${bytes.length} B).`,
        });
        return false;
      }

      const payloadStart = offset + 2;
      const payloadLen = len - 2;

      // APP0: JFIF header validation
      if (marker === 0xe0) {
        if (payloadLen >= 5 && readAscii(bytes, payloadStart, 5) === 'JFIF\0') {
          if (payloadLen < 14) {
            findings.push({
              code: 'JFIF_HEADER_CORRUPT',
              severity: 'warning',
              category: 'metadata',
              label: `${prefix}Cabecera JFIF truncada`,
              detail: `El bloque APP0 JFIF mide ${payloadLen} B (mínimo estándar: 14 B).`,
            });
          } else {
            const majorVer = bytes[payloadStart + 5];
            const units = bytes[payloadStart + 7];
            const xThumb = bytes[payloadStart + 12];
            const yThumb = bytes[payloadStart + 13];
            const expectedMinLen = 14 + xThumb * yThumb * 3;
            if (majorVer !== 1 || units > 2) {
              findings.push({
                code: 'JFIF_HEADER_CORRUPT',
                severity: 'warning',
                category: 'metadata',
                label: `${prefix}Cabecera JFIF con parámetros inválidos`,
                detail: `Versión JFIF ${majorVer}.${bytes[payloadStart + 6]} o unidades de densidad (${units}) fuera de especificación.`,
              });
            } else if (expectedMinLen > payloadLen) {
              findings.push({
                code: 'JFIF_HEADER_CORRUPT',
                severity: 'error',
                category: 'metadata',
                label: `${prefix}Miniatura JFIF truncada en cabecera APP0`,
                detail: `JFIF declara miniatura ${xThumb}×${yThumb} (${expectedMinLen} B) en segmento de ${payloadLen} B.`,
              });
            }
          }
        }
      }
      // Quantization table (DQT)
      else if (marker === 0xdb) {
        const dqtRes = validateJpegDqtSegment(bytes, payloadStart, payloadLen);
        if (dqtRes.ok) {
          hasDqt = true;
        } else {
          findings.push({
            code: 'JPG_DQT_CORRUPT',
            severity: 'error',
            category: 'encoding',
            label: `${prefix}Tabla de cuantización JPEG (DQT) corrupta`,
            detail: dqtRes.detail,
          });
        }
      }
      // Huffman table (DHT)
      else if (marker === 0xc4) {
        const dhtRes = validateJpegDhtSegment(bytes, payloadStart, payloadLen);
        if (dhtRes.ok) {
          hasDht = true;
        } else {
          findings.push({
            code: 'JPG_DHT_CORRUPT',
            severity: 'error',
            category: 'encoding',
            label: `${prefix}Tabla Huffman JPEG (DHT) corrupta`,
            detail: dhtRes.detail,
          });
        }
      }
      // Start of Frame (SOF0..SOF15 excluding DHT/DAC/JPG)
      else if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (marker >= 0xc9) isArithmeticCoding = true;
        if (marker === 0xc3 || marker === 0xc7 || marker === 0xcb || marker === 0xcf) {
          isLosslessSof = true;
        }
        if (payloadLen >= 6) {
          const precision = bytes[payloadStart];
          const h = (bytes[payloadStart + 1] << 8) | bytes[payloadStart + 2];
          const w = (bytes[payloadStart + 3] << 8) | bytes[payloadStart + 4];
          const components = bytes[payloadStart + 5];
          const expectedLen = 6 + components * 3;
          let componentError = '';

          if (
            w > 0 &&
            h > 0 &&
            (precision === 8 || precision === 12 || precision === 16) &&
            components >= 1 &&
            components <= 4 &&
            payloadLen === expectedLen
          ) {
            const seenIds = new Set<number>();
            for (let c = 0; c < components; c++) {
              const cOff = payloadStart + 6 + c * 3;
              const compId = bytes[cOff];
              const hv = bytes[cOff + 1];
              const hSamp = hv >> 4;
              const vSamp = hv & 0x0f;
              const qSel = bytes[cOff + 2];
              if (seenIds.has(compId)) {
                componentError = `ID de canal duplicado (${compId}) en encabezado SOF.`;
                break;
              }
              seenIds.add(compId);
              if (hSamp < 1 || hSamp > 4 || vSamp < 1 || vSamp > 4 || qSel > 3) {
                componentError = `Submuestreo o tabla inválida en canal ${compId} (H=${hSamp}, V=${vSamp}, Tq=${qSel}).`;
                break;
              }
            }
            if (!componentError) {
              hasSof = true;
              headerDims = { width: w, height: h };
            } else {
              findings.push({
                code: 'JPG_SOF_INVALID',
                severity: 'error',
                category: 'encoding',
                label: `${prefix}Encabezado SOF corrupto`,
                detail: componentError,
              });
            }
          } else {
            findings.push({
              code: 'JPG_SOF_INVALID',
              severity: 'error',
              category: 'encoding',
              label: `${prefix}Encabezado SOF corrupto`,
              detail: `Parámetros de cuadro JPEG inválidos (${w}×${h}, precisión ${precision} bits, ${components} canales, segmento ${payloadLen} B).`,
            });
          }
        }
      }
      // APP1: EXIF or XMP metadata header
      else if (marker === 0xe1) {
        if (payloadLen >= 6 && readAscii(bytes, payloadStart, 4) === 'Exif') {
          exifChecked++;
          if (bytes[payloadStart + 4] !== 0x00 || bytes[payloadStart + 5] !== 0x00) {
            exifErrors++;
            findings.push({
              code: 'EXIF_HEADER_CORRUPT',
              severity: 'error',
              category: 'metadata',
              label: `${prefix}Encabezado de metadatos EXIF corrupto`,
              detail: 'El bloque APP1 "Exif" no contiene los dos bytes nulos de firma estándar.',
            });
          } else {
            const exifRes = validateExifTiffPayload(bytes, payloadStart + 6, payloadLen - 6);
            if (!exifRes.ok) {
              exifErrors++;
              findings.push({
                code: 'EXIF_HEADER_CORRUPT',
                severity: exifRes.severity,
                category: 'metadata',
                label: `${prefix}Metadatos EXIF dañados o truncados`,
                detail: exifRes.detail,
              });
            }
          }
        } else if (
          payloadLen >= 29 &&
          readAscii(bytes, payloadStart, 29) === 'http://ns.adobe.com/xap/1.0/\0'
        ) {
          const xmpRes = validateXmpPayload(bytes, payloadStart + 29, payloadLen - 29);
          if (!xmpRes.ok) {
            xmpErrors++;
            findings.push({
              code: 'XMP_HEADER_CORRUPT',
              severity: 'warning',
              category: 'metadata',
              label: `${prefix}Metadatos XMP corruptos`,
              detail: xmpRes.detail,
            });
          }
        }
      }
      // APP2: ICC Color Profile
      else if (marker === 0xe2) {
        if (payloadLen >= 12 && readAscii(bytes, payloadStart, 12) === 'ICC_PROFILE\0') {
          const iccRes = validateIccChunk(bytes, payloadStart, payloadLen);
          if (!iccRes.ok) {
            iccErrors++;
            findings.push({
              code: 'ICC_PROFILE_CORRUPT',
              severity: 'warning',
              category: 'metadata',
              label: `${prefix}Perfil de color ICC corrupto`,
              detail: iccRes.detail,
            });
          } else {
            iccSeenSeqs.add(iccRes.seq);
            if (iccDeclaredTotal === 0) {
              iccDeclaredTotal = iccRes.total;
            } else if (iccDeclaredTotal !== iccRes.total) {
              iccErrors++;
              findings.push({
                code: 'ICC_PROFILE_CORRUPT',
                severity: 'warning',
                category: 'metadata',
                label: `${prefix}Perfil de color ICC inconsistente`,
                detail: `Los bloques APP2 declaran totales distintos (${iccDeclaredTotal} vs ${iccRes.total}).`,
              });
            }
          }
        }
      }
      // APP13: Photoshop / IPTC metadata blocks
      else if (marker === 0xed) {
        if (payloadLen >= 14 && readAscii(bytes, payloadStart, 14) === 'Photoshop 3.0\0') {
          const iptcRes = validateApp13IptcSegment(bytes, payloadStart, payloadLen);
          if (!iptcRes.ok) {
            findings.push({
              code: 'IPTC_HEADER_CORRUPT',
              severity: 'warning',
              category: 'metadata',
              label: `${prefix}Metadatos IPTC/Photoshop dañados`,
              detail: iptcRes.detail,
            });
          }
        }
      }
      // Start of Scan (SOS) -> validate SOS header & advance into entropy-coded bitstream
      else if (marker === 0xda) {
        if (payloadLen < 6) {
          findings.push({
            code: 'JPG_SOS_INVALID',
            severity: 'error',
            category: 'encoding',
            label: `${prefix}Encabezado SOS corrupto`,
            detail: `Segmento SOS truncado (${payloadLen} B).`,
          });
        } else {
          const ns = bytes[payloadStart];
          const expectedSosLen = 4 + 2 * ns;
          const ss = bytes[payloadStart + 1 + 2 * ns];
          const se = bytes[payloadStart + 2 + 2 * ns];
          const spectralInvalid = isLosslessSof ? ss > 7 : ss > se || se > 63;
          let sosBad = ns < 1 || ns > 4 || payloadLen !== expectedSosLen || spectralInvalid;
          if (!sosBad) {
            for (let c = 0; c < ns; c++) {
              const tdTa = bytes[payloadStart + 2 + c * 2];
              if ((tdTa >> 4) > 3 || (tdTa & 0x0f) > 3) {
                sosBad = true;
                break;
              }
            }
          }
          if (sosBad) {
            findings.push({
              code: 'JPG_SOS_INVALID',
              severity: 'error',
              category: 'encoding',
              label: `${prefix}Encabezado de escaneo SOS corrupto`,
              detail: `Parámetros SOS inválidos (${ns} canales, rango espectral ${ss}–${se}, longitud ${payloadLen} B).`,
            });
          }
        }
        hasSos = true;
        offset += len;
        return true;
      }

      offset += len;
    }
    return false;
  };

  // Walk initial headers + one or more entropy scans (handles both baseline & progressive JPEGs)
  let scansVisited = 0;
  while (offset < bytes.length && !eoiOk && scansVisited < 64) {
    const enteredScan = parseSegmentHeader();
    if (!enteredScan || eoiOk) break;
    scansVisited++;

    // Scan entropy-coded data until EOI or next valid inter-scan marker
    let curZeroRun = 0;
    while (offset < bytes.length) {
      const b = bytes[offset++];
      if (b === 0x00) {
        curZeroRun++;
        if (curZeroRun > maxZeroRunInEntropy) maxZeroRunInEntropy = curZeroRun;
        continue;
      }
      curZeroRun = 0;

      if (b !== 0xff) continue;

      // Skip consecutive 0xFF padding bytes
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;

      const m = bytes[offset++];
      // 0x00 = stuffed literal 0xFF byte inside Huffman stream
      if (m === 0x00) continue;
      // Restart markers RST0..RST7 are valid inside entropy data
      if (m >= 0xd0 && m <= 0xd7) continue;
      // EOI = end of JPEG image
      if (m === 0xd9) {
        eoiOk = true;
        break;
      }
      // Valid markers that terminate the current scan (e.g. progressive JPEG next scan)
      if (
        m === 0xc4 || // DHT
        m === 0xda || // SOS
        m === 0xdb || // DQT
        m === 0xdc || // DNL
        m === 0xdd || // DRI
        m === 0xcc || // DAC
        m === 0xfe || // COM
        (m >= 0xe0 && m <= 0xef) // APP0..APP15
      ) {
        // Rewind 2 bytes so parseSegmentHeader handles this marker cleanly
        offset -= 2;
        break;
      }

      // Any other unescaped 0xFF XX inside entropy data is bitstream corruption!
      invalidEntropyMarkers++;
      if (!firstInvalidEntropyMarker) {
        firstInvalidEntropyMarker = `0xFF${m.toString(16).toUpperCase().padStart(2, '0')} en byte ${
          offset - 2
        }`;
      }
    }
  }

  // Verify multi-chunk ICC sequence completeness
  if (iccDeclaredTotal > 1 && iccSeenSeqs.size < iccDeclaredTotal) {
    iccErrors++;
    findings.push({
      code: 'ICC_PROFILE_CORRUPT',
      severity: 'warning',
      category: 'metadata',
      label: `${prefix}Perfil de color ICC incompleto (${iccSeenSeqs.size}/${iccDeclaredTotal} bloques)`,
      detail: `Faltan fragmentos del perfil de color ICC embebido en los segmentos APP2.`,
    });
  }

  // Fallback EOI tail scan only if entropy walk didn't hit EOI (in case of trailing data)
  if (!eoiOk && bytes.length >= 4) {
    const tailStart = Math.max(0, bytes.length - 64);
    for (let i = bytes.length - 2; i >= tailStart; i--) {
      if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
        eoiOk = true;
        break;
      }
    }
  }

  if (syncNoiseBeforeSos && !truncatedSegment) {
    findings.push({
      code: 'JPG_MARKER_SYNC_ERR',
      severity: 'error',
      category: 'encoding',
      label: `${prefix}Bytes corruptos en encabezados JPEG`,
      detail: 'Se detectaron bytes fuera de estructura entre los marcadores de cabecera JPEG.',
    });
  }

  if (!hasSof) {
    findings.push({
      code: 'JPG_MISSING_SOF',
      severity: 'error',
      category: 'encoding',
      label: `${prefix}Falta encabezado de imagen JPEG (SOF)`,
      detail: 'No se encontró un marcador SOF válido con las dimensiones y codificación de la foto.',
    });
  }

  if (!hasDqt) {
    findings.push({
      code: 'JPG_MISSING_DQT',
      severity: 'error',
      category: 'encoding',
      label: `${prefix}Falta tabla de cuantización JPEG (DQT)`,
      detail: 'Sin tablas DQT el decodificador no puede reconstruir correctamente los bloques DCT.',
    });
  }

  if (hasSof && !isArithmeticCoding && !hasDht) {
    findings.push({
      code: 'JPG_MISSING_DHT',
      severity: 'warning',
      category: 'encoding',
      label: `${prefix}Falta tabla Huffman JPEG (DHT)`,
      detail: 'El archivo no declara tablas Huffman explícitas (DHT), lo que causa errores en muchos visores.',
    });
  }

  if (!hasSos) {
    findings.push({
      code: 'JPG_MISSING_SOS',
      severity: 'error',
      category: 'encoding',
      label: `${prefix}Falta flujo de datos JPEG (SOS)`,
      detail: 'El archivo solo contiene cabeceras o está cortado antes del inicio de escaneo SOS.',
    });
  }

  if (invalidEntropyMarkers > 0) {
    findings.push({
      code: 'JPG_ENTROPY_CORRUPT',
      severity: 'error',
      category: 'encoding',
      label: `${prefix}Flujo de codificación JPEG corrupto (${invalidEntropyMarkers} marcador${
        invalidEntropyMarkers === 1 ? '' : 'es'
      } ilegal${invalidEntropyMarkers === 1 ? '' : 'es'})`,
      detail: `Se encontró un marcador inválido sin escapar (${firstInvalidEntropyMarker}) dentro de los datos comprimidos Huffman.`,
    });
  }

  if (maxZeroRunInEntropy >= 8192) {
    findings.push({
      code: 'JPG_ENTROPY_ZERO_BLOCK',
      severity: 'error',
      category: 'encoding',
      label: `${prefix}Bloque de ceros en los datos JPEG (${Math.round(maxZeroRunInEntropy / 1024)} KB)`,
      detail: 'Se detectó una secuencia anómala de bytes 0x00 dentro del flujo comprimido (típico de sectores dañados).',
    });
  }

  if (!eoiOk) {
    findings.push({
      code: 'JPG_NO_EOI',
      severity: 'error',
      category: 'container',
      label: `${prefix}Falta fin de archivo JPEG (FF D9)`,
      detail: 'El flujo JPEG está truncado antes del marcador de cierre FF D9.',
    });
  }

  if (findings.length === 0) {
    const metaNote =
      exifChecked > 0 && exifErrors === 0 && xmpErrors === 0 && iccErrors === 0
        ? ' · Metadatos EXIF verificados'
        : '';
    findings.push({
      code: 'JPG_OK',
      severity: 'ok',
      category: 'encoding',
      label: `${prefix}Codificación y marcadores JPEG íntegros`,
      detail: `SOI/EOI (FF D8·FF D9), tablas SOF/DQT/DHT/SOS y flujo entrópico válidos${metaNote}.`,
    });
  }

  return { soiOk, eoiOk, headerDims, findings };
}

interface PngDeepReport {
  sigOk: boolean;
  iendOk: boolean;
  headerDims: { width: number; height: number } | null;
  findings: ForensicFinding[];
}

/**
 * Deep PNG validator:
 * - 8-byte PNG signature
 * - Exact IEEE CRC-32 check on EVERY chunk (critical & metadata chunks)
 * - IHDR validity (bit depth, color type, compression, filter, interlace)
 * - eXIf metadata chunk TIFF/IFD validation
 * - IDAT presence and IEND completion
 */
function inspectPngDeep(bytes: Uint8Array): PngDeepReport {
  const findings: ForensicFinding[] = [];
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

  if (!sigOk) {
    findings.push({
      code: 'PNG_NO_SIG',
      severity: 'error',
      category: 'container',
      label: 'Firma PNG inválida',
      detail: 'Los primeros 8 bytes no corresponden al encabezado PNG estándar.',
    });
    return { sigOk: false, iendOk: false, headerDims: null, findings };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let chunkIndex = 0;
  let headerDims: { width: number; height: number } | null = null;
  let hasIdat = false;
  let iendOk = false;
  let criticalCrcErrors = 0;
  let metaCrcErrors = 0;
  let firstBadCrcChunk = '';

  const criticalChunks = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);
  const validBitDepthsByColor: Record<number, number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  };

  while (offset + 12 <= bytes.length) {
    const chunkLen = view.getUint32(offset, false);
    const type = readAscii(bytes, offset + 4, 4);

    if (!/^[A-Za-z]{4}$/.test(type)) {
      findings.push({
        code: 'PNG_INVALID_CHUNK',
        severity: 'error',
        category: 'encoding',
        label: 'Bloque PNG con identificador corrupto',
        detail: `Tipo de bloque inválido en el byte ${offset} (bloque #${chunkIndex + 1}).`,
      });
      break;
    }

    const totalChunkSize = 12 + chunkLen;
    if (offset + totalChunkSize > bytes.length) {
      findings.push({
        code: 'PNG_CHUNK_TRUNCATED',
        severity: 'error',
        category: 'encoding',
        label: `Bloque PNG "${type}" truncado`,
        detail: `El bloque "${type}" declara ${chunkLen} B pero el archivo termina antes de completarlo.`,
      });
      break;
    }

    // Verify IEEE CRC-32 across [type (4 bytes) + data (chunkLen bytes)]
    const expectedCrc = view.getUint32(offset + 8 + chunkLen, false);
    const actualCrc = computeCrc32(bytes, offset + 4, 4 + chunkLen);
    if (actualCrc !== expectedCrc) {
      if (!firstBadCrcChunk) firstBadCrcChunk = type;
      if (criticalChunks.has(type)) {
        criticalCrcErrors++;
      } else {
        metaCrcErrors++;
      }
    }

    const dataStart = offset + 8;

    if (chunkIndex === 0) {
      if (type !== 'IHDR' || chunkLen !== 13) {
        findings.push({
          code: 'PNG_IHDR_BAD',
          severity: 'error',
          category: 'encoding',
          label: 'Encabezado PNG IHDR inválido',
          detail: `El primer bloque debe ser IHDR de 13 B (encontrado "${type}" de ${chunkLen} B).`,
        });
      } else {
        const w = view.getUint32(dataStart, false);
        const h = view.getUint32(dataStart + 4, false);
        const bitDepth = bytes[dataStart + 8];
        const colorType = bytes[dataStart + 9];
        const compression = bytes[dataStart + 10];
        const filter = bytes[dataStart + 11];
        const interlace = bytes[dataStart + 12];
        if (w > 0 && h > 0 && w < 65536 && h < 65536) {
          headerDims = { width: w, height: h };
        }
        const allowedDepths = validBitDepthsByColor[colorType];
        if (
          w === 0 ||
          h === 0 ||
          !allowedDepths ||
          !allowedDepths.includes(bitDepth) ||
          compression !== 0 ||
          filter !== 0 ||
          (interlace !== 0 && interlace !== 1)
        ) {
          findings.push({
            code: 'PNG_IHDR_PARAMS_BAD',
            severity: 'error',
            category: 'encoding',
            label: 'Parámetros de codificación PNG IHDR inválidos',
            detail: `IHDR declara ${w}×${h}, profundidad ${bitDepth}, color ${colorType}, compresión ${compression}.`,
          });
        }
      }
    }

    if (type === 'IDAT') hasIdat = true;
    if (type === 'eXIf') {
      const exifRes = validateExifTiffPayload(bytes, dataStart, chunkLen);
      if (!exifRes.ok) {
        findings.push({
          code: 'PNG_EXIF_CORRUPT',
          severity: exifRes.severity,
          category: 'metadata',
          label: 'Bloque de metadatos eXIf PNG dañado',
          detail: exifRes.detail,
        });
      }
    }
    if (type === 'IEND') {
      if (chunkLen !== 0) {
        findings.push({
          code: 'PNG_IEND_BAD',
          severity: 'error',
          category: 'container',
          label: 'Bloque final PNG IEND con longitud corrupta',
          detail: `IEND debe tener 0 B y declara ${chunkLen} B.`,
        });
      } else {
        iendOk = true;
      }
      break;
    }

    offset += totalChunkSize;
    chunkIndex++;
  }

  if (criticalCrcErrors > 0) {
    findings.push({
      code: 'PNG_CRC_ERROR',
      severity: 'error',
      category: 'encoding',
      label: `Checksum CRC-32 inválido en bloque PNG "${firstBadCrcChunk}"`,
      detail: `${criticalCrcErrors} bloque(s) críticos de imagen presentan corrupción de bytes (fallo CRC-32).`,
    });
  }
  if (metaCrcErrors > 0) {
    findings.push({
      code: 'PNG_META_CRC_ERROR',
      severity: 'warning',
      category: 'metadata',
      label: `Checksum CRC-32 inválido en metadatos PNG ("${firstBadCrcChunk}")`,
      detail: `${metaCrcErrors} bloque(s) auxiliares o de metadatos contienen errores de integridad.`,
    });
  }
  if (!hasIdat) {
    findings.push({
      code: 'PNG_NO_IDAT',
      severity: 'error',
      category: 'encoding',
      label: 'PNG sin datos de imagen (falta IDAT)',
      detail: 'El archivo no contiene ningún bloque IDAT comprimido.',
    });
  }
  if (!iendOk) {
    findings.push({
      code: 'PNG_NO_IEND',
      severity: 'error',
      category: 'container',
      label: 'Falta bloque final PNG (IEND)',
      detail: 'El archivo PNG está incompleto; falta el bloque IEND y su CRC.',
    });
  }

  if (findings.length === 0) {
    findings.push({
      code: 'PNG_OK',
      severity: 'ok',
      category: 'encoding',
      label: `Estructura PNG y CRC-32 verificados (${chunkIndex + 1} bloques)`,
      detail: 'Cabecera IHDR, todos los checksums CRC-32, IDAT y cierre IEND íntegros.',
    });
  }

  return { sigOk, iendOk, headerDims, findings };
}

function inspectWebpDeep(bytes: Uint8Array): { ok: boolean; findings: ForensicFinding[] } {
  const findings: ForensicFinding[] = [];
  if (bytes.length < 16) {
    findings.push({
      code: 'WEBP_TRUNCATED',
      severity: 'error',
      category: 'container',
      label: 'Archivo WebP demasiado corto',
      detail: `Solo tiene ${bytes.length} bytes.`,
    });
    return { ok: false, findings };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffTag = readAscii(bytes, 0, 4);
  const webpTag = readAscii(bytes, 8, 4);
  if (riffTag !== 'RIFF' || webpTag !== 'WEBP') {
    findings.push({
      code: 'WEBP_HEADER_BAD',
      severity: 'error',
      category: 'container',
      label: 'Encabezado RIFF/WEBP inválido',
      detail: 'La firma inicial no corresponde a un contenedor WebP.',
    });
    return { ok: false, findings };
  }

  const riffSize = view.getUint32(4, true) + 8;
  if (bytes.length < riffSize) {
    findings.push({
      code: 'WEBP_TRUNCATED',
      severity: 'error',
      category: 'container',
      label: 'WebP truncado',
      detail: `La cabecera RIFF declara ${riffSize} B pero el archivo solo tiene ${bytes.length} B.`,
    });
  }

  let offset = 12;
  const limit = Math.min(bytes.length, riffSize);
  let hasImagePayload = false;
  let chunksWalked = 0;

  while (offset + 8 <= limit && chunksWalked < 256) {
    const fourCC = readAscii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + size > bytes.length) {
      findings.push({
        code: 'WEBP_CHUNK_TRUNCATED',
        severity: 'error',
        category: 'encoding',
        label: `Sub-bloque WebP "${fourCC.trim()}" truncado`,
        detail: `El bloque declara ${size} B pero excede el tamaño real del archivo.`,
      });
      break;
    }

    if (fourCC === 'VP8 ' || fourCC === 'VP8L' || fourCC === 'ANIM' || fourCC === 'ANMF') {
      hasImagePayload = true;
    } else if (fourCC === 'EXIF') {
      // WebP EXIF may optionally start with "Exif\0\0"
      const hasExifPrefix = readAscii(bytes, dataStart, 6) === 'Exif\0\0';
      const tiffStart = hasExifPrefix ? dataStart + 6 : dataStart;
      const tiffLen = hasExifPrefix ? size - 6 : size;
      const exifRes = validateExifTiffPayload(bytes, tiffStart, tiffLen);
      if (!exifRes.ok) {
        findings.push({
          code: 'WEBP_EXIF_CORRUPT',
          severity: exifRes.severity,
          category: 'metadata',
          label: 'Metadatos EXIF corruptos en WebP',
          detail: exifRes.detail,
        });
      }
    } else if (fourCC === 'XMP ') {
      const xmpRes = validateXmpPayload(bytes, dataStart, size);
      if (!xmpRes.ok) {
        findings.push({
          code: 'WEBP_XMP_CORRUPT',
          severity: 'warning',
          category: 'metadata',
          label: 'Metadatos XMP corruptos en WebP',
          detail: xmpRes.detail,
        });
      }
    }

    offset = dataStart + size + (size % 2); // RIFF chunks are 2-byte aligned
    chunksWalked++;
  }

  if (!hasImagePayload) {
    findings.push({
      code: 'WEBP_NO_IMAGE_CHUNK',
      severity: 'error',
      category: 'encoding',
      label: 'WebP sin flujo de imagen (VP8/VP8L)',
      detail: 'El contenedor RIFF no contiene ningún bloque de codificación de imagen válido.',
    });
  }

  const ok = !findings.some((f) => f.severity === 'error');
  if (findings.length === 0) {
    findings.push({
      code: 'WEBP_OK',
      severity: 'ok',
      category: 'encoding',
      label: 'Contenedor y sub-bloques WebP íntegros',
      detail: `RIFF/WEBP completo (${chunksWalked} bloques verificados).`,
    });
  }
  return { ok, findings };
}

function inspectGifDeep(bytes: Uint8Array): { ok: boolean; findings: ForensicFinding[] } {
  const findings: ForensicFinding[] = [];
  if (bytes.length < 14) {
    findings.push({
      code: 'GIF_TRUNCATED',
      severity: 'error',
      category: 'container',
      label: 'Archivo GIF truncado',
      detail: `Tamaño insuficiente (${bytes.length} B).`,
    });
    return { ok: false, findings };
  }
  const sig = readAscii(bytes, 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') {
    findings.push({
      code: 'GIF_HEADER_BAD',
      severity: 'error',
      category: 'container',
      label: 'Cabecera GIF inválida',
      detail: 'Se esperaba la firma GIF87a o GIF89a al inicio del archivo.',
    });
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint16(6, true);
  const h = view.getUint16(8, true);
  if (w === 0 || h === 0) {
    findings.push({
      code: 'GIF_DIMS_BAD',
      severity: 'error',
      category: 'encoding',
      label: 'Dimensiones de cabecera GIF inválidas',
      detail: `El descriptor lógico declara ${w}×${h} px.`,
    });
  }
  // Check GIF trailer 0x3B at the end (allowing trailing 0x00 padding)
  let tail = bytes.length - 1;
  while (tail > 13 && bytes[tail] === 0x00) tail--;
  if (bytes[tail] !== 0x3b) {
    findings.push({
      code: 'GIF_NO_TRAILER',
      severity: 'error',
      category: 'container',
      label: 'Falta byte de cierre GIF (0x3B)',
      detail: 'El archivo GIF está truncado antes del terminador estándar.',
    });
  }
  const ok = !findings.some((f) => f.severity === 'error');
  if (findings.length === 0) {
    findings.push({
      code: 'GIF_OK',
      severity: 'ok',
      category: 'container',
      label: `Estructura ${sig} completa`,
      detail: 'Cabecera, descriptor lógico y byte final 0x3B verificados.',
    });
  }
  return { ok, findings };
}

function inspectBmpDeep(bytes: Uint8Array): { ok: boolean; findings: ForensicFinding[] } {
  const findings: ForensicFinding[] = [];
  if (bytes.length < 54) {
    findings.push({
      code: 'BMP_TRUNCATED',
      severity: 'error',
      category: 'container',
      label: 'Cabecera BMP incompleta',
      detail: `Solo tiene ${bytes.length} B (mínimo 54 B para cabecera estándar).`,
    });
    return { ok: false, findings };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    findings.push({
      code: 'BMP_HEADER_BAD',
      severity: 'error',
      category: 'container',
      label: 'Firma BMP inválida',
      detail: 'El archivo no empieza con los bytes mágicos "BM".',
    });
  }
  const declaredSize = view.getUint32(2, true);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  if (declaredSize > bytes.length) {
    findings.push({
      code: 'BMP_TRUNCATED',
      severity: 'error',
      category: 'container',
      label: 'Archivo BMP truncado',
      detail: `La cabecera declara ${declaredSize} B pero el archivo tiene ${bytes.length} B.`,
    });
  }
  if (pixelOffset < 14 + dibSize || pixelOffset >= bytes.length) {
    findings.push({
      code: 'BMP_OFFSET_BAD',
      severity: 'error',
      category: 'encoding',
      label: 'Puntero de píxeles BMP corrupto',
      detail: `Offset de datos (${pixelOffset}) fuera de los límites del archivo.`,
    });
  }
  const ok = !findings.some((f) => f.severity === 'error');
  if (findings.length === 0) {
    findings.push({
      code: 'BMP_OK',
      severity: 'ok',
      category: 'container',
      label: 'Cabecera y tamaño BMP verificados',
      detail: `DIB de ${dibSize} B y offset de píxeles en byte ${pixelOffset}.`,
    });
  }
  return { ok, findings };
}

function inspectRawTiffDeep(bytes: Uint8Array): { ok: boolean; findings: ForensicFinding[] } {
  const findings: ForensicFinding[] = [];
  if (bytes.length < 16) {
    findings.push({
      code: 'RAW_TIFF_BAD',
      severity: 'error',
      category: 'container',
      label: 'Cabecera RAW/TIFF incompleta',
      detail: `Tamaño insuficiente (${bytes.length} B).`,
    });
    return { ok: false, findings };
  }

  const isLE = bytes[0] === 0x49 && bytes[1] === 0x49;
  const isBE = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if (!isLE && !isBE) {
    findings.push({
      code: 'RAW_TIFF_BAD',
      severity: 'error',
      category: 'container',
      label: 'Cabecera RAW/TIFF dañada',
      detail: 'Firma de orden de bytes TIFF (II/MM) ausente o corrupta.',
    });
    return { ok: false, findings };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint16(2, isLE);
  const validMagic = magic === 42 || magic === 0x0055 || magic === 0x4f52 || magic === 0x5352;
  if (!validMagic) {
    findings.push({
      code: 'RAW_TIFF_BAD',
      severity: 'error',
      category: 'container',
      label: 'Identificador RAW/TIFF inválido',
      detail: `Valor mágico 0x${magic.toString(16)} no reconocido.`,
    });
    return { ok: false, findings };
  }

  let ifdOffset = view.getUint32(4, isLE);
  if (ifdOffset < 8 || ifdOffset + 2 > bytes.length) {
    findings.push({
      code: 'RAW_TIFF_IFD_BAD',
      severity: 'error',
      category: 'metadata',
      label: 'Puntero IFD0 RAW/TIFF fuera de rango',
      detail: `IFD0 apunta al byte ${ifdOffset}, pero el archivo mide ${bytes.length} B.`,
    });
    return { ok: false, findings };
  }

  // Walk IFD chain (standard TIFF magic 42) to verify IFD metadata tables & image strip/JPEG pointers
  let ifdsChecked = 0;
  const visitedOffsets = new Set<number>();
  let pointerOutOfBounds = false;
  let badIfdTable = false;

  while (ifdOffset >= 8 && ifdOffset + 2 <= bytes.length && ifdsChecked < 12) {
    if (visitedOffsets.has(ifdOffset)) break;
    visitedOffsets.add(ifdOffset);

    const entryCount = view.getUint16(ifdOffset, isLE);
    const tableEnd = ifdOffset + 2 + entryCount * 12;
    if (entryCount === 0 || entryCount > 1024 || tableEnd > bytes.length) {
      badIfdTable = true;
      findings.push({
        code: 'RAW_TIFF_IFD_TRUNCATED',
        severity: 'error',
        category: 'metadata',
        label: `Tabla de metadatos IFD #${ifdsChecked} truncada o corrupta`,
        detail: `IFD en byte ${ifdOffset} declara ${entryCount} etiquetas que exceden el tamaño del archivo.`,
      });
      break;
    }

    if (magic === 42) {
      let stripOffset = -1;
      let stripBytes = -1;
      let jpegOffset = -1;
      let jpegBytes = -1;
      let exifSubIfdPtr = -1;
      let gpsSubIfdPtr = -1;

      for (let i = 0; i < entryCount; i++) {
        const eOff = ifdOffset + 2 + i * 12;
        const tag = view.getUint16(eOff, isLE);
        const type = view.getUint16(eOff + 2, isLE);
        const count = view.getUint32(eOff + 4, isLE);
        const val = type === 3 && count === 1 ? view.getUint16(eOff + 8, isLE) : view.getUint32(eOff + 8, isLE);

        if (tag === 0x0111 && count === 1) stripOffset = val;
        else if (tag === 0x0117 && count === 1) stripBytes = val;
        else if (tag === 0x0201 && count === 1) jpegOffset = val;
        else if (tag === 0x0202 && count === 1) jpegBytes = val;
        else if (ifdsChecked === 0 && tag === 0x8769 && count === 1) exifSubIfdPtr = val;
        else if (ifdsChecked === 0 && tag === 0x8825 && count === 1) gpsSubIfdPtr = val;
      }

      if (stripOffset > 0 && stripBytes > 0 && stripOffset + stripBytes > bytes.length) {
        pointerOutOfBounds = true;
      }
      if (jpegOffset > 0 && jpegBytes > 0 && jpegOffset + jpegBytes > bytes.length) {
        pointerOutOfBounds = true;
      }

      // Verify ExifIFD & GPS-IFD sub-directories in RAW/TIFF IFD0
      for (const [subName, subPtr] of [
        ['ExifIFD', exifSubIfdPtr],
        ['GPS-IFD', gpsSubIfdPtr],
      ] as const) {
        if (subPtr > 0) {
          if (subPtr < 8 || subPtr + 2 > bytes.length) {
            badIfdTable = true;
            findings.push({
              code: 'RAW_TIFF_IFD_TRUNCATED',
              severity: 'error',
              category: 'metadata',
              label: `Puntero ${subName} RAW/TIFF fuera de rango`,
              detail: `${subName} apunta al byte ${subPtr}, pero el archivo mide ${bytes.length} B.`,
            });
          } else {
            const subCount = view.getUint16(subPtr, isLE);
            if (subCount > 1024 || subPtr + 2 + subCount * 12 > bytes.length) {
              badIfdTable = true;
              findings.push({
                code: 'RAW_TIFF_IFD_TRUNCATED',
                severity: 'error',
                category: 'metadata',
                label: `Tabla ${subName} RAW/TIFF truncada`,
                detail: `${subName} en byte ${subPtr} declara ${subCount} etiquetas que exceden el archivo.`,
              });
            }
          }
        }
      }
    }

    ifdsChecked++;
    if (tableEnd + 4 <= bytes.length) {
      const nextIfd = view.getUint32(tableEnd, isLE);
      if (nextIfd === 0) break;
      if (nextIfd >= bytes.length) {
        findings.push({
          code: 'RAW_TIFF_NEXT_IFD_BAD',
          severity: 'warning',
          category: 'metadata',
          label: 'Puntero al siguiente directorio IFD fuera de rango',
          detail: `El enlace al siguiente IFD apunta al byte ${nextIfd} (archivo de ${bytes.length} B).`,
        });
        break;
      }
      ifdOffset = nextIfd;
    } else {
      break;
    }
  }

  if (pointerOutOfBounds) {
    findings.push({
      code: 'RAW_TIFF_DATA_TRUNCATED',
      severity: 'error',
      category: 'encoding',
      label: 'Datos de imagen RAW/TIFF truncados',
      detail: 'Los punteros StripOffsets/JPEGInterchangeFormat de los metadatos IFD apuntan más allá del final del archivo.',
    });
  }

  const ok = !badIfdTable && !pointerOutOfBounds;
  if (findings.length === 0) {
    findings.push({
      code: 'RAW_TIFF_OK',
      severity: 'ok',
      category: 'metadata',
      label: `Contenedor RAW/TIFF e IFD válidos (${ifdsChecked} directorio${ifdsChecked === 1 ? '' : 's'})`,
      detail: `Cabecera ${isLE ? 'Little-Endian II*' : 'Big-Endian MM*'} y punteros de metadatos verificados.`,
    });
  }
  return { ok, findings };
}

function inspectRawRafDeep(bytes: Uint8Array): { ok: boolean; findings: ForensicFinding[] } {
  const findings: ForensicFinding[] = [];
  if (bytes.length < 104 || readAscii(bytes, 0, 15) !== 'FUJIFILMCCD-RAW') {
    findings.push({
      code: 'RAW_RAF_BAD',
      severity: 'error',
      category: 'container',
      label: 'Cabecera Fujifilm RAF dañada',
      detail: 'No se encontró la firma estándar "FUJIFILMCCD-RAW".',
    });
    return { ok: false, findings };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jpegOffset = view.getUint32(84, false);
  const jpegLen = view.getUint32(88, false);
  const cfaOffset = view.getUint32(100, false);
  if (jpegOffset === 0 || jpegOffset + jpegLen > bytes.length || (cfaOffset > 0 && cfaOffset >= bytes.length)) {
    findings.push({
      code: 'RAW_RAF_TRUNCATED',
      severity: 'error',
      category: 'container',
      label: 'Contenedor Fujifilm RAF truncado',
      detail: `Los punteros internos de la cabecera RAF superan el tamaño del archivo (${bytes.length} B).`,
    });
    return { ok: false, findings };
  }
  findings.push({
    code: 'RAW_RAF_OK',
    severity: 'ok',
    category: 'container',
    label: 'Contenedor Fujifilm RAF íntegro',
    detail: 'Firma FUJIFILMCCD-RAW y punteros internos de preview/CFA verificados.',
  });
  return { ok: true, findings };
}

function inspectRawMp4Deep(bytes: Uint8Array): {
  ok: boolean;
  brand: string;
  findings: ForensicFinding[];
} {
  const findings: ForensicFinding[] = [];
  if (bytes.length < 16) {
    findings.push({
      code: 'RAW_MP4_BAD',
      severity: 'error',
      category: 'container',
      label: 'Contenedor RAW/MP4 incompleto',
      detail: 'Archivo demasiado corto para contenedor ISO BMFF.',
    });
    return { ok: false, brand: '', findings };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(bytes, 4, 4) !== 'ftyp') {
    findings.push({
      code: 'RAW_MP4_BAD',
      severity: 'error',
      category: 'container',
      label: 'Falta caja inicial ftyp en RAW/MP4',
      detail: 'La estructura ISO BMFF (CR3/HEIC/HEIF) está corrupta al inicio.',
    });
    return { ok: false, brand: '', findings };
  }

  const brand = readAscii(bytes, 8, 4).trim();
  let offset = 0;
  let boxCount = 0;
  let hasMoovOrMeta = false;
  let truncated = false;

  while (offset + 8 <= bytes.length && boxCount < 256) {
    let size = view.getUint32(offset, false);
    const boxType = readAscii(bytes, offset + 4, 4);
    if (size === 1 && offset + 16 <= bytes.length) {
      const hi = view.getUint32(offset + 8, false);
      const lo = view.getUint32(offset + 12, false);
      size = hi === 0 ? lo : bytes.length - offset;
    } else if (size === 0) {
      size = bytes.length - offset;
    }

    if (size < 8 || offset + size > bytes.length) {
      truncated = true;
      findings.push({
        code: 'RAW_MP4_TRUNCATED',
        severity: 'error',
        category: 'container',
        label: `Contenedor ISO/MP4 (${brand}) truncado`,
        detail: `La caja "${boxType}" #${boxCount + 1} en offset ${offset} excede el tamaño del archivo.`,
      });
      break;
    }

    if (boxType === 'moov' || boxType === 'meta') hasMoovOrMeta = true;
    offset += size;
    boxCount++;
  }

  if (!truncated && !hasMoovOrMeta) {
    findings.push({
      code: 'RAW_MP4_NO_META',
      severity: 'error',
      category: 'metadata',
      label: `Falta caja de metadatos moov/meta (${brand})`,
      detail: 'El contenedor ISO BMFF no incluye el árbol de metadatos necesario para decodificar la imagen.',
    });
  }

  const ok = !findings.some((f) => f.severity === 'error');
  if (findings.length === 0) {
    findings.push({
      code: 'RAW_MP4_OK',
      severity: 'ok',
      category: 'container',
      label: `Contenedor ISO/MP4 (${brand}) íntegro`,
      detail: `${boxCount} cajas verificadas con árbol de metadatos completo.`,
    });
  }
  return { ok, brand, findings };
}

/**
 * Extracts the largest complete embedded JPEG stream (`FF D8 FF ... FF D9`)
 * inside a RAW TIFF, RAF, or MP4/CR3 container.
 */
export function extractLargestEmbeddedJpeg(bytes: Uint8Array): ArrayBuffer | null {
  let bestStart = -1;
  let bestEnd = -1;
  let bestLen = 0;

  const maxScan = Math.min(bytes.length - 4, 24 * 1024 * 1024);

  for (let i = 12; i < maxScan; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      const m = bytes[i + 3];
      if (
        (m >= 0xe0 && m <= 0xef) ||
        m === 0xdb ||
        m === 0xc0 ||
        m === 0xc4 ||
        m === 0xfe
      ) {
        const searchEnd = Math.min(bytes.length - 1, i + 12 * 1024 * 1024);
        for (let j = i + 4; j < searchEnd; j++) {
          if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
            const candidateLen = j + 2 - i;
            if (candidateLen > bestLen && candidateLen >= 1024) {
              bestLen = candidateLen;
              bestStart = i;
              bestEnd = j + 2;
            }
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

async function attemptDecodeImageOnce(
  blob: Blob
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close(),
        };
      }
      bitmap.close();
    } catch {
      // Fall through to <img> decoding fallback
    }
  }

  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({
          source: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
          cleanup: () => {
            img.src = '';
            URL.revokeObjectURL(url);
          },
        });
      } else {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Deterministic image decoder with automatic single retry after a brief GC/GPU yield.
 * Eliminates intermittent false DECODE_FAIL errors caused by GPU texture/memory pressure
 * during large or back-to-back folder re-scans.
 */
async function decodeImageSource(
  blob: Blob
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void } | null> {
  const first = await attemptDecodeImageOnce(blob);
  if (first) return first;

  // Brief yield so browser releases transient GPU/bitmap memory, then retry cleanly once
  await new Promise((r) => setTimeout(r, 60));
  return attemptDecodeImageOnce(blob);
}

interface VisualRegionFingerprint {
  dHash: string;
  vHash: string;
  colorSig: number[];
  entropy: number;
}

/**
 * Computes a deterministic multi-layer visual fingerprint for either the full image
 * or its upper half:
 * - 64-bit horizontal gradient hash (dHash)
 * - 64-bit vertical gradient hash (vHash)
 * - Compact spatial RGB color grid (6x6 for full image, 6x3 for top half)
 * - Effective visual contrast/entropy (penalizing blown-out pure white or crushed black regions)
 */
function computeVisualFingerprintFromCanvas(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  cropTopHalf: boolean
): VisualRegionFingerprint {
  const sy = 0;
  const sh = cropTopHalf ? Math.max(4, Math.floor(srcHeight * 0.5)) : srcHeight;

  let dHash = '0000000000000000';
  let vHash = '0000000000000000';
  let entropy = 0;

  // 1. 9x9 luminance grid -> horizontal dHash (64b) + vertical vHash (64b) + contrast entropy
  const cGrad = document.createElement('canvas');
  cGrad.width = 9;
  cGrad.height = 9;
  try {
    const ctx = cGrad.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(source, 0, sy, srcWidth, sh, 0, 0, 9, 9);
      const data = ctx.getImageData(0, 0, 9, 9).data;

      const gray = new Float32Array(81);
      let sum = 0;
      let sum2 = 0;
      let nonExtremeCount = 0;

      for (let i = 0; i < 81; i++) {
        const o = i * 4;
        const lum = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
        gray[i] = lum;
        sum += lum;
        sum2 += lum * lum;
        if (lum > 8 && lum < 247) nonExtremeCount++;
      }

      const mean = sum / 81;
      const stdDev = Math.sqrt(Math.max(0, sum2 / 81 - mean * mean));
      const usableRatio = nonExtremeCount / 81;
      // Scale effective entropy down when a region is mostly blown-out white or crushed black
      entropy = Math.round(stdDev * Math.min(1, usableRatio / 0.45) * 10) / 10;

      let hBits = 0n;
      let vBits = 0n;
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const cur = gray[y * 9 + x];
          const right = gray[y * 9 + x + 1];
          const below = gray[(y + 1) * 9 + x];
          hBits = (hBits << 1n) | (cur > right ? 1n : 0n);
          vBits = (vBits << 1n) | (cur > below ? 1n : 0n);
        }
      }
      dHash = hBits.toString(16).padStart(16, '0');
      vHash = vBits.toString(16).padStart(16, '0');
    }
  } finally {
    cGrad.width = 0;
    cGrad.height = 0;
  }

  // 2. Compact spatial RGB grid (6x6 = 108 values for full image, 6x3 = 54 values for top half)
  const cw = 6;
  const ch = cropTopHalf ? 3 : 6;
  const colorSig: number[] = [];
  const cCol = document.createElement('canvas');
  cCol.width = cw;
  cCol.height = ch;
  try {
    const ctx = cCol.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(source, 0, sy, srcWidth, sh, 0, 0, cw, ch);
      const data = ctx.getImageData(0, 0, cw, ch).data;
      for (let i = 0; i < cw * ch; i++) {
        const o = i * 4;
        colorSig.push(data[o], data[o + 1], data[o + 2]);
      }
    }
  } finally {
    cCol.width = 0;
    cCol.height = 0;
  }

  return { dHash, vHash, colorSig, entropy };
}

/**
 * Extracts pure downsampled pixel grids for scale-, format-, and rotation-invariant
 * pixel-to-pixel comparison:
 * - pixelLuma16: 16x16 = 256 luminance values (0..255)
 * - pixelRgb8: 8x8x3 = 192 spatial RGB values (0..255)
 */
function computePixelGridsFromCanvas(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number
): { pixelLuma16: number[]; pixelRgb8: number[] } {
  const pixelLuma16: number[] = [];
  const pixelRgb8: number[] = [];

  // Two-step downscale for very large images (> 128px) produces smooth, anti-aliased grids
  // that stay virtually identical regardless of source resolution (e.g. 5472px vs 800px).
  const maxSrc = Math.max(srcWidth, srcHeight);
  let intermediateCanvas: HTMLCanvasElement | null = null;
  let drawSource: CanvasImageSource = source;
  let drawW = srcWidth;
  let drawH = srcHeight;

  if (maxSrc > 128) {
    intermediateCanvas = document.createElement('canvas');
    intermediateCanvas.width = 64;
    intermediateCanvas.height = 64;
    const iCtx = intermediateCanvas.getContext('2d', { willReadFrequently: true });
    if (iCtx) {
      iCtx.imageSmoothingEnabled = true;
      iCtx.imageSmoothingQuality = 'high';
      iCtx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, 64, 64);
      drawSource = intermediateCanvas;
      drawW = 64;
      drawH = 64;
    }
  }

  try {
    // 1. 16x16 luminance grid (256 spatial pixels)
    const c16 = document.createElement('canvas');
    c16.width = 16;
    c16.height = 16;
    try {
      const ctx = c16.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(drawSource, 0, 0, drawW, drawH, 0, 0, 16, 16);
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

    // 2. 8x8 RGB grid (192 spatial color channels)
    const c8 = document.createElement('canvas');
    c8.width = 8;
    c8.height = 8;
    try {
      const ctx = c8.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(drawSource, 0, 0, drawW, drawH, 0, 0, 8, 8);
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
  } finally {
    if (intermediateCanvas) {
      intermediateCanvas.width = 0;
      intermediateCanvas.height = 0;
    }
  }

  return { pixelLuma16, pixelRgb8 };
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
  let data: Uint8ClampedArray;
  try {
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
    data = ctx.getImageData(0, 0, w, h).data;
  } finally {
    c.width = 0;
    c.height = 0;
  }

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

    // Detect uniform GRAY bands (both neutral and slightly tinted gray from JPEG/decoder corruption),
    // explicitly excluding black/near-black zones (< 42), blown-out white (> 232),
    // and saturated colored bands (avgChroma >= 28).
    const isGrayRow = std < 3.5 && avgChroma < 28 && mean >= 42 && mean <= 232;
    rowFlat[y] = isGrayRow ? 1 : 0;
  }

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
  try {
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(source, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.82);
  } finally {
    c.width = 0;
    c.height = 0;
  }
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
  const magicFormat = detectMagicFormat(bytes);
  const extFormat = expectedFormatFromExtension(ext);
  const format: ImageFormatKind = magicFormat ?? extFormat;
  const findings: ForensicFinding[] = [];
  const sha256 = await computeSha256Hex(buffer);

  let eofMarkerOk: boolean | null = null;
  let rawContainerOk: boolean | null = null;
  let embeddedPreviewFound: boolean | null = null;
  let decodeBlob: Blob | null = null;
  let headerDims: { width: number; height: number } | null = null;

  // 1. Empty / trivially tiny file
  if (bytes.length < 32) {
    findings.push({
      code: 'FILE_TOO_SMALL',
      severity: 'error',
      category: 'container',
      label: 'Archivo vacío o truncado',
      detail: `Solo contiene ${bytes.length} bytes.`,
    });
  } else {
    // 2. Dead / zero-filled bad sector check
    const fillCheck = checkConstantFillFile(bytes);
    if (fillCheck.isDead) {
      findings.push({
        code: 'DEAD_SECTOR_FILL',
        severity: 'error',
        category: 'encoding',
        label: `Archivo relleno de bytes 0x${fillCheck.fillByte.toString(16).toUpperCase().padStart(2, '0')}`,
        detail: 'Más del 98 % del archivo son bytes repetidos sin datos reales de imagen (sectores vacíos o recuperación fallida).',
      });
    }
  }

  // 3. Extension vs real binary signature mismatch
  if (
    config.checkMetadataHeaders &&
    magicFormat &&
    extFormat !== 'DESCONOCIDO' &&
    magicFormat !== extFormat
  ) {
    findings.push({
      code: 'FORMAT_EXT_MISMATCH',
      severity: 'warning',
      category: 'metadata',
      label: `Extensión .${ext} no coincide con la firma real (${magicFormat})`,
      detail: `El nombre termina en .${ext}, pero el encabezado binario corresponde a formato ${magicFormat}.`,
    });
  } else if (!magicFormat && bytes.length >= 32 && extFormat !== 'DESCONOCIDO') {
    findings.push({
      code: 'UNKNOWN_MAGIC_HEADER',
      severity: 'error',
      category: 'container',
      label: `Firma binaria irreconocible para .${ext}`,
      detail: 'Los primeros bytes del archivo no coinciden con ninguna cabecera de imagen válida.',
    });
  }

  // 4. Format-specific deep binary, metadata & encoding checks
  if (format === 'JPEG') {
    const report = inspectJpegDeep(bytes, false);
    eofMarkerOk = report.soiOk && report.eoiOk;
    headerDims = report.headerDims;
    findings.push(...report.findings);
    decodeBlob = new Blob([buffer], { type: 'image/jpeg' });
  } else if (format === 'PNG') {
    const report = inspectPngDeep(bytes);
    eofMarkerOk = report.sigOk && report.iendOk;
    headerDims = report.headerDims;
    findings.push(...report.findings);
    decodeBlob = new Blob([buffer], { type: 'image/png' });
  } else if (format === 'WEBP') {
    const report = inspectWebpDeep(bytes);
    eofMarkerOk = report.ok;
    findings.push(...report.findings);
    decodeBlob = new Blob([buffer], { type: 'image/webp' });
  } else if (format === 'GIF') {
    const report = inspectGifDeep(bytes);
    eofMarkerOk = report.ok;
    findings.push(...report.findings);
    decodeBlob = new Blob([buffer], { type: 'image/gif' });
  } else if (format === 'BMP') {
    const report = inspectBmpDeep(bytes);
    eofMarkerOk = report.ok;
    findings.push(...report.findings);
    decodeBlob = new Blob([buffer], { type: 'image/bmp' });
  } else if (format === 'RAW-TIFF') {
    const report = inspectRawTiffDeep(bytes);
    rawContainerOk = report.ok;
    findings.push(...report.findings);

    const embedded = extractLargestEmbeddedJpeg(bytes);
    if (embedded) {
      embeddedPreviewFound = true;
      const previewReport = inspectJpegDeep(new Uint8Array(embedded), true);
      const previewIssues = previewReport.findings.filter((f) => f.severity !== 'ok');
      if (previewIssues.length > 0) {
        findings.push(...previewIssues);
      } else {
        findings.push({
          code: 'RAW_PREVIEW_OK',
          severity: 'ok',
          category: 'encoding',
          label: 'Preview JPEG embebido verificado',
          detail: `Vista previa interna JPEG de ${Math.round(embedded.byteLength / 1024)} KB íntegra.`,
        });
      }
      decodeBlob = new Blob([embedded], { type: 'image/jpeg' });
    } else {
      embeddedPreviewFound = false;
      findings.push({
        code: 'RAW_NO_PREVIEW',
        severity: 'warning',
        category: 'container',
        label: 'Sin preview JPEG embebido',
        detail: 'No se encontró un flujo JPEG completo (FF D8...FF D9) dentro del RAW.',
      });
      decodeBlob = new Blob([buffer], { type: 'image/tiff' });
    }
  } else if (format === 'RAW-RAF') {
    const report = inspectRawRafDeep(bytes);
    rawContainerOk = report.ok;
    findings.push(...report.findings);

    const embedded = extractLargestEmbeddedJpeg(bytes);
    if (embedded) {
      embeddedPreviewFound = true;
      const previewReport = inspectJpegDeep(new Uint8Array(embedded), true);
      const previewIssues = previewReport.findings.filter((f) => f.severity !== 'ok');
      if (previewIssues.length > 0) {
        findings.push(...previewIssues);
      } else {
        findings.push({
          code: 'RAW_PREVIEW_OK',
          severity: 'ok',
          category: 'encoding',
          label: 'Preview JPEG embebido verificado',
          detail: `Vista previa interna de ${Math.round(embedded.byteLength / 1024)} KB íntegra.`,
        });
      }
      decodeBlob = new Blob([embedded], { type: 'image/jpeg' });
    } else {
      embeddedPreviewFound = false;
      findings.push({
        code: 'RAW_NO_PREVIEW',
        severity: 'warning',
        category: 'container',
        label: 'Sin preview JPEG embebido',
        detail: 'No se encontró vista previa JPEG dentro del archivo Fujifilm RAF.',
      });
      decodeBlob = new Blob([buffer]);
    }
  } else if (format === 'RAW-MP4') {
    const report = inspectRawMp4Deep(bytes);
    rawContainerOk = report.ok;
    findings.push(...report.findings);

    const embedded = extractLargestEmbeddedJpeg(bytes);
    if (embedded) {
      embeddedPreviewFound = true;
      const previewReport = inspectJpegDeep(new Uint8Array(embedded), true);
      const previewIssues = previewReport.findings.filter((f) => f.severity !== 'ok');
      if (previewIssues.length > 0) {
        findings.push(...previewIssues);
      } else {
        findings.push({
          code: 'RAW_PREVIEW_OK',
          severity: 'ok',
          category: 'encoding',
          label: 'Preview JPEG embebido verificado',
          detail: `Vista previa JPEG interna de ${Math.round(embedded.byteLength / 1024)} KB íntegra.`,
        });
      }
      decodeBlob = new Blob([embedded], { type: 'image/jpeg' });
    } else {
      embeddedPreviewFound = false;
      findings.push({
        code: 'RAW_NO_PREVIEW',
        severity: 'warning',
        category: 'container',
        label: 'Sin preview JPEG embebido',
        detail: 'El contenedor ISO/MP4 no expone una vista previa JPEG decodificable.',
      });
      decodeBlob = new Blob([buffer]);
    }
  } else {
    decodeBlob = new Blob([buffer]);
  }

  // 5. Visual pixel decoding & internal forensic fingerprints
  const exifShot = extractExifShotFingerprint(bytes, format);
  const binaryChunkHashes = computeBinaryChunkHashes(bytes);

  let decodesOk = false;
  let width = headerDims?.width ?? 0;
  let height = headerDims?.height ?? 0;
  let dHash: string | null = null;
  let vHash: string | null = null;
  let dHashTop: string | null = null;
  let vHashTop: string | null = null;
  let colorSig: number[] | null = null;
  let colorSigTop: number[] | null = null;
  let pixelLuma16: number[] | null = null;
  let pixelRgb8: number[] | null = null;
  let exifThumbLuma16: number[] | null = null;
  let exifThumbRgb8: number[] | null = null;
  let visualEntropy = 0;
  let visualEntropyTop = 0;
  let bandAnalysis: BandAnalysisResult | null = null;
  let thumbnailUrl: string | null = null;

  if (decodeBlob) {
    const decoded = await decodeImageSource(decodeBlob);
    if (decoded && decoded.width > 0 && decoded.height > 0) {
      try {
        decodesOk = true;
        width = decoded.width;
        height = decoded.height;

        // Verify decoded bitmap dimensions match binary SOF/IHDR header (allowing 90°/270° EXIF rotation swap)
        if (headerDims) {
          const exactMatch = headerDims.width === width && headerDims.height === height;
          const rotatedMatch = headerDims.width === height && headerDims.height === width;
          if (!exactMatch && !rotatedMatch) {
            findings.push({
              code: 'HEADER_DIMS_MISMATCH',
              severity: 'error',
              category: 'encoding',
              label: 'Dimensiones de cabecera no coinciden con los píxeles',
              detail: `La cabecera declara ${headerDims.width}×${headerDims.height} px pero el decodificador obtuvo ${width}×${height} px.`,
            });
          }
        }

        const fullFp = computeVisualFingerprintFromCanvas(decoded.source, width, height, false);
        const topFp = computeVisualFingerprintFromCanvas(decoded.source, width, height, true);
        const grids = computePixelGridsFromCanvas(decoded.source, width, height);
        dHash = fullFp.dHash;
        vHash = fullFp.vHash;
        colorSig = fullFp.colorSig;
        visualEntropy = fullFp.entropy;
        dHashTop = topFp.dHash;
        vHashTop = topFp.vHash;
        colorSigTop = topFp.colorSig;
        visualEntropyTop = topFp.entropy;
        pixelLuma16 = grids.pixelLuma16.length === 256 ? grids.pixelLuma16 : null;
        pixelRgb8 = grids.pixelRgb8.length === 192 ? grids.pixelRgb8 : null;

        bandAnalysis = analyzeHorizontalBands(
          decoded.source,
          width,
          height,
          config.flatBandMinPercent
        );
        thumbnailUrl = createThumbnailDataUrl(decoded.source, width, height);

        if (config.detectGrayBands && bandAnalysis.hasSuspiciousBand) {
          findings.push({
            code: 'FLAT_GRAY_BAND',
            severity: 'warning',
            category: 'visual',
            label: `Franja horizontal gris (${bandAnalysis.largestContiguousPercent}%)`,
            detail: `Detectada banda gris uniforme entre el ${bandAnalysis.bandStartPercent}% y el ${bandAnalysis.bandEndPercent}% de la altura (se excluyen zonas negras).`,
          });
        } else {
          findings.push({
            code: 'DECODE_OK',
            severity: 'ok',
            category: 'visual',
            label: config.detectGrayBands
              ? 'Decodificación visual sin franjas grises'
              : 'Decodificación visual correcta (franja gris desactivada)',
            detail: `${width} × ${height} px renderizados correctamente.`,
          });
        }

        // Possible thumbnail / low-resolution preview alert
        if (config.detectPossibleThumbnails) {
          const maxEdge = Math.max(width, height);
          const sizeKb = Math.round((bytes.length / 1024) * 10) / 10;
          const lowRes = maxEdge <= config.thumbnailMaxEdgePx;
          const lowWeight = bytes.length <= config.thumbnailMaxSizeKb * 1024;
          if (lowRes || lowWeight) {
            const reasons: string[] = [];
            if (lowRes) {
              reasons.push(`lado máx. ${maxEdge} px ≤ ${config.thumbnailMaxEdgePx} px`);
            }
            if (lowWeight) {
              reasons.push(`peso ${sizeKb} KB ≤ ${config.thumbnailMaxSizeKb} KB`);
            }
            findings.push({
              code: 'POSSIBLE_THUMBNAIL',
              severity: 'warning',
              category: 'metadata',
              label: `Posible miniatura (${width}×${height} px · ${sizeKb} KB)`,
              detail: `Por debajo del umbral configurado (${reasons.join(' y ')}). Puede ser una vista previa o caché en vez de la foto original.`,
            });
          }
        }
      } finally {
        decoded.cleanup();
      }
    } else {
      decodesOk = false;
      const isValidRawWithoutPreview =
        (format === 'RAW-TIFF' || format === 'RAW-MP4' || format === 'RAW-RAF') &&
        rawContainerOk === true &&
        embeddedPreviewFound === false;
      findings.push({
        code: isValidRawWithoutPreview ? 'RAW_UNPREVIEWABLE' : 'DECODE_FAIL',
        severity: isValidRawWithoutPreview ? 'warning' : 'error',
        category: 'visual',
        label: isValidRawWithoutPreview
          ? 'RAW sin vista previa decodificable en navegador'
          : 'Error al decodificar la imagen',
        detail: isValidRawWithoutPreview
          ? 'El contenedor binario parece válido pero no incluye JPEG embebido para inspección visual.'
          : 'El navegador no pudo renderizar los píxeles de este archivo.',
      });

      // Forensic fallback: try decoding any surviving internal EXIF IFD1 thumbnail / secondary JPEG stream
      // purely to extract pixel grids for matching (main file remains marked undecodable / damaged)
      if (bytes.length >= 1024) {
        const embeddedCandidates = extractFallbackEmbeddedJpegs(bytes);
        for (const streamBuf of embeddedCandidates) {
          const thumbDec = await decodeImageSource(new Blob([streamBuf], { type: 'image/jpeg' }));
          if (thumbDec && thumbDec.width >= 32 && thumbDec.height >= 32) {
            try {
              const thumbGrids = computeTrimmedThumbPixelGrids(
                thumbDec.source,
                thumbDec.width,
                thumbDec.height
              );
              if (thumbGrids.pixelLuma16.length === 256 && thumbGrids.pixelRgb8.length === 192) {
                exifThumbLuma16 = thumbGrids.pixelLuma16;
                exifThumbRgb8 = thumbGrids.pixelRgb8;
                break;
              }
            } finally {
              thumbDec.cleanup();
            }
          }
        }
      }
    }
  }

  // If metadata header checks are disabled, exclude optional EXIF/XMP/ICC metadata findings (keeping POSSIBLE_THUMBNAIL controlled by its own toggle)
  const effectiveFindings = config.checkMetadataHeaders
    ? findings
    : findings.filter(
        (f) =>
          f.category !== 'metadata' ||
          f.code === 'POSSIBLE_THUMBNAIL' ||
          f.code === 'RAW_TIFF_IFD_BAD' ||
          f.code === 'RAW_TIFF_IFD_TRUNCATED' ||
          f.code === 'RAW_MP4_NO_META'
      );

  // Final health verdict combining metadata, encoding, container & visual layers
  const hasError = effectiveFindings.some((f) => f.severity === 'error');
  const hasWarning = effectiveFindings.some((f) => f.severity === 'warning');
  let health: HealthStatus = 'sana';
  if (
    hasError ||
    (!decodesOk && !(rawContainerOk === true && embeddedPreviewFound === false))
  ) {
    health = 'dañada';
  } else if (hasWarning || (config.detectGrayBands && bandAnalysis?.hasSuspiciousBand)) {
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
    findings: effectiveFindings,
    bandAnalysis,
    sha256,
    dHash,
    vHash,
    dHashTop,
    vHashTop,
    colorSig,
    colorSigTop,
    pixelLuma16,
    pixelRgb8,
    exifThumbLuma16,
    exifThumbRgb8,
    exifShot,
    binaryChunkHashes: binaryChunkHashes.length > 0 ? binaryChunkHashes : null,
    visualEntropy,
    visualEntropyTop,
    thumbnailUrl,
  };
}
