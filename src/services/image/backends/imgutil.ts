/**
 * Port of the parts of Alembic's src/lib/image.ts the image backends need
 * (blobToDataUrl, blobToBase64, imageSize, toPng, resizeBlob, maskToAlphaMask).
 *
 * Adapted for Mezzanine:
 * - base64 conversion goes through Blob.arrayBuffer instead of FileReader (same result,
 *   and it works outside the browser too).
 * - imageSize reads the PNG/JPEG/GIF/WebP headers directly instead of createImageBitmap
 *   (same dimensions for those formats; no decode needed).
 * - toPng / resizeBlob return the blob unchanged when it is already the requested format
 *   and size (no pointless re-encode); the canvas re-encode path runs in the Tauri
 *   webview, where canvas exists. Without canvas (tests) they throw a clear error.
 */

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return `data:${blob.type || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const url = await blobToDataUrl(blob);
  return url.slice(url.indexOf(',') + 1);
}

/** Width/height from the image headers (PNG, JPEG, GIF, WebP). No pixel decode. */
export async function imageSize(blob: Blob): Promise<{ width: number; height: number }> {
  const head = new Uint8Array(await blob.slice(0, 64 * 1024).arrayBuffer());
  const u16 = (o: number) => (head[o] << 8) | head[o + 1];
  const u32 = (o: number) => ((head[o] << 24) | (head[o + 1] << 16) | (head[o + 2] << 8) | head[o + 3]) >>> 0;
  const ascii = (o: number, n: number) => String.fromCharCode(...head.subarray(o, o + n));
  // PNG: 8-byte signature, then IHDR length/type, width/height big-endian at 16/20.
  if (head[0] === 0x89 && ascii(1, 3) === 'PNG' && ascii(12, 4) === 'IHDR') {
    return { width: u32(16), height: u32(20) };
  }
  // GIF: "GIF8", width/height little-endian at 6/8.
  if (ascii(0, 4) === 'GIF8') {
    return { width: head[6] | (head[7] << 8), height: head[8] | (head[9] << 8) };
  }
  // WebP: RIFF....WEBP, then VP8 / VP8L / VP8X chunk.
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const chunk = ascii(12, 4);
    if (chunk === 'VP8X') {
      return { width: 1 + (head[24] | (head[25] << 8) | (head[26] << 16)), height: 1 + (head[27] | (head[28] << 8) | (head[29] << 16)) };
    }
    if (chunk === 'VP8 ') {
      // lossy: width/height at 26/28, 14 bits each
      return { width: u16(26) & 0x3fff, height: u16(28) & 0x3fff };
    }
    if (chunk === 'VP8L') {
      const word = (head[21] | (head[22] << 8) | (head[23] << 16) | (head[24] << 24)) >>> 0;
      return { width: 1 + (word & 0x3fff), height: 1 + ((word >>> 14) & 0x3fff) };
    }
  }
  // JPEG: scan markers for a start-of-frame with dimensions.
  if (head[0] === 0xff && head[1] === 0xd8) {
    let o = 2;
    while (o + 9 < head.length) {
      if (head[o] !== 0xff) {
        o++;
        continue;
      }
      const marker = head[o + 1];
      const len = u16(o + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { height: u16(o + 5), width: u16(o + 7) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        o += 2;
        continue;
      }
      o += 2 + len;
    }
  }
  throw new Error('Could not read the image dimensions (unsupported or corrupt image).');
}

function requireCanvas(): void {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new Error('Image re-encoding needs the app window (canvas is unavailable here).');
  }
}

function canvas2d(width: number, height: number): CanvasRenderingContext2D {
  requireCanvas();
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Could not create a canvas context.');
  return ctx;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))), type, quality)
  );
}

/**
 * Re-encode as PNG, optionally at an exact size. Returns the blob unchanged when it is
 * already a PNG of that size — no re-encode, same bytes.
 */
export async function toPng(blob: Blob, width?: number, height?: number): Promise<Blob> {
  if (blob.type === 'image/png') {
    if (width === undefined || height === undefined) return blob;
    try {
      const size = await imageSize(blob);
      if (size.width === width && size.height === height) return blob;
    } catch {
      /* fall through to the canvas path */
    }
  }
  requireCanvas();
  const bmp = await createImageBitmap(blob);
  const ctx = canvas2d(width ?? bmp.width, height ?? bmp.height);
  ctx.drawImage(bmp, 0, 0, ctx.canvas.width, ctx.canvas.height);
  bmp.close();
  return canvasToBlob(ctx.canvas, 'image/png');
}

/**
 * Downscale so the longest side is <= max. Returns the blob unchanged when it already
 * fits and has the requested type.
 */
export async function resizeBlob(blob: Blob, max: number, type = 'image/jpeg', quality = 0.85): Promise<Blob> {
  if (blob.type === type) {
    try {
      const size = await imageSize(blob);
      if (Math.max(size.width, size.height) <= max) return blob;
    } catch {
      /* fall through to the canvas path */
    }
  }
  requireCanvas();
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas2d(w, h);
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return canvasToBlob(ctx.canvas, type, quality);
}

/** White-on-black mask (white = change) -> OpenAI alpha mask (transparent = change). */
export async function maskToAlphaMask(mask: Blob, width: number, height: number): Promise<Blob> {
  requireCanvas();
  const bmp = await createImageBitmap(mask);
  const ctx = canvas2d(width, height);
  ctx.drawImage(bmp, 0, 0, width, height);
  bmp.close();
  const d = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = d.data[i];
    d.data[i] = 0;
    d.data[i + 1] = 0;
    d.data[i + 2] = 0;
    d.data[i + 3] = 255 - v;
  }
  ctx.putImageData(d, 0, 0);
  return canvasToBlob(ctx.canvas, 'image/png');
}
