import { VirtualDirectoryAdapter } from './fsAdapter';
import { QUARANTINE_DIR } from './types';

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

function drawSceneLighthouse(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, '#183354');
  sky.addColorStop(0.55, '#427099');
  sky.addColorStop(1, '#e8b47c');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.62);

  const sun = ctx.createRadialGradient(w * 0.72, h * 0.48, 4, w * 0.72, h * 0.48, w * 0.2);
  sun.addColorStop(0, '#fff3c4');
  sun.addColorStop(0.4, 'rgba(246,193,119,0.55)');
  sun.addColorStop(1, 'rgba(246,193,119,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h * 0.65);

  const sea = ctx.createLinearGradient(0, h * 0.6, 0, h);
  sea.addColorStop(0, '#1f4566');
  sea.addColorStop(1, '#0b1d2e');
  ctx.fillStyle = sea;
  ctx.fillRect(0, h * 0.6, w, h * 0.4);

  ctx.fillStyle = '#25262b';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.76);
  ctx.lineTo(w * 0.22, h * 0.61);
  ctx.lineTo(w * 0.42, h * 0.65);
  ctx.lineTo(w * 0.48, h * 0.77);
  ctx.lineTo(0, h * 0.85);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#f2f0ea';
  ctx.beginPath();
  ctx.moveTo(w * 0.26, h * 0.62);
  ctx.lineTo(w * 0.285, h * 0.28);
  ctx.lineTo(w * 0.325, h * 0.28);
  ctx.lineTo(w * 0.35, h * 0.62);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#c43b31';
  ctx.fillRect(w * 0.28, h * 0.36, w * 0.05, h * 0.055);
  ctx.fillRect(w * 0.272, h * 0.48, w * 0.066, h * 0.055);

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

  ctx.fillStyle = '#f4d9c6';
  ctx.beginPath();
  ctx.moveTo(w * 0.58, h * 0.3);
  ctx.lineTo(w * 0.63, h * 0.38);
  ctx.lineTo(w * 0.59, h * 0.37);
  ctx.lineTo(w * 0.55, h * 0.4);
  ctx.lineTo(w * 0.52, h * 0.38);
  ctx.closePath();
  ctx.fill();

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
}

function drawSceneBotanical(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#1b2622';
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w * 0.5, h * 0.45, 10, w * 0.5, h * 0.45, w * 0.48);
  glow.addColorStop(0, '#2e4a3d');
  glow.addColorStop(1, '#121916');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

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
    ctx.restore();
  }
}

function drawSceneForestRoad(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#2d3b2c';
  ctx.fillRect(0, 0, w, h);

  const mist = ctx.createLinearGradient(0, 0, 0, h * 0.55);
  mist.addColorStop(0, '#c8d6cc');
  mist.addColorStop(1, '#3e5240');
  ctx.fillStyle = mist;
  ctx.fillRect(0, 0, w, h * 0.55);

  ctx.fillStyle = '#3b3c42';
  ctx.beginPath();
  ctx.moveTo(w * 0.46, h * 0.48);
  ctx.lineTo(w * 0.54, h * 0.48);
  ctx.lineTo(w * 0.78, h);
  ctx.lineTo(w * 0.22, h);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#1b211a';
  for (let i = 0; i < 6; i++) {
    ctx.fillRect(w * (0.04 + i * 0.06), h * 0.1, w * 0.022, h * 0.85);
    ctx.fillRect(w * (0.94 - i * 0.06), h * 0.1, w * 0.022, h * 0.85);
  }
}

function drawSceneCourtyard(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#5389c9';
  ctx.fillRect(0, 0, w, h * 0.4);
  ctx.fillStyle = '#e8dec9';
  ctx.fillRect(0, h * 0.25, w, h * 0.5);
  ctx.fillStyle = '#b76747';
  ctx.fillRect(0, h * 0.72, w, h * 0.28);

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

  // Add subtle natural texture so healthy sample has realistic photographic JPEG byte weight
  for (let y = 0; y < h; y += 6) {
    for (let x = 0; x < w; x += 6) {
      const n = ((x * 37 + y * 17) % 29) - 14;
      ctx.fillStyle = n > 0 ? `rgba(255,255,255,${n / 260})` : `rgba(0,0,0,${-n / 260})`;
      ctx.fillRect(x, y, 4, 4);
    }
  }
}

function injectCorruptExifApp1(jpegBuffer: ArrayBuffer): ArrayBuffer {
  const src = new Uint8Array(jpegBuffer);
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return jpegBuffer;
  // Build APP1 (FF E1) carrying "Exif\0\0" + corrupted TIFF header (bad byte order 0x58 0x58 & truncated IFD)
  const app1 = new Uint8Array([
    0xff, 0xe1,
    0x00, 0x14, // segment length = 20 bytes
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x58, 0x58, // invalid TIFF byte order (should be II or MM)
    0x00, 0x99, // invalid TIFF magic (should be 42)
    0x00, 0x00, 0x99, 0x99, // out-of-bounds IFD0 pointer
    0x00, 0x00, 0x00, 0x00,
  ]);
  const out = new Uint8Array(src.length + app1.length);
  out.set(src.subarray(0, 2), 0);
  out.set(app1, 2);
  out.set(src.subarray(2), 2 + app1.length);
  return out.buffer;
}

function buildSyntheticRawCr2WithPreview(jpegBuffer: ArrayBuffer): ArrayBuffer {
  const jpegBytes = new Uint8Array(jpegBuffer);
  const headerSize = 64;
  const out = new Uint8Array(headerSize + jpegBytes.byteLength);
  const view = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 16, true);
  // Canon CR2 signature at bytes 8..11
  out[8] = 0x43; // 'C'
  out[9] = 0x52; // 'R'
  out[10] = 0x02;
  out[11] = 0x00;
  view.setUint16(16, 1, true);
  out.set(jpegBytes, headerSize);
  return out.buffer;
}

export async function createSyntheticDemoDisks(): Promise<{
  primary: VirtualDirectoryAdapter;
  backup: VirtualDirectoryAdapter;
}> {
  // 1. Lighthouse: Primary has 46% gray band (Sospechosa), Backup has intact original
  const cLightOk = createCanvas(960, 640);
  drawSceneLighthouse(cLightOk.getContext('2d')!, 960, 640);
  const lightGoodBuf = await canvasToArrayBuffer(cLightOk, 'image/jpeg', 0.94);

  const cLightBad = createCanvas(960, 640);
  const ctxLightBad = cLightBad.getContext('2d')!;
  drawSceneLighthouse(ctxLightBad, 960, 640);
  ctxLightBad.fillStyle = '#808080';
  ctxLightBad.fillRect(0, Math.floor(640 * 0.54), 960, Math.ceil(640 * 0.46));
  const lightBadBuf = await canvasToArrayBuffer(cLightBad, 'image/jpeg', 0.92);

  // 2. Mountains: Primary truncated JPEG missing FF D9 (renamed FILE_0089.jpg), Backup intact
  const cMtn = createCanvas(960, 640);
  drawSceneMountains(cMtn.getContext('2d')!, 960, 640);
  const mtnGoodBuf = await canvasToArrayBuffer(cMtn, 'image/jpeg', 0.94);
  const mtnTruncatedBuf = mtnGoodBuf.slice(0, Math.floor(mtnGoodBuf.byteLength * 0.78));

  // 3. Botanical PNG: Primary missing IEND chunk, Backup intact
  const cBot = createCanvas(720, 540);
  drawSceneBotanical(cBot.getContext('2d')!, 720, 540);
  const botGoodBuf = await canvasToArrayBuffer(cBot, 'image/png');
  const botMissingIendBuf = botGoodBuf.slice(0, Math.max(64, botGoodBuf.byteLength - 18));

  // 4. Canon CR2 RAW (Primary has corrupted TIFF header, Backup has intact CR2)
  const cRaw = createCanvas(840, 560);
  drawSceneForestRoad(cRaw.getContext('2d')!, 840, 560);
  const rawPreview = await canvasToArrayBuffer(cRaw, 'image/jpeg', 0.92);
  const cr2GoodBuf = buildSyntheticRawCr2WithPreview(rawPreview);
  const cr2BadBuf = cr2GoodBuf.slice(0);
  new Uint8Array(cr2BadBuf)[0] = 0x00;
  new Uint8Array(cr2BadBuf)[1] = 0x00;

  // 5. Courtyard: Healthy full-res photo in Primary + Corrupt EXIF variant + Tiny Thumbnail variant
  const cCourt = createCanvas(1280, 854);
  drawSceneCourtyard(cCourt.getContext('2d')!, 1280, 854);
  const courtGoodBuf = await canvasToArrayBuffer(cCourt, 'image/jpeg', 0.95);
  const courtBadExifBuf = injectCorruptExifApp1(courtGoodBuf);

  const cCourtThumb = createCanvas(320, 214);
  drawSceneCourtyard(cCourtThumb.getContext('2d')!, 320, 214);
  const courtThumbBuf = await canvasToArrayBuffer(cCourtThumb, 'image/jpeg', 0.85);

  const now = Date.now();

  const primary = new VirtualDirectoryAdapter('Disco_1_Recuperacion', [
    { path: 'Verano/IMG_2041_faro.jpg', data: lightBadBuf, lastModified: now - 86400_000 * 3, mimeType: 'image/jpeg' },
    { path: 'Recuperadas/FILE_0089.jpg', data: mtnTruncatedBuf, lastModified: now - 86400_000 * 3, mimeType: 'image/jpeg' },
    { path: 'Estudio/IMG_3310_botanica.png', data: botMissingIendBuf, lastModified: now - 86400_000 * 4, mimeType: 'image/png' },
    { path: 'Canon_RAW/IMG_0415_bosque.cr2', data: cr2BadBuf, lastModified: now - 86400_000 * 5, mimeType: 'image/x-canon-cr2' },
    { path: 'Eventos/IMG_4820_metadatos_exif.jpg', data: courtBadExifBuf, lastModified: now - 86400_000 * 6, mimeType: 'image/jpeg' },
    { path: 'Recuperadas/IMG_0912_miniatura.jpg', data: courtThumbBuf, lastModified: now - 86400_000 * 7, mimeType: 'image/jpeg' },
    { path: 'Viajes/patio_soleado.jpg', data: courtGoodBuf, lastModified: now - 86400_000 * 2, mimeType: 'image/jpeg' },
    { path: `${QUARANTINE_DIR}/ya_en_cuarentena.jpg`, data: courtGoodBuf, lastModified: now - 86400_000 * 10, mimeType: 'image/jpeg' },
  ]);

  const backup = new VirtualDirectoryAdapter('Disco_2_Copia_Externa', [
    { path: 'Costa_2022/IMG_2041_faro.jpg', data: lightGoodBuf, lastModified: now - 86400_000 * 100, mimeType: 'image/jpeg' },
    { path: 'Pirineos/montana_atardecer.jpg', data: mtnGoodBuf, lastModified: now - 86400_000 * 110, mimeType: 'image/jpeg' },
    { path: 'Estudio/IMG_3310_botanica.png', data: botGoodBuf, lastModified: now - 86400_000 * 90, mimeType: 'image/png' },
    { path: 'Canon_RAW/IMG_0415_bosque.cr2', data: cr2GoodBuf, lastModified: now - 86400_000 * 120, mimeType: 'image/x-canon-cr2' },
    { path: 'Otras/patio_soleado.jpg', data: courtGoodBuf, lastModified: now - 86400_000 * 80, mimeType: 'image/jpeg' },
  ]);

  return { primary, backup };
}
