/**
 * Minimal reader for RisuAI `.charx` cards: a ZIP archive (optionally with a
 * JPEG/PNG cover image prepended) containing `card.json` (CCv3) and assets.
 */

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

function findSignatureFromEnd(view: DataView, sig: number): number {
  for (let i = view.byteLength - 22; i >= Math.max(0, view.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === sig) return i;
  }
  return -1;
}

function readCentralDirectory(bytes: Uint8Array): ZipEntry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findSignatureFromEnd(view, EOCD_SIG);
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  // A prepended cover image shifts every offset; derive the shift from the EOCD position.
  const cdStart = eocd - cdSize;
  const shift = cdStart - cdOffset;
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let p = cdStart;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== CENTRAL_SIG) return null;
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true) + shift;
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function entryData(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const p = entry.localOffset;
  if (view.getUint32(p, true) !== LOCAL_SIG) throw new Error(`Corrupt charx entry ${entry.name}`);
  const nameLen = view.getUint16(p + 26, true);
  const extraLen = view.getUint16(p + 28, true);
  const start = p + 30 + nameLen + extraLen;
  return bytes.subarray(start, start + entry.compressedSize);
}

async function inflate(data: Uint8Array, method: number): Promise<Uint8Array> {
  if (method === 0) return data;
  if (method !== 8) throw new Error(`Unsupported charx compression method ${method}`);
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function isZipLike(bytes: Uint8Array): boolean {
  // Plain ZIP, or an image with a ZIP appended (JPEG/PNG-prefixed charx).
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return true;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return bytes.length > 22 && findSignatureFromEnd(view, EOCD_SIG) >= 0;
}

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

export async function extractCharx(
  bytes: Uint8Array
): Promise<{ raw: Record<string, unknown>; avatar?: Blob }> {
  const entries = readCentralDirectory(bytes);
  if (!entries) {
    throw new Error('This .charx file is incomplete (the download may have been cut off). Try again.');
  }
  const cardEntry = entries.find((e) => e.name.toLowerCase() === 'card.json');
  if (!cardEntry) throw new Error('No card.json found inside the .charx archive.');
  const cardText = new TextDecoder().decode(await inflate(entryData(bytes, cardEntry), cardEntry.method));
  const raw = JSON.parse(cardText) as Record<string, unknown>;

  // Cover image: the card's declared icon asset, any image asset, or a prepended image.
  let avatar: Blob | undefined;
  const data = (raw.data ?? {}) as { assets?: Array<{ type?: string; uri?: string; ext?: string }> };
  const icon = data.assets?.find((a) => a.type === 'icon' && a.uri?.startsWith('embeded://'))
    ?? data.assets?.find((a) => a.uri?.startsWith('embeded://'));
  const iconPath = icon?.uri?.replace('embeded://', '');
  const imageEntry =
    (iconPath && entries.find((e) => e.name === iconPath)) ||
    entries.find((e) => /^assets\/.*\.(png|jpe?g|webp|gif|avif)$/i.test(e.name));
  if (imageEntry) {
    const ext = imageEntry.name.split('.').pop()?.toLowerCase() ?? 'png';
    const imgBytes = await inflate(entryData(bytes, imageEntry), imageEntry.method);
    avatar = new Blob([imgBytes as BlobPart], { type: IMAGE_TYPES[ext] ?? 'image/png' });
  } else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const zipStart = Math.min(...entries.map((e) => e.localOffset));
    avatar = new Blob([bytes.subarray(0, zipStart) as BlobPart], { type: 'image/jpeg' });
  }
  return { raw, avatar };
}
