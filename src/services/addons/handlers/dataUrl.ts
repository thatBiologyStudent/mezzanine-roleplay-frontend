/** Data URL helpers: images cross the bridge as base64 data URLs both ways. */

export const MAX_PORTRAIT_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** llm.chat image parts also accept gif (Phase 7c). */
export const LLM_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export interface ParsedDataUrl {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
  byteLength: number;
}

/** Parse and validate a base64 data URL; null when malformed. */
export function parseDataUrl(value: unknown): ParsedDataUrl | null {
  if (typeof value !== 'string') return null;
  const m = /^data:([^;,]+)?;base64,(.*)$/s.exec(value);
  if (!m) return null;
  const mime = (m[1] || 'application/octet-stream').toLowerCase();
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const bin = atob(m[2]);
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  return { mime, bytes, byteLength: bytes.length };
}

/** A data URL whose mime is one of `allowed` and whose decoded size is within `maxBytes`. */
export function parseImageDataUrl(
  value: unknown,
  maxBytes = MAX_PORTRAIT_BYTES,
  allowed: readonly string[] = IMAGE_MIMES
): ParsedDataUrl | null {
  const parsed = parseDataUrl(value);
  if (!parsed) return null;
  if (!allowed.includes(parsed.mime)) return null;
  if (parsed.byteLength > maxBytes) return null;
  return parsed;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) throw new Error('Not a valid data URL.');
  return new Blob([parsed.bytes], { type: parsed.mime });
}

export function bytesToBase64(bytes: Uint8Array): string {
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
