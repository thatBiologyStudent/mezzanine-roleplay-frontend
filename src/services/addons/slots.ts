// Pipeline slot runtime: per-slot timeouts, output validators, the in-memory
// pipeline log and the slot runner that falls back to the built-in step.
// Pure except for the log ring buffer; no DB, no DOM.
import type { AppSettings, ChatSession, StoryPlan, StoryThread, StoryTime } from '../../types';
import type { ImportedChat } from '../chatImport';
import type { WorldDraft } from '../convertToWorld';
import {
  parseStoryTimeTag,
  storyTimeVerdict,
  tidyThreads,
  type OpenAIMessage,
} from '../llm/logic';
import { parsePlan } from '../llm/storyPlan';
import { parseScannedEntries } from '../llm/npcScan';
import { effectiveSettings, extendSlotProviders, resolveSlotProvider, type AddonRunSettings } from './extensions';
import { slotLabel } from './labels';
import type { AddonInfo } from './types';

/** All slot names accepted by the manifest validator (mirrors Rust KNOWN_SLOTS). */
export const KNOWN_SLOTS = [
  'summary',
  'memory.extract',
  'memory.recall',
  'memory.embed',
  'memory.keywords',
  'relations',
  'scene.prompt',
  'threads',
  'storyPlan.create',
  'storyPlan.check',
  'clock',
  'discovery',
  'presence',
  'prompt.block',
  'lorebook.match',
  'speaker.pick',
  'impersonate',
  'scene.trigger',
  'backdrop.prompt',
  'reply.post',
  'prompt.final',
  'card.assist',
  'world.convert',
  'import.format',
] as const;

export const SLOT_TIMEOUTS_MS: Record<string, number> = {
  summary: 120000,
  'memory.extract': 120000,
  relations: 120000,
  'memory.keywords': 120000,
  'memory.recall': 5000,
  'memory.embed': 15000,
  'scene.prompt': 60000,
  clock: 30000,
  'storyPlan.check': 30000,
  presence: 10000,
  threads: 30000,
  discovery: 60000,
  'storyPlan.create': 120000,
  'prompt.block': 5000,
  'lorebook.match': 5000,
  'speaker.pick': 10000,
  'impersonate': 60000,
  'scene.trigger': 10000,
  'backdrop.prompt': 60000,
  'reply.post': 30000,
  'prompt.final': 10000,
  'card.assist': 120000,
  'world.convert': 240000,
  'import.format': 30000,
};

/** Input and output contracts for the phase-2 story-state slots. */
export interface ClockSlotInput {
  previousTime: StoryTime | null;
  taggedTime: StoryTime | null;
  reply: string;
  opening: boolean;
}
export interface ClockSlotOutput {
  time: StoryTime | null;
}

export interface StoryPlanCheckSlotInput {
  plan: StoryPlan;
  stepIndex: number;
  step: StoryPlan['steps'][number];
  reply: string;
  storyTime: StoryTime | null;
  tagSaysDone: boolean;
  pushed: boolean;
}
export interface StoryPlanCheckSlotOutput {
  done: boolean;
}

export interface StoryPlanCreateSlotInput {
  story: string;
  questions: string[];
  answers: string | null;
}
/** The planner JSON accepted from an addon; the host adds ids and timestamps. */
export interface StoryPlanCreateSlotOutput {
  premise?: string;
  steps: Array<{
    title: string;
    detail?: string;
    duration?: string;
    minutes?: number;
  }>;
}

export interface ThreadsSlotInput {
  threads: StoryThread[];
  opened: string[];
  resolved: string[];
  dropped: string[];
  reply: string;
  branchLength: number;
  maxOpen: number;
}
export interface ThreadsSlotThread {
  id?: string;
  title: string;
  status: StoryThread['status'];
  pinned?: boolean;
  touched_at_msg?: number;
  created_at?: number;
  updated_at?: number;
}
export interface ThreadsSlotOutput {
  threads: ThreadsSlotThread[];
}

export interface PresenceSlotInput {
  roster: Array<{ id: string; name: string; active: boolean; source: 'card' | 'chat' }>;
  recentText: string;
}
export interface PresenceSlotOutput {
  changes: Array<{ id: string; active: boolean }>;
}

export interface DiscoverySlotInput {
  reply: string;
  context?: string;
  knownNames: string[];
  knownPlaces: string[];
  personaName: string;
  candidates: string[];
  speakers: string[];
}
export interface DiscoverySlotOutput {
  npcs: Array<{ name: string; desc?: string; visual?: string }>;
  places: Array<{ name: string; desc?: string }>;
}

/** Input and output contracts for the phase-2 prompt slots. */
export interface LorebookMatchSlotInput {
  entries: Array<{
    id: string;
    keys: string[];
    content: string;
    enabled: boolean;
    name?: string;
    priority?: number;
    constant?: boolean;
  }>;
  recentText: string;
  scanDepth: number;
}
export interface LorebookMatchSlotOutput {
  ids: string[];
}

export interface PromptBlockSlotInput {
  recentText: string;
  cardName: string;
  personaName: string;
  storyTime: StoryTime | null;
  location: string | null;
}
export interface PromptBlockSlotOutput {
  text: string;
}

/** Input and output contracts for the phase-3 reply and image slots. */
export interface SpeakerPickSlotInput {
  cast: Array<{ name: string; active: boolean }>;
  recentText: string;
  personaName: string;
  location: string | null;
  direction: string | null;
}
export interface SpeakerPickSlotOutput {
  speaker: string | null;
}

export interface ImpersonateSlotInput {
  draft: string;
  recentText: string;
  personaName: string;
  personaBio: string;
}
export interface ImpersonateSlotOutput {
  text: string;
}

export interface SceneTriggerFacts {
  assistantCount: number;
  everyN: number;
  aiScenePrompt: string | null;
  aiEnabled: boolean;
  repliesSinceImage: number;
  hasEarlierImage: boolean;
  minGap: number;
}
export interface SceneTriggerSlotInput extends SceneTriggerFacts {
  reply: string;
}
export interface SceneTriggerSlotOutput {
  illustrate: boolean;
}

export interface BackdropPromptSlotInput {
  location: { name: string; description: string; visualTags: string };
  worldVisualTags: string;
  imageBackend: string;
  tagBased: boolean;
}
export interface BackdropPromptSlotOutput {
  prompt: string;
  negativePrompt?: string;
}

/** Input and output contracts for the phase-3b reply and final-prompt slots. */
export interface ReplyPostSlotInput {
  text: string;
  speaker: string | null;
  chatId: string;
  recentText: string;
  personaName: string;
}
export interface ReplyPostSlotOutput {
  text: string;
}

export interface PromptFinalSlotInput {
  messages: OpenAIMessage[];
  model: string;
  chatId: string;
  spicy: boolean;
}
export interface PromptFinalSlotOutput {
  messages: OpenAIMessage[];
}

/** Input and output contracts for the phase-4 editor and import slots. */
export interface CardAssistSlotInput {
  target: 'card' | 'persona';
  card: {
    name: string;
    type?: string;
    description?: string;
    personality?: string;
    scenario?: string;
    /** StoryCard.first_message, using the card-format field name. */
    first_mes?: string;
  };
  fieldName: string;
  currentValue: string;
  action: string;
  formattingRules: string | null;
}
export interface CardAssistSlotOutput {
  text: string;
}

export interface WorldConvertSlotInput {
  card: {
    name: string;
    nickname?: string;
    description: string;
    personality: string;
    scenario: string;
  };
  characterName: string;
  personaName: string;
  /** The exact summary/memories/threads text from worldDraftSources. */
  sources: string;
}
export type WorldConvertSlotOutput = WorldDraft;

export interface ImportFormatSlotInput {
  fileName: string;
  text: string;
}
export interface ImportFormatSlotOutput {
  /** Null means this addon does not recognize the file. */
  chat: ImportedChat | null;
}

/** Host values needed by validators that assign ids or enforce chat state. */
export interface SlotValidationContext {
  now?: number;
  makeId?: () => string;
  startedAt?: StoryTime;
  threads?: StoryThread[];
  branchLength?: number;
  maxOpen?: number;
  reply?: string;
  speakers?: string[];
  /** Candidate lorebook entry ids; unknown ids in a lorebook.match result are dropped. */
  lorebookIds?: string[];
  /** Cast names accepted by a speaker.pick result, matched case-insensitively. */
  cast?: Array<{ name: string; active: boolean }>;
  /** Original text for reply.post, or original messages for prompt.final. */
  original?: unknown;
  /** Names that world.convert must not turn into roster entries. */
  exclude?: string[];
  /** Source file name used for import.format's default title. */
  fileName?: string;
}

/** Optional modal-facing access to the addon slot runner. */
export interface AddonSlotHelper {
  run<T>(
    slot: string,
    chat: ChatSession | null,
    input: Record<string, unknown>,
    builtin: () => Promise<T>,
    adapt: (validated: unknown) => T,
    validation?: SlotValidationContext,
    opts?: { requireExtra?: string[] },
  ): Promise<{ value: T; by: string | null }>;
  first<T>(
    slot: string,
    chat: ChatSession | null,
    input: Record<string, unknown>,
    adapt: (validated: unknown) => T,
    validation?: SlotValidationContext,
  ): Promise<{ value: T; by: string } | null>;
  has(slot: string, chat: ChatSession | null): boolean;
  name(addonId: string): string;
}

/** The built-in clock decision, kept pure so the fallback can be tested. */
export function shouldCheckStoryClock(
  previous: StoryTime | null,
  tagged: StoryTime | null,
  reply: string,
): boolean {
  return storyTimeVerdict(previous, tagged, reply) === 'check';
}

/** The built-in plan-check decision: a tag alone is not enough. */
export function shouldAdvancePlanStep(tagSaysDone: boolean, accept: boolean): boolean {
  return tagSaysDone && accept;
}

/** The built-in scene-image decision, kept pure for the fallback and tests. */
export function builtinSceneTrigger(facts: SceneTriggerFacts): {
  illustrate: boolean;
  aiDirected: boolean;
} {
  if (facts.everyN > 0 && facts.assistantCount > 0 && facts.assistantCount % facts.everyN === 0) {
    return { illustrate: true, aiDirected: false };
  }
  if (
    facts.aiScenePrompt &&
    facts.aiEnabled &&
    (!facts.hasEarlierImage || facts.repliesSinceImage >= facts.minGap)
  ) {
    return { illustrate: true, aiDirected: true };
  }
  return { illustrate: false, aiDirected: false };
}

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

function cleanStoryTime(raw: unknown): StoryTime | null {
  if (raw === null) return null;
  if (
    !isRecord(raw) ||
    typeof raw.month !== 'string' ||
    typeof raw.day !== 'number' ||
    !Number.isFinite(raw.day) ||
    typeof raw.weekday !== 'string' ||
    typeof raw.time !== 'string'
  ) {
    throw new Error('clock: time must be a StoryTime or null.');
  }
  const parsed = parseStoryTimeTag({
    month: raw.month,
    day: String(raw.day),
    weekday: raw.weekday,
    time: raw.time,
  });
  if (!parsed) throw new Error('clock: time is not a valid StoryTime.');
  return parsed;
}

function cleanWorldEntries(raw: unknown, slot: string, exclude: string[]): WorldDraft['npcs'] {
  if (!Array.isArray(raw)) throw new Error(`${slot}: expected npc/location arrays.`);
  const excluded = new Set(exclude.map((name) => name.trim().toLocaleLowerCase()).filter(Boolean));
  const entries: WorldDraft['npcs'] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.name !== 'string') {
      throw new Error(`${slot}: each entry needs a string name.`);
    }
    const name = item.name.trim();
    if (!name || excluded.has(name.toLocaleLowerCase())) continue;
    if (item.description !== undefined && typeof item.description !== 'string') {
      throw new Error(`${slot}: entry descriptions must be strings.`);
    }
    entries.push({ name, description: (item.description ?? '').trim() });
    if (entries.length >= 40) break;
  }
  return entries;
}

/**
 * Validate and clean one slot's raw output. Throws an Error with a short message
 * when the shape is wrong (missing fields, wrong types, non-finite numbers);
 * range issues are cleaned instead: strings are trimmed and cut to their maximum,
 * empty items are dropped, counts are capped, embed scores are clamped to [0, 1].
 * A required single string that ends up empty also throws.
 */
export function validateSlotOutput(
  slot: string,
  raw: unknown,
  context: SlotValidationContext = {},
): unknown {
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
    case 'clock': {
      if (!isRecord(raw) || !('time' in raw)) {
        throw new Error('clock: expected { time: StoryTime | null }.');
      }
      return cleanStoryTime(raw.time);
    }
    case 'storyPlan.check': {
      if (!isRecord(raw) || typeof raw.done !== 'boolean') {
        throw new Error('storyPlan.check: expected { done: boolean }.');
      }
      return raw.done;
    }
    case 'storyPlan.create': {
      // parsePlan is the built-in coercion: it fills durations and rejects unusable plans.
      // The host supplies the real id/timestamp context at the call site.
      let id = 0;
      const makeId = context.makeId ?? (() => `slot-${++id}`);
      return parsePlan(raw, makeId, context.now ?? 0, context.startedAt);
    }
    case 'threads': {
      if (!isRecord(raw) || !Array.isArray(raw.threads)) {
        throw new Error('threads: expected { threads: [...] }.');
      }
      const before = context.threads ?? [];
      const beforeById = new Map(before.map((t) => [t.id, t]));
      const usedIds = new Set(beforeById.keys());
      const now = context.now ?? 0;
      const branchLength = context.branchLength ?? 0;
      let id = 0;
      const makeId = context.makeId ?? (() => `thr-slot-${++id}`);
      const newId = () => {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const candidate = makeId();
          if (!usedIds.has(candidate)) {
            usedIds.add(candidate);
            return candidate;
          }
        }
        throw new Error('threads: could not allocate a unique thread id.');
      };
      const next: StoryThread[] = [];
      const seen = new Set<string>();
      for (const item of raw.threads) {
        if (!isRecord(item) || typeof item.title !== 'string' || !item.title.trim()) {
          throw new Error('threads: each thread needs a non-empty title.');
        }
        if (!['open', 'resolved', 'dropped', 'faded'].includes(String(item.status))) {
          throw new Error('threads: invalid thread status.');
        }
        if (item.id !== undefined && typeof item.id !== 'string') {
          throw new Error('threads: id must be a string when present.');
        }
        const requestedId = typeof item.id === 'string' && item.id.trim() ? item.id : undefined;
        const existing = requestedId ? beforeById.get(requestedId) : undefined;
        if (requestedId && !existing) usedIds.add(requestedId);
        for (const key of ['touched_at_msg', 'created_at', 'updated_at'] as const) {
          if (item[key] !== undefined && (typeof item[key] !== 'number' || !Number.isFinite(item[key] as number))) {
            throw new Error(`threads: ${key} must be a finite number.`);
          }
        }
        if (item.pinned !== undefined && typeof item.pinned !== 'boolean') {
          throw new Error('threads: pinned must be a boolean.');
        }
        const baseId = existing?.id ?? requestedId ?? newId();
        if (seen.has(baseId)) {
          throw new Error(`threads: duplicate thread id "${baseId}".`);
        }
        seen.add(baseId);
        const base: StoryThread = existing ?? {
          id: baseId,
          title: item.title.trim(),
          status: item.status as StoryThread['status'],
          touched_at_msg: branchLength,
          created_at: now,
          updated_at: now,
        };
        next.push({
          ...base,
          title: item.title.trim(),
          status: item.status as StoryThread['status'],
          pinned: item.pinned === undefined ? base.pinned : item.pinned,
          touched_at_msg: (item.touched_at_msg as number | undefined) ?? base.touched_at_msg,
          created_at: base.created_at,
          updated_at: (item.updated_at as number | undefined) ?? base.updated_at,
        });
      }
      let tidied = tidyThreads(next, branchLength, context.maxOpen ?? Number.POSITIVE_INFINITY, now);
      // tidyThreads deliberately keeps pinned threads open; an addon still cannot exceed maxOpen.
      const maxOpen = context.maxOpen ?? Number.POSITIVE_INFINITY;
      while (tidied.filter((t) => t.status === 'open').length > maxOpen) {
        const oldest = tidied
          .filter((t) => t.status === 'open')
          .sort((a, b) => a.touched_at_msg - b.touched_at_msg || a.updated_at - b.updated_at)[0];
        if (!oldest) break;
        tidied = tidied.map((t) =>
          t.id === oldest.id ? { ...t, status: 'faded' as const, updated_at: now } : t,
        );
      }
      return tidied;
    }
    case 'presence': {
      if (!isRecord(raw) || !Array.isArray(raw.changes)) {
        throw new Error('presence: expected { changes: [...] }.');
      }
      const changes: Array<{ id: string; active: boolean }> = [];
      const seen = new Set<string>();
      for (const item of raw.changes) {
        if (!isRecord(item) || typeof item.id !== 'string' || !item.id || typeof item.active !== 'boolean') {
          throw new Error('presence: each change needs a string id and boolean active.');
        }
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        changes.push({ id: item.id, active: item.active });
      }
      return changes;
    }
    case 'discovery': {
      if (!isRecord(raw) || !Array.isArray(raw.npcs) || !Array.isArray(raw.places)) {
        throw new Error('discovery: expected { npcs: [...], places: [...] }.');
      }
      return parseScannedEntries(raw, context.reply, context.speakers ?? []);
    }
    case 'lorebook.match': {
      if (!isRecord(raw) || !Array.isArray(raw.ids)) {
        throw new Error('lorebook.match: expected { ids: string[] }.');
      }
      const candidates = context.lorebookIds ? new Set(context.lorebookIds) : null;
      const seen = new Set<string>();
      const ids: string[] = [];
      for (const id of raw.ids) {
        if (typeof id !== 'string') throw new Error('lorebook.match: ids must be strings.');
        if (candidates && !candidates.has(id)) continue;
        if (seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
      }
      return { ids };
    }
    case 'prompt.block': {
      if (!isRecord(raw) || typeof raw.text !== 'string') {
        throw new Error('prompt.block: expected { text: string }.');
      }
      return { text: raw.text.trim().slice(0, 4000) };
    }
    case 'speaker.pick': {
      if (!isRecord(raw) || !('speaker' in raw)) {
        throw new Error('speaker.pick: expected { speaker: string | null }.');
      }
      if (raw.speaker === null) return null;
      if (typeof raw.speaker !== 'string') {
        throw new Error('speaker.pick: speaker must be a string or null.');
      }
      const wanted = raw.speaker.trim().toLocaleLowerCase();
      const match = (context.cast ?? []).find(
        (member) => member.name.toLocaleLowerCase() === wanted,
      );
      if (!match) throw new Error('speaker.pick: unknown cast name.');
      return match.name;
    }
    case 'impersonate': {
      if (!isRecord(raw) || typeof raw.text !== 'string') {
        throw new Error('impersonate: expected { text: string }.');
      }
      const text = raw.text.trim().slice(0, 4000);
      if (!text) throw new Error('impersonate: text must not be empty.');
      return text;
    }
    case 'scene.trigger': {
      if (!isRecord(raw) || typeof raw.illustrate !== 'boolean') {
        throw new Error('scene.trigger: expected { illustrate: boolean }.');
      }
      return raw.illustrate;
    }
    case 'backdrop.prompt': {
      if (!isRecord(raw) || typeof raw.prompt !== 'string') {
        throw new Error('backdrop.prompt: expected { prompt: string }.');
      }
      const prompt = raw.prompt.trim().slice(0, 2000);
      if (!prompt) throw new Error('backdrop.prompt: prompt must not be empty.');
      if (raw.negativePrompt !== undefined && typeof raw.negativePrompt !== 'string') {
        throw new Error('backdrop.prompt: negativePrompt must be a string.');
      }
      return {
        prompt,
        negativePrompt:
          typeof raw.negativePrompt === 'string' && raw.negativePrompt
            ? raw.negativePrompt
            : undefined,
      };
    }
    case 'reply.post': {
      if (!isRecord(raw) || typeof raw.text !== 'string') {
        throw new Error('reply.post: expected { text: string }.');
      }
      const text = raw.text.trim();
      if (!text) throw new Error('reply.post: text must not be empty.');
      const originalLength = typeof context.original === 'string' ? context.original.length : 0;
      const maxLength = Math.max(4 * originalLength, 2000);
      if (text.length > maxLength) throw new Error('reply.post: text is too long.');
      return text;
    }
    case 'prompt.final': {
      if (!isRecord(raw) || !Array.isArray(raw.messages) || raw.messages.length === 0) {
        throw new Error('prompt.final: expected a non-empty { messages: [...] } array.');
      }
      const messages: OpenAIMessage[] = [];
      for (const item of raw.messages) {
        if (!isRecord(item) || typeof item.content !== 'string') {
          throw new Error('prompt.final: every message needs string content.');
        }
        if (item.role !== 'system' && item.role !== 'user' && item.role !== 'assistant') {
          throw new Error('prompt.final: invalid message role.');
        }
        messages.push({ role: item.role, content: item.content });
      }
      const original = context.original;
      if (!Array.isArray(original) || original.length === 0) {
        throw new Error('prompt.final: original messages are required.');
      }
      const originalLast = original[original.length - 1];
      if (!isRecord(originalLast) || messages[messages.length - 1].role !== originalLast.role) {
        throw new Error('prompt.final: the last message role changed.');
      }
      const originalTotal = original.reduce(
        (total, item) => total + (isRecord(item) && typeof item.content === 'string' ? item.content.length : 0),
        0,
      );
      const total = messages.reduce((sum, message) => sum + message.content.length, 0);
      if (total > 2 * originalTotal + 20000) {
        throw new Error('prompt.final: messages are too large.');
      }
      return messages;
    }
    case 'card.assist': {
      if (!isRecord(raw) || typeof raw.text !== 'string') {
        throw new Error('card.assist: expected { text: string }.');
      }
      const text = raw.text.trim().slice(0, 20000);
      if (!text) throw new Error('card.assist: text must not be empty.');
      return text;
    }
    case 'world.convert': {
      if (
        !isRecord(raw) ||
        typeof raw.premise !== 'string' ||
        !Array.isArray(raw.npcs) ||
        !Array.isArray(raw.locations)
      ) {
        throw new Error('world.convert: expected a WorldDraft with premise, npcs and locations.');
      }
      if (raw.name !== undefined && typeof raw.name !== 'string') {
        throw new Error('world.convert: name must be a string.');
      }
      if (raw.rules !== undefined && typeof raw.rules !== 'string') {
        throw new Error('world.convert: rules must be a string.');
      }
      const premise = raw.premise.trim();
      if (!premise) throw new Error('world.convert: premise must not be empty.');
      return {
        name: typeof raw.name === 'string' ? raw.name.trim() : '',
        premise,
        rules: typeof raw.rules === 'string' ? raw.rules.trim() : '',
        npcs: cleanWorldEntries(raw.npcs, 'world.convert', context.exclude ?? []),
        locations: cleanWorldEntries(raw.locations, 'world.convert', context.exclude ?? []),
      };
    }
    case 'import.format': {
      if (!isRecord(raw) || !('chat' in raw)) {
        throw new Error('import.format: expected { chat: ImportedChat | null }.');
      }
      const chat = raw.chat;
      if (chat === null) return null;
      if (!isRecord(chat) || !Array.isArray(chat.messages) || chat.messages.length === 0) {
        throw new Error('import.format: chat.messages must be a non-empty array.');
      }
      const fallbackTitle = context.fileName
        ? context.fileName.replace(/\.[^.]+$/, '').replace(/_/g, ' ')
        : 'Imported chat';
      const textField = (value: unknown, fallback: string, field: string): string => {
        if (value === undefined) return fallback;
        if (typeof value !== 'string') throw new Error(`import.format: ${field} must be a string.`);
        return value.trim() || fallback;
      };
      const now = context.now ?? Date.now();
      const messages = chat.messages.slice(0, 20000).map((item, index): ImportedChat['messages'][number] => {
        if (!isRecord(item) || typeof item.name !== 'string' || typeof item.content !== 'string') {
          throw new Error('import.format: each message needs string name and content.');
        }
        const role = item.role;
        if (role !== 'user' && role !== 'assistant') {
          throw new Error('import.format: invalid message role.');
        }
        let createdAt = now + index;
        const supplied = item.created_at;
        if (supplied !== undefined) {
          if (typeof supplied !== 'number' || !Number.isFinite(supplied)) {
            throw new Error('import.format: created_at must be a finite number.');
          }
          createdAt = supplied;
        }
        return { role, name: item.name, content: item.content, created_at: createdAt };
      });
      return {
        format: 'addon' as const,
        title: textField(chat.title, fallbackTitle, 'title'),
        userName: textField(chat.userName, 'You', 'userName'),
        characterName: textField(chat.characterName, '', 'characterName'),
        messages,
      };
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

export interface SlotRunContext {
  addons: AddonInfo[];
  settings: AddonRunSettings;
  chat: ChatSession | null;
}

export interface ExtendSlotContribution<T> {
  addonId: string;
  name: string;
  value: T;
}

function addonSlotInput(
  addon: AddonInfo,
  ctx: SlotRunContext,
  input: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...input,
    chatId: ctx.chat?.id ?? null,
    settings: effectiveSettings(
      addon.manifest!,
      ctx.settings.addon_extensions?.values?.[addon.id],
      ctx.chat?.addon_overrides?.[addon.id]?.values,
    ),
  };
}

export function createSlotRunner(deps: SlotRunnerDeps) {
  const now = deps.now ?? Date.now;
  // One warning per addon+slot pair per runner (session).
  const notified = new Set<string>();

  const warnOnce = (addon: AddonInfo, slot: string, description: string) => {
    const key = `${addon.id}:${slot}`;
    if (notified.has(key)) return;
    notified.add(key);
    deps.notify({
      type: 'warning',
      title: `${addon.manifest!.name} failed: ${slotLabel(slot)}`,
      description,
    });
  };

  async function runSlot<T>(
    slot: string,
    ctx: SlotRunContext,
    input: Record<string, unknown>,
    builtin: () => Promise<T>,
    adapt: (validated: unknown) => T,
    validation: SlotValidationContext = {},
  ): Promise<SlotRunResult<T>> {
    const provider = resolveSlotProvider(slot, ctx.addons, ctx.settings, ctx.chat);
    if (!provider) {
      return { value: await builtin(), by: null };
    }
    const addon = provider.addon;
    const manifest = addon.manifest!;
    const started = now();
    try {
      const raw = await deps.callSlot(
        addon,
        slot,
        addonSlotInput(addon, ctx, input),
        SLOT_TIMEOUTS_MS[slot] ?? 30000,
      );
      const value = adapt(validateSlotOutput(slot, raw, validation));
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
      warnOnce(addon, slot, `Used Mezzanine's built-in step instead. ${message}`);
      // If builtin itself throws, that error propagates (same as today).
      return { value: await builtin(), by: null, fallbackReason: message };
    }
  }

  /** Run an extend slot against every eligible provider, in provider order. */
  async function runExtendSlot<T = unknown>(
    slot: string,
    ctx: SlotRunContext,
    input: Record<string, unknown>,
    adapt: (validated: unknown) => T = (value) => value as T,
    validation: SlotValidationContext = {},
  ): Promise<Array<ExtendSlotContribution<T>>> {
    const providers = extendSlotProviders(slot, ctx.addons, ctx.settings, ctx.chat);
    const results = await Promise.all(
      providers.map(async (addon): Promise<ExtendSlotContribution<T> | null> => {
        const manifest = addon.manifest!;
        const started = now();
        try {
          const raw = await deps.callSlot(
            addon,
            slot,
            addonSlotInput(addon, ctx, input),
            SLOT_TIMEOUTS_MS[slot] ?? 30000,
          );
          const value = adapt(validateSlotOutput(slot, raw, validation));
          recordPipelineRun({
            at: started,
            slot,
            addonId: addon.id,
            addonName: manifest.name,
            ms: now() - started,
            ok: true,
          });
          return { addonId: addon.id, name: manifest.name, value };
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
          warnOnce(addon, slot, `Skipped this addon's contribution. ${message}`);
          return null;
        }
      }),
    );
    return results.filter((result): result is ExtendSlotContribution<T> => result !== null);
  }

  /** Run extend providers in order until one returns a valid non-null claim. */
  async function runFirstSlot<T>(
    slot: string,
    ctx: SlotRunContext,
    input: Record<string, unknown>,
    adapt: (validated: unknown) => T = (value) => value as T,
    validation: SlotValidationContext = {},
  ): Promise<{ value: T; by: string } | null> {
    const providers = extendSlotProviders(slot, ctx.addons, ctx.settings, ctx.chat);
    for (const addon of providers) {
      const manifest = addon.manifest!;
      const started = now();
      try {
        const raw = await deps.callSlot(
          addon,
          slot,
          addonSlotInput(addon, ctx, input),
          SLOT_TIMEOUTS_MS[slot] ?? 30000,
        );
        const value = adapt(validateSlotOutput(slot, raw, validation));
        recordPipelineRun({
          at: started,
          slot,
          addonId: addon.id,
          addonName: manifest.name,
          ms: now() - started,
          ok: true,
        });
        if (value === null || value === undefined) continue;
        return { value, by: addon.id };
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
        warnOnce(addon, slot, `Skipped this addon's contribution. ${message}`);
      }
    }
    return null;
  }

  /** Run an extend slot as a sequential chain, passing each result to the next provider. */
  async function runChainSlot<T>(
    slot: string,
    ctx: SlotRunContext,
    input: Record<string, unknown>,
    key: string,
    adapt: (validated: unknown) => T = (value) => value as T,
    validation: SlotValidationContext = {},
  ): Promise<{ value: T; by: string[] }> {
    const providers = extendSlotProviders(slot, ctx.addons, ctx.settings, ctx.chat);
    let current = input[key] as T;
    const by: string[] = [];
    for (const addon of providers) {
      const manifest = addon.manifest!;
      const started = now();
      try {
        const raw = await deps.callSlot(
          addon,
          slot,
          addonSlotInput(addon, ctx, { ...input, [key]: current }),
          SLOT_TIMEOUTS_MS[slot] ?? 30000,
        );
        current = adapt(validateSlotOutput(slot, raw, validation));
        by.push(addon.id);
        recordPipelineRun({
          at: started,
          slot,
          addonId: addon.id,
          addonName: manifest.name,
          ms: now() - started,
          ok: true,
        });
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
        warnOnce(addon, slot, `Skipped this addon's contribution. ${message}`);
      }
    }
    return { value: current, by };
  }

  return { runSlot, runExtendSlot, runFirstSlot, runChainSlot };
}
