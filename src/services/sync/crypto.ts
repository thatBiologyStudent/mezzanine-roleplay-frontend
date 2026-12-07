/**
 * Encryption for sync traffic. Sync runs over plain HTTP on the home network and carries chats
 * (and optionally API keys), so every request and response body is sealed with AES-256-GCM.
 *
 * - Pairing: the host shows a one-time 4-digit code. The joining device seals its pairing
 *   request with a key derived from that code, and sends a fresh random 256-bit secret.
 *   Four digits are enough on a home network: the host only accepts pairing for 10 minutes,
 *   for one device, and closes it after 5 wrong tries.
 *   (Someone recording the network at that moment could still try every code offline.)
 * - After pairing, both sides derive the same key from that secret.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const PAIRING_CODE_LENGTH = 4;

/** A one-time 4-digit pairing code like `4821`. */
export function newPairingCode(): string {
  let code = '';
  while (code.length < PAIRING_CODE_LENGTH) {
    // Rejection sampling keeps every digit equally likely.
    const b = randomBytes(1)[0];
    if (b < 250) code += String(b % 10);
  }
  return code;
}

/** Accept the code however it was typed: spaces, dashes, O for 0, I/L for 1. */
export function normalizePairingCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

async function deriveKey(material: Uint8Array, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', material as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('foliorp-sync-v1') as BufferSource, info: enc.encode(info) as BufferSource },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export function pairingKey(code: string): Promise<CryptoKey> {
  return deriveKey(enc.encode(normalizePairingCode(code)), 'pair');
}

export function sessionKey(secretB64: string): Promise<CryptoKey> {
  return deriveKey(fromBase64(secretB64), 'session');
}

/** Seal a JSON value: 12-byte IV followed by the AES-GCM ciphertext. */
export async function seal(key: CryptoKey, value: unknown): Promise<Uint8Array> {
  const iv = randomBytes(12);
  const data = enc.encode(JSON.stringify(value));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, data as BufferSource));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return out;
}

export class SealError extends Error {}

export async function open<T>(key: CryptoKey, sealed: Uint8Array): Promise<T> {
  if (sealed.length < 13) throw new SealError('Message too short');
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: sealed.subarray(0, 12) as BufferSource },
      key,
      sealed.subarray(12) as BufferSource
    );
    return JSON.parse(dec.decode(pt)) as T;
  } catch {
    throw new SealError('Could not decrypt: wrong key or damaged message');
  }
}
