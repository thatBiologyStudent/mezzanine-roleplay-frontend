/**
 * The addon API handlers, built against the injected AddonHostDeps.
 * Every param is validated strictly — never trust the addon. Params and results
 * stay structured-cloneable and JSON-sized; images cross as base64 data URLs.
 * ui.toast, ui.theme, context.get and addon.done stay in AddonFrame.
 *
 * API v2 (Phase 7c): llm.connections/llm.models, tool-calling llm.chat shapes,
 * the full image engine (images.*) and the blob store (blobs.*). Calls without
 * any v2 field or shape keep the exact v1 code path. Later v2 additions: saved
 * models on the connection lists, and world images (cards.images / cards.setImage).
 * The standalone lorebooks (lorebooks.*) ride on the lorebooks.read/write
 * permissions and expose the db.lorebooks table.
 */
import { BridgeError, type AddonHandler, type HandlerContext } from '../bridge';
import type { AddonHostDeps, CardImageEntry, CardKind, CardSummary, ChatMessage, LorebookData, LorebookEntryData, LorebookSummary } from './deps';
import type { LLMMessage, ToolCall, ToolDef } from '../../llm/toolChat';
import type { GenImage } from '../../image/backends/types';
import {
  blobToDataUrl,
  bytesToBase64,
  dataUrlToBlob,
  LLM_IMAGE_MIMES,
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
const MAX_LOREBOOK_JSON = 5 * 1024 * 1024;
const MAX_STORAGE_VALUE = 5 * 1024 * 1024;
const MAX_FETCH_BODY = 5 * 1024 * 1024;
const MAX_FETCH_RESPONSE = 20 * 1024 * 1024;
const DROP_HEADERS = new Set(['cookie', 'host', 'origin', 'referer']);
const FETCH_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

// API v2 limits (Phase 7c)
const MAX_TOOLS = 64;
const MAX_TOOLS_JSON = 100 * 1024;
const MAX_IMAGES_PER_REQUEST = 20;
const MAX_BLOB_BYTES = 50 * 1024 * 1024;
/** Overall cap for one engine image call (v2 paths only; v1 keeps its own timeouts). */
export const IMAGE_CALL_TIMEOUT_MS = 5 * 60 * 1000;
const BLOB_KEY_PATTERN = /^[A-Za-z0-9._/-]+$/;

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

// ---------------------------------------------------------------------------
// API v2 helpers (Phase 7c)
// ---------------------------------------------------------------------------

/** True when the param is neither undefined nor null. */
function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function notAvailable(): never {
  throw new BridgeError('failed', 'Not available yet.');
}

function optConnId(p: Record<string, unknown>): string | undefined {
  return present(p.connectionId) ? str(p.connectionId, 'connectionId', 1, 200) : undefined;
}

function optModel(p: Record<string, unknown>): string | undefined {
  return present(p.model) ? str(p.model, 'model', 1, 200) : undefined;
}

/** Blob keys: 1–200 chars of [A-Za-z0-9._/-], no "..", no leading "/". Rust re-checks. */
function blobKey(value: unknown, what = 'key'): string {
  const k = str(value, what, 1, 200);
  if (!BLOB_KEY_PATTERN.test(k) || k.includes('..') || k.startsWith('/')) {
    bad(`${what} must be 1–200 characters of A–Z, a–z, 0–9, ".", "_", "/", "-", with no ".." and no leading "/".`);
  }
  return k;
}

export interface TimeoutScope {
  signal: AbortSignal;
  cancel: () => void;
  timedOut: () => boolean;
}

/**
 * A child signal that aborts when the external one does or after `ms`.
 * Exported for tests. Used for the v2 engine image calls (v1 keeps its own timeouts).
 */
export function withTimeout(external: AbortSignal, ms: number): TimeoutScope {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (external.aborted) controller.abort();
  else external.addEventListener('abort', onAbort);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cancel: () => {
      clearTimeout(timer);
      external.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * Throttles progress events to at most one per `minIntervalMs` (default 250 ms = 4/s).
 * The first update and a final (fraction ≥ 1) update always get through.
 * Exported for tests; `now` is injectable.
 */
export function createProgressEmitter(
  emit: (data: { fraction: number; preview?: string }) => void,
  now: () => number = Date.now,
  minIntervalMs = 250
): (fraction: number, preview?: string) => void {
  let last = -Infinity;
  return (fraction, preview) => {
    const t = now();
    if (last !== -Infinity && t - last < minIntervalMs && fraction < 1) return;
    last = t;
    emit({ fraction, ...(preview ? { preview } : {}) });
  };
}

/** Engine GenImages → API image objects (Blob → data URL). */
async function genImagesToApi(gen: GenImage[]): Promise<{ dataUrl: string; mime: string; seed?: number }[]> {
  const out: { dataUrl: string; mime: string; seed?: number }[] = [];
  for (const g of gen) {
    if (!(g.blob instanceof Blob) || g.blob.size === 0) continue;
    out.push({
      dataUrl: await blobToDataUrl(g.blob),
      mime: g.blob.type || 'image/png',
      ...(g.seed !== undefined ? { seed: g.seed } : {}),
    });
  }
  return out;
}

async function requireImageEngine(
  deps: AddonHostDeps,
  args: { connectionId?: string; model?: string }
): Promise<{ connection: { id: string; name: string; backend: string }; engine: import('../../image/backends/types').ImageBackend }> {
  if (!deps.imageEngine) notAvailable();
  return deps.imageEngine(args);
}

/** The images.progress emitter for one call (throttled, carries the callId). */
function progressEmitter(ctx: HandlerContext): (fraction: number, preview?: string) => void {
  const emit = createProgressEmitter((data) => ctx.emit('images.progress', { callId: ctx.callId, ...data }));
  return (fraction, preview) => emit(fraction, preview);
}

/** Runs an engine image call under the 5-minute cap; maps a timeout to a clear error. */
async function runImageCall<T>(ctx: HandlerContext, fn: (scope: TimeoutScope) => Promise<T>): Promise<T> {
  const scope = withTimeout(ctx.signal, IMAGE_CALL_TIMEOUT_MS);
  try {
    return await fn(scope);
  } catch (err) {
    if (scope.timedOut()) {
      throw new BridgeError('failed', 'The image request took too long (max 5 minutes).');
    }
    throw err;
  } finally {
    scope.cancel();
  }
}

/** True when an llm.chat call carries any v2 field or message shape. */
function llmChatWantsV2(p: Record<string, unknown>): boolean {
  if (present(p.connectionId) || present(p.model) || present(p.system) || present(p.tools) || present(p.toolChoice)) {
    return true;
  }
  const raw = p.messages;
  if (!Array.isArray(raw)) return false;
  return raw.some((m) => {
    if (typeof m !== 'object' || m === null) return false;
    const r = m as Record<string, unknown>;
    // Shape-strict: only genuine v2 shapes route to v2. A v1-shaped call (e.g. a
    // role:'tool' message with `content` instead of `results`) stays on the v1
    // path and keeps its v1 validation errors.
    if (r.role === 'tool') return Array.isArray(r.results);
    if (r.role === 'assistant' && present(r.toolCalls)) return true;
    if (r.role === 'user' && Array.isArray(r.content)) return true;
    return false;
  });
}

/** True when an images.generate call carries any v2 field. */
function imagesGenerateWantsV2(p: Record<string, unknown>): boolean {
  return (
    present(p.connectionId) ||
    present(p.model) ||
    present(p.steps) ||
    present(p.cfg) ||
    present(p.sampler) ||
    present(p.seed) ||
    present(p.count) ||
    present(p.pose)
  );
}

// ---------------------------------------------------------------------------
// API v3 helpers (memory and chat state)
// ---------------------------------------------------------------------------

/** Memory content: a string, trimmed, 1–4000 characters. */
function memoryContent(value: unknown, what = 'content'): string {
  if (typeof value !== 'string') bad(`${what} must be a string.`);
  const content = (value as string).trim();
  if (content.length < 1 || content.length > 4000) bad(`${what} must be 1–4000 characters.`);
  return content;
}

/** Memory keywords: at most 20 strings of 1–60 characters each. */
function memoryKeywords(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 20) {
    bad('keywords must be an array of up to 20 strings.');
  }
  return value.map((k, i) => str(k, `keywords[${i}]`, 1, 60));
}

// ---------------------------------------------------------------------------
// llm.chat: the v1 path (unchanged behaviour) and the v2 tool-chat path
// ---------------------------------------------------------------------------

/** The v1 llm.chat handler, verbatim: plain {role, content} messages, deps.chat. */
async function llmChatV1(p: Record<string, unknown>, ctx: HandlerContext, deps: AddonHostDeps): Promise<unknown> {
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
  let task: 'creation' | 'utility' | 'scene_prompt' | undefined;
  if (p.task !== undefined && p.task !== null) {
    if (p.task !== 'creation' && p.task !== 'utility' && p.task !== 'scene_prompt') {
      bad('task must be "creation", "utility" or "scene_prompt".');
    }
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
}

/**
 * The v2 llm.chat handler: 7b message shapes (user text/image parts, assistant
 * toolCalls, tool results with images), tools, and connection/model picking.
 * System-role messages are folded into the system string (7b messages have no
 * system role); the 400k cap counts text only, never image data.
 */
async function llmChatV2(p: Record<string, unknown>, ctx: HandlerContext, deps: AddonHostDeps): Promise<unknown> {
  if (!deps.chatV2) notAvailable();
  const raw = p.messages;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_MESSAGES) {
    bad(`messages must be an array of 1–${MAX_MESSAGES} messages.`);
  }
  let total = 0;
  let imageCount = 0;
  const countImage = (what: string, value: unknown): string => {
    imageCount += 1;
    if (imageCount > MAX_IMAGES_PER_REQUEST) bad(`too many images (max ${MAX_IMAGES_PER_REQUEST} per request).`);
    const parsed = parseImageDataUrl(value, MAX_FILE_BYTES, LLM_IMAGE_MIMES);
    if (!parsed) bad(`${what} must be a png, jpeg, webp or gif image data URL (max 20 MB).`);
    return value as string;
  };
  const systemParts: string[] = [];
  const messages: LLMMessage[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = asRecord(raw[i], `messages[${i}]`);
    const role = r.role;
    if (role === 'system') {
      const content = str(r.content, `messages[${i}].content`, 0, MAX_MESSAGES_CHARS);
      total += content.length;
      systemParts.push(content);
    } else if (role === 'user') {
      if (typeof r.content === 'string') {
        total += r.content.length;
        messages.push({ role: 'user', content: [{ type: 'text', text: r.content }] });
      } else {
        if (!Array.isArray(r.content) || r.content.length === 0) {
          bad(`messages[${i}].content must be a string or a non-empty parts array.`);
        }
        const parts = r.content.map((part, j) => {
          const pr = asRecord(part, `messages[${i}].content[${j}]`);
          if (pr.type === 'text') {
            const text = str(pr.text, `messages[${i}].content[${j}].text`, 0, MAX_MESSAGES_CHARS);
            total += text.length;
            return { type: 'text' as const, text };
          }
          if (pr.type === 'image') {
            return { type: 'image' as const, dataUrl: countImage(`messages[${i}].content[${j}].dataUrl`, pr.dataUrl) };
          }
          bad(`messages[${i}].content[${j}].type must be "text" or "image".`);
        });
        messages.push({ role: 'user', content: parts });
      }
    } else if (role === 'assistant') {
      const content = present(r.content) ? str(r.content, `messages[${i}].content`, 0, MAX_MESSAGES_CHARS) : '';
      total += content.length;
      let toolCalls: ToolCall[] | undefined;
      if (present(r.toolCalls)) {
        if (!Array.isArray(r.toolCalls) || r.toolCalls.length > MAX_TOOLS) {
          bad(`messages[${i}].toolCalls must be an array of up to ${MAX_TOOLS} calls.`);
        }
        toolCalls = r.toolCalls.map((c, j) => {
          const cr = asRecord(c, `messages[${i}].toolCalls[${j}]`);
          const name = str(cr.name, `messages[${i}].toolCalls[${j}].name`, 1, 64);
          const args = present(cr.args) ? asRecord(cr.args, `messages[${i}].toolCalls[${j}].args`) : {};
          const id = present(cr.id) ? str(cr.id, `messages[${i}].toolCalls[${j}].id`, 1, 200) : '';
          return { id, name, args };
        });
      }
      messages.push({ role: 'assistant', content, ...(toolCalls ? { toolCalls } : {}) });
    } else if (role === 'tool') {
      if (!Array.isArray(r.results) || r.results.length < 1 || r.results.length > MAX_TOOLS) {
        bad(`messages[${i}].results must be an array of 1–${MAX_TOOLS} tool results.`);
      }
      const results = r.results.map((res, j) => {
        const rr = asRecord(res, `messages[${i}].results[${j}]`);
        const callId = str(rr.callId, `messages[${i}].results[${j}].callId`, 1, 200);
        const name = str(rr.name, `messages[${i}].results[${j}].name`, 1, 64);
        const content = str(rr.content, `messages[${i}].results[${j}].content`, 0, MAX_MESSAGES_CHARS);
        total += content.length;
        let images: string[] | undefined;
        if (present(rr.images)) {
          if (!Array.isArray(rr.images)) bad(`messages[${i}].results[${j}].images must be an array of data URLs.`);
          images = rr.images.map((img, k) => countImage(`messages[${i}].results[${j}].images[${k}]`, img));
        }
        if (present(rr.isError) && typeof rr.isError !== 'boolean') {
          bad(`messages[${i}].results[${j}].isError must be a boolean.`);
        }
        return {
          callId,
          name,
          content,
          ...(images ? { images } : {}),
          ...(rr.isError === true ? { isError: true } : {}),
        };
      });
      messages.push({ role: 'tool', results });
    } else {
      bad(`messages[${i}].role must be "system", "user", "assistant" or "tool".`);
    }
  }
  const systemParam = present(p.system) ? str(p.system, 'system', 0, MAX_MESSAGES_CHARS) : '';
  total += systemParam.length;
  if (total > MAX_MESSAGES_CHARS) bad('messages are too long (max 400k characters of text total).');
  const system = [systemParam, ...systemParts].filter((s) => s.trim()).join('\n\n');

  let tools: ToolDef[] | undefined;
  if (present(p.tools)) {
    if (!Array.isArray(p.tools) || p.tools.length > MAX_TOOLS) {
      bad(`tools must be an array of up to ${MAX_TOOLS} tool definitions.`);
    }
    tools = p.tools.map((t, i) => {
      const tr = asRecord(t, `tools[${i}]`);
      const name = str(tr.name, `tools[${i}].name`, 1, 64);
      if (!/^[A-Za-z0-9_-]+$/.test(name)) bad(`tools[${i}].name must use only letters, digits, "_" and "-".`);
      const description = present(tr.description) ? str(tr.description, `tools[${i}].description`, 0, 8000) : '';
      const parameters = present(tr.parameters) ? asRecord(tr.parameters, `tools[${i}].parameters`) : {};
      return { name, description, parameters };
    });
    jsonSize(tools, 'tools', MAX_TOOLS_JSON);
  }
  let toolChoice: 'auto' | 'none' | 'required' | undefined;
  if (present(p.toolChoice)) {
    if (p.toolChoice !== 'auto' && p.toolChoice !== 'none' && p.toolChoice !== 'required') {
      bad('toolChoice must be "auto", "none" or "required".');
    }
    toolChoice = p.toolChoice;
  }
  const maxTokens = optInt(p.maxTokens, 'maxTokens', 1, 16384);
  const temperature = optNum(p.temperature, 'temperature', 0, 2);
  if (p.stream !== undefined && typeof p.stream !== 'boolean') bad('stream must be a boolean.');
  const stream = p.stream === true;
  let task: 'creation' | 'utility' | 'scene_prompt' | undefined;
  if (present(p.task)) {
    if (p.task !== 'creation' && p.task !== 'utility' && p.task !== 'scene_prompt') {
      bad('task must be "creation", "utility" or "scene_prompt".');
    }
    task = p.task;
  }
  const result = await deps.chatV2!({
    connectionId: optConnId(p),
    model: optModel(p),
    system: system || undefined,
    messages,
    tools,
    toolChoice,
    maxTokens,
    temperature,
    task,
    signal: ctx.signal,
    onDelta: stream ? (delta: string) => ctx.emit('llm.delta', { callId: ctx.callId, delta }) : undefined,
  });
  return {
    text: typeof result.text === 'string' ? result.text : '',
    ...(result.finishReason ? { finishReason: result.finishReason } : {}),
    toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [],
    ...(result.usage ? { usage: result.usage } : {}),
  };
}

// ---------------------------------------------------------------------------
// images.*: the v1 generate path and the v2 engine paths (Phase 7c)
// ---------------------------------------------------------------------------

/** A required png/jpeg/webp image data URL param (max 20 MB decoded) as a Blob. */
function imageParam(value: unknown, what: string): Blob {
  const parsed = parseImageDataUrl(value, MAX_FILE_BYTES);
  if (!parsed) bad(`${what} must be a png, jpeg or webp image data URL (max 20 MB).`);
  return new Blob([parsed.bytes], { type: parsed.mime });
}

/** The v1 images.generate handler; the result gains an `images` array (additive). */
async function imagesGenerateV1(p: Record<string, unknown>, ctx: HandlerContext, deps: AddonHostDeps): Promise<unknown> {
  const prompt = str(p.prompt, 'prompt', 1, 4000);
  const negativePrompt = optStr(p.negativePrompt, 'negativePrompt', 2000);
  const width = optInt(p.width, 'width', 256, 2048) ?? 1024;
  const height = optInt(p.height, 'height', 256, 2048) ?? 1024;
  const blob = await deps.generateImage({ prompt, negativePrompt, width, height, signal: ctx.signal });
  if (!(blob instanceof Blob) || blob.size === 0) throw new BridgeError('failed', 'Image generation returned no image.');
  const dataUrl = await blobToDataUrl(blob);
  const mime = blob.type || 'image/png';
  return { dataUrl, mime, images: [{ dataUrl, mime }] };
}

/** Shared v2 image param parsing (prompt, size, sampling, count). */
function imageGenParams(p: Record<string, unknown>) {
  const prompt = str(p.prompt, 'prompt', 1, 4000);
  const negativePrompt = optStr(p.negativePrompt, 'negativePrompt', 2000);
  const width = optInt(p.width, 'width', 256, 2048) ?? 1024;
  const height = optInt(p.height, 'height', 256, 2048) ?? 1024;
  const steps = optInt(p.steps, 'steps', 1, 200);
  const cfg = optNum(p.cfg, 'cfg', 0, 50);
  const sampler = optStr(p.sampler, 'sampler', 100);
  const seed = optInt(p.seed, 'seed', -1, 2147483647);
  const count = optInt(p.count, 'count', 1, 8) ?? 1;
  return { prompt, negativePrompt, width, height, steps, cfg, sampler, seed, count };
}

/** images.generate through the 7a engine (any v2 field present). */
async function imagesGenerateV2(p: Record<string, unknown>, ctx: HandlerContext, deps: AddonHostDeps): Promise<unknown> {
  const { engine, connection } = await requireImageEngine(deps, {
    connectionId: optConnId(p),
    model: optModel(p),
  });
  const { prompt, negativePrompt, width, height, steps, cfg, sampler, seed, count } = imageGenParams(p);
  let pose: Blob | undefined;
  if (present(p.pose)) {
    if (!engine.capabilities.pose) {
      throw new BridgeError('failed', `${connection.name} does not support pose images.`);
    }
    pose = imageParam(p.pose, 'pose');
  }
  return runImageCall(ctx, async (scope) => {
    const gen = await engine.txt2img(
      { prompt, negative: negativePrompt, width, height, steps, cfg, sampler, seed, count, pose },
      { signal: scope.signal, onProgress: progressEmitter(ctx) }
    );
    const images = await genImagesToApi(gen);
    if (images.length === 0) throw new BridgeError('failed', 'Image generation returned no image.');
    return { images, dataUrl: images[0].dataUrl, mime: images[0].mime };
  });
}

/** images.edit through the engine's img2img (mask = inpaint, reference mode with references). */
async function imagesEdit(p: Record<string, unknown>, ctx: HandlerContext, deps: AddonHostDeps): Promise<unknown> {
  const { engine, connection } = await requireImageEngine(deps, {
    connectionId: optConnId(p),
    model: optModel(p),
  });
  if (!engine.capabilities.img2img) {
    throw new BridgeError('failed', `${connection.name} cannot edit images (img2img is not supported).`);
  }
  const image = imageParam(p.image, 'image');
  const denoise = optNum(p.denoise, 'denoise', 0, 1);
  if (denoise === undefined) bad('denoise is required (0–1).');
  const { prompt, negativePrompt, width, height, steps, cfg, sampler, seed, count } = imageGenParams(p);
  let mask: Blob | undefined;
  if (present(p.mask)) {
    if (!engine.capabilities.inpaint) {
      throw new BridgeError('failed', `${connection.name} does not support masked inpainting.`);
    }
    mask = imageParam(p.mask, 'mask');
  }
  let reference = false;
  if (present(p.reference)) {
    if (typeof p.reference !== 'boolean') bad('reference must be a boolean.');
    reference = p.reference;
  }
  let references: Blob[] | undefined;
  if (present(p.references)) {
    if (!Array.isArray(p.references) || p.references.length > 8) {
      bad('references must be an array of up to 8 image data URLs.');
    }
    references = p.references.map((r, i) => imageParam(r, `references[${i}]`));
  }
  return runImageCall(ctx, async (scope) => {
    const gen = await engine.img2img(
      {
        prompt,
        negative: negativePrompt,
        width,
        height,
        steps,
        cfg,
        sampler,
        seed,
        count,
        image,
        denoise,
        mask,
        reference,
        references,
      },
      { signal: scope.signal, onProgress: progressEmitter(ctx) }
    );
    const images = await genImagesToApi(gen);
    if (images.length === 0) throw new BridgeError('failed', 'Image editing returned no image.');
    return { images };
  });
}

// ---------------------------------------------------------------------------
// lorebooks.*: the standalone lorebooks (the db.lorebooks table)
// ---------------------------------------------------------------------------

/**
 * The lorebooks.save entry whitelist, mirroring parseImportedCardJson in
 * utils/pngCard.ts: exactly id, name, keys, content, enabled, priority,
 * constant. An entry id is kept when it is a non-empty string, otherwise a
 * fresh uuid; absent fields take the card import's defaults (enabled true,
 * priority 10).
 */
function lorebookEntryData(value: unknown, i: number): LorebookEntryData {
  const e = asRecord(value, `book.entries[${i}]`);
  const keys = Array.isArray(e.keys) ? e.keys.filter((k): k is string => typeof k === 'string') : [];
  return {
    id: typeof e.id === 'string' && e.id.length > 0 ? e.id : crypto.randomUUID(),
    name: typeof e.name === 'string' ? e.name : '',
    keys,
    content: typeof e.content === 'string' ? e.content : '',
    enabled: typeof e.enabled === 'boolean' ? e.enabled : true,
    priority: typeof e.priority === 'number' && Number.isFinite(e.priority) ? e.priority : 10,
    constant: e.constant === true,
  };
}

/** The lorebooks.save book: whitelisted fields only; name is a required non-empty string. */
function lorebookData(value: unknown): LorebookData {
  const raw = asRecord(value, 'book');
  const name = str(raw.name, 'book.name', 1, 200);
  const description =
    raw.description === undefined || raw.description === null
      ? ''
      : str(raw.description, 'book.description', 0);
  let entries: LorebookEntryData[] = [];
  if (raw.entries !== undefined && raw.entries !== null) {
    if (!Array.isArray(raw.entries)) bad('book.entries must be an array.');
    entries = raw.entries.map((e, i) => lorebookEntryData(e, i));
  }
  return { name, description, entries };
}

export function createApiHandlers(deps: AddonHostDeps): Record<string, AddonHandler> {
  const handlers: Record<string, AddonHandler> = {
    'llm.chat': async (params, ctx) => {
      const p = asRecord(params);
      if (llmChatWantsV2(p)) return llmChatV2(p, ctx, deps);
      return llmChatV1(p, ctx, deps);
    },

    'llm.connections': async (params) => {
      asRecord(params ?? {});
      if (!deps.listTextConnections) notAvailable();
      return await deps.listTextConnections();
    },

    'llm.taskDefaults': async (params) => {
      asRecord(params ?? {});
      if (!deps.listTextTaskDefaults) notAvailable();
      return await deps.listTextTaskDefaults();
    },

    'llm.models': async (params) => {
      const p = asRecord(params);
      const connectionId = str(p.connectionId, 'connectionId', 1, 200);
      if (!deps.listTextModels) notAvailable();
      return await deps.listTextModels(connectionId);
    },

    'images.generate': async (params, ctx) => {
      const p = asRecord(params);
      if (imagesGenerateWantsV2(p)) return imagesGenerateV2(p, ctx, deps);
      return imagesGenerateV1(p, ctx, deps);
    },

    'images.connections': async (params) => {
      asRecord(params ?? {});
      if (!deps.listImageConnections) notAvailable();
      return await deps.listImageConnections();
    },

    'images.models': async (params) => {
      const p = asRecord(params ?? {});
      const detailed = p.detailed === true;
      if (present(p.detailed) && typeof p.detailed !== 'boolean') bad('detailed must be a boolean.');
      const { engine } = await requireImageEngine(deps, { connectionId: optConnId(p) });
      if (detailed && engine.listModelsDetailed) {
        return await engine.listModelsDetailed();
      }
      const ids = await engine.listModels();
      // Detailed was asked but the engine cannot provide it: fall back to {id} objects.
      return detailed ? ids.map((id) => ({ id })) : ids;
    },

    'images.samplers': async (params) => {
      const p = asRecord(params ?? {});
      const { engine } = await requireImageEngine(deps, { connectionId: optConnId(p) });
      return engine.listSamplers ? await engine.listSamplers() : [];
    },

    'images.upscalers': async (params) => {
      const p = asRecord(params ?? {});
      const { engine } = await requireImageEngine(deps, { connectionId: optConnId(p) });
      return engine.listUpscalers ? await engine.listUpscalers() : [];
    },

    'images.modelDefaults': async (params) => {
      const p = asRecord(params);
      const model = str(p.model, 'model', 1, 200);
      const { engine } = await requireImageEngine(deps, { connectionId: optConnId(p) });
      return engine.modelDefaults ? (await engine.modelDefaults(model)) ?? null : null;
    },

    'images.edit': async (params, ctx) => imagesEdit(asRecord(params), ctx, deps),

    'images.upscale': async (params, ctx) => {
      const p = asRecord(params);
      const { engine, connection } = await requireImageEngine(deps, {
        connectionId: optConnId(p),
        model: optModel(p),
      });
      if (!engine.capabilities.upscale || !engine.upscale) {
        throw new BridgeError('failed', `${connection.name} cannot upscale images.`);
      }
      const image = imageParam(p.image, 'image');
      const scale = optNum(p.scale, 'scale', 1, 8);
      if (scale === undefined) bad('scale is required (1–8).');
      return runImageCall(ctx, async (scope) => {
        const gen = await engine.upscale!(image, scale, { signal: scope.signal, onProgress: progressEmitter(ctx) }, {
          ...(optModel(p) ? { model: optModel(p) } : {}),
        });
        const [first] = await genImagesToApi([gen]);
        if (!first) throw new BridgeError('failed', 'Upscaling returned no image.');
        return first;
      });
    },

    'images.interrogate': async (params, ctx) => {
      const p = asRecord(params);
      const { engine, connection } = await requireImageEngine(deps, { connectionId: optConnId(p) });
      if (!engine.capabilities.interrogate || !engine.interrogate) {
        throw new BridgeError('failed', `${connection.name} cannot interrogate images.`);
      }
      const image = imageParam(p.image, 'image');
      return runImageCall(ctx, async (scope) => {
        void scope;
        const text = await engine.interrogate!(image);
        return { text };
      });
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

    'cards.images': async (params, ctx) => {
      const p = asRecord(params);
      const id = str(p.id, 'id', 1, 200);
      if (!deps.cardImages) notAvailable();
      // Chat-discovered NPCs and locations cross only when the addon also holds
      // chat.read; without it they are omitted silently.
      const includeChat = ctx.addon.permissions.includes('chat.read');
      const found = await deps.cardImages({ id, includeChat });
      if (!found) throw new BridgeError('failed', 'Card not found.');
      // One unreadable image omits its own image field, never the whole answer.
      // (Bridge results are not size-capped — see bridge.ts — so a world with many
      // images answers with all of them, like images.generate does.)
      const toApi = async (e: CardImageEntry) => {
        let image: string | undefined;
        if (e.image) {
          try {
            image = await blobToDataUrl(e.image);
          } catch {
            image = undefined;
          }
        }
        return {
          id: e.id,
          name: e.name,
          description: e.description,
          ...(e.visualTags ? { visualTags: e.visualTags } : {}),
          ...(image ? { image } : {}),
          source: e.source,
          ...(e.source === 'chat' ? { chatId: e.chatId, chatTitle: e.chatTitle } : {}),
        };
      };
      const [npcs, locations, portrait] = await Promise.all([
        Promise.all(found.npcs.map(toApi)),
        Promise.all(found.locations.map(toApi)),
        found.portrait ? blobToDataUrl(found.portrait).catch(() => undefined) : Promise.resolve(undefined),
      ]);
      return { ...(portrait ? { portrait } : {}), npcs, locations };
    },

    'cards.setImage': async (params, ctx) => {
      const p = asRecord(params);
      const id = str(p.id, 'id', 1, 200);
      const target = str(p.target, 'target', 1, 20);
      if (target !== 'portrait' && target !== 'npc' && target !== 'location') {
        bad('target must be "portrait", "npc" or "location".');
      }
      const chatId = present(p.chatId) ? str(p.chatId, 'chatId', 1, 200) : undefined;
      if (chatId && !ctx.addon.permissions.includes('chat.read')) {
        throw new BridgeError('permission_denied', 'The user did not grant "chat.read".');
      }
      const parsed = parseImageDataUrl(p.image, MAX_PORTRAIT_BYTES);
      if (!parsed) bad('image must be a png, jpeg or webp image data URL (max 10 MB).');
      const image = new Blob([parsed.bytes], { type: parsed.mime });
      if (target === 'portrait') {
        // Exactly cards.setPortrait, toast and undo included.
        await deps.setPortrait(id, image);
        return { ok: true };
      }
      const targetId = str(p.targetId, 'targetId', 1, 200);
      if (!deps.setCardImage) notAvailable();
      await deps.setCardImage({ id, target, targetId, ...(chatId ? { chatId } : {}), image });
      return { ok: true };
    },

    'lorebooks.list': async (params) => {
      asRecord(params ?? {});
      const books = await deps.listLorebooks();
      return books satisfies LorebookSummary[];
    },

    'lorebooks.get': async (params) => {
      const p = asRecord(params);
      const id = str(p.id, 'id', 1, 200);
      const found = await deps.getLorebook(id);
      if (!found) throw new BridgeError('failed', 'Lorebook not found.');
      return found;
    },

    'lorebooks.save': async (params) => {
      const p = asRecord(params);
      const raw = p.book;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) bad('book must be an object.');
      jsonSize(raw, 'book', MAX_LOREBOOK_JSON);
      const id = optStr(p.id, 'id', 200);
      const book = lorebookData(raw);
      const result = await deps.saveLorebook({ id, book });
      return { id: result.id, created: result.created === true };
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

    // --- API v3: memory, chat state and extension settings ---

    'memory.list': async (params) => {
      const p = asRecord(params);
      const chatId = str(p.chatId, 'chatId', 1, 200);
      if (!deps.listMemories) notAvailable();
      const memories = await deps.listMemories(chatId);
      if (memories === null) throw new BridgeError('not_found', 'Chat not found.');
      return memories
        .slice()
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(0, 2000);
    },

    'memory.add': async (params, ctx) => {
      const p = asRecord(params);
      const chatId = str(p.chatId, 'chatId', 1, 200);
      const content = memoryContent(p.content);
      const keywords = present(p.keywords) ? memoryKeywords(p.keywords) : [];
      if (present(p.pinned) && typeof p.pinned !== 'boolean') bad('pinned must be a boolean.');
      if (!deps.addMemory) notAvailable();
      const result = await deps.addMemory({
        chatId,
        content,
        keywords,
        pinned: p.pinned === true,
        addonId: ctx.addon.id,
      });
      if (result === null) throw new BridgeError('not_found', 'Chat not found.');
      return result;
    },

    'memory.update': async (params) => {
      const p = asRecord(params);
      const chatId = str(p.chatId, 'chatId', 1, 200);
      const id = str(p.id, 'id', 1, 200);
      const args: { chatId: string; id: string; content?: string; keywords?: string[]; pinned?: boolean } = {
        chatId,
        id,
      };
      if (present(p.content)) args.content = memoryContent(p.content);
      if (present(p.keywords)) args.keywords = memoryKeywords(p.keywords);
      if (present(p.pinned)) {
        if (typeof p.pinned !== 'boolean') bad('pinned must be a boolean.');
        args.pinned = p.pinned;
      }
      if (!deps.updateMemory) notAvailable();
      const result = await deps.updateMemory(args);
      if (result === null) throw new BridgeError('not_found', 'Chat not found.');
      if (result === false) throw new BridgeError('not_found', 'Memory not found in this chat.');
      return { ok: true };
    },

    'memory.remove': async (params) => {
      const p = asRecord(params);
      const chatId = str(p.chatId, 'chatId', 1, 200);
      const id = str(p.id, 'id', 1, 200);
      if (!deps.removeMemory) notAvailable();
      const result = await deps.removeMemory({ chatId, id });
      if (result === null) throw new BridgeError('not_found', 'Chat not found.');
      if (result === false) throw new BridgeError('not_found', 'Memory not found in this chat.');
      return { ok: true };
    },

    'chat.get': async (params) => {
      const p = asRecord(params);
      const chatId = str(p.chatId, 'chatId', 1, 200);
      const limit = optInt(p.limit, 'limit', 1, 200) ?? 200;
      if (!deps.getChat) notAvailable();
      const chat = await deps.getChat({ chatId, limit });
      if (!chat) throw new BridgeError('not_found', 'Chat not found.');
      return {
        chatId: chat.chatId,
        cardId: chat.cardId,
        cardName: chat.cardName,
        messages: chat.messages,
      };
    },

    'chat.state': async (params) => {
      const p = asRecord(params);
      const chatId = str(p.chatId, 'chatId', 1, 200);
      if (!deps.getChatState) notAvailable();
      const state = await deps.getChatState(chatId);
      if (!state) throw new BridgeError('not_found', 'Chat not found.');
      return state;
    },

    'chat.setState': async (params) => {
      const p = asRecord(params);
      const chatId = str(p.chatId, 'chatId', 1, 200);
      const summary = str(p.summary, 'summary', 0, 20000);
      if (!deps.setChatSummary) notAvailable();
      const ok = await deps.setChatSummary({ chatId, summary });
      if (ok === null) throw new BridgeError('not_found', 'Chat not found.');
      return { ok: true };
    },

    'settings.get': async (params, ctx) => {
      const p = asRecord(params ?? {});
      const chatId = present(p.chatId) ? str(p.chatId, 'chatId', 1, 200) : null;
      if (!deps.getAddonSettings) notAvailable();
      return await deps.getAddonSettings(ctx.addon.id, chatId);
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

    'blobs.put': async (params, ctx) => {
      const p = asRecord(params);
      const k = blobKey(p.key);
      const parsed = parseDataUrl(p.dataUrl);
      if (!parsed) bad('dataUrl must be a valid base64 data URL.');
      if (parsed.byteLength > MAX_BLOB_BYTES) bad('dataUrl is too large (max 50 MB per blob).');
      if (!deps.blobsPut) notAvailable();
      const result = await deps.blobsPut(ctx.addon.id, k, new Blob([parsed.bytes], { type: parsed.mime }));
      return { size: typeof result.size === 'number' ? result.size : parsed.byteLength };
    },

    'blobs.get': async (params, ctx) => {
      const p = asRecord(params);
      if (!deps.blobsGet) notAvailable();
      const found = await deps.blobsGet(ctx.addon.id, blobKey(p.key));
      if (!found) return null;
      return {
        dataUrl: await blobToDataUrl(found.blob),
        mime: found.mime,
        size: found.size,
        updatedAt: found.updatedAt,
      };
    },

    'blobs.remove': async (params, ctx) => {
      const p = asRecord(params);
      if (!deps.blobsRemove) notAvailable();
      await deps.blobsRemove(ctx.addon.id, blobKey(p.key));
      return null;
    },

    'blobs.list': async (params, ctx) => {
      const p = asRecord(params ?? {});
      let prefix: string | undefined;
      if (present(p.prefix)) {
        prefix = str(p.prefix, 'prefix', 1, 200);
        if (!BLOB_KEY_PATTERN.test(prefix) || prefix.includes('..') || prefix.startsWith('/')) {
          bad('prefix must follow the blob key rules.');
        }
      }
      if (!deps.blobsList) notAvailable();
      return await deps.blobsList(ctx.addon.id, prefix);
    },

    'blobs.usage': async (params, ctx) => {
      asRecord(params ?? {});
      if (!deps.blobsUsage) notAvailable();
      return await deps.blobsUsage(ctx.addon.id);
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
