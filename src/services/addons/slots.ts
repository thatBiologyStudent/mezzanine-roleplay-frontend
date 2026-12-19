// Pipeline slot runtime: per-slot timeouts, output validators, the in-memory
// pipeline log and the slot runner that falls back to the built-in step.
// Pure except for the log ring buffer; no DB, no DOM.
import type { AppSettings, ChatSession } from '../../types';
import { effectiveSettings, resolveSlotProvider, type AddonRunSettings } from './extensions';
import { slotLabel } from './labels';
import type { AddonInfo } from './types';

export const SLOT_TIMEOUTS_MS: Record<string, number> = {
  summary: 120000,
  'memory.extract': 120000,
  relations: 120000,
  'memory.keywords': 120000,
  'memory.recall': 5000,
  'memory.embed': 15000,
  'scene.prompt': 60000,
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Keyword list cleaning: trim, drop empties, keep at most 20, cut each at 60
 * chars. Throws when the value is not an array of strings (a shape error).
 */
function cleanKeywords(raw: unknown, what: string): string[] {
  if (!Array.isArray(raw)) throw new Error(`${what}: keywords must be an array of strings.`);
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error(`${what}: keywords must be strings.`);
    const t = item.trim().slice(0, 60);
    if (t && out.length < 20) out.push(t);
  }
  return out;
}

/**
 * Validate and clean one slot's raw output. Throws an Error with a short message
 * when the shape is wrong (missing fields, wrong types, non-finite numbers);
 * range issues are cleaned instead: strings are trimmed and cut to their maximum,
 * empty items are dropped, counts are capped, embed scores are clamped to [0, 1].
 * A required single string that ends up empty also throws.
 */
export function validateSlotOutput(slot: string, raw: unknown): unknown {
  switch (slot) {
    case 'summary': {
      if (!isRecord(raw) || typeof raw.summary !== 'string') {
        throw new Error('summary: expected { summary: string }.');
      }
      const summary = raw.summary.trim().slice(0, 20000);
      if (!summary) throw new Error('summary: the summary is empty.');
      return summary;
    }
    case 'memory.extract': {
      if (!isRecord(raw) || !Array.isArray(raw.memories)) {
        throw new Error('memory.extract: expected { memories: [...] }.');
      }
      const memories: Array<{ content: string; keywords: string[] }> = [];
      for (const item of raw.memories.slice(0, 50)) {
        if (!isRecord(item) || typeof item.content !== 'string') {
          throw new Error('memory.extract: each memory needs a string content.');
        }
        const keywords = item.keywords === undefined ? [] : cleanKeywords(item.keywords, 'memory.extract');
        const content = item.content.trim().slice(0, 4000);
        if (!content) continue; // empty memories are dropped
        memories.push({ content, keywords });
      }
      return memories;
    }
    case 'memory.recall': {
      if (!isRecord(raw) || !Array.isArray(raw.ids)) {
        throw new Error('memory.recall: expected { ids: string[] }.');
      }
      const ids: string[] = [];
      for (const id of raw.ids) {
        if (typeof id !== 'string') throw new Error('memory.recall: ids must be strings.');
        ids.push(id);
      }
      let reasons: Record<string, string> | undefined;
      if (raw.reasons !== undefined) {
        if (!isRecord(raw.reasons) || !Object.values(raw.reasons).every((r) => typeof r === 'string')) {
          throw new Error('memory.recall: reasons must be a record of strings.');
        }
        reasons = raw.reasons as Record<string, string>;
      }
      // Filtering the ids against the candidate list happens at the call site.
      return { ids: ids.slice(0, 500), reasons };
    }
    case 'memory.embed': {
      if (!isRecord(raw) || !isRecord(raw.scores)) {
        throw new Error('memory.embed: expected { scores: {...} }.');
      }
      const scores = new Map<string, number>();
      for (const [id, value] of Object.entries(raw.scores)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error('memory.embed: every score must be a finite number.');
        }
        scores.set(id, Math.min(1, Math.max(0, value)));
      }
      return scores;
    }
    case 'memory.keywords': {
      if (!isRecord(raw) || !isRecord(raw.keywords)) {
        throw new Error('memory.keywords: expected { keywords: {...} }.');
      }
      const out: Record<string, string[]> = {};
      for (const [id, value] of Object.entries(raw.keywords)) {
        out[id] = cleanKeywords(value, 'memory.keywords');
      }
      return out;
    }
    case 'relations': {
      if (!isRecord(raw) || !isRecord(raw.relations)) {
        throw new Error('relations: expected { relations: {...} }.');
      }
      const relations: Record<string, string> = {};
      for (const [npc, note] of Object.entries(raw.relations)) {
        if (typeof note !== 'string') throw new Error('relations: every note must be a string.');
        const t = note.trim().slice(0, 2000);
        if (t) relations[npc] = t; // empty notes are dropped
      }
      let progress = '';
      if (raw.progress !== undefined) {
        if (typeof raw.progress !== 'string') throw new Error('relations: progress must be a string.');
        progress = raw.progress.slice(0, 4000);
      }
      return { relations, progress };
    }
    case 'scene.prompt': {
      if (!isRecord(raw) || typeof raw.prompt !== 'string') {
        throw new Error('scene.prompt: expected { prompt: string }.');
      }
      const prompt = raw.prompt.trim().slice(0, 4000);
      if (!prompt) throw new Error('scene.prompt: the prompt is empty.');
      let negativePrompt = '';
      if (raw.negativePrompt !== undefined) {
        if (typeof raw.negativePrompt !== 'string') {
          throw new Error('scene.prompt: negativePrompt must be a string.');
        }
        negativePrompt = raw.negativePrompt.slice(0, 2000);
      }
      return { prompt, negativePrompt, keepArtStyle: raw.keepArtStyle === true };
    }
    default:
      throw new Error(`Unknown slot "${slot}".`);
  }
}

// ---------------------------------------------------------------------------
// Pipeline log: an in-memory ring buffer of the last 200 runs.
// ---------------------------------------------------------------------------

export interface PipelineEntry {
  at: number;
  slot: string;
  addonId: string;
  addonName: string;
  ms: number;
  ok: boolean;
  error?: string;
}

const PIPELINE_LOG_LIMIT = 200;

let pipelineLog: PipelineEntry[] = [];
const pipelineListeners = new Set<(entries: PipelineEntry[]) => void>();

export function recordPipelineRun(entry: PipelineEntry): void {
  pipelineLog = [...pipelineLog, entry].slice(-PIPELINE_LOG_LIMIT);
  const snapshot = getPipelineLog();
  for (const listener of pipelineListeners) listener(snapshot);
}

export function getPipelineLog(): PipelineEntry[] {
  return [...pipelineLog];
}

/** The most recent run of `slot` when it failed and no later run of it succeeded. */
export function lastPipelineError(slot: string): PipelineEntry | undefined {
  for (let i = pipelineLog.length - 1; i >= 0; i--) {
    const entry = pipelineLog[i];
    if (entry.slot !== slot) continue;
    return entry.ok ? undefined : entry;
  }
  return undefined;
}

/** Subscribe to pipeline log changes; returns an unsubscribe function. */
export function onPipelineLog(listener: (entries: PipelineEntry[]) => void): () => void {
  pipelineListeners.add(listener);
  return () => {
    pipelineListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// The slot runner.
// ---------------------------------------------------------------------------

export interface SlotRunnerDeps {
  callSlot: (addon: AddonInfo, slot: string, input: unknown, timeoutMs: number) => Promise<unknown>;
  notify: (t: { type: 'warning'; title: string; description?: string }) => void;
  now?: () => number;
}

export interface SlotRunResult<T> {
  value: T;
  by: AddonInfo | null;
  fallbackReason?: string;
}

export function createSlotRunner(deps: SlotRunnerDeps) {
  const now = deps.now ?? Date.now;
  // One warning per addon+slot pair per runner (session).
  const notified = new Set<string>();

  async function runSlot<T>(
    slot: string,
    ctx: {
      addons: AddonInfo[];
      settings: AddonRunSettings;
      chat: ChatSession | null;
    },
    input: Record<string, unknown>,
    builtin: () => Promise<T>,
    adapt: (validated: unknown) => T,
  ): Promise<SlotRunResult<T>> {
    const provider = resolveSlotProvider(slot, ctx.addons, ctx.settings, ctx.chat);
    if (!provider) {
      return { value: await builtin(), by: null };
    }
    const addon = provider.addon;
    const manifest = addon.manifest!;
    const addonInput = {
      ...input,
      chatId: ctx.chat?.id ?? null,
      settings: effectiveSettings(
        manifest,
        ctx.settings.addon_extensions?.values?.[addon.id],
        ctx.chat?.addon_overrides?.[addon.id]?.values,
      ),
    };
    const started = now();
    try {
      const raw = await deps.callSlot(addon, slot, addonInput, SLOT_TIMEOUTS_MS[slot] ?? 30000);
      const value = adapt(validateSlotOutput(slot, raw));
      recordPipelineRun({
        at: started,
        slot,
        addonId: addon.id,
        addonName: manifest.name,
        ms: now() - started,
        ok: true,
      });
      return { value, by: addon };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      recordPipelineRun({
        at: started,
        slot,
        addonId: addon.id,
        addonName: manifest.name,
        ms: now() - started,
        ok: false,
        error: message,
      });
      const key = `${addon.id}:${slot}`;
      if (!notified.has(key)) {
        notified.add(key);
        deps.notify({
          type: 'warning',
          title: `${manifest.name} failed: ${slotLabel(slot)}`,
          description: `Used Mezzanine's built-in step instead. ${message}`,
        });
      }
      // If builtin itself throws, that error propagates (same as today).
      return { value: await builtin(), by: null, fallbackReason: message };
    }
  }

  return { runSlot };
}
