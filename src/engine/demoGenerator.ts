import { VirtualDirectoryAdapter } from './fsAdapter';
import { QUARANTINE_LAB_DIR } from './types';

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

async function canvasToArrayBuffer(
  canvas: HTMLCanvasElement,
  mimeType: 'image/jpeg' | 'image/png',
  quality?: number
): Promise<ArrayBuffer> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), mimeType, quality)
  );
  if (!blob) throw new Error('No se pudo codificar la muestra de prueba.');
  return blob.arrayBuffer();
}

/**
 * Draws distinct, rich photographic-like synthetic scenes so perceptual dHash
 * differentiates each image accurately and users can inspect visual details clearly.
 */
function drawSceneLighthouse(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, '#183354');
  sky.addColorStop(0.55, '#427099');
  sky.addColorStop(1, '#e8b47c');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.62);

  // Sun glow
  const sun = ctx.createRadialGradient(w * 0.72, h * 0.48, 4, w * 0.72, h * 0.48, w * 0.2);
  sun.addColorStop(0, '#fff3c4');
  sun.addColorStop(0.4, 'rgba(246,193,119,0.55)');
  sun.addColorStop(1, 'rgba(246,193,119,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h * 0.65);

  // Sea
  const sea = ctx.createLinearGradient(0, h * 0.6, 0, h);
  sea.addColorStop(0, '#1f4566');
  sea.addColorStop(1, '#0b1d2e');
  ctx.fillStyle = sea;
  ctx.fillRect(0, h * 0.6, w, h * 0.4);

  // Wave highlights
  ctx.strokeStyle = 'rgba(255, 224, 178, 0.25)';
  ctx.lineWidth = Math.max(1, h * 0.004);
  for (let i = 0; i < 18; i++) {
    const y = h * (0.63 + i * 0.02);
    ctx.beginPath();
    ctx.moveTo(w * (0.1 + (i % 5) * 0.12), y);
    ctx.lineTo(w * (0.35 + (i % 4) * 0.16), y);
    ctx.stroke();
  }

  // Rocky headland
  ctx.fillStyle = '#25262b';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.76);
  ctx.lineTo(w * 0.22, h * 0.61);
  ctx.lineTo(w * 0.42, h * 0.65);
  ctx.lineTo(w * 0.48, h * 0.77);
  ctx.lineTo(0, h * 0.85);
  ctx.closePath();
  ctx.fill();

  // Lighthouse tower
  ctx.fillStyle = '#f2f0ea';
  ctx.beginPath();
  ctx.moveTo(w * 0.26, h * 0.62);
  ctx.lineTo(w * 0.285, h * 0.28);
  ctx.lineTo(w * 0.325, h * 0.28);
  ctx.lineTo(w * 0.35, h * 0.62);
  ctx.closePath();
  ctx.fill();

  // Red stripes
  ctx.fillStyle = '#c43b31';
  ctx.fillRect(w * 0.28, h * 0.36, w * 0.05, h * 0.055);
  ctx.fillRect(w * 0.272, h * 0.48, w * 0.066, h * 0.055);

  // Lantern dome
  ctx.fillStyle = '#1e2024';
  ctx.fillRect(w * 0.28, h * 0.23, w * 0.05, h * 0.05);
  ctx.fillStyle = '#ffd166';
  ctx.fillRect(w * 0.292, h * 0.242, w * 0.026, h * 0.028);
}

function drawSceneMountains(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.65);
  sky.addColorStop(0, '#2a2240');
  sky.addColorStop(0.5, '#9d4c5c');
  sky.addColorStop(1, '#f0a663');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Far range
  ctx.fillStyle = '#47364f';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.68);
  ctx.lineTo(w * 0.18, h * 0.38);
  ctx.lineTo(w * 0.36, h * 0.56);
  ctx.lineTo(w * 0.58, h * 0.3);
  ctx.lineTo(w * 0.78, h * 0.52);
  ctx.lineTo(w, h * 0.36);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Snow caps
  ctx.fillStyle = '#f4d9c6';
  ctx.beginPath();
  ctx.moveTo(w * 0.58, h * 0.3);
  ctx.lineTo(w * 0.63, h * 0.38);
  ctx.lineTo(w * 0.59, h * 0.37);
  ctx.lineTo(w * 0.55, h * 0.4);
  ctx.lineTo(w * 0.52, h * 0.38);
  ctx.closePath();
  ctx.fill();

  // Pine ridge foreground
  ctx.fillStyle = '#191d24';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.72);
  ctx.lineTo(w * 0.3, h * 0.63);
  ctx.lineTo(w * 0.65, h * 0.76);
  ctx.lineTo(w, h * 0.62);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Alpine lake reflection
  const lake = ctx.createLinearGradient(0, h * 0.77, 0, h);
  lake.addColorStop(0, '#78485a');
  lake.addColorStop(1, '#262133');
  ctx.fillStyle = lake;
  ctx.fillRect(w * 0.14, h * 0.79, w * 0.72, h * 0.17);
}

function drawSceneCourtyard(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Bright architectural Mediterranean courtyard
  ctx.fillStyle = '#5389c9';
  ctx.fillRect(0, 0, w, h * 0.4);

  // Warm limestone wall
  ctx.fillStyle = '#e8dec9';
  ctx.fillRect(0, h * 0.25, w, h * 0.5);

  // Terracotta tile floor
  ctx.fillStyle = '#b76747';
  ctx.fillRect(0, h * 0.72, w, h * 0.28);

  // Arches
  ctx.fillStyle = '#332b26';
  for (let i = 0; i < 3; i++) {
    const cx = w * (0.22 + i * 0.28);
    ctx.beginPath();
    ctx.arc(cx, h * 0.52, w * 0.085, Math.PI, 0);
    ctx.lineTo(cx + w * 0.085, h * 0.73);
    ctx.lineTo(cx - w * 0.085, h * 0.73);
    ctx.closePath();
    ctx.fill();
  }

  // Diagonal sunlight shadow
  ctx.fillStyle = 'rgba(255, 248, 224, 0.22)';
  ctx.beginPath();
  ctx.moveTo(w * 0.48, h * 0.25);
  ctx.lineTo(w, h * 0.25);
  ctx.lineTo(w, h);
  ctx.lineTo(w * 0.18, h);
  ctx.closePath();
  ctx.fill();

  // Olive tree pot
  ctx.fillStyle = '#7c452d';
  ctx.fillRect(w * 0.78, h * 0.64, w * 0.08, h * 0.12);
  ctx.fillStyle = '#4e6b48';
  ctx.beginPath();
  ctx.arc(w * 0.82, h * 0.56, w * 0.07, 0, Math.PI * 2);
  ctx.fill();
}

function drawSceneBotanical(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#1b2622';
  ctx.fillRect(0, 0, w, h);

  // Soft studio spotlight
  const glow = ctx.createRadialGradient(w * 0.5, h * 0.45, 10, w * 0.5, h * 0.45, w * 0.48);
  glow.addColorStop(0, '#2e4a3d');
  glow.addColorStop(1, '#121916');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // Leaves
  const leaves = [
    { x: 0.5, y: 0.52, rx: 0.14, ry: 0.28, rot: -0.45, color: '#4d8a5a' },
    { x: 0.53, y: 0.48, rx: 0.13, ry: 0.3, rot: 0.35, color: '#64a36e' },
    { x: 0.45, y: 0.6, rx: 0.11, ry: 0.22, rot: -0.85, color: '#396b45' },
    { x: 0.58, y: 0.62, rx: 0.1, ry: 0.2, rot: 0.9, color: '#3b7349' },
  ];
  for (const lf of leaves) {
    ctx.save();
    ctx.translate(w * lf.x, h * lf.y);
    ctx.rotate(lf.rot);
    ctx.fillStyle = lf.color;
    ctx.beginPath();
    ctx.ellipse(0, 0, w * lf.rx, h * lf.ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(220, 250, 224, 0.35)';
    ctx.lineWidth = Math.max(1.5, w * 0.004);
    ctx.beginPath();
    ctx.moveTo(0, -h * lf.ry * 0.85);
    ctx.lineTo(0, h * lf.ry * 0.85);
    ctx.stroke();
    ctx.restore();
  }
}

function drawSceneSkyline(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.7);
  sky.addColorStop(0, '#0a0f1f');
  sky.addColorStop(1, '#1c2c4d');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Moon
  ctx.fillStyle = '#f2ede1';
  ctx.beginPath();
  ctx.arc(w * 0.8, h * 0.2, w * 0.045, 0, Math.PI * 2);
  ctx.fill();

  // Buildings
  const towers = [
    [0.04, 0.48, 0.11],
    [0.16, 0.35, 0.12],
    [0.3, 0.26, 0.14],
    [0.46, 0.4, 0.11],
    [0.59, 0.31, 0.15],
    [0.76, 0.44, 0.12],
    [0.89, 0.52, 0.09],
  ];
  for (const [x, top, bw] of towers) {
    ctx.fillStyle = '#121826';
    ctx.fillRect(w * x, h * top, w * bw, h * (0.78 - top));
    // Lit windows
    ctx.fillStyle = '#f5c76b';
    for (let wy = top + 0.04; wy < 0.74; wy += 0.055) {
      for (let wx = x + 0.02; wx < x + bw - 0.025; wx += 0.03) {
        if (((Math.round(wx * 100) + Math.round(wy * 100)) % 3) !== 0) {
          ctx.fillRect(w * wx, h * wy, w * 0.015, h * 0.022);
        }
      }
    }
  }

  // Water foreground
  ctx.fillStyle = '#0c1528';
  ctx.fillRect(0, h * 0.78, w, h * 0.22);
}

function drawSceneForestRoad(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#2d3b2c';
  ctx.fillRect(0, 0, w, h);

  const mist = ctx.createLinearGradient(0, 0, 0, h * 0.55);
  mist.addColorStop(0, '#c8d6cc');
  mist.addColorStop(1, '#3e5240');
  ctx.fillStyle = mist;
  ctx.fillRect(0, 0, w, h * 0.55);

  // Winding road
  ctx.fillStyle = '#3b3c42';
  ctx.beginPath();
  ctx.moveTo(w * 0.46, h * 0.48);
  ctx.lineTo(w * 0.54, h * 0.48);
  ctx.lineTo(w * 0.78, h);
  ctx.lineTo(w * 0.22, h);
  ctx.closePath();
  ctx.fill();

  // Center line
  ctx.strokeStyle = '#e0c068';
  ctx.setLineDash([h * 0.04, h * 0.03]);
  ctx.lineWidth = Math.max(2, w * 0.006);
  ctx.beginPath();
  ctx.moveTo(w * 0.5, h * 0.5);
  ctx.lineTo(w * 0.5, h);
  ctx.stroke();
  ctx.setLineDash([]);

  // Tree trunks
  ctx.fillStyle = '#1b211a';
  for (let i = 0; i < 6; i++) {
    const lx = w * (0.04 + i * 0.06);
    const rx = w * (0.94 - i * 0.06);
    ctx.fillRect(lx, h * 0.1, w * 0.022, h * 0.85);
    ctx.fillRect(rx, h * 0.1, w * 0.022, h * 0.85);
  }
}

/**
 * Wraps an intact JPEG preview inside a valid little-endian TIFF container header
 * (`II*\0` + IFD stub + embedded JPEG stream) to realistically test RAW-TIFF analysis.
 */
function buildSyntheticRawTiffWithPreview(jpegBuffer: ArrayBuffer): ArrayBuffer {
  const jpegBytes = new Uint8Array(jpegBuffer);
  const headerSize = 64;
  const total = headerSize + jpegBytes.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);

  // Little-endian TIFF magic: 'I', 'I', 42, IFD offset = 8
  out[0] = 0x49;
  out[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);

  // Minimal 1-entry IFD at offset 8
  view.setUint16(8, 1, true); // 1 tag
  view.setUint16(10, 0x010f, true); // Make tag
  view.setUint16(12, 2, true); // ASCII
  view.setUint32(14, 4, true); // count
  out[18] = 0x4c; // 'L'
  out[19] = 0x41; // 'A'
  out[20] = 0x42; // 'B'
  out[21] = 0x00;
  view.setUint32(22, 0, true); // next IFD = 0

  // Embed full JPEG preview right after header
  out.set(jpegBytes, headerSize);
  return out.buffer;
}

/**
 * Builds two realistic VirtualDirectoryAdapters (LAB & MI) containing genuine binary
 * images that exercise every rule requested by the user:
 * 1) Flat gray horizontal band in bottom half of LAB (matched via top-half dHash + same dims)
 * 2) Truncated JPEG in LAB missing FF D9 (renamed by lab recovery)
 * 3) Healthy thumbnail in LAB vs full-resolution original in MI
 * 4) PNG missing IEND chunk in LAB vs healthy PNG in MI
 * 5) Valid RAW-TIFF (.nef) with embedded JPEG preview (exact SHA-256 match)
 * 6) MI-only photo inside nested subfolder (ready to bring to LAB/_desde_MI/)
 * 7) LAB-only healthy photo
 * 8) Existing quarantined photo inside LAB/_cuarentena_LAB/ (must be skipped on scan!)
 */
export async function createSyntheticDemoWorkspace(): Promise<{
  lab: VirtualDirectoryAdapter;
  mi: VirtualDirectoryAdapter;
}> {
  // 1. Lighthouse: MI intact (960x640), LAB with 46% gray horizontal corruption band across bottom
  const cLightMi = createCanvas(960, 640);
  drawSceneLighthouse(cLightMi.getContext('2d')!, 960, 640);
  const lightMiBuf = await canvasToArrayBuffer(cLightMi, 'image/jpeg', 0.92);

  const cLightLab = createCanvas(960, 640);
  const ctxLightLab = cLightLab.getContext('2d')!;
  drawSceneLighthouse(ctxLightLab, 960, 640);
  // Corrupt lower 46% with flat neutral gray band (classic recovery sector loss)
  ctxLightLab.fillStyle = '#808080';
  ctxLightLab.fillRect(0, Math.floor(640 * 0.54), 960, Math.ceil(640 * 0.46));
  const lightLabBuf = await canvasToArrayBuffer(cLightLab, 'image/jpeg', 0.9);

  // 2. Mountains: MI intact (960x640), LAB truncated JPEG missing FF D9 (and renamed by lab)
  const cMtn = createCanvas(960, 640);
  drawSceneMountains(cMtn.getContext('2d')!, 960, 640);
  const mtnMiBuf = await canvasToArrayBuffer(cMtn, 'image/jpeg', 0.92);
  // Truncate the last 22% of bytes so it has NO FF D9 marker (still partially decodable or fails EOF)
  const mtnLabTruncated = mtnMiBuf.slice(0, Math.floor(mtnMiBuf.byteLength * 0.78));

  // 3. Courtyard: MI full-res (1280x854), LAB healthy but recovered as a small thumbnail (320x214)
  const cCourtMi = createCanvas(1280, 854);
  drawSceneCourtyard(cCourtMi.getContext('2d')!, 1280, 854);
  const courtMiBuf = await canvasToArrayBuffer(cCourtMi, 'image/jpeg', 0.93);

  const cCourtLab = createCanvas(320, 214);
  const ctxCourtLab = cCourtLab.getContext('2d')!;
  ctxCourtLab.drawImage(cCourtMi, 0, 0, 320, 214);
  const courtLabBuf = await canvasToArrayBuffer(cCourtLab, 'image/jpeg', 0.76);

  // 4. Botanical PNG: MI intact with IEND, LAB truncated PNG missing IEND chunk
  const cBot = createCanvas(720, 540);
  drawSceneBotanical(cBot.getContext('2d')!, 720, 540);
  const botMiBuf = await canvasToArrayBuffer(cBot, 'image/png');
  // Strip last 18 bytes so PNG IEND chunk is missing
  const botLabMissingIend = botMiBuf.slice(0, Math.max(64, botMiBuf.byteLength - 18));

  // 5. RAW-TIFF (.nef) with embedded JPEG preview: identical SHA-256 in LAB and MI
  const cRaw = createCanvas(840, 560);
  drawSceneForestRoad(cRaw.getContext('2d')!, 840, 560);
  const rawPreviewJpeg = await canvasToArrayBuffer(cRaw, 'image/jpeg', 0.9);
  const rawNefBuf = buildSyntheticRawTiffWithPreview(rawPreviewJpeg);

  // 6. Night skyline: MI-only inside nested folder Viajes/2023/
  const cSky = createCanvas(1024, 680);
  drawSceneSkyline(cSky.getContext('2d')!, 1024, 680);
  const skyMiBuf = await canvasToArrayBuffer(cSky, 'image/jpeg', 0.92);

  // 7. LAB-only healthy photo
  const cLabOnly = createCanvas(800, 533);
  const ctxLabOnly = cLabOnly.getContext('2d')!;
  drawSceneCourtyard(ctxLabOnly, 800, 533);
  // Shift palette subtly so it doesn't match courtyard
  ctxLabOnly.fillStyle = 'rgba(20, 65, 110, 0.35)';
  ctxLabOnly.fillRect(0, 0, 800, 533);
  ctxLabOnly.fillStyle = '#f2c14e';
  ctxLabOnly.beginPath();
  ctxLabOnly.arc(160, 140, 75, 0, Math.PI * 2);
  ctxLabOnly.fill();
  const labOnlyBuf = await canvasToArrayBuffer(cLabOnly, 'image/jpeg', 0.9);

  const now = Date.now();

  const lab = new VirtualDirectoryAdapter('LAB_Simulacion_Recuperacion', [
    {
      path: 'Recuperadas/IMG_2041_faro.jpg',
      data: lightLabBuf,
      lastModified: now - 86400_000 * 2,
      mimeType: 'image/jpeg',
    },
    {
      path: 'Recuperadas/FILE_0089.jpg',
      data: mtnLabTruncated,
      lastModified: now - 86400_000 * 2,
      mimeType: 'image/jpeg',
    },
    {
      path: 'Recuperadas/REC_0112_patio.jpg',
      data: courtLabBuf,
      lastModified: now - 86400_000 * 3,
      mimeType: 'image/jpeg',
    },
    {
      path: 'Estudio/IMG_3310_botanica.png',
      data: botLabMissingIend,
      lastModified: now - 86400_000 * 4,
      mimeType: 'image/png',
    },
    {
      path: 'RAW/DSC_0415_bosque.nef',
      data: rawNefBuf,
      lastModified: now - 86400_000 * 5,
      mimeType: 'image/x-nikon-nef',
    },
    {
      path: 'Recuperadas/LAB_exclusiva_07.jpg',
      data: labOnlyBuf,
      lastModified: now - 86400_000 * 1,
      mimeType: 'image/jpeg',
    },
    // Pre-existing file inside _cuarentena_LAB to prove it is always skipped on scan
    {
      path: `${QUARANTINE_LAB_DIR}/ejemplo_ya_en_cuarentena.jpg`,
      data: courtLabBuf,
      lastModified: now - 86400_000 * 10,
      mimeType: 'image/jpeg',
    },
  ]);

  const mi = new VirtualDirectoryAdapter('MI_Copia_Seguridad', [
    {
      path: 'Costa/IMG_2041_faro.jpg',
      data: lightMiBuf,
      lastModified: now - 86400_000 * 90,
      mimeType: 'image/jpeg',
    },
    {
      path: 'Vacaciones/montana_atardecer.jpg',
      data: mtnMiBuf,
      lastModified: now - 86400_000 * 120,
      mimeType: 'image/jpeg',
    },
    {
      path: 'Arquitectura/patio_soleado.jpg',
      data: courtMiBuf,
      lastModified: now - 86400_000 * 150,
      mimeType: 'image/jpeg',
    },
    {
      path: 'Estudio/IMG_3310_botanica.png',
      data: botMiBuf,
      lastModified: now - 86400_000 * 60,
      mimeType: 'image/png',
    },
    {
      path: 'RAW/DSC_0415_bosque.nef',
      data: rawNefBuf,
      lastModified: now - 86400_000 * 180,
      mimeType: 'image/x-nikon-nef',
    },
    {
      path: 'Viajes/2023/noche_ciudad.jpg',
      data: skyMiBuf,
      lastModified: now - 86400_000 * 40,
      mimeType: 'image/jpeg',
    },
  ]);

  return { lab, mi };
}
