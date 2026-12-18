/**
 * The addon API v1 handlers, built against the injected AddonHostDeps.
 * Every param is validated strictly — never trust the addon. Params and results
 * stay structured-cloneable and JSON-sized; images cross as base64 data URLs.
 * ui.toast, ui.theme, context.get and addon.done stay in AddonFrame.
 */
import { BridgeError, type AddonHandler } from '../bridge';
import type { AddonHostDeps, CardKind, CardSummary, ChatMessage } from './deps';
import {
  blobToDataUrl,
  bytesToBase64,
  dataUrlToBlob,
  MAX_FILE_BYTES,
  MAX_PORTRAIT_BYTES,
  parseDataUrl,
  parseImageDataUrl,
} from './dataUrl';
import { hostAllowed } from './netHost';

export type { AddonHostDeps, CardSummary } from './deps';

const MAX_MESSAGES = 200;
const MAX_MESSAGES_CHARS = 400_000;
const MAX_CARD_JSON = 5 * 1024 * 1024;
const MAX_STORAGE_VALUE = 5 * 1024 * 1024;
const MAX_FETCH_BODY = 5 * 1024 * 1024;
const MAX_FETCH_RESPONSE = 20 * 1024 * 1024;
const DROP_HEADERS = new Set(['cookie', 'host', 'origin', 'referer']);
const FETCH_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function bad(message: string): never {
  throw new BridgeError('bad_request', message);
}

function asRecord(value: unknown, what = 'params'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    bad(`${what} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function str(value: unknown, what: string, min = 0, max = Infinity): string {
  if (typeof value !== 'string') bad(`${what} must be a string.`);
  const s = value as string;
  if (s.length < min || s.length > max) bad(`${what} must be ${min}–${max} characters.`);
  return s;
}

function optStr(value: unknown, what: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  return str(value, what, 0, max);
}

function optNum(value: unknown, what: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) bad(`${what} must be a number.`);
  const n = value as number;
  if (n < min || n > max) bad(`${what} must be between ${min} and ${max}.`);
  return n;
}

function optInt(value: unknown, what: string, min: number, max: number): number | undefined {
  const n = optNum(value, what, min, max);
  if (n !== undefined && !Number.isInteger(n)) bad(`${what} must be an integer.`);
  return n;
}

function key(value: unknown): string {
  return str(value, 'key', 1, 200);
}

function jsonSize(value: unknown, what: string, max: number): void {
  let size: number;
  try {
    size = JSON.stringify(value).length;
  } catch {
    bad(`${what} must be JSON-serialisable.`);
  }
  if (size > max) bad(`${what} is too large (max ${Math.round(max / 1024 / 1024)} MB).`);
}

export function createApiHandlers(deps: AddonHostDeps): Record<string, AddonHandler> {
  const handlers: Record<string, AddonHandler> = {
    'llm.chat': async (params, ctx) => {
      const p = asRecord(params);
      const raw = p.messages;
      if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_MESSAGES) {
        bad(`messages must be an array of 1–${MAX_MESSAGES} messages.`);
      }
      let total = 0;
      const messages: ChatMessage[] = raw.map((m, i) => {
        const r = asRecord(m, `messages[${i}]`);
        const role = r.role;
        if (role !== 'system' && role !== 'user' && role !== 'assistant') {
          bad(`messages[${i}].role must be "system", "user" or "assistant".`);
        }
        const content = str(r.content, `messages[${i}].content`, 0, MAX_MESSAGES_CHARS);
        total += content.length;
        return { role, content };
      });
      if (total > MAX_MESSAGES_CHARS) bad('messages are too long (max 400k characters total).');
      const maxTokens = optInt(p.maxTokens, 'maxTokens', 1, 16384);
      const temperature = optNum(p.temperature, 'temperature', 0, 2);
      if (p.stream !== undefined && typeof p.stream !== 'boolean') bad('stream must be a boolean.');
      const stream = p.stream === true;
      let task: 'creation' | 'utility' | undefined;
      if (p.task !== undefined && p.task !== null) {
        if (p.task !== 'creation' && p.task !== 'utility') bad('task must be "creation" or "utility".');
        task = p.task;
      }
      const result = await deps.chat({
        messages,
        maxTokens,
        temperature,
        task,
        signal: ctx.signal,
        onDelta: stream ? (delta: string) => ctx.emit('llm.delta', { callId: ctx.callId, delta }) : undefined,
      });
      return {
        text: typeof result.text === 'string' ? result.text : '',
        ...(result.finishReason ? { finishReason: result.finishReason } : {}),
      };
    },

    'images.generate': async (params, ctx) => {
      const p = asRecord(params);
      const prompt = str(p.prompt, 'prompt', 1, 4000);
      const negativePrompt = optStr(p.negativePrompt, 'negativePrompt', 2000);
      const width = optInt(p.width, 'width', 256, 2048) ?? 1024;
      const height = optInt(p.height, 'height', 256, 2048) ?? 1024;
      const blob = await deps.generateImage({ prompt, negativePrompt, width, height, signal: ctx.signal });
      if (!(blob instanceof Blob) || blob.size === 0) throw new BridgeError('failed', 'Image generation returned no image.');
      return { dataUrl: await blobToDataUrl(blob), mime: blob.type || 'image/png' };
    },

    'cards.list': async (params) => {
      const p = asRecord(params ?? {});
      let kind: CardKind | undefined;
      if (p.kind !== undefined && p.kind !== null) {
        if (p.kind !== 'character' && p.kind !== 'world') bad('kind must be "character" or "world".');
        kind = p.kind;
      }
      const cards = await deps.listCards({ kind });
      return cards satisfies CardSummary[];
    },

    'cards.get': async (params) => {
      const p = asRecord(params);
      const id = str(p.id, 'id', 1, 200);
      const found = await deps.getCard(id);
      if (!found) throw new BridgeError('failed', 'Card not found.');
      return {
        id,
        kind: found.kind,
        card: found.card,
        ...(found.portrait ? { portrait: await blobToDataUrl(found.portrait) } : {}),
      };
    },

    'cards.save': async (params, ctx) => {
      const p = asRecord(params);
      const card = p.card;
      if (typeof card !== 'object' || card === null || Array.isArray(card)) bad('card must be an object.');
      jsonSize(card, 'card', MAX_CARD_JSON);
      const id = optStr(p.id, 'id', 200);
      let portrait: Blob | null = null;
      if (p.portrait !== undefined && p.portrait !== null) {
        const parsed = parseImageDataUrl(p.portrait, MAX_PORTRAIT_BYTES);
        if (!parsed) bad('portrait must be a png, jpeg or webp image data URL (max 10 MB).');
        portrait = new Blob([parsed.bytes], { type: parsed.mime });
      }
      const result = await deps.saveCard({ card, id, portrait });
      void ctx;
      return { id: result.id, created: result.created === true };
    },

    'cards.setPortrait': async (params) => {
      const p = asRecord(params);
      const id = str(p.id, 'id', 1, 200);
      const parsed = parseImageDataUrl(p.image, MAX_PORTRAIT_BYTES);
      if (!parsed) bad('image must be a png, jpeg or webp image data URL (max 10 MB).');
      await deps.setPortrait(id, new Blob([parsed.bytes], { type: parsed.mime }));
      return { ok: true };
    },

    'personas.list': async (params) => {
      asRecord(params ?? {});
      return await deps.listPersonas();
    },

    'chat.current': async (params) => {
      asRecord(params ?? {});
      const chat = await deps.currentChat();
      if (!chat) return null;
      return {
        chatId: chat.chatId,
        cardId: chat.cardId,
        cardName: chat.cardName,
        messages: chat.messages.slice(-MAX_MESSAGES),
      };
    },

    'storage.get': async (params, ctx) => {
      const p = asRecord(params);
      const value = await deps.storageGet(ctx.addon.id, key(p.key));
      return value ?? null;
    },

    'storage.set': async (params, ctx) => {
      const p = asRecord(params);
      const k = key(p.key);
      if (p.value === undefined) bad('value is required.');
      jsonSize(p.value, 'value', MAX_STORAGE_VALUE);
      await deps.storageSet(ctx.addon.id, k, p.value);
      return null;
    },

    'storage.remove': async (params, ctx) => {
      const p = asRecord(params);
      await deps.storageRemove(ctx.addon.id, key(p.key));
      return null;
    },

    'storage.keys': async (params, ctx) => {
      asRecord(params ?? {});
      return await deps.storageKeys(ctx.addon.id);
    },

    'ui.setTitle': async (params, ctx) => {
      const p = asRecord(params);
      const title = str(p.title, 'title', 0, 80);
      await deps.setTitle(ctx.addon.id, title);
      return null;
    },

    'files.open': async (params, ctx) => {
      const p = asRecord(params ?? {});
      let accept: string[] | undefined;
      if (p.accept !== undefined && p.accept !== null) {
        if (!Array.isArray(p.accept) || p.accept.length > 20) bad('accept must be an array of up to 20 extensions.');
        accept = p.accept.map((a, i) => {
          const s = str(a, `accept[${i}]`, 2, 20);
          if (!/^\.[a-z0-9]+$/i.test(s)) bad(`accept[${i}] must be an extension like ".json".`);
          return s;
        });
      }
      if (p.as !== undefined && p.as !== 'text' && p.as !== 'dataUrl') bad('as must be "text" or "dataUrl".');
      const as = p.as === 'dataUrl' ? 'dataUrl' : 'text';
      const picked = await deps.pickFile({ accept, signal: ctx.signal });
      if (!picked) return null;
      if (picked.blob.size > MAX_FILE_BYTES) throw new BridgeError('failed', 'That file is too large (max 20 MB).');
      if (as === 'dataUrl') return { name: picked.name, dataUrl: await blobToDataUrl(picked.blob) };
      return { name: picked.name, text: await picked.blob.text() };
    },

    'files.save': async (params, ctx) => {
      const p = asRecord(params);
      const name = str(p.name, 'name', 1, 120);
      if (/[\\/:*?"<>|]/.test(name) || name.includes('..') || name.startsWith('.')) {
        bad('name must be a plain filename (no path separators or "..").');
      }
      const hasText = p.text !== undefined && p.text !== null;
      const hasDataUrl = p.dataUrl !== undefined && p.dataUrl !== null;
      if (hasText === hasDataUrl) bad('Give exactly one of text or dataUrl.');
      let blob: Blob;
      if (hasText) {
        const text = str(p.text, 'text', 0, MAX_FILE_BYTES);
        blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      } else {
        const parsed = parseDataUrl(p.dataUrl);
        if (!parsed) bad('dataUrl must be a valid base64 data URL.');
        if (parsed.byteLength > MAX_FILE_BYTES) bad('dataUrl is too large (max 20 MB).');
        blob = dataUrlToBlob(p.dataUrl as string);
      }
      const saved = await deps.saveFile({ name, blob, signal: ctx.signal });
      return { saved: saved === true };
    },

    'net.fetch': async (params, ctx) => {
      const p = asRecord(params);
      const url = str(p.url, 'url', 1, 2000);
      if (!hostAllowed(url, ctx.addon.network)) {
        throw new BridgeError('permission_denied', 'That site is not in the addon’s declared network list.');
      }
      let method = 'GET';
      if (p.method !== undefined && p.method !== null) {
        const m = str(p.method, 'method', 1, 10).toUpperCase();
        if (!(FETCH_METHODS as readonly string[]).includes(m)) bad('method must be GET, POST, PUT, PATCH or DELETE.');
        method = m;
      }
      const headers: Record<string, string> = {};
      if (p.headers !== undefined && p.headers !== null) {
        const h = asRecord(p.headers, 'headers');
        const entries = Object.entries(h);
        if (entries.length > 50) bad('Too many headers (max 50).');
        for (const [k, v] of entries) {
          if (typeof v !== 'string') bad(`Header "${k}" must be a string.`);
          if (k.length > 100 || v.length > 8192) bad(`Header "${k}" is too long.`);
          if (DROP_HEADERS.has(k.toLowerCase())) continue; // the host sets these itself
          headers[k] = v;
        }
      }
      let body: string | undefined;
      if (p.body !== undefined && p.body !== null) {
        if (method === 'GET') bad('A GET request cannot have a body.');
        body = str(p.body, 'body', 0, MAX_FETCH_BODY);
      }
      if (p.as !== undefined && p.as !== 'text' && p.as !== 'base64') bad('as must be "text" or "base64".');
      const as = p.as === 'base64' ? 'base64' : 'text';
      const res = await deps.fetch({ url, method, headers, body, signal: ctx.signal });
      if (res.blob.size > MAX_FETCH_RESPONSE) {
        throw new BridgeError('failed', 'The response is too large (max 20 MB).');
      }
      const bytes = new Uint8Array(await res.blob.arrayBuffer());
      return {
        status: res.status,
        headers: res.headers,
        body: as === 'base64' ? bytesToBase64(bytes) : new TextDecoder().decode(bytes),
      };
    },
  };

  return handlers;
}
