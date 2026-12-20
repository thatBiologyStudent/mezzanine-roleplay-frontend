import { planProgress, storyPlanSection } from './storyPlan';
import { DEFAULT_ADVANCED_SETTINGS } from './promptDefaults';
import { bannedPromptSection, parseBannedList } from './bannedPhrases';
import type {
  FinalInstructionsPlacement,
  AdvancedPromptSettings,
  ChatMessage,
  ChatSession,
  Lorebook,
  LorebookEntry,
  PromptBlockSetting,
  WorldLocation,
  WorldNpc,
  MemoryEntry,
  StoryCard,
  StoryThread,
  StateSnapshot,
  StoryTime,
  UserPersona,
} from '../../types';

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ParsedSpawnedNpc {
  name: string;
  desc: string;
  visual: string;
}

export const ROOT_PARENT_KEY = '__root__';

/**
 * Share of the context budget the prompt may actually fill. estimateTokens runs high, so 97%
 * of the estimated budget still leaves real headroom for the provider's own accounting.
 */
export const CONTEXT_HEADROOM = 0.97;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.8);
}

export function estimateMessagesTokens(messages: OpenAIMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    total += 4 + estimateTokens(msg.content);
  }
  return total + 2;
}

export function getActiveBranchMessages(
  allMessages: ChatMessage[],
  activeChildren: Record<string, string>
): ChatMessage[] {
  const byParent = new Map<string, ChatMessage[]>();
  for (const msg of allMessages) {
    const key = msg.parent_id ?? ROOT_PARENT_KEY;
    const list = byParent.get(key) ?? [];
    list.push(msg);
    byParent.set(key, list);
  }

  for (const list of byParent.values()) {
    list.sort((a, b) => a.created_at - b.created_at);
  }

  const path: ChatMessage[] = [];
  const visited = new Set<string>();
  let parentKey = ROOT_PARENT_KEY;

  while (true) {
    const children = byParent.get(parentKey);
    if (!children || children.length === 0) break;

    const preferredId = activeChildren[parentKey];
    const chosen =
      children.find((c) => c.id === preferredId) ?? children[children.length - 1];
    if (!chosen || visited.has(chosen.id)) break;

    visited.add(chosen.id);
    path.push(chosen);
    parentKey = chosen.id;
  }

  return path;
}

/** One story-state snapshot per scan, capped so long chats don't grow the record without bound. */
export const STATE_HISTORY_MAX = 25;

/** Append a state snapshot; oldest entries drop off past the cap. */
export function withStateSnapshot(
  history: StateSnapshot[] | undefined,
  msgCount: number,
  at: number,
  patch: Partial<Pick<StateSnapshot, 'summary' | 'progress'>>
): StateSnapshot[] {
  const next = [...(history ?? []), { msg_count: msgCount, at, ...patch }];
  return next.length > STATE_HISTORY_MAX ? next.slice(next.length - STATE_HISTORY_MAX) : next;
}

/**
 * Merge every snapshot at or before `msgCount` in order: later entries win per field.
 * `summary_at` is the branch length of the newest entry that set the summary.
 * Legacy `{ text }` entries (from summary_history) count as the summary.
 */
export function stateAt(
  history: (StateSnapshot | { msg_count: number; text: string; at: number })[] | undefined,
  msgCount: number
): { summary?: string; progress?: string; summary_at?: number } {
  const out: { summary?: string; progress?: string; summary_at?: number } = {};
  for (const s of history ?? []) {
    if (s.msg_count > msgCount) continue;
    const rec = s as StateSnapshot & { text?: string };
    if (rec.summary !== undefined) {
      out.summary = rec.summary;
      out.summary_at = rec.msg_count;
    } else if (typeof rec.text === 'string') {
      out.summary = rec.text;
      out.summary_at = rec.msg_count;
    }
    if (rec.progress !== undefined) out.progress = rec.progress;
  }
  return out;
}

/** Every message in the tree below `rootId` (the root itself excluded), via parent_id links. */
export function collectDescendantIds(allMessages: ChatMessage[], rootId: string): Set<string> {
  const toDelete = new Set<string>();
  let added = true;
  while (added) {
    added = false;
    for (const m of allMessages) {
      if (m.parent_id && m.parent_id === rootId && !toDelete.has(m.id)) {
        toDelete.add(m.id);
        added = true;
      } else if (m.parent_id && toDelete.has(m.parent_id) && !toDelete.has(m.id)) {
        toDelete.add(m.id);
        added = true;
      }
    }
  }
  return toDelete;
}

export const CONTINUE_REPLY_INSTRUCTION =
  '[Your previous reply stopped before it was finished. Continue it from exactly where it ends: do not repeat anything already written, do not start over, and do not add a preamble. If it stopped mid-sentence, finish that sentence first. Keep the same format, including speaker sections.]';

/** Append a continuation to a cut-off reply, with a space only where the words would run together. */
export function joinContinuation(original: string, added: string): string {
  if (!added) return original;
  if (!original || /\s$/.test(original) || /^\s/.test(added)) return original + added;
  // A new sentence or word after closing punctuation needs a space; anything else is mid-word.
  if (/[.!?,;:"”’)\]*_]$/.test(original) && /^[\p{L}\p{N}"“*_(\[]/u.test(added)) return `${original} ${added}`;
  return original + added;
}

/** The final instruction for "Impersonate": write the user's next message, nothing else. */
export function impersonateInstruction(userName: string, bio: string, draft: string): string {
  const lines = [
    `[Write ${userName}'s next message in this roleplay, as ${userName}, the person the user plays.`,
    `Write only what ${userName} says, does and thinks, in first or third person as ${userName}'s earlier messages do, and match their style and length (usually one or two short paragraphs).`,
    `Do not write anything for any other character, do not narrate their reactions, do not add speaker tags, names, quotes around the whole message or any preamble.`,
  ];
  if (bio.trim()) lines.push(`Who ${userName} is: ${bio.trim()}`);
  if (draft.trim()) lines.push(`Build on this rough draft from the user and keep its intent: ${draft.trim()}`);
  return `${lines.join('\n')}]`;
}

/** Strip what models add around an impersonated message: speaker tags, a "Name:" prefix, tags. */
export function cleanImpersonation(text: string, userName: string): string {
  let out = stripStructuredTagsForDisplay(text);
  out = out
    .split('\n')
    .filter((line) => !SPEAKER_LINE.test(line))
    .join('\n');
  const escaped = userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  out = out.replace(new RegExp(`^\\s*(?:\\*\\*)?${escaped}(?:\\*\\*)?\\s*:\\s*`, 'i'), '');
  return out.replace(/^\s+/, '');
}

/**
 * The opening messages of a new chat: the card's greeting first, then each alternate greeting,
 * all as siblings at the root so the first message can be swiped between them.
 */
export function buildGreetingMessages(
  card: Pick<StoryCard, 'name' | 'first_message' | 'alternate_greetings'>,
  chatId: string,
  personaName: string,
  now: number,
  newId: () => string = () => `msg-${crypto.randomUUID().slice(0, 10)}`
): ChatMessage[] {
  // greeting_index is the position in [first_message, ...alternate_greetings] BEFORE empty
  // ones are filtered out, so an empty alternate in the middle does not shift the numbers.
  const indexed = [card.first_message, ...(card.alternate_greetings ?? [])]
    .map((text, index) => ({ text, index }))
    .filter(({ text }) => text.trim());
  // Distinct timestamps keep the swipe order equal to the card's order.
  return indexed.map(({ text, index }, i) => ({
    id: newId(),
    chat_id: chatId,
    parent_id: null,
    role: 'assistant' as const,
    content: replaceMacros(text, card.name, personaName),
    greeting_index: index,
    created_at: now + i,
    updated_at: now + i,
  }));
}

/**
 * Greetings are filled in with the persona's name when the chat starts. After switching
 * persona, put the new name in the openings (whole words only), so the scene doesn't keep
 * addressing the old one. Returns only the greetings that changed.
 */
export function renameInGreetings(
  messages: Pick<ChatMessage, 'id' | 'parent_id' | 'role' | 'content'>[],
  oldName: string,
  newName: string
): Array<{ id: string; content: string }> {
  const from = oldName.trim();
  const to = newName.trim();
  if (!from || !to || from === to) return [];
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu');
  const changed: Array<{ id: string; content: string }> = [];
  for (const m of messages) {
    if (m.parent_id !== null || m.role !== 'assistant') continue;
    const content = m.content.replace(pattern, to);
    if (content !== m.content) changed.push({ id: m.id, content });
  }
  return changed;
}

export function getSiblingsForMessage(
  allMessages: ChatMessage[],
  message: ChatMessage
): { siblings: ChatMessage[]; index: number } {
  const siblings = allMessages
    .filter((m) => m.parent_id === message.parent_id)
    .sort((a, b) => a.created_at - b.created_at);
  const index = Math.max(
    0,
    siblings.findIndex((m) => m.id === message.id)
  );
  return { siblings, index };
}

export function buildForkedChatMessages(
  branchMessages: ChatMessage[],
  forkAtMessageId: string,
  newChatId: string,
  createId: () => string = () => crypto.randomUUID()
): {
  clonedMessages: ChatMessage[];
  activeChildren: Record<string, string>;
  activeLeafId: string | null;
} {
  const cutIdx = branchMessages.findIndex((m) => m.id === forkAtMessageId);
  const slice = cutIdx >= 0 ? branchMessages.slice(0, cutIdx + 1) : branchMessages;

  const clonedMessages: ChatMessage[] = [];
  const activeChildren: Record<string, string> = {};
  let prevId: string | null = null;

  for (const msg of slice) {
    const newId = createId();
    const cloned: ChatMessage = {
      ...msg,
      id: newId,
      chat_id: newChatId,
      parent_id: prevId,
    };
    clonedMessages.push(cloned);
    activeChildren[prevId ?? ROOT_PARENT_KEY] = newId;
    prevId = newId;
  }

  return {
    clonedMessages,
    activeChildren,
    activeLeafId: prevId,
  };
}

function parseTagAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(attrText)) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? '').trim();
  }
  return attrs;
}

function stripTag(
  content: string,
  tagName: string,
  onTag: (attrs: Record<string, string>) => void
): string {
  // Quoted values may hold '>'; a tag left unclosed at the very end of the reply still counts.
  const tagRegex = new RegExp(
    // A line break only continues the tag when another attribute or the close follows, so a
    // tag missing its '>' mid-reply never swallows the story after it.
    `<${tagName}\\b((?:"[^"]*"|'[^']*'|[^>"'\\n]|\\n(?=\\s*(?:\\w+\\s*=|\\/?>)))*?)(?:\\/>|>\\s*<\\/${tagName}>|>|$)`,
    'gi'
  );
  return content.replace(tagRegex, (_match, attrText: string) => {
    onTag(parseTagAttributes(attrText));
    return '';
  });
}

export interface ParsedSpawnedLocation {
  name: string;
  desc: string;
}

export interface ParsedStructuredTags {
  cleanContent: string;
  spawnedNpcs: ParsedSpawnedNpc[];
  spawnedLocations: ParsedSpawnedLocation[];
  sceneImagePrompt: string | null;
  /** Plot hooks the reply opened or moved forward (<thread_open title="..."/>). */
  threadsOpened: string[];
  /** Plot hooks the reply resolved (<thread_resolve title="..."/>). */
  threadsResolved: string[];
  /** Plot hooks the reply let go of as no longer relevant (<thread_drop title="..."/>). */
  threadsDropped: string[];
  /** A known location the scene moved to (<move_to name="..."/>). */
  movedTo: string | null;
  /** The reply's in-story time (<story_time .../>); null when the tag is missing or unreadable. */
  storyTime: StoryTime | null;
  /** Tags still too broken to read after repair (their names). */
  malformedTags: string[];
  /** The reply finished the current step of the story plan (<plan_step_done/>). */
  planStepDone: boolean;
}

const STRUCTURED_TAG_NAMES = ['new_npc', 'new_location', 'scene_image', 'thread_open', 'thread_resolve', 'thread_drop', 'move_to', 'story_time', 'plan_step_done'];

/**
 * Fix the usual ways a model mangles a tag before it is read: a `<` left at the end of the
 * line above (`…paragraph.<` then `scene_image prompt="…" />`), spaces inside the brackets
 * (`< scene_image`, `< /scene_image >`), a missing `<` at the start of a line, `/ >`,
 * a tag wrapped in backticks, and curly quotes around the values.
 */
export function repairStructuredTags(text: string): string {
  const names = STRUCTURED_TAG_NAMES.join('|');
  let out = text
    // `<` stranded before a line break: `…paragraph.<\nscene_image …` → `…paragraph.\n<scene_image …`
    .replace(new RegExp(`<[ \\t]*(\\r?\\n)[ \\t]*(${names})\\b`, 'gi'), '$1<$2')
    .replace(new RegExp(`<[ \\t]+(${names})\\b`, 'gi'), '<$1')
    .replace(new RegExp(`<[ \\t]*\\/[ \\t]*(${names})[ \\t]*>`, 'gi'), '</$1>')
    // No `<` at all: a line that starts with the tag name and an attribute.
    .replace(new RegExp(`(^|\\n)([ \\t]*)(${names})(\\s+\\w+\\s*=\\s*["“'])`, 'gi'), '$1$2<$3$4')
    // `/ >` → `/>`
    .replace(new RegExp(`(<(?:${names})\\b[^<>]*?)\\/[ \\t]+>`, 'gi'), '$1/>');
  // Backticks around a whole tag would otherwise be left behind as stray backticks.
  out = out.replace(new RegExp('`+(<(?:' + names + ')\\b[^`]*?(?:\\/>|>))`+', 'gi'), '$1');
  // Curly quotes around a tag's values.
  out = out.replace(new RegExp(`<(?:${names})\\b[^<>]*>?`, 'gi'), (tag) =>
    tag.replace(/(\w+\s*=\s*)[“”]([^“”"]*)[“”]/g, '$1"$2"')
  );
  return out;
}

/**
 * Tag-like leftovers in a reply after its tags were read: a tag too broken to make sense of.
 * Returns the tag names, so the app can say which one was lost instead of failing silently.
 */
export function findMalformedTags(cleanContent: string): string[] {
  const names = STRUCTURED_TAG_NAMES.join('|');
  const found = new Set<string>();
  const re = new RegExp(`(?:<\\s*\\/?\\s*|\\b)(${names})\\b(?=\\s*(?:\\w+\\s*=|\\/?>|$))`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleanContent)) !== null) found.add(m[1].toLowerCase());
  return [...found];
}

/** Parse and strip every structured tag the model may emit (<new_npc>, <new_location>, <scene_image>). */
export function parseStructuredTags(rawContent: string): ParsedStructuredTags {
  rawContent = repairStructuredTags(rawContent);
  const spawnedNpcs: ParsedSpawnedNpc[] = [];
  const spawnedLocations: ParsedSpawnedLocation[] = [];
  let sceneImagePrompt: string | null = null;

  let content = stripTag(rawContent, 'new_npc', (attrs) => {
    if (attrs.name) {
      spawnedNpcs.push({
        name: attrs.name,
        desc: attrs.desc || attrs.description || '',
        visual: attrs.visual || attrs.visual_tags || '',
      });
    }
  });
  content = stripTag(content, 'new_location', (attrs) => {
    if (attrs.name) {
      spawnedLocations.push({ name: attrs.name, desc: attrs.desc || attrs.description || '' });
    }
  });
  content = stripTag(content, 'scene_image', (attrs) => {
    const prompt = attrs.prompt || attrs.desc || '';
    if (prompt && !sceneImagePrompt) sceneImagePrompt = prompt;
  });
  const threadsOpened: string[] = [];
  const threadsResolved: string[] = [];
  let movedTo: string | null = null;
  content = stripTag(content, 'thread_open', (attrs) => {
    const title = attrs.title || attrs.name || '';
    if (title) threadsOpened.push(title);
  });
  content = stripTag(content, 'thread_resolve', (attrs) => {
    const title = attrs.title || attrs.name || '';
    if (title) threadsResolved.push(title);
  });
  const threadsDropped: string[] = [];
  content = stripTag(content, 'thread_drop', (attrs) => {
    const title = attrs.title || attrs.name || '';
    if (title) threadsDropped.push(title);
  });
  content = stripTag(content, 'move_to', (attrs) => {
    if (attrs.name) movedTo = attrs.name;
  });
  let planStepDone = false;
  content = stripTag(content, 'plan_step_done', () => {
    planStepDone = true;
  });
  let storyTime: StoryTime | null = null;
  content = stripTag(content, 'story_time', (attrs) => {
    // The first readable tag wins; a second one is ignored.
    if (!storyTime) storyTime = parseStoryTimeTag(attrs);
  });

  // A lone `<` left at a line end with nothing after it.
  content = content.replace(/[ \t]*<[ \t]*(?=\r?\n|$)/g, '');
  const cleanContent = content.replace(/\n{3,}/g, '\n\n').trim();
  return {
    cleanContent,
    malformedTags: findMalformedTags(cleanContent),
    spawnedNpcs,
    spawnedLocations,
    sceneImagePrompt,
    threadsOpened,
    threadsResolved,
    threadsDropped,
    movedTo,
    storyTime,
    planStepDone,
  };
}

const STRUCTURED_TAGS = STRUCTURED_TAG_NAMES;

/** A trailing `<…` that may still grow into one of the structured tags while streaming. */
function isPartialStructuredTag(fragment: string): boolean {
  const name = fragment.slice(1).toLowerCase();
  return STRUCTURED_TAGS.some((tag) => tag.startsWith(name));
}

export function parseAndStripNewNpcTags(rawContent: string): {
  cleanContent: string;
  spawnedNpcs: ParsedSpawnedNpc[];
} {
  const spawnedNpcs: ParsedSpawnedNpc[] = [];
  const cleanContent = stripTag(rawContent, 'new_npc', (attrs) => {
    if (attrs.name) {
      spawnedNpcs.push({
        name: attrs.name,
        desc: attrs.desc || attrs.description || '',
        visual: attrs.visual || attrs.visual_tags || '',
      });
    }
  })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { cleanContent, spawnedNpcs };
}

/** Hide complete or half-streamed structured tags while a reply is being displayed. */
const TAG_NAMES = STRUCTURED_TAGS.join('|');
const OPEN_TAG_REGEX = new RegExp(`<(${TAG_NAMES})\\b[^>]*(?:>|$)`, 'gi');
const CLOSE_TAG_REGEX = new RegExp(`</(${TAG_NAMES})>`, 'gi');

export function stripStructuredTagsForDisplay(content: string): string {
  return repairStructuredTags(content)
    .replace(OPEN_TAG_REGEX, '')
    .replace(CLOSE_TAG_REGEX, '')
    .replace(/<[a-z_]*$/i, (frag) => (isPartialStructuredTag(frag) ? '' : frag))
    .trimEnd();
}

// ---------- Story threads ----------

/** Open threads not advanced for this many messages count as forgotten. */
export const THREAD_FORGOTTEN_AFTER = 20;
/** Open threads not advanced for this many messages fade (kept, reopenable, no longer in the prompt). */
export const THREAD_FADE_AFTER = 40;
/** Defaults for the Story tab settings: open threads the model sees, and how many may be open. */
export const DEFAULT_THREADS_SHOWN = 3;
export const DEFAULT_MAX_OPEN_THREADS = 5;

export const THREAD_INSTRUCTION =
  'Track open plot hooks. When the story opens a new goal, promise, mystery or unfinished business that should be followed up later, append on a new line at the very end:\n<thread_open title="Short title, max 8 words" />\nWhen one of the open threads listed under Open Story Threads is clearly completed or settled, append:\n<thread_resolve title="Its exact title" />\nWhen one no longer matters, append <thread_drop title="Its exact title" />.\nUse these only for real plot hooks, rarely; most replies need neither.';

/** The chat's thread settings, with defaults and sane bounds. */
export function threadLimits(chat: Pick<ChatSession, 'thread_prompt_count' | 'thread_max_open'>): { shown: number; maxOpen: number } {
  const clamp = (v: number | undefined, def: number, lo: number, hi: number) =>
    Math.min(hi, Math.max(lo, Math.round(Number.isFinite(v) ? (v as number) : def)));
  const maxOpen = clamp(chat.thread_max_open, DEFAULT_MAX_OPEN_THREADS, 1, 15);
  const shown = Math.min(maxOpen, clamp(chat.thread_prompt_count, DEFAULT_THREADS_SHOWN, 1, 10));
  return { shown, maxOpen };
}

/** The open threads the prompt lists: every pinned one, plus the most recently active others. */
export function promptThreads(threads: StoryThread[], shown: number): StoryThread[] {
  const open = threads.filter((t) => t.status === 'open');
  const pinned = open.filter((t) => t.pinned);
  const recent = open
    .filter((t) => !t.pinned)
    .sort((a, b) => b.touched_at_msg - a.touched_at_msg || b.updated_at - a.updated_at)
    .slice(0, shown);
  return [...pinned, ...recent];
}

/**
 * Housekeeping after a reply: open threads untouched for THREAD_FADE_AFTER messages fade, and while
 * more than `maxOpen` are open, the least recently active unpinned one fades. Faded threads stay in
 * the Story tab and can be reopened. Returns the same array when nothing changed.
 */
export function tidyThreads(threads: StoryThread[], branchLength: number, maxOpen: number, now: number): StoryThread[] {
  let changed = false;
  const next = threads.map((t) => {
    if (t.status === 'open' && !t.pinned && branchLength - t.touched_at_msg >= THREAD_FADE_AFTER) {
      changed = true;
      return { ...t, status: 'faded' as const, updated_at: now };
    }
    return t;
  });
  const open = () => next.filter((t) => t.status === 'open');
  while (open().length > maxOpen) {
    const oldest = open()
      .filter((t) => !t.pinned)
      .sort((a, b) => a.touched_at_msg - b.touched_at_msg || a.updated_at - b.updated_at)[0];
    if (!oldest) break;
    const i = next.indexOf(oldest);
    next[i] = { ...oldest, status: 'faded', updated_at: now };
    changed = true;
  }
  return changed ? next : threads;
}

/** Being in the scene is not a duty to speak in every reply (world and group chats). */
export const QUIET_CAST_RULE =
  'Being present does not mean taking part in every reply. Give a character a section only when they have something new ' +
  'to say or do right now; a character with nothing to add stays in the background or gets at most a passing mention in ' +
  'the narration. Never restate what a character already said or did in earlier replies just to include them. ' +
  'Usually one to three characters carry a reply.';

// ---------- Story time ----------

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const WEEKDAY_NAMES = [
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
];

function canonicalName(list: string[], value: string): string {
  const hit = list.find((n) => n.toLowerCase() === value.trim().toLowerCase());
  return hit ?? value.trim();
}

function timeToMinutes(time: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return -1;
  return h * 60 + min;
}

/** Build a StoryTime from <story_time/> attributes; null when any part is missing or malformed. */
export function parseStoryTimeTag(attrs: Record<string, string>): StoryTime | null {
  const month = (attrs.month ?? '').trim();
  const day = Math.round(Number(attrs.day));
  const weekday = (attrs.weekday ?? '').trim();
  const time = (attrs.time ?? '').trim();
  if (!month || !Number.isFinite(day) || day <= 0 || !weekday || timeToMinutes(time) < 0) return null;
  return {
    month: canonicalName(MONTH_NAMES, month),
    day,
    weekday: canonicalName(WEEKDAY_NAMES, weekday),
    time,
    label: `${canonicalName(MONTH_NAMES, month)} - Day ${day} - ${canonicalName(WEEKDAY_NAMES, weekday)} - ${time}`,
  };
}

/**
 * Order two in-story times: -1 when `a` is before `b`. Months and weekdays compare by the
 * canonical name order; an unknown name sorts after all known ones. Two different unknown
 * months use the forward-diff convention instead of guessing a lexical order.
 */
export function compareStoryTime(a: StoryTime, b: StoryTime): number {
  const monthIndex = (m: string) => {
    const i = MONTH_NAMES.findIndex((n) => n.toLowerCase() === m.trim().toLowerCase());
    return i >= 0 ? i : MONTH_NAMES.length;
  };
  const aMonth = monthIndex(a.month);
  const bMonth = monthIndex(b.month);
  if (
    aMonth === MONTH_NAMES.length &&
    bMonth === MONTH_NAMES.length &&
    a.month.trim().toLowerCase() !== b.month.trim().toLowerCase()
  ) {
    return -Math.sign(storyTimeDiffMinutes(a, b));
  }
  const byMonth = aMonth - bMonth;
  if (byMonth !== 0) return byMonth;
  if (a.day !== b.day) return a.day - b.day;
  return timeToMinutes(a.time) - timeToMinutes(b.time);
}

export const STORY_TIME_INSTRUCTION =
  'Keep track of the story\'s own clock. At the very end of every reply, after every other tag, ' +
  'append the current in-story date and time on a new line:\n' +
  '<story_time month="Month name" day="Day of the month" weekday="Weekday name" time="HH:MM" />\n' +
  'Move the clock as far as the reply\'s events take: an exchange of dialogue is a few minutes. When the reply ' +
  'passes over an uneventful stretch (the hour on the road after a fight, a wait, the walk home, a night\'s sleep), ' +
  'say so briefly in the prose ("An hour later…", "By the time they reach the gate…") and move the clock by that much. ' +
  'A day starts at midnight: once the clock is past 00:00, a night\'s sleep ends on that same date, not the one after. ' +
  'Never move the time backwards and never repeat an earlier one.';

/** Where the clock starts when a card sets no start time: January - Day 1 - Monday - 12:00. */
export const DEFAULT_STORY_TIME: StoryTime = {
  month: 'January',
  day: 1,
  weekday: 'Monday',
  time: '12:00',
  label: 'January - Day 1 - Monday - 12:00',
};

/** A clock jump beyond this in one reply gets a second look, unless the text plainly skips time. */
export const STORY_TIME_MAX_JUMP_MINUTES = 6 * 60;

/** Words that justify a large clock jump (sleep, travel, explicit time skip). */
const TIME_SKIP_CUES = /\b(sleep|slept|sleeping|night|nightfall|dawn|morning|woke|woken|travel|travelled|traveled|journey|hours? later|days? later|weeks? later|next day)\b/i;

/**
 * Minutes from `a` to `b`, using real month lengths when they are known. Different unknown
 * months are treated as one forward month transition.
 */
export function storyTimeDiffMinutes(a: StoryTime, b: StoryTime): number {
  const days = storyDaysBetween(a, b) ?? (b.day + Math.max(0, 30 - a.day));
  return days * 24 * 60 + (timeToMinutes(b.time) - timeToMinutes(a.time));
}

/**
 * Cues for a new day, read from the narration only (speech is ignored: "we'll go tomorrow" moves
 * nothing). Evening words ("tonight", "sunset") never change the date on their own.
 *
 * Explicit skips: the text names the new day or a stretch of days. Any clock time fits.
 */
const EXPLICIT_DAY_CUES =
  /\b(next (?:day|evening|night|afternoon)|following (?:day|evening|night|afternoon)|day after|(?:an? |one |\d+ |two |three |several |many |a few )?(?:days?|weeks?|months?) later|days? pass(?:es|ed)?|weeks? pass(?:es|ed)?|a day's (?:ride|march|walk|journey)|time passes)\b/i;
/** Overnight cues: sleep, waking, the next morning. The new clock has to be morning-ish. */
const OVERNIGHT_CUES =
  /\b(next morning|following morning|(?:the )?morning after|(?:fell|falls|fall|drift|drifts|drifted) asleep|slept|sleeps|wakes? up|woke|woken|awoke|overnight|through the night|all night|at dawn|by dawn|dawn breaks|sunrise)\b/i;
/** "Hours later": a long stretch, but less than a whole day. */
const HOURS_LATER_CUES = /\b(?:an? |\d+ |two |three |several |many |a few )?hours later\b/i;

/** The reply without its quoted speech, so only the narration counts as a time cue. */
export function narrationOnly(text: string): string {
  return text.replace(/"[^"]*"|\u201c[^\u201d]*\u201d|\u201e[^\u201c\u201d]*[\u201c\u201d]|\u00ab[^\u00bb]*\u00bb/g, ' ');
}

/** 03:00 to 12:59: where a night's sleep plausibly ends. */
function isMorningish(time: string): boolean {
  const m = timeToMinutes(time);
  return m >= 3 * 60 && m < 13 * 60;
}

/**
 * Whether a reply that moved the date explains it. Short jumps past midnight need no cue (23:00 →
 * 00:30 is a quiet hour and a half). A new day at almost the same clock time ("Mon 12:00 → Tue 12:15",
 * the model copying the time and bumping the day) needs an explicit skip ("the next day", "a day
 * later"); sleep words must land in the morning; "hours later" can't make a whole day.
 */
export function dayChangeExplained(prev: StoryTime, next: StoryTime, replyText: string): boolean {
  const jump = storyTimeDiffMinutes(prev, next);
  if (jump > 0 && jump <= STORY_TIME_MAX_JUMP_MINUTES) return true;
  const narration = narrationOnly(replyText);
  if (EXPLICIT_DAY_CUES.test(narration)) return true;
  const a = timeToMinutes(prev.time);
  const b = timeToMinutes(next.time);
  const clockGap = Math.min(Math.abs(a - b), 1440 - Math.abs(a - b));
  if (clockGap <= 120) return false;
  if (OVERNIGHT_CUES.test(narration) && isMorningish(next.time) && jump < 24 * 60) return true;
  if (HOURS_LATER_CUES.test(narration)) return jump <= 18 * 60;
  const dayJump = storyDaysBetween(prev, next) ?? (next.day + Math.max(0, 30 - prev.day));
  if (jump > 0 && jump < 24 * 60 && dayJump === 1 && TIME_SKIP_CUES.test(narration)) return true;
  return false;
}

/**
 * Days from `prev` to `next` when it can be worked out: same month, or two known month names
 * (real month lengths). Null for made-up months that differ.
 */
function storyDaysBetween(prev: StoryTime, next: StoryTime): number | null {
  if (prev.month.trim().toLowerCase() === next.month.trim().toLowerCase()) return next.day - prev.day;
  const a = MONTH_NAMES.findIndex((n) => n.toLowerCase() === prev.month.trim().toLowerCase());
  const b = MONTH_NAMES.findIndex((n) => n.toLowerCase() === next.month.trim().toLowerCase());
  if (a < 0 || b < 0) return null;
  const dayOfYear = (mi: number, d: number) => MONTH_DAYS.slice(0, mi).reduce((x, y) => x + y, 0) + d;
  let days = dayOfYear(b, next.day) - dayOfYear(a, prev.day);
  if (days < 0) days += 365; // December → January
  return days;
}

/** Same date, weekday and clock time. */
export function sameStoryTime(a: StoryTime, b: StoryTime): boolean {
  return (
    a.day === b.day &&
    a.month.trim().toLowerCase() === b.month.trim().toLowerCase() &&
    a.weekday.trim().toLowerCase() === b.weekday.trim().toLowerCase() &&
    timeToMinutes(a.time) === timeToMinutes(b.time)
  );
}

/** True when the date (day or month) differs. */
function storyDateChanged(prev: StoryTime, next: StoryTime): boolean {
  return prev.day !== next.day || prev.month.trim().toLowerCase() !== next.month.trim().toLowerCase();
}

/**
 * The weekday moves together with the day: one day on is one weekday on. False for "Day 6 Monday →
 * Day 7 Monday" or "Day 6 Monday → Day 6 Tuesday". Made-up weekday or month names are not checked.
 */
export function storyTimeConsistent(prev: StoryTime, next: StoryTime): boolean {
  const wa = WEEKDAY_NAMES.findIndex((n) => n.toLowerCase() === prev.weekday.trim().toLowerCase());
  const wb = WEEKDAY_NAMES.findIndex((n) => n.toLowerCase() === next.weekday.trim().toLowerCase());
  const days = storyDaysBetween(prev, next);
  if (wa < 0 || wb < 0 || days === null) return true;
  return (((wb - wa - days) % 7) + 7) % 7 === 0;
}

/** True when `next` jumps further from `prev` than one conversation turn reasonably takes. */
export function storyTimeJumpTooLarge(prev: StoryTime, next: StoryTime, replyText: string): boolean {
  if (compareStoryTime(prev, next) > 0) return true;
  // A new day needs the reply to say so ("next morning", "they slept"), however small the clock change looks.
  if (storyDateChanged(prev, next)) return !dayChangeExplained(prev, next, replyText);
  const jump = storyTimeDiffMinutes(prev, next);
  return jump > STORY_TIME_MAX_JUMP_MINUTES && !TIME_SKIP_CUES.test(narrationOnly(replyText));
}

/**
 * Whether a reply's own <story_time/> can be taken as is. 'check' means it is missing, unreadable,
 * backwards, or a big jump the text doesn't explain: the clock is then worked out separately
 * (checkStoryClock) instead of regenerating the whole reply.
 */
export function storyTimeVerdict(prev: StoryTime | null, next: StoryTime | null, replyText: string): 'ok' | 'check' {
  if (!next) return 'check';
  if (!prev) return 'ok';
  if (!storyTimeConsistent(prev, next)) return 'check';
  return storyTimeJumpTooLarge(prev, next, replyText) ? 'check' : 'ok';
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** `t` moved forward by `minutes`, rolling over days, weekdays and months (unknown month names just count days up). */
export function advanceStoryTime(t: StoryTime, minutes: number): StoryTime {
  const start = Math.max(0, timeToMinutes(t.time));
  let total = start + Math.max(0, Math.round(minutes));
  let daysOn = Math.floor(total / (24 * 60));
  total %= 24 * 60;
  let month = t.month;
  let day = t.day;
  let mi = MONTH_NAMES.indexOf(month);
  const wi = WEEKDAY_NAMES.indexOf(t.weekday);
  const weekday = wi >= 0 ? WEEKDAY_NAMES[(wi + daysOn) % 7] : t.weekday;
  while (daysOn > 0) {
    day += 1;
    daysOn -= 1;
    if (mi >= 0 && day > MONTH_DAYS[mi]) {
      day = 1;
      mi = (mi + 1) % 12;
      month = MONTH_NAMES[mi];
    }
  }
  const time = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  return { month, day, weekday, time, label: `${month} - Day ${day} - ${weekday} - ${time}` };
}

/** Minutes the clock moves when nothing better is known: one ordinary exchange. */
export const STORY_TIME_FALLBACK_MINUTES = 5;

/**
 * A short prompt that asks a model where the in-story clock stands after one reply: the reply text
 * and a few lines of instructions, tiny next to regenerating the reply with the whole context.
 */
export function storyClockPrompt(
  prev: StoryTime,
  proposed: StoryTime | null,
  replyText: string
): { role: 'system' | 'user'; content: string }[] {
  return [
    {
      role: 'system',
      content:
        'You keep the in-story clock of a roleplay. Read the reply and decide the date and time at its end. ' +
        'Talk takes a few minutes; travel, waiting, sleep or a time skip take as long as the text says or implies. ' +
        'The day only changes when the narration moves to another day (sleep, "the next morning", a time skip); plans or talk about ' +
        'tomorrow in dialogue do not move it. Otherwise keep the same day ' +
        'and move only the clock. The weekday always moves together with the day. ' +
        'The clock never goes backwards. A day starts at midnight: once the clock is past 00:00, a night\'s sleep ends on that same date, not the one after. ' +
        'Answer with exactly one tag and nothing else:\n' +
        '<story_time month="Month name" day="Day of the month" weekday="Weekday name" time="HH:MM" />',
    },
    {
      role: 'user',
      content:
        `The clock stood at ${prev.label} when this reply began.` +
        (proposed ? `\nThe writer suggested ${proposed.label}; keep it if the reply supports it.` : '') +
        `\n\n<reply>\n${replyText.slice(-6000)}\n</reply>`,
    },
  ];
}

/**
 * The checker's answer as the new story time. Anything unreadable, backwards or more than 60 days
 * on falls back to a few minutes past `prev`, so one bad answer can't wreck the calendar.
 * With the reply text, two common slips are repaired instead of taken as they are:
 * - a new day the reply never mentions ("Day 6 12:30 → Day 7 12:40"): stays on the same day and
 *   moves only the clock (here +10 minutes);
 * - a weekday that doesn't match the day: the weekday is worked out from the day.
 */
export function storyTimeFromCheck(prev: StoryTime, answer: string, replyText?: string): StoryTime {
  const tag = /<story_time\b([^>]*)\/?>/i.exec(answer);
  const attrs: Record<string, string> = {};
  if (tag) for (const m of tag[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) attrs[m[1].toLowerCase()] = m[2];
  const next = tag ? parseStoryTimeTag(attrs) : null;
  if (!next || compareStoryTime(prev, next) >= 0 || storyTimeDiffMinutes(prev, next) > 60 * 24 * 60) {
    return advanceStoryTime(prev, STORY_TIME_FALLBACK_MINUTES);
  }
  if (replyText !== undefined && storyDateChanged(prev, next) && !dayChangeExplained(prev, next, replyText)) {
    const clockDiff = (((timeToMinutes(next.time) - timeToMinutes(prev.time)) % 1440) + 1440) % 1440;
    const narration = narrationOnly(replyText);
    if (clockDiff > 0 && (TIME_SKIP_CUES.test(narration) || OVERNIGHT_CUES.test(narration))) {
      return advanceStoryTime(prev, clockDiff);
    }
    // A clock that went "back" (12:30 → 09:00) with no new day can't be right either: a few minutes on.
    return advanceStoryTime(prev, clockDiff > 0 && clockDiff <= STORY_TIME_MAX_JUMP_MINUTES ? clockDiff : STORY_TIME_FALLBACK_MINUTES);
  }
  if (!storyTimeConsistent(prev, next)) {
    const days = storyDaysBetween(prev, next) ?? 0;
    const wi = WEEKDAY_NAMES.findIndex((n) => n.toLowerCase() === prev.weekday.trim().toLowerCase());
    const weekday = WEEKDAY_NAMES[(((wi + days) % 7) + 7) % 7];
    return { ...next, weekday, label: `${next.month} - Day ${next.day} - ${weekday} - ${next.time}` };
  }
  return next;
}

// ---------- Pacing ----------

/** What each 1-5 pacing level tells the model (Story tab slider). */
export const PACING_LEVELS = [
  'Very slow: linger on the current moment and its atmosphere; let several replies pass before the plot moves at all. Skip time only when the characters do (sleep, a long journey).',
  'Slow: small, quiet steps; favour character moments over plot progress. Skip time only when the characters do.',
  'Balanced: let the plot advance at a natural, unhurried pace; pass over short uneventful stretches (a walk, a wait) in a sentence.',
  'Quick: move the story noticeably forward in this reply; skip uneventful stretches (travel, waiting) and pick up at the next moment that matters.',
  'Brisk: push the plot ahead; do not linger, skip straight past travel and waiting to the next development.',
];

/** Short names for the pacing slider ticks, same order as PACING_LEVELS. */
export const PACING_NAMES = ['Very slow', 'Slow', 'Balanced', 'Quick', 'Brisk'];

/** "Pacing (2/5): favour character moments …" from the chat's slider; empty when unset. */
export function pacingInstruction(pacing: number | undefined): string {
  if (pacing === undefined) return '';
  const level = Math.min(5, Math.max(1, Math.round(pacing)));
  return `Pacing (${level}/5): ${PACING_LEVELS[level - 1]}`;
}

// ---------- Hostility ----------

/** What each -2…+2 hostility level tells the model (Story tab slider). Index = level + 2. */
export const HOSTILITY_LEVELS = [
  'Hostile: the world actively opposes {{user}}. NPCs argue, scheme, ambush or attack; plans fail and mistakes have real, permanent consequences. Do not let the world roll over for the player.',
  'Resistant: NPCs are skeptical and push back on {{user}}\'s plans; the world creates friction, obstacles and people who disagree. Opposition should feel earned, not cartoonish.',
  '',
  'Accommodating: most NPCs agree with {{user}} most of the time and the world offers little resistance; keep only light, believable friction.',
  'Gentle: no resistance at all. Everyone agrees with {{user}}, the world is accommodating, and conflict arises only when {{user}} explicitly seeks it.',
];

/** Short names for the hostility slider ticks, same order as HOSTILITY_LEVELS. */
export const HOSTILITY_NAMES = ['Hostile', 'Resistant', 'Neutral', 'Accommodating', 'Gentle'];

/** "Hostility (-2…+2): …" from the chat's slider; empty at 0 so the model default applies. */
export function hostilityInstruction(hostility: number | undefined): string {
  if (hostility === undefined) return '';
  const level = Math.min(2, Math.max(-2, Math.round(hostility)));
  if (level === 0) return '';
  return `World attitude (${level > 0 ? '+' : ''}${level}/2): ${HOSTILITY_LEVELS[level + 2]}`;
}

/** "Write about 250-450 words" from the settings; empty when turned off. */
export function responseLengthInstruction(
  adv: Pick<AdvancedPromptSettings, 'response_length_enabled' | 'response_words_min' | 'response_words_max'>
): string {
  if (adv.response_length_enabled === false) return '';
  const lo = Math.max(10, Math.round(Number(adv.response_words_min) || 250));
  const hi = Math.max(lo, Math.round(Number(adv.response_words_max) || 450));
  return `Length: write about ${lo}-${hi} words in this reply (not counting tags), unless the moment clearly calls for less.`;
}

export const FORMATTING_REMINDER =
  'Format this reply by the Formatting Rules below. They apply even where the opening message or earlier replies look different:';

/**
 * Safety net for a reply written the wrong way round: (nearly) every line wrapped in *asterisks*,
 * or the whole reply in one pair. Under the house style asterisks are thoughts, so the narration
 * would show as one long thought. Unwraps those lines; leaves replies with a few real thoughts alone.
 */
export function unwrapAsteriskNarration(text: string): string {
  const lines = text.split('\n');
  const isContent = (l: string) => l.trim() !== '' && !/^\s*\[[^\]\n]{1,60}\]\s*$/.test(l) && !/^\s*<[^>]+\/>\s*$/.test(l);
  const content = lines.map((l, i) => ({ l, i })).filter(({ l }) => isContent(l));
  if (content.length === 0) return text;

  // The whole reply in one pair of asterisks.
  const first = content[0];
  const last = content[content.length - 1];
  const joined = content.map(({ l }) => l.trim()).join('\n');
  if (
    content.length > 1 &&
    /^\*[^*]/.test(joined) &&
    /[^*]\*$/.test(joined) &&
    (joined.match(/\*/g) ?? []).length === 2
  ) {
    const out = [...lines];
    out[first.i] = lines[first.i].replace(/^(\s*)\*/, '$1');
    out[last.i] = lines[last.i].replace(/\*(\s*)$/, '$1');
    return out.join('\n');
  }

  const wrapped = (l: string) => /^\s*\*[^*\s][^*]*\*\s*$/.test(l) || /^\s*\*[^*\s]\*\s*$/.test(l);
  // Lines that are only dialogue are fine either way; judge the narration lines.
  const speechOnly = (l: string) => /^\s*["“][^\n]*["”]\s*$/.test(l);
  const narration = content.filter(({ l }) => !speechOnly(l));
  const count = narration.filter(({ l }) => wrapped(l)).length;
  if (count < 2 || count / narration.length < 0.8) return text;
  return lines.map((l) => (wrapped(l) ? l.replace(/^(\s*)\*/, '$1').replace(/\*(\s*)$/, '$1') : l)).join('\n');
}

/** Assistant replies since the last scene picture; null when the branch has none yet. */
export function repliesSinceSceneImage(messages: Array<{ role: string; scene_image?: unknown }>): number | null {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].scene_image) return count;
    if (messages[i].role === 'assistant') count += 1;
  }
  return null;
}

/** Right before the reply: a picture is due, so the tag rule far up in the prompt is not forgotten. */
export function sceneImageReminder(since: number | null): string {
  const when = since === null ? 'No scene picture has been drawn in this story yet.' : `The last scene picture was ${since} replies ago.`;
  return `Scene pictures are on. ${when} If this reply has a moment worth a picture, end it with a <scene_image prompt="…" /> tag as described in the Structured Output Rules.`;
}

export const MOVE_TO_INSTRUCTION =
  'When the scene moves to a different place that is already among the known locations, append on a new line at the very end:\n<move_to name="Exact Location Name" />';

function threadKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Find a thread with the same or a containing title. */
export function findThread(threads: StoryThread[], title: string): StoryThread | undefined {
  const key = threadKey(title);
  if (!key) return undefined;
  return (
    threads.find((t) => threadKey(t.title) === key) ??
    threads.find((t) => {
      const k = threadKey(t.title);
      return k.length >= 6 && key.length >= 6 && (k.includes(key) || key.includes(k));
    })
  );
}

/** Apply a reply's thread tags: open new threads, touch advanced ones, resolve finished ones. */
export function applyThreadTags(
  threads: StoryThread[],
  opened: string[],
  resolved: string[],
  branchLength: number,
  now: number,
  newId: () => string,
  dropped: string[] = [],
  maxOpen = Number.POSITIVE_INFINITY
): StoryThread[] {
  const next = threads.map((t) => ({ ...t }));
  for (const title of opened) {
    const known = findThread(next, title);
    if (known) {
      if (known.status !== 'resolved') {
        known.status = 'open';
        known.touched_at_msg = branchLength;
        known.updated_at = now;
      }
      continue;
    }
    next.push({
      id: newId(),
      title: title.trim(),
      status: 'open',
      touched_at_msg: branchLength,
      created_at: now,
      updated_at: now,
    });
  }
  for (const title of resolved) {
    const known = findThread(next, title);
    if (known && known.status !== 'resolved') {
      known.status = 'resolved';
      known.pinned = false;
      known.touched_at_msg = branchLength;
      known.updated_at = now;
    }
  }
  for (const title of dropped) {
    const known = findThread(next, title);
    if (known && known.status === 'open') {
      known.status = 'dropped';
      known.pinned = false;
      known.updated_at = now;
    }
  }
  return tidyThreads(next, branchLength, maxOpen, now);
}

export function isThreadForgotten(thread: StoryThread, branchLength: number): boolean {
  return (
    thread.status === 'open' && !thread.pinned && branchLength - thread.touched_at_msg >= THREAD_FORGOTTEN_AFTER
  );
}

/** Relation key for a character card (NPCs use their own id). */
export function cardRelationKey(cardId: string): string {
  return `card:${cardId}`;
}

export interface SpeakerSegment {
  /** Speaker name from a `[Name]` marker line, or null for unmarked text. */
  speaker: string | null;
  text: string;
}

const SPEAKER_LINE = /^\s*(?:\*\*)?\[([^[\]\n]{1,60})\](?:\*\*)?:?\s*$/;

/** Split a reply into speaker sections using `[Name]` marker lines. */
export function splitSpeakerSegments(content: string): SpeakerSegment[] {
  const segments: SpeakerSegment[] = [];
  let current: SpeakerSegment = { speaker: null, text: '' };
  for (const line of content.split('\n')) {
    const m = line.match(SPEAKER_LINE);
    if (m) {
      if (current.text.trim()) segments.push(current);
      current = { speaker: m[1].trim(), text: '' };
    } else {
      current.text += (current.text ? '\n' : '') + line;
    }
  }
  if (current.text.trim()) segments.push(current);
  return segments.map((seg) => ({ ...seg, text: seg.text.trim() }));
}

const NON_CHARACTER_SPEAKERS = new Set([
  'narrator', 'narration', 'scene', 'system', 'everyone', 'all', 'crowd', 'voices', 'voice', 'unknown', 'ooc',
  'both', 'together', 'chorus', 'group', 'others', 'someone', 'somebody', 'stranger', 'user', '{{user}}', '{{char}}',
]);

/**
 * Speakers given their own `[Name]` section that the model never announced with <new_npc>.
 * Models often forget the tag; a character who speaks in their own section clearly exists.
 * Skips the narrator, the player's persona and generic labels ("Crowd", "A guard").
 */
export function unannouncedSpeakers(content: string, opts: { personaName: string; announced: string[] }): string[] {
  const persona = opts.personaName.trim().toLowerCase();
  const seen = new Set(opts.announced.map((n) => n.trim().toLowerCase()));
  const out: string[] = [];
  for (const seg of splitSpeakerSegments(content)) {
    const name = seg.speaker?.replace(/\*+/g, '').trim();
    if (!name) continue;
    const lower = name.toLowerCase();
    if (seen.has(lower) || lower === persona || NON_CHARACTER_SPEAKERS.has(lower)) continue;
    if (persona && lower.split(/\s+/)[0] === persona.split(/\s+/)[0]) continue;
    // "A guard", "The innkeeper", "guard": roles, not named characters.
    if (/^(?:a|an|the|some|another|one of)\b/i.test(name) || !/^\p{Lu}/u.test(name)) continue;
    if (name.split(/\s+/).length > 4 || /[.!?,;:]/.test(name)) continue;
    seen.add(lower);
    out.push(name);
  }
  return out;
}

/** Replace `[Name]` speaker markers with `Name:` prefixes, for plain transcripts. */
export function flattenSpeakerMarkers(content: string): string {
  return splitSpeakerSegments(content)
    .map((seg) =>
      seg.speaker && !/^narrator$/i.test(seg.speaker) ? `${seg.speaker}: ${seg.text}` : seg.text
    )
    .join('\n\n');
}

export interface RosterEntry {
  npc: WorldNpc;
  source: 'card' | 'chat';
  active: boolean;
}

/** Combine the card's prewritten NPCs with NPCs met in this chat. */
export function getChatRoster(
  card: Pick<StoryCard, 'npcs'>,
  chat: Pick<ChatSession, 'chat_npcs' | 'npc_scene_overrides'> | null
): RosterEntry[] {
  const overrides = chat?.npc_scene_overrides ?? {};
  const fromCard: RosterEntry[] = (card.npcs ?? []).map((npc) => ({
    npc,
    source: 'card',
    active: overrides[npc.id] ?? npc.active_in_scene,
  }));
  const fromChat: RosterEntry[] = (chat?.chat_npcs ?? []).map((npc) => ({
    npc,
    source: 'chat',
    active: npc.active_in_scene,
  }));
  return [...fromCard, ...fromChat];
}

const NAME_TITLES = new Set([
  'the', 'old', 'young', 'captain', 'capt', 'lady', 'lord', 'sir', 'dame', 'dr', 'doctor', 'mr', 'mrs', 'ms',
  'miss', 'master', 'mistress', 'madam', 'madame', 'father', 'mother', 'brother', 'sister', 'king', 'queen',
  'prince', 'princess', 'commander', 'inspector', 'professor', 'prof', 'elder', 'auntie', 'uncle',
]);

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/["'’`.,()]/g, ' ')
    .split(/[\s\-_]+/)
    .filter((t) => t && !NAME_TITLES.has(t));
}

/**
 * Find an NPC the chat already knows under a name the model may have shortened or titled:
 * "Kael" or "Captain Kaelen" for "Kaelen Orlov". Only returns a match when it is unambiguous.
 */
export function findKnownNpc<T extends { npc: { name: string } }>(name: string, known: T[]): T | undefined {
  const exact = known.find((k) => k.npc.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (exact) return exact;
  const tokens = nameTokens(name);
  if (tokens.length === 0) return undefined;
  const sameTokens = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);
  const subset = (small: string[], big: string[]) => small.every((t) => big.includes(t));
  const prefixMatch = (a: string, b: string) => a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a));

  const candidates = known.filter((k) => {
    const other = nameTokens(k.npc.name);
    if (other.length === 0) return false;
    if (sameTokens(tokens, other)) return true;
    if (subset(tokens, other) || subset(other, tokens)) return true;
    // "Kael" for "Kaelen Orlov": a shortened first name.
    return tokens.length === 1 && prefixMatch(tokens[0], other[0]);
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** True when the text names this NPC: their full name, or a distinctive part of it ("Kaelen"). */
export function npcMentioned(name: string, text: string): boolean {
  const hay = ` ${text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const full = nameTokens(name);
  if (full.length === 0) return false;
  if (hay.includes(` ${full.join(' ')} `)) return true;
  // Any single name part of 3+ letters counts ("Orlov", "Kaelen"); titles are already removed.
  return full.some((t) => t.length >= 3 && hay.includes(` ${t} `));
}

/** Lowercase words separated by single spaces, padded with spaces, for whole-word lookups. */
function wordHaystack(text: string): string {
  return ` ${text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]s\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
}

/** True when any keyword appears in the text as whole words ("bar" matches "bar" and "bars", not "barn"). */
export function keywordHit(keywords: string[], text: string): boolean {
  const hay = wordHaystack(text);
  return keywords.some((kw) => {
    const k = wordHaystack(kw).trim();
    return k.length >= 2 && (hay.includes(` ${k} `) || hay.includes(` ${k}s `) || hay.includes(` ${k}es `));
  });
}

/** An NPC's triggers: the full name, each name part of 3+ letters (titles left out), and their keywords. */
export function npcKeywords(npc: Pick<WorldNpc, 'name' | 'keywords'>): string[] {
  const parts = nameTokens(npc.name).filter((t) => t.length >= 3);
  return [npc.name, ...parts, ...(npc.keywords ?? [])].filter((k) => k.trim());
}

const PLACE_STOPWORDS = new Set(['the', 'of', 'on', 'in', 'at', 'and', 'a', 'an', 'by', 'to', 'old', 'new']);

/**
 * A location's triggers: its name, the main word of each part of the name ("The Brass Compass
 * Tavern" → "tavern", "Gas Station & Corner Grocer" → "station", "grocer"), and its keywords.
 */
export function locationKeywords(location: Pick<WorldLocation, 'name' | 'keywords'>): string[] {
  const heads = location.name
    .split(/&| and |,|\/|\(|\)/i)
    .map((part) => part.trim().split(/\s+/).filter((w) => !PLACE_STOPWORDS.has(w.toLowerCase())))
    .map((words) => words[words.length - 1] ?? '')
    .map((w) => w.replace(/['’]s$/i, ''))
    .filter((w) => w.length >= 3);
  return [location.name, ...heads, ...(location.keywords ?? [])].filter((k) => k.trim());
}

/** The first sentence of a description, for the short form of an entry nobody mentions. */
/** Words that end in a full stop without ending the sentence ("Dr. Julian Ward"). */
const ABBREVIATION = /(?:^|\s)(?:Dr|Mr|Mrs|Ms|Mx|St|Jr|Sr|Prof|Capt|Col|Gen|Lt|Sgt|Rev|Fr|Mt|No|vs|etc|e\.g|i\.e|[A-Z])\.$/;

export function firstSentence(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const re = /[.!?](?=\s|$)/g;
  let m: RegExpExecArray | null;
  let end = -1;
  while ((m = re.exec(flat)) !== null) {
    if (m[0] === '.' && ABBREVIATION.test(flat.slice(0, m.index + 1))) continue;
    end = m.index + 1;
    break;
  }
  const first = end > 0 ? flat.slice(0, end) : null;
  const sentence = first && first.length <= max ? first : flat;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : max)}…`;
}

/** NPCs who speak in a reply: the `[Name]` sections that resolve to a known NPC. */
export function npcSpeakersIn(text: string, roster: RosterEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const seg of splitSpeakerSegments(text)) {
    if (!seg.speaker || /^narrator$/i.test(seg.speaker)) continue;
    const hit = findKnownNpc(seg.speaker, roster);
    if (hit) ids.add(hit.npc.id);
  }
  return ids;
}

export interface ScenePresenceChange {
  id: string;
  source: 'card' | 'chat';
  active: boolean;
}

/** How many replies an NPC can go unnamed before they count as gone from the scene. */
export const SCENE_LEAVE_AFTER = 3;

/**
 * Keep "who is in the scene" in step with the story, so the prompt stops telling the model that
 * everyone it has ever met is standing in the room:
 * - an offstage NPC who gets their own speaker section in the latest reply joins the scene;
 * - an NPC nobody has spoken as or named in the last few replies (or your messages between
 *   them) has left it.
 * `branch` is the chat so far, oldest first, ending with the latest reply.
 */
export function computeScenePresence(
  roster: RosterEntry[],
  branch: Array<Pick<ChatMessage, 'role' | 'content'>>,
  leaveAfter = SCENE_LEAVE_AFTER
): ScenePresenceChange[] {
  if (roster.length === 0 || branch.length === 0) return [];
  const latest = branch[branch.length - 1];
  if (latest.role !== 'assistant') return [];
  const speakers = npcSpeakersIn(latest.content, roster);

  // The window: the last `leaveAfter` replies, plus your messages between them.
  let seen = 0;
  let start = branch.length;
  for (let i = branch.length - 1; i >= 0 && seen < leaveAfter; i -= 1) {
    start = i;
    if (branch[i].role === 'assistant') seen += 1;
  }
  const windowText = branch
    .slice(start)
    .map((m) => m.content)
    .join('\n');

  const changes: ScenePresenceChange[] = [];
  for (const entry of roster) {
    const speaks = speakers.has(entry.npc.id);
    if (!entry.active && speaks) {
      changes.push({ id: entry.npc.id, source: entry.source, active: true });
    } else if (entry.active && !speaks && !npcMentioned(entry.npc.name, windowText)) {
      changes.push({ id: entry.npc.id, source: entry.source, active: false });
    }
  }
  return changes;
}

/**
 * Who is in a scene from one message (a greeting, or the last reply of an imported chat): the
 * NPCs that get a speaker section or that the narration names. Names inside dialogue or thoughts
 * ("Phil Rothwell was lingering by the steps…") are people talked about, not people present.
 */
export function openingScenePresence(npcs: WorldNpc[], greeting: string): Record<string, boolean> {
  const roster: RosterEntry[] = npcs.map((npc) => ({ npc, source: 'card', active: false }));
  const speakers = npcSpeakersIn(greeting, roster);
  const narration = splitSpeakerSegments(greeting)
    .map((seg) => seg.text)
    .join('\n')
    .replace(/["“][^"”\n]*["”]/g, ' ')
    .replace(/\*[^*\n]+\*/g, ' ');
  const present: Record<string, boolean> = {};
  for (const npc of npcs) present[npc.id] = speakers.has(npc.id) || npcMentioned(npc.name, narration);
  return present;
}

export function getChatLocations(
  card: Pick<StoryCard, 'locations'>,
  chat: Pick<ChatSession, 'chat_locations'> | null
): Array<{ location: WorldLocation; source: 'card' | 'chat' }> {
  return [
    ...(card.locations ?? []).map((location) => ({ location, source: 'card' as const })),
    ...(chat?.chat_locations ?? []).map((location) => ({ location, source: 'chat' as const })),
  ];
}

/** Lowercase, "&" → "and", no leading "the", no punctuation: "The Pier & Breakwater" → "pier and breakwater". */
function normalizeLocationName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

/**
 * The known location a model meant: exact first, then ignoring case, "the" and punctuation,
 * then a unique name that contains the other ("the pier" → "The Pier & Breakwater").
 */
export function findLocationByName<T extends { location: WorldLocation }>(name: string, locations: T[]): T | null {
  const key = normalizeLocationName(name);
  if (!key) return null;
  const exact = locations.find((l) => normalizeLocationName(l.location.name) === key);
  if (exact) return exact;
  if (key.length < 4) return null;
  const partial = locations.filter((l) => {
    const other = normalizeLocationName(l.location.name);
    return other.length >= 4 && (other.includes(key) || key.includes(other));
  });
  return partial.length === 1 ? partial[0] : null;
}

/**
 * World chats: a reminder right before the reply of where the scene is and how to report a
 * move. The full rules sit far up the prompt, and models rarely act on them from there.
 */
export function locationReminder(currentName: string | null, hasKnownLocations: boolean): string {
  const where = currentName
    ? `The scene is currently at: ${currentName}.`
    : hasKnownLocations
      ? 'No current location is set yet. In this reply, end with <move_to name="Exact Location Name" /> for the known location the scene is in.'
      : 'No location is set yet.';
  const lines = [where];
  if (hasKnownLocations) {
    lines.push('If this reply moves the scene to another place from Known Locations, end it with <move_to name="Exact Location Name" />.');
  }
  lines.push(
    'If it moves to a named place that is not among the Known Locations, end it with <new_location name="Location Name" desc="1-2 sentence description" /> instead.'
  );
  return lines.join(' ');
}

/** How many memories a reply gets when the chat sets no limit (pinned ones come on top). */
export const DEFAULT_MEMORY_LIMIT = 8;

export interface RankedMemory {
  memory: MemoryEntry;
  score: number;
  /** A distinctive keyword of the memory matched (one few memories share). */
  keywordHit: boolean;
  /** Meaning similarity to the scene, when the embedding model ran. */
  similarity?: number;
  /** What recalled it: shared words, meaning, or both. */
  via: 'words' | 'meaning' | 'both';
  /** Word match as a share of this turn's best word match (0–1); 0 when words did not count. */
  words: number;
}

/** Why a memory goes with the next reply, for the Memory tab's recall log. */
export interface RecallEntry {
  id: string;
  via: 'pinned' | RankedMemory['via'] | 'addon';
  keywordHit: boolean;
  similarity?: number;
  /** The ranking score (0–1): the word share alone, or half words and half meaning when the model ran. */
  score?: number;
  words?: number;
  /** Why an addon extension chose this memory (memory.recall slot). */
  reason?: string;
}

export interface MemoryRecall {
  memories: MemoryEntry[];
  /** Pinned first, then best match first. */
  log: RecallEntry[];
  /** Matches left out because of the Max Recall limit. */
  overLimit: number;
  /** The meaning model scored this turn (false: words only). */
  usedMeaning: boolean;
}

/**
 * Meaning thresholds for all-MiniLM-L6-v2, measured on story memories: the closest memory to an
 * unrelated scene scored at most 0.27; real matches scored 0.26–0.56, most above 0.33.
 */
export const SEMANTIC_MIN = 0.33;
/** Below this, the meaning is unrelated-scene noise: a match on shared words alone is dropped. */
export const SEMANTIC_VETO = 0.26;
/** A meaning match must also be near the turn's best one; this drops memories that are mildly close to everything. */
export const SEMANTIC_WINDOW = 0.08;
const SEMANTIC_FLOOR = 0.22;
/** A memory must score at least this share of the turn's best match to count as matched. */
const RECALL_RELATIVE_MIN = 0.4;
/** When nothing stands out, a small lead over the typical memory must not count as a full meaning match. */
const SEMANTIC_MIN_SPAN = 0.15;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Scores every memory against the recent messages, search-engine style (BM25): words of the
 * memory's text and keywords that also turn up in the scene count, rare words a lot, words found
 * in many memories very little. A keyword match adds a bonus. Returns the memories that clear the
 * bar, best first. Pinned memories are left out here; matchMemories always adds them.
 */
export function rankMemories(
  memories: MemoryEntry[],
  branchMessages: ChatMessage[],
  scanDepth: number,
  similarity?: Map<string, number>
): RankedMemory[] {
  const pool = memories.filter((m) => !m.pinned);
  if (pool.length === 0) return [];
  const recent = branchMessages.slice(-Math.max(1, scanDepth));
  const corpusStems = new Set(tokenize(recent.map((m) => m.content).join('\n')).map(stemWord));

  // What the scene is about: newer messages weigh more than older ones.
  const queryWeight = new Map<string, number>();
  recent.forEach((message, index) => {
    const weight = index >= recent.length - 2 ? 1 : 0.6;
    for (const word of tokenize(message.content)) {
      if (word.length < 3 || KEYWORD_FILLER.has(word)) continue;
      const stem = stemWord(word);
      queryWeight.set(stem, Math.max(queryWeight.get(stem) ?? 0, weight));
    }
  });

  // Each memory as a bag of word stems; keyword words count double.
  const docs = pool.map((memory) => {
    const tf = new Map<string, number>();
    const add = (text: string, times: number) => {
      for (const word of tokenize(text)) {
        if (word.length < 3 || KEYWORD_FILLER.has(word)) continue;
        const stem = stemWord(word);
        tf.set(stem, (tf.get(stem) ?? 0) + times);
      }
    };
    add(memory.content, 1);
    for (const keyword of memory.keywords ?? []) add(keyword, 2);
    let length = 0;
    for (const n of tf.values()) length += n;
    return { memory, tf, length };
  });

  const total = docs.length;
  const docFreq = new Map<string, number>();
  for (const doc of docs) for (const stem of doc.tf.keys()) docFreq.set(stem, (docFreq.get(stem) ?? 0) + 1);
  const idf = (n: number) => Math.log(1 + (total - n + 0.5) / (n + 0.5));
  const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / total || 1;
  // A memory needs scene words worth at least one word shared by only a few memories.
  const minEvidence = idf(Math.max(2, Math.round(total * 0.03)));
  // A keyword only singles a memory out if few memories share its words; a main character's name,
  // kept as a keyword on most memories, says nothing about which one fits the scene.
  const distinctLimit = Math.max(3, Math.round(total * 0.1));
  const keywordSpread = (keyword: string) => {
    const stems = tokenize(keyword)
      .filter((w) => !KEYWORD_FILLER.has(w))
      .map(stemWord);
    // A phrase is as distinctive as its rarest word ("green rope" vs "Marius").
    return stems.length === 0 ? total : Math.min(...stems.map((st) => docFreq.get(st) ?? 1));
  };
  const k1 = 1.2;
  const b = 0.75;

  const lexical: Array<Omit<RankedMemory, 'via' | 'words'> & { passes: boolean }> = [];
  for (const doc of docs) {
    let score = 0;
    let evidence = 0;
    for (const [stem, count] of doc.tf) {
      const weight = queryWeight.get(stem);
      if (!weight) continue;
      const termIdf = idf(docFreq.get(stem) ?? 1);
      evidence += termIdf;
      score += weight * termIdf * ((count * (k1 + 1)) / (count + k1 * (1 - b + (b * doc.length) / avgLength)));
    }
    // The matched keyword shared by the fewest memories decides: its bonus shrinks as it spreads.
    const spreads = (doc.memory.keywords ?? []).filter((kw) => keywordMatches(kw, corpusStems)).map(keywordSpread);
    const spread = spreads.length > 0 ? Math.min(...spreads) : undefined;
    if (spread !== undefined) score += idf(spread);
    // Only a distinctive keyword lets a memory through on its own (and past the meaning veto).
    const keywordHit = spread !== undefined && spread <= distinctLimit;
    const passes = score > 0 && (keywordHit || evidence >= minEvidence);
    lexical.push({ memory: doc.memory, score, keywordHit, passes });
  }

  let ranked: RankedMemory[];
  if (similarity && similarity.size > 0) {
    // Text and meaning, half each: text scores relative to the best text match, meaning on its own scale.
    const topLexical = Math.max(0, ...lexical.filter((r) => r.passes).map((r) => r.score));
    const sims = lexical.map((r) => similarity.get(r.memory.id)).filter((x): x is number => x !== undefined);
    const topSimilarity = Math.max(-1, ...sims);
    // Memories of one story all resemble its scenes a little: meaning counts only above what is typical here.
    // A handful of memories says too little about what is typical; they keep the fixed floor.
    const typical = sims.length >= 8 ? Math.max(SEMANTIC_FLOOR, median(sims)) : SEMANTIC_FLOOR;
    const span = Math.max(SEMANTIC_MIN_SPAN, topSimilarity - typical);
    ranked = [];
    for (const r of lexical) {
      const sim = similarity.get(r.memory.id);
      const meaningPasses = sim !== undefined && sim >= SEMANTIC_MIN && sim >= topSimilarity - SEMANTIC_WINDOW;
      // Shared words but unrelated meaning ("next town" vs "next keeper"): noise, unless a keyword of its own matched.
      const textPasses = r.passes && (r.keywordHit || sim === undefined || sim >= SEMANTIC_VETO);
      if (!textPasses && !meaningPasses) continue;
      const text = textPasses && topLexical > 0 ? r.score / topLexical : 0;
      const meaning = sim === undefined ? 0 : Math.min(1, Math.max(0, (sim - typical) / span));
      const via = textPasses && meaningPasses ? 'both' : meaningPasses ? 'meaning' : 'words';
      ranked.push({ memory: r.memory, score: 0.5 * text + 0.5 * meaning, keywordHit: r.keywordHit, similarity: sim, via, words: text });
    }
  } else {
    const topLexical = Math.max(0, ...lexical.filter((r) => r.passes).map((r) => r.score));
    ranked = lexical
      .filter((r) => r.passes)
      .map(({ passes: _passes, ...r }) => ({ ...r, via: 'words' as const, words: topLexical > 0 ? r.score / topLexical : 0 }));
  }
  ranked.sort((x, y) => y.score - x.score);
  // Far weaker than the best match: background, not recall. Tuned on real chats: below 40% of the best
  // were memories of the same story but not of this scene.
  const top = ranked[0]?.score ?? 0;
  return ranked.filter((r) => r.score >= top * RECALL_RELATIVE_MIN);
}

/** The memories a reply gets: every pinned one, plus the best-ranked others up to the limit, and why. */
export function recallMemories(
  memories: MemoryEntry[],
  branchMessages: ChatMessage[],
  scanDepth: number,
  limit: number = DEFAULT_MEMORY_LIMIT,
  similarity?: Map<string, number>
): MemoryRecall {
  const ranked = rankMemories(memories, branchMessages, scanDepth, similarity);
  const kept = ranked.slice(0, Math.max(0, limit));
  const picked = new Set(kept.map((r) => r.memory.id));
  const log: RecallEntry[] = [
    ...memories.filter((m) => m.pinned).map((m) => ({ id: m.id, via: 'pinned' as const, keywordHit: false, similarity: similarity?.get(m.id) })),
    ...kept.map((r) => ({
      id: r.memory.id,
      via: r.via,
      keywordHit: r.keywordHit,
      similarity: r.similarity,
      // Without the model the raw word score has no fixed scale; its share of the best match does.
      score: r.similarity === undefined ? r.words : r.score,
      words: r.words,
    })),
  ];
  return {
    // Keep the stored order, so the prompt reads the same from turn to turn.
    memories: memories.filter((mem) => mem.pinned || picked.has(mem.id)),
    log,
    overLimit: ranked.length - kept.length,
    usedMeaning: !!similarity && similarity.size > 0,
  };
}

/** An addon extension's pick for this turn (the memory.recall slot override). */
export interface MemoryRecallOverride {
  ids: string[];
  reasons?: Record<string, string>;
  /** The addon id that made the pick. */
  by: string;
}

/**
 * The memories a reply gets when an addon extension chose them (memory.recall slot):
 * every pinned one, plus the override's ids that exist in `memories`, at most `limit`
 * non-pinned ones, kept in stored order. Unknown or duplicate ids are dropped; pinned
 * ids in the override are already covered by the pinned entries.
 */
export function recallMemoriesFromIds(
  memories: MemoryEntry[],
  override: MemoryRecallOverride,
  limit: number = DEFAULT_MEMORY_LIMIT,
  similarity?: Map<string, number>
): MemoryRecall {
  const byId = new Map(memories.map((m) => [m.id, m]));
  const valid = [...new Set(override.ids)].filter((id) => {
    const memory = byId.get(id);
    return memory !== undefined && !memory.pinned;
  });
  const kept = valid.slice(0, Math.max(0, limit));
  const keptSet = new Set(kept);
  const log: RecallEntry[] = [
    ...memories.filter((m) => m.pinned).map((m) => ({ id: m.id, via: 'pinned' as const, keywordHit: false, similarity: similarity?.get(m.id) })),
    ...memories
      .filter((m) => keptSet.has(m.id))
      .map((m) => ({
        id: m.id,
        via: 'addon' as const,
        keywordHit: false,
        similarity: similarity?.get(m.id),
        reason: override.reasons?.[m.id],
      })),
  ];
  return {
    // Keep the stored order, so the prompt reads the same from turn to turn.
    memories: memories.filter((mem) => mem.pinned || keptSet.has(mem.id)),
    log,
    overLimit: valid.length - kept.length,
    usedMeaning: false,
  };
}

/** The memories a reply gets: every pinned one, plus the best-ranked others up to the limit. */
export function matchMemories(
  memories: MemoryEntry[],
  branchMessages: ChatMessage[],
  scanDepth: number,
  limit: number = DEFAULT_MEMORY_LIMIT,
  similarity?: Map<string, number>
): MemoryEntry[] {
  return recallMemories(memories, branchMessages, scanDepth, limit, similarity).memories;
}

/** Little words that carry no meaning on their own; a keyword phrase is matched on the rest. */
const KEYWORD_FILLER = new Set(
  (
    'a an the and or but if then than so to of in on at by for from with without into onto over under ' +
    'about after before during while when whenever where which who whom whose what that this these those ' +
    'is are was were be been being am do does did done have has had having will would shall should can could may might must ' +
    'i me my mine we us our you your he him his she her hers it its they them their there here ' +
    'not no nor very just also too only even still again ever never always some any all each every ' +
    'up down out off as such own same other another'
  ).split(' ')
);

function tokenize(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) ?? []
  ).map((w) => w.replace(/'(s|re|ve|ll|d|m|t)$/, ''));
}

/** Crude English stem so "sleeps", "sleeping" and "slept"-free forms line up: refusing/refuses → refus. */
function stemWord(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  for (const suffix of ['ing', 'ed', 'es', 'e', 's']) {
    if (w.length - suffix.length >= 3 && w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  // "stopped" → "stopp" → "stop"
  if (w.length > 3 && w[w.length - 1] === w[w.length - 2] && !/[aeiou]/.test(w[w.length - 1])) w = w.slice(0, -1);
  return w;
}

/**
 * A keyword matches when every meaningful word in it appears somewhere in the scanned messages,
 * in any common form. Single words still match on whole words only ("key" never matches "keyboard").
 */
export function keywordMatches(keyword: string, corpusStems: Set<string>): boolean {
  const words = tokenize(keyword);
  if (words.length === 0) return false;
  const meaningful = words.filter((w) => !KEYWORD_FILLER.has(w));
  // A keyword made only of filler ("he's") would match everything: ignore it.
  if (meaningful.length === 0) return false;
  const found = meaningful.filter((w) => corpusStems.has(stemWord(w))).length;
  // Long phrases rarely come back word for word: one of three or more words may be missing.
  return meaningful.length >= 3 ? found >= meaningful.length - 1 : found === meaningful.length;
}

/** The lorebook candidate list shared by prompt assembly and the addon slot pre-step. */
export function lorebookCandidates(
  card: StoryCard,
  groupCards: StoryCard[],
  extraLore: LorebookEntry[],
): LorebookEntry[] {
  return [...card.lorebook, ...groupCards.flatMap((c) => c.lorebook), ...extraLore];
}

/**
 * Entries from the embedded lorebooks of cards linked via linked_card_ids, plus the
 * entries of the standalone lorebooks those linked cards link via linked_lorebook_ids
 * (one level — the linked cards' own linked_card_ids are never followed, and books link
 * nothing, so cycles like A links B and B links A stay safe). Entries whose id is
 * already gathered — the given cards' own lorebook or `alreadyGathered` (e.g. standalone
 * lorebook entries) — are skipped, as are self-references and links to missing cards or
 * books. `resolveBook` resolves the standalone books a linked card links.
 */
export function linkedCardLoreEntries(
  cards: StoryCard[],
  resolve: (id: string) => StoryCard | undefined,
  alreadyGathered: LorebookEntry[] = [],
  resolveBook: (id: string) => Lorebook | undefined = () => undefined,
): LorebookEntry[] {
  const seen = new Set([
    ...cards.flatMap((c) => c.lorebook.map((e) => e.id)),
    ...alreadyGathered.map((e) => e.id),
  ]);
  const out: LorebookEntry[] = [];
  for (const c of cards) {
    for (const id of c.linked_card_ids ?? []) {
      if (id === c.id) continue;
      const linked = resolve(id);
      if (!linked) continue;
      const entries = [
        ...linked.lorebook,
        ...(linked.linked_lorebook_ids ?? []).flatMap((bookId) => resolveBook(bookId)?.entries ?? []),
      ];
      for (const e of entries) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        out.push(e);
      }
    }
  }
  return out;
}

/**
 * Move a card's embedded lorebook into a new standalone book ("Convert to standalone
 * lorebook"): the book carries copies of the card's entries (ids and fields preserved)
 * and the card keeps an empty embedded lorebook plus a link to the new book, so prompts
 * and exports are unchanged — the runtime and export already merge linked books. Pure;
 * the caller inserts the book into db.lorebooks. If the card has no name yet, the book
 * is named after "Untitled card".
 */
export function convertCardLorebookToStandalone(
  card: StoryCard,
  bookId: string,
  now: number = Date.now(),
): { book: Lorebook; card: StoryCard } {
  const book: Lorebook = {
    id: bookId,
    name: `${card.name.trim() || 'Untitled card'} lorebook`,
    description: '',
    entries: card.lorebook.map((e) => ({ ...e })),
    created_at: now,
    updated_at: now,
  };
  return {
    book,
    card: {
      ...card,
      lorebook: [],
      linked_lorebook_ids: [...(card.linked_lorebook_ids ?? []), book.id],
    },
  };
}

/** The recent message corpus scanned by the built-in lorebook matcher. */
export function lorebookRecentText(branchMessages: ChatMessage[], scanDepth: number): string {
  return branchMessages
    .slice(-Math.max(1, scanDepth))
    .map((m) => m.content)
    .join('\n');
}

export function matchLorebookEntries(
  entries: LorebookEntry[],
  branchMessages: ChatMessage[],
  scanDepth: number
): LorebookEntry[] {
  const recentCorpus = lorebookRecentText(branchMessages, scanDepth).toLowerCase();

  return entries
    .filter((entry) => {
      if (!entry.enabled) return false;
      if (entry.constant) return true;
      if (!entry.keys || entry.keys.length === 0) return false;
      return entry.keys.some((kw) => {
        const normalized = kw.trim().toLowerCase();
        return normalized.length > 0 && recentCorpus.includes(normalized);
      });
    })
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

/** Resolve an addon's lorebook ids in its order, dropping unknown ids and duplicates. */
export function lorebookEntriesFromIds(entries: LorebookEntry[], ids: string[]): LorebookEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const seen = new Set<string>();
  const matched: LorebookEntry[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const entry = byId.get(id);
    if (!entry) continue;
    seen.add(id);
    matched.push(entry);
  }
  return matched;
}

export function replaceMacros(text: string, charName: string, userName: string): string {
  return text
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{user\}\}/gi, userName);
}

/** An addon extension's lorebook pick for this turn (lorebook.match slot). */
export interface LoreMatchOverride {
  ids: string[];
  by?: string;
}

/** One addon's contribution to the addon prompt block. */
export interface AddonPromptBlock {
  addonId: string;
  name: string;
  text: string;
}

export interface AssemblePromptInput {
  card: StoryCard;
  chat: ChatSession;
  branchMessages: ChatMessage[];
  memories: MemoryEntry[];
  persona: UserPersona;
  contextBudget: number;
  maxTokens: number;
  spicyAppendix?: string;
  advanced?: AdvancedPromptSettings;
  /** Entries from standalone lorebooks linked to the card or chat, and from linked cards' embedded lorebooks. */
  extraLore?: LorebookEntry[];
  /** Whether the AI may request scene images with <scene_image> tags. */
  allowSceneImages?: boolean;
  /**
   * Group chats: the other participating cards. `card` is the scene card
   * (the world if one participates, otherwise the chat's primary card).
   */
  groupCards?: StoryCard[];
  /** Group chats: name of the character who should carry the next reply. */
  respondAs?: string;
  /** Regenerate-with-feedback: why the previous draft was rejected. */
  regenReason?: string;
  /** The user sent nothing this turn: carry the scene on without a new user message. */
  continueScene?: boolean;
  /** Director mode: an out-of-character direction for this one reply. */
  direction?: string;
  /** Write my own opening: the user's description of how the story should start (no history yet). */
  opening?: string;
  /** Meaning similarity of each memory to the scene (semantic recall), when available. */
  memorySimilarity?: Map<string, number>;
  /** An addon extension chose the recalled memories this turn (memory.recall slot). */
  memoryRecallOverride?: MemoryRecallOverride;
  /** An addon extension chose the lorebook entries this turn (lorebook.match slot). */
  loreMatchOverride?: LoreMatchOverride;
  /** Contributions from every active prompt.block provider, in provider order. */
  addonBlocks?: AddonPromptBlock[];
}

export interface AssembledPromptResult {
  messages: OpenAIMessage[];
  matchedMemoryIds: string[];
  /** Why each sent memory was picked (Memory tab recall log). */
  memoryRecall: MemoryRecall;
  matchedLoreIds: string[];
  estimatedTokens: number;
  prunedMessageCount: number;
}

/** Models tend to fold newcomers into [Narrator]; a newcomer is a character like any other. */
export const NEW_NPC_SECTION_RULE =
  'A character you introduce is a full character from their first line: when they speak or act, give them their own [Exact Name] section, the same as listed characters, and announce them once with the <new_npc> tag. Unnamed extras ("a guard", "the barkeep") stay in [Narrator] until they get a name. If someone already spoke in earlier replies but was never announced, announce them now.';

export const WORLD_NPC_SPAWN_INSTRUCTION =DEFAULT_ADVANCED_SETTINGS.world_npc_instruction;

export function assemblePromptMessages(input: AssemblePromptInput): AssembledPromptResult {
  const {
    card,
    chat,
    branchMessages,
    memories,
    persona,
    contextBudget,
    maxTokens,
    spicyAppendix,
    extraLore = [],
    allowSceneImages = false,
    groupCards = [],
    respondAs,
    regenReason,
    continueScene,
    direction,
    opening,
  } = input;
  const adv = input.advanced ?? DEFAULT_ADVANCED_SETTINGS;

  const userName = persona.name || 'User';
  // {{char}} in a world is its main character ("Rosanne Weeks"), not the card's title.
  const charName =
    card.type === 'world'
      ? card.nickname?.trim() || (card.name.match(/^([^|]{2,60}?)\s+\|\s+\S/)?.[1] ?? card.name).trim() || 'Narrator'
      : card.name || 'Narrator';
  const macro = (s: string) => replaceMacros(s, charName, userName);
  const isWorld = card.type === 'world';
  const isGroup = groupCards.length > 0;
  const castNames = [card, ...groupCards].filter((c) => c.type === 'character').map((c) => c.name);
  // The scene card's own prompts apply to its own chats (and to worlds hosting a group).
  const cardPromptsApply = isWorld || !isGroup;
  const cardTakesOver = cardPromptsApply && Boolean(card.custom_prompts);
  const relationOf = (key: string) => chat.npc_relations?.[key]?.note?.trim() || '';

  // The opening this chat started with can carry its own scenario (per-opening scenarios):
  // the root greeting message says which opening it was. Older chats have no greeting_index,
  // so match the root's text against the alternates after the same macro replacement
  // buildGreetingMessages applies.
  const rootGreeting = branchMessages.find((m) => m.parent_id === null);
  let greetingIndex = rootGreeting?.greeting_index;
  if (greetingIndex === undefined && rootGreeting) {
    const idx = (card.alternate_greetings ?? []).findIndex(
      (g) => replaceMacros(g, card.name, userName) === rootGreeting.content
    );
    if (idx >= 0) greetingIndex = idx + 1;
  }
  const openingScenario =
    greetingIndex !== undefined && greetingIndex > 0
      ? (card.alternate_greeting_scenarios?.[greetingIndex - 1] ?? '').trim()
      : '';
  const scenarioText = openingScenario || card.scenario;

  const loreCandidates = lorebookCandidates(card, groupCards, extraLore);
  const matchedLore = input.loreMatchOverride
    ? lorebookEntriesFromIds(loreCandidates, input.loreMatchOverride.ids)
    : matchLorebookEntries(loreCandidates, branchMessages, chat.scan_depth);
  const recall = input.memoryRecallOverride
    ? recallMemoriesFromIds(memories, input.memoryRecallOverride, chat.memory_limit ?? DEFAULT_MEMORY_LIMIT, input.memorySimilarity)
    : recallMemories(memories, branchMessages, chat.scan_depth, chat.memory_limit ?? DEFAULT_MEMORY_LIMIT, input.memorySimilarity);
  const matchedMems = recall.memories;
  /** What NPC and location keywords are looked for in: the same recent messages as lorebooks. */
  const recentText = lorebookRecentText(branchMessages, chat.scan_depth);

  const renderBlock = (id: PromptBlockSetting['id']): string[] => {
    switch (id) {
      case 'main': {
        if (card.system_prompt.trim() && cardPromptsApply) {
          const parts = [macro(card.system_prompt.trim())];
          if (isWorld && castNames.length > 0) {
            parts.push(`Featured characters in this world: ${castNames.join(', ')}. Portray them as fully as the world's NPCs.`);
          }
          return parts;
        }
        if (!isWorld && isGroup) {
          const tpl = adv.group_main_prompt.trim();
          const parts = tpl ? [replaceMacros(tpl, castNames.join(', '), userName)] : [];
          parts.push(`Characters in this scene: ${castNames.join(', ')}.`);
          parts.push(QUIET_CAST_RULE);
          return parts;
        }
        const tpl = isWorld ? adv.world_main_prompt : adv.character_main_prompt;
        const parts = tpl.trim() ? [macro(tpl.trim())] : [];
        if (isWorld && castNames.length > 0) {
          parts.push(`Featured characters in this world: ${castNames.join(', ')}. Portray them as fully as the world's NPCs.`);
        }
        return parts;
      }
      case 'card': {
        const parts: string[] = [];
        if (isWorld) {
          if (card.description.trim()) parts.push(`## World Premise\n${macro(card.description.trim())}`);
          if (card.personality.trim()) parts.push(`## World Rules & Lore\n${macro(card.personality.trim())}`);
          if (scenarioText.trim()) parts.push(`## Scenario\n${macro(scenarioText.trim())}`);
          if (card.mes_example?.trim())
            parts.push(
              `## Example Scene\nA style reference only: match its voice and structure. These events did not happen in this story.\n${macro(card.mes_example.trim())}`
            );
        } else {
          if (card.description.trim())
            parts.push(`## Character Description (${charName})\n${macro(card.description.trim())}`);
          if (card.personality.trim()) parts.push(`## Personality\n${macro(card.personality.trim())}`);
          if (scenarioText.trim()) parts.push(`## Scenario\n${macro(scenarioText.trim())}`);
          if (card.mes_example.trim()) parts.push(`## Example Dialogue\n${macro(card.mes_example.trim())}`);
          const seen = relationOf(cardRelationKey(card.id));
          if (seen) parts.push(`## How ${charName} Sees ${userName}\n${seen}`);
        }
        for (const member of groupCards) {
          if (member.type !== 'character') continue;
          const m = (s: string) => replaceMacros(s, member.name, userName);
          const lines = [`## Character: ${member.name}`];
          if (member.description.trim()) lines.push(m(member.description.trim()));
          if (member.personality.trim()) lines.push(`Personality: ${m(member.personality.trim())}`);
          if (member.scenario.trim()) lines.push(`Background situation: ${m(member.scenario.trim())}`);
          if (member.system_prompt.trim()) lines.push(`Voice notes: ${m(member.system_prompt.trim())}`);
          if (member.mes_example.trim()) lines.push(`Example dialogue:\n${m(member.mes_example.trim())}`);
          const seen = relationOf(cardRelationKey(member.id));
          if (seen) lines.push(`How ${member.name} sees ${userName}: ${seen}`);
          parts.push(lines.join('\n'));
        }
        return parts;
      }
      case 'world_npcs': {
        if (!isWorld) return [];
        const roster = getChatRoster(card, chat);
        const active = roster.filter((r) => r.active);
        const offstage = roster.filter((r) => !r.active);
        const parts: string[] = [];
        if (active.length > 0) {
          parts.push(
            `## In the Current Scene\n${active
              .map(
                ({ npc }) => {
                  const seen = relationOf(npc.id);
                  return `- ${npc.name}: ${macro(npc.short_description)}${npc.visual_tags ? ` [Visual: ${npc.visual_tags}]` : ''}${
                    seen ? `\n  How they see ${userName}: ${macro(seen)}` : ''
                  }`;
                }
              )
              .join('\n')}`
          );
        }
        if (offstage.length > 0) {
          // Like lorebook entries: the full entry only while someone mentions them, else one line.
          parts.push(
            `## Elsewhere (not in the current scene)\n${offstage
              .map(({ npc }) =>
                keywordHit(npcKeywords(npc), recentText)
                  ? `- ${npc.name}: ${macro(npc.short_description)}`
                  : `- ${npc.name}: ${macro(firstSentence(npc.short_description))}`
              )
              .join('\n')}\nThese people are not here. They do not appear, speak or act in this scene unless ${userName} goes to them or calls for them, or the story gives a clear reason for them to arrive; if one does arrive, show the arrival. Only the people listed under In the Current Scene are present.`
          );
        }
        if (active.length > 0) parts.push(QUIET_CAST_RULE);
        if (roster.length > 0) {
          parts.push(
            'Everyone listed above already exists in this story. Never announce them with a <new_npc> tag, even when they appear for the first time; use their exact names.'
          );
        }
        return parts;
      }
      case 'world_locations': {
        if (!isWorld) return [];
        const locs = getChatLocations(card, chat);
        if (locs.length === 0) return [];
        const current = locs.find((l) => l.location.id === chat.current_location_id);
        // Full text for where the scene is and for places someone mentions; one line for the rest.
        const lines = locs.map(({ location }) =>
          location.id === current?.location.id || keywordHit(locationKeywords(location), recentText)
            ? `- ${location.name}: ${macro(location.description)}`
            : `- ${location.name}: ${macro(firstSentence(location.description))}`
        );
        const parts = [`## Known Locations\n${lines.join('\n')}`];
        if (current) parts.push(`## Current Location\n${current.location.name}`);
        return parts;
      }
      case 'persona': {
        const parts = persona.bio.trim() ? [`## User Persona (${userName})\n${persona.bio.trim()}`] : [];
        const progress = card.persona_progress?.[persona.id]?.trim();
        if (progress) parts.push(`## ${userName}'s Progress in ${card.name}\n${progress}`);
        return parts;
      }
      case 'formatting':
        return adv.formatting_rules.trim() && !cardTakesOver
          ? [`## Formatting Rules\n${macro(adv.formatting_rules.trim())}`]
          : [];
      case 'prose_rules':
        return adv.prose_rules.trim() && !cardTakesOver
          ? [`## Prose Rules\n${macro(adv.prose_rules.trim())}`]
          : [];
      case 'custom':
        return adv.custom_instructions.trim() ? [macro(adv.custom_instructions.trim())] : [];
      case 'spicy':
        return spicyAppendix && spicyAppendix.trim()
          ? [`## Narrative Directive\n${macro(spicyAppendix.trim())}`]
          : [];
      case 'addons':
        return (input.addonBlocks ?? [])
          .filter((block) => block.text.trim().length > 0)
          .map((block) => `## ${block.name}\n${block.text}`);
      case 'summary': {
        const parts = chat.rolling_summary.trim()
          ? [`## Story So Far (Rolling Summary)\n${chat.rolling_summary.trim()}`]
          : [];
        const limits = threadLimits(chat);
        const openCount = (chat.threads ?? []).filter((t) => t.status === 'open').length;
        const open = promptThreads(chat.threads ?? [], limits.shown);
        if (open.length > 0) {
          const lines = open.map((t) => `- ${t.title}${t.pinned ? ' (bring this back into the story soon)' : ''}`);
          parts.push(
            `## Open Story Threads\n${lines.join('\n')}\nUnfinished plot hooks: let them resurface naturally and settle them one at a time.` +
              (openCount >= limits.maxOpen ? ' The list is full: resolve or drop a thread before opening another.' : '')
          );
        }
        if (chat.story_plan) {
          const plan = chat.story_plan;
          const section = storyPlanSection(
            plan,
            branchMessages,
            chat.current_story_time ?? null,
            chat.story_time_enabled !== false,
            chat.plan_push?.plan_id === plan.id && chat.plan_push.step === planProgress(plan, branchMessages).current
          );
          if (section) parts.push(macro(section));
        }
        return parts;
      }
      case 'lore':
        return matchedLore.length > 0
          ? [
              `## Relevant Lore\n${matchedLore
                .map((l) => `- ${l.name ? `${l.name}: ` : ''}${macro(l.content)}`)
                .join('\n')}`,
            ]
          : [];
      case 'memories':
        return matchedMems.length > 0
          ? [`## Recalled Memories\n${matchedMems.map((m) => `- ${m.content}`).join('\n')}`]
          : [];
      case 'tag_rules': {
        const rules: string[] = [];
        if (!isWorld && isGroup && adv.world_speaker_instruction.trim()) {
          rules.push(macro(adv.world_speaker_instruction.trim()));
        }
        if (isWorld) {
          if (adv.world_speaker_instruction.trim() && !cardTakesOver) {
            rules.push(macro(adv.world_speaker_instruction.trim()));
          }
          if (adv.world_npc_instruction.trim()) {
            rules.push(macro(adv.world_npc_instruction.trim()));
            if (adv.world_speaker_instruction.trim() && !cardTakesOver) rules.push(NEW_NPC_SECTION_RULE);
          }
          if (adv.world_location_instruction.trim()) rules.push(macro(adv.world_location_instruction.trim()));
          if (getChatLocations(card, chat).length > 0) rules.push(MOVE_TO_INSTRUCTION);
        }
        rules.push(THREAD_INSTRUCTION);
        if (chat.story_time_enabled !== false) {
          const now = chat.current_story_time;
          rules.push(
            STORY_TIME_INSTRUCTION +
              (now ? `\nThe story currently stands at ${now.label}. Advance from there.` : '')
          );
        }
        if (allowSceneImages && adv.scene_image_instruction.trim()) {
          rules.push(macro(adv.scene_image_instruction.trim()));
        }
        return rules.length > 0 ? [`## Structured Output Rules\n${rules.join('\n\n')}`] : [];
      }
      default:
        return [];
    }
  };

  const systemParts: string[] = [];
  let summaryIncluded = false;
  for (const block of adv.block_order) {
    // The rolling summary is always injected, even if a stored order tried to disable it.
    if (!block.enabled && block.id !== 'summary') continue;
    if (block.id === 'summary') summaryIncluded = true;
    systemParts.push(...renderBlock(block.id));
  }
  if (!summaryIncluded) systemParts.push(...renderBlock('summary'));

  const systemMessage: OpenAIMessage = {
    role: 'system',
    content: systemParts.join('\n\n'),
  };

  const authorsNoteMsg: OpenAIMessage | null = chat.authors_note.trim()
    ? {
        role: 'system',
        content: `[Author's Note: ${macro(chat.authors_note.trim())}]`,
      }
    : null;

  // Final instructions: a card with custom prompts uses its own in place of the app's.
  // Then a short formatting reminder: models copy the style of the opening message and earlier
  // replies over a rule thousands of tokens up, so the rule is repeated right before the reply.
  const sinceImage = repliesSinceSceneImage(branchMessages);
  const worldLocations = isWorld ? getChatLocations(card, chat) : [];
  const locationReminderText =
    isWorld &&
    Boolean(adv.world_location_instruction.trim()) &&
    adv.block_order.some((b) => b.id === 'tag_rules' && b.enabled)
      ? locationReminder(
          worldLocations.find((l) => l.location.id === chat.current_location_id)?.location.name ?? null,
          worldLocations.length > 0
        )
      : '';
  const sceneImageDue =
    allowSceneImages &&
    Boolean(adv.scene_image_instruction.trim()) &&
    adv.block_order.some((b) => b.id === 'tag_rules' && b.enabled) &&
    (sinceImage === null || sinceImage >= adv.ai_scene_min_gap);
  const formattingActive =
    !cardTakesOver &&
    Boolean(adv.formatting_rules.trim()) &&
    adv.block_order.some((b) => b.id === 'formatting' && b.enabled);
  // Without custom prompts the card's final instructions still apply, before the app's, so the
  // app's formatting reminder stays the last word.
  const finalInstructions = [
    cardTakesOver ? card.post_history_instructions?.trim() ?? '' : adv.post_history_instructions.trim(),
    !cardTakesOver && cardPromptsApply ? card.post_history_instructions?.trim() ?? '' : '',
    sceneImageDue ? sceneImageReminder(sinceImage) : '',
    locationReminderText,
    formattingActive ? `${FORMATTING_REMINDER}\n${adv.formatting_rules.trim()}` : '',
    responseLengthInstruction(adv),
    pacingInstruction(chat.pacing),
    hostilityInstruction(chat.hostility),
    bannedPromptSection(parseBannedList(adv.banned_phrases)),
  ].filter(Boolean);
  const postHistoryMsg: OpenAIMessage | null =
    finalInstructions.length > 0 ? { role: 'system', content: macro(finalInstructions.join('\n\n')) } : null;

  const fixedMessages = [systemMessage, authorsNoteMsg, postHistoryMsg].filter(
    (m): m is OpenAIMessage => m !== null
  );
  // The headroom is the total reserve: it covers the output cap while that cap fits inside
  // the 3% slice; only a larger maxTokens takes a bigger slice of the budget.
  const availableForHistory = Math.max(
    512,
    contextBudget -
      Math.max(Math.floor(contextBudget * (1 - CONTEXT_HEADROOM)), maxTokens) -
      estimateMessagesTokens(fixedMessages)
  );

  const historyRaw: OpenAIMessage[] = branchMessages.map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const keptHistory: OpenAIMessage[] = [];
  let runningTokens = 0;
  // An optional cap on how many messages go along; older ones live on in the summary and memories.
  const historyLimit = Math.max(0, Math.floor(Number(adv.max_history_messages) || 0));

  for (let i = historyRaw.length - 1; i >= 0; i -= 1) {
    if (historyLimit > 0 && keptHistory.length >= historyLimit) break;
    const msg = historyRaw[i];
    const msgTokens = 4 + estimateTokens(msg.content);
    if (keptHistory.length > 0 && runningTokens + msgTokens > availableForHistory) {
      break;
    }
    keptHistory.unshift(msg);
    runningTokens += msgTokens;
  }

  const prunedMessageCount = historyRaw.length - keptHistory.length;

  const finalMessages: OpenAIMessage[] = [systemMessage, ...keptHistory];
  if (authorsNoteMsg) {
    const depth = Math.max(0, Math.floor(chat.authors_note_depth));
    const insertIdx = Math.max(1, finalMessages.length - depth);
    finalMessages.splice(insertIdx, 0, authorsNoteMsg);
  }
  // Final instructions and per-reply notes, placed where the user chose.
  const trailing: OpenAIMessage[] = [];
  if (postHistoryMsg) trailing.push(postHistoryMsg);
  if (continueScene) {
    trailing.push({
      role: 'system',
      content: `[${userName} stays silent this turn. Continue the scene from where it left off: move the story forward on your own, without deciding ${userName}'s actions, words or thoughts.]`,
    });
  }
  if (respondAs && respondAs.trim()) {
    trailing.push({
      role: 'system',
      content: `[Next reply: write it as ${respondAs.trim()}. They lead this turn; others may only react briefly.]`,
    });
  }
  if (direction && direction.trim()) {
    trailing.push({
      role: 'system',
      content: `[Director's note for this reply only, from ${userName} as the author, not as a character: ${macro(
        direction.trim()
      )}\nWork it into the story naturally. Never mention, quote or answer this note, and do not write ${userName}'s actions, words or thoughts.]`,
    });
  }
  if (opening && opening.trim()) {
    trailing.push({ role: 'system', content: customOpeningInstruction(opening, card, userName, macro) });
  }
  if (regenReason && regenReason.trim()) {
    trailing.push({
      role: 'system',
      content: macro(adv.regeneration_instruction).replace(/\{\{reason\}\}/gi, regenReason.trim()),
    });
  }

  placeFinalInstructions(finalMessages, trailing, adv.final_instructions_placement ?? 'system_end');

  return {
    messages: finalMessages,
    matchedMemoryIds: matchedMems.map((m) => m.id),
    memoryRecall: recall,
    matchedLoreIds: matchedLore.map((l) => l.id),
    estimatedTokens: estimateMessagesTokens(finalMessages),
    prunedMessageCount,
  };
}

/**
 * Write my own opening: the one-off instruction for the first message of a story, written from the
 * user's description. The card's own greeting, when it has one, is shown for its style and form only.
 */
export function customOpeningInstruction(
  description: string,
  card: Pick<StoryCard, 'first_message' | 'type'>,
  userName: string,
  macro: (text: string) => string = (t) => t
): string {
  const example = card.first_message.trim();
  return (
    `[Write the opening scene of this story: the very first message, before ${userName} has done anything. ` +
    `Start it the way ${userName} describes below: where and when it begins, who is there and what is happening. ` +
    `Set the scene in your usual style and format${card.type === 'world' ? ' (second person, with [Name] sections for characters who speak)' : ''}, ` +
    `end at a moment that invites ${userName} to act, and add your usual tags at the end. Do not write ${userName}'s actions, ` +
    `words or thoughts beyond what the description sets up, and never mention this note.\n` +
    `${userName}'s description of the start: ${macro(description.trim())}` +
    (example
      ? `\n\nThe card's own opening, for its style and form only (do not reuse its events):\n<example>\n${macro(example.slice(0, 2000))}\n</example>`
      : '') +
    `]`
  );
}

/**
 * Put the final instructions where the settings say. Some models read a system message after
 * the user's turn as an override and invent rules around it; the other placements avoid that.
 */
export function placeFinalInstructions(
  messages: OpenAIMessage[],
  trailing: OpenAIMessage[],
  placement: FinalInstructionsPlacement
): void {
  if (trailing.length === 0) return;
  const text = trailing.map((m) => m.content.trim()).filter(Boolean).join('\n\n');
  if (placement === 'system_prompt' && messages[0]?.role === 'system') {
    messages[0] = { ...messages[0], content: `${messages[0].content}\n\n${text}` };
    return;
  }
  if (placement === 'user_note') {
    const note = `(Instructions for your reply, not part of the story:\n${text})`;
    const last = messages[messages.length - 1];
    if (last && last.role === 'user') {
      messages[messages.length - 1] = { ...last, content: `${last.content}\n\n${note}` };
    } else {
      messages.push({ role: 'user', content: note });
    }
    return;
  }
  messages.push(...trailing);
}

export function exportChatToMarkdown(
  card: StoryCard,
  chat: ChatSession,
  persona: UserPersona,
  branchMessages: ChatMessage[]
): string {
  const lines: string[] = [
    `# ${chat.title}`,
    '',
    `**${card.type === 'world' ? 'World' : 'Character'}:** ${card.name}  `,
    `**Persona:** ${persona.name}  `,
    `**Exported:** ${new Date().toISOString()}`,
    '',
  ];

  if (chat.rolling_summary.trim()) {
    lines.push('## Story So Far', '', chat.rolling_summary.trim(), '');
  }

  lines.push('---', '');

  for (const msg of branchMessages) {
    const speaker =
      msg.role === 'user'
        ? persona.name
        : card.type === 'world'
          ? `${card.name} (Narrator)`
          : card.name;
    lines.push(`### ${speaker}`, '', flattenSpeakerMarkers(msg.content.trim()), '');
    if (msg.scene_image) {
      lines.push(`> *Scene Visualization Prompt:* ${msg.scene_image.prompt}`, '');
    }
  }

  return lines.join('\n');
}
