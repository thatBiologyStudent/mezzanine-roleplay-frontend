/**
 * Meaning-based memory recall ("stage 2"). A small embedding model (sentence-transformers
 * all-MiniLM-L6-v2, Apache-2.0, run locally through transformers.js) turns each memory and each
 * recent message into a vector; memories whose meaning is close to the scene score higher, even
 * with no word in common. Picked over bge-small, arctic-embed-xs, mxbai-xsmall and gte-small on
 * story memories: it ranked the right memory first most often and kept unrelated scenes far lower.
 *
 * The model (~23 MB, public/models) and the ONNX runtime (/ort/, see vite.config.ts) ship with the
 * app; nothing is downloaded. Until the model has loaded, or if it cannot load, recall falls back
 * to the text ranking alone, so nothing here can block a reply.
 */
import type { ChatMessage, MemoryEntry } from '../../types';

export const EMBEDDING_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
export const EMBEDDING_MODEL_LABEL = 'all-MiniLM-L6-v2 by sentence-transformers (Apache-2.0)';
const DIMS = 384;
/** MiniLM reads ~256 word pieces; ~150 words stays safely inside. */
const CHUNK_WORDS = 150;

export type EmbedderState =
  | { status: 'idle' }
  | { status: 'loading'; progress: number }
  | { status: 'ready' }
  | { status: 'failed'; error: string };

type Extractor = (texts: string[], opts: { pooling: 'cls' | 'mean'; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;

let state: EmbedderState = { status: 'idle' };
let loading: Promise<Extractor | null> | null = null;
const listeners = new Set<(s: EmbedderState) => void>();

function setState(next: EmbedderState) {
  state = next;
  listeners.forEach((fn) => fn(next));
}

export function getEmbedderState(): EmbedderState {
  return state;
}

export function onEmbedderState(fn: (s: EmbedderState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * The ONNX runtime ships gzipped (see vite.config.ts: the desktop build cannot serve the raw .wasm).
 * Unpacks it and checks it really is WebAssembly, so a missing file fails with a clear message
 * instead of a compile error about HTML.
 */
async function loadRuntimeBinary(): Promise<ArrayBuffer> {
  const url = new URL('/ort/ort-wasm-simd-threaded.asyncify.wasm.gz', location.href).href;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Model runtime missing from this build (${res.status}).`);
  let binary = await res.arrayBuffer();
  const startsWith = (bytes: number[]) => {
    const head = new Uint8Array(binary, 0, Math.min(bytes.length, binary.byteLength));
    return bytes.every((b, i) => head[i] === b);
  };
  // Some web servers label .gz files so the browser unpacks them already; the desktop app does not.
  if (startsWith([0x1f, 0x8b])) {
    binary = await new Response(new Blob([binary]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  if (!startsWith([0x00, 0x61, 0x73, 0x6d])) {
    throw new Error('Model runtime missing or damaged in this build (not WebAssembly).');
  }
  return binary;
}

/** Starts (once) loading the bundled model; resolves to null if it fails. */
export function loadEmbedder(): Promise<Extractor | null> {
  if (loading) return loading;
  setState({ status: 'loading', progress: 0 });
  loading = (async () => {
    try {
      // Loaded on demand, so the app does not carry the runtime until the feature is used.
      const { pipeline, env } = await import('@huggingface/transformers');
      // Everything ships with the app: the model under /models/, the runtime under /ort/. Nothing is downloaded.
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = '/models/';
      env.useBrowserCache = false;
      // We hand the runtime its binary ourselves (see loadRuntimeBinary), so transformers.js must not
      // try to fetch and cache it from a URL.
      env.useWasmCache = false;
      const wasm = env.backends.onnx.wasm;
      if (wasm) {
        wasm.wasmPaths = { mjs: new URL('/ort/ort-wasm-simd-threaded.asyncify.mjs', location.href).href };
        wasm.wasmBinary = await loadRuntimeBinary();
      }
      const files = new Map<string, { loaded: number; total: number }>();
      const extractor = await pipeline('feature-extraction', EMBEDDING_MODEL_ID, {
        dtype: 'q8',
        progress_callback: (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status !== 'progress' || !p.file || !p.total) return;
          files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) {
            loaded += f.loaded;
            total += f.total;
          }
          setState({ status: 'loading', progress: total ? Math.min(99, Math.round((loaded / total) * 100)) : 0 });
        },
      });
      setState({ status: 'ready' });
      return extractor as unknown as Extractor;
    } catch (err) {
      setState({ status: 'failed', error: err instanceof Error ? err.message : String(err) });
      loading = null; // allow a later retry
      return null;
    }
  })();
  return loading;
}

/** The runtime refuses two runs at once (the live preview and a reply can overlap): one at a time. */
let queue: Promise<unknown> = Promise.resolve();

/** Unit-length vectors, one per text. */
export function embedTexts(texts: string[]): Promise<Float32Array[] | null> {
  const run = queue.then(() => embedNow(texts));
  queue = run.catch(() => undefined);
  return run;
}

async function embedNow(texts: string[]): Promise<Float32Array[] | null> {
  if (texts.length === 0) return [];
  const extractor = await loadEmbedder();
  if (!extractor) return null;
  const out: Float32Array[] = [];
  // Small batches keep memory use flat on phones.
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const tensor = await extractor(batch, { pooling: 'mean', normalize: true });
    for (let j = 0; j < batch.length; j++) out.push(tensor.data.slice(j * DIMS, (j + 1) * DIMS));
  }
  return out;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/** What a memory is embedded from: its text plus its keywords. */
export function memoryText(memory: Pick<MemoryEntry, 'content' | 'keywords'>): string {
  const keys = (memory.keywords ?? []).filter((k) => k.trim());
  return keys.length ? `${memory.content.trim()} (${keys.join(', ')})` : memory.content.trim();
}

/** The scan window as pieces the model can read whole: one per message, long ones split. */
export function sceneChunks(branchMessages: ChatMessage[], scanDepth: number): string[] {
  const chunks: string[] = [];
  for (const message of branchMessages.slice(-Math.max(1, scanDepth))) {
    const words = message.content.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += CHUNK_WORDS) chunks.push(words.slice(i, i + CHUNK_WORDS).join(' '));
  }
  return chunks;
}

/** Cheap stable fingerprint, so an edited memory gets a fresh vector. */
export function textHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(36)}:${text.length}`;
}

/** Per memory, its closest similarity to any piece of the scene (cosine, -1..1). */
export function bestSimilarities(
  memoryVectors: Map<string, ArrayLike<number>>,
  sceneVectors: ArrayLike<number>[]
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, vec] of memoryVectors) {
    let best = -1;
    for (const scene of sceneVectors) best = Math.max(best, dot(vec, scene));
    out.set(id, best);
  }
  return out;
}

export interface VectorStore {
  get(ids: string[]): Promise<Array<{ memory_id: string; model: string; hash: string; vector: number[] } | undefined>>;
  put(rows: Array<{ memory_id: string; chat_id: string; model: string; hash: string; vector: number[] }>): Promise<void>;
}

const sceneCache = new Map<string, Float32Array>();

/**
 * Similarity of every (non-pinned) memory to the recent scene, or undefined when the model is not
 * ready yet. Never waits for the first download: it starts it and lets this turn use text only.
 */
export async function memorySimilarities(
  memories: MemoryEntry[],
  branchMessages: ChatMessage[],
  scanDepth: number,
  store: VectorStore,
  /** Tests pass a fake model here. */
  embed: (texts: string[]) => Promise<Float32Array[] | null> = embedTexts
): Promise<Map<string, number> | undefined> {
  const pool = memories.filter((m) => !m.pinned && m.content.trim());
  if (pool.length === 0) return undefined;
  if (embed === embedTexts && state.status !== 'ready') {
    void loadEmbedder();
    return undefined;
  }
  try {
    const texts = pool.map(memoryText);
    const hashes = texts.map(textHash);
    const stored = await store.get(pool.map((m) => m.id));
    const vectors = new Map<string, ArrayLike<number>>();
    const missing: number[] = [];
    pool.forEach((m, i) => {
      const row = stored[i];
      if (row && row.model === EMBEDDING_MODEL_ID && row.hash === hashes[i]) vectors.set(m.id, row.vector);
      else missing.push(i);
    });
    if (missing.length) {
      const fresh = await embed(missing.map((i) => texts[i]));
      if (!fresh) return undefined;
      const rows = missing.map((i, k) => {
        vectors.set(pool[i].id, fresh[k]);
        return { memory_id: pool[i].id, chat_id: pool[i].chat_id, model: EMBEDDING_MODEL_ID, hash: hashes[i], vector: Array.from(fresh[k]) };
      });
      await store.put(rows);
    }

    const chunks = sceneChunks(branchMessages, scanDepth);
    if (chunks.length === 0) return undefined;
    const todo = chunks.filter((c) => !sceneCache.has(c));
    if (todo.length) {
      const fresh = await embed(todo);
      if (!fresh) return undefined;
      todo.forEach((c, i) => sceneCache.set(c, fresh[i]));
      // Only recent messages are ever asked for again.
      while (sceneCache.size > 200) sceneCache.delete(sceneCache.keys().next().value as string);
    }
    return bestSimilarities(vectors, chunks.map((c) => sceneCache.get(c)!));
  } catch (err) {
    console.warn('Semantic recall skipped this turn:', err);
    return undefined;
  }
}
