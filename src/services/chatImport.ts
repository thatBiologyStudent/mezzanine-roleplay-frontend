/**
 * Chats from other apps: SillyTavern / Wyvern JSONL exports and plain-text transcripts.
 */

export interface ImportedMessage {
  role: 'user' | 'assistant';
  /** Speaker name in the source file. */
  name: string;
  content: string;
  created_at: number;
}

export interface ImportedChat {
  format: 'jsonl' | 'text' | 'addon';
  title: string;
  userName: string;
  characterName: string;
  messages: ImportedMessage[];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "December 04, 2026 10:08pm" (SillyTavern), ISO strings and epoch numbers. */
export function parseSendDate(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const st = value.trim().match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
  if (st) {
    const month = MONTHS.indexOf(st[1].toLowerCase());
    if (month >= 0) {
      let hour = Number(st[4]) % 12;
      if (st[6]?.toLowerCase() === 'pm') hour += 12;
      if (!st[6]) hour = Number(st[4]);
      return new Date(Number(st[3]), month, Number(st[2]), hour, Number(st[5])).getTime();
    }
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Strictly increasing times, so the order survives even when the file only has minutes. */
function orderTimes(messages: ImportedMessage[]): ImportedMessage[] {
  let last = 0;
  return messages.map((m) => {
    const t = Math.max(m.created_at || 0, last + 1);
    last = t;
    return { ...m, created_at: t };
  });
}

/** SillyTavern / Wyvern JSONL: a header line, then one message per line. The chosen swipe wins. */
export function parseJsonlChat(text: string, fallbackTitle = 'Imported chat'): ImportedChat {
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l) as Record<string, unknown>;
      } catch {
        throw new Error(`Line ${i + 1} is not valid JSON. Is this a JSONL chat export?`);
      }
    });
  const header = rows[0] && !('mes' in rows[0]) ? rows[0] : null;
  const body = header ? rows.slice(1) : rows;
  const start = Date.now() - body.length * 60_000;
  const messages: ImportedMessage[] = [];
  body.forEach((r, i) => {
    if (r.is_system === true || typeof r.mes !== 'string') return;
    const swipes = Array.isArray(r.swipes) ? r.swipes : [];
    const swipeId = typeof r.swipe_id === 'number' ? r.swipe_id : -1;
    const chosen = typeof swipes[swipeId] === 'string' ? (swipes[swipeId] as string) : r.mes;
    if (!chosen.trim()) return;
    messages.push({
      role: r.is_user === true ? 'user' : 'assistant',
      name: typeof r.name === 'string' ? r.name : '',
      content: chosen.trim(),
      created_at: parseSendDate(r.send_date) ?? start + i * 60_000,
    });
  });
  if (messages.length === 0) throw new Error('No messages found in this file.');
  const userName =
    (typeof header?.user_name === 'string' && header.user_name) || messages.find((m) => m.role === 'user')?.name || 'You';
  const characterName =
    (typeof header?.character_name === 'string' && header.character_name) ||
    messages.find((m) => m.role === 'assistant')?.name ||
    '';
  // ST writes the user's display name per message; the header's user_name may be an account name.
  const userMsgName = messages.find((m) => m.role === 'user')?.name || userName;
  return {
    format: 'jsonl',
    title: (typeof header?.name === 'string' && header.name.trim()) || fallbackTitle,
    userName: userMsgName,
    characterName,
    messages: orderTimes(messages),
  };
}

const SPEAKER_LINE = /^([^\s:"*][^:\n"*]{0,59}?):[ \t]+(.*)$/;

/** Names that start a "Name: …" paragraph in a plain-text transcript, most frequent first. */
export function textSpeakers(text: string): string[] {
  const counts = new Map<string, number>();
  let prevBlank = true;
  for (const line of text.split(/\r?\n/)) {
    const m = prevBlank ? line.match(SPEAKER_LINE) : null;
    if (m) counts.set(m[1].trim(), (counts.get(m[1].trim()) ?? 0) + 1);
    prevBlank = line.trim() === '';
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

/**
 * Plain-text transcript ("Name: text" paragraphs). Replies often contain speaker lines for
 * other people ("Aron Rhodes: …"), so a new message starts only where the speaker switches
 * between `userName` and anyone else; the other lines stay inside the reply as written.
 */
export function parseTextChat(text: string, userName: string, fallbackTitle = 'Imported chat'): ImportedChat {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const messages: ImportedMessage[] = [];
  let current: { role: 'user' | 'assistant'; name: string; lines: string[] } | null = null;
  let prevBlank = true;
  const flush = () => {
    if (current) {
      const content = current.lines.join('\n').trim();
      if (content) messages.push({ role: current.role, name: current.name, content, created_at: 0 });
    }
  };
  for (const line of lines) {
    const m = prevBlank ? line.match(SPEAKER_LINE) : null;
    const speaker = m?.[1].trim();
    if (m && speaker) {
      const role = speaker === userName ? 'user' : 'assistant';
      if (!current || current.role !== role) {
        flush();
        // The export puts "Name: " in front of each message; the message itself does not have it.
        current = { role, name: speaker, lines: [m[2]] };
        prevBlank = false;
        continue;
      }
    }
    if (current) current.lines.push(line);
    prevBlank = line.trim() === '';
  }
  flush();
  if (messages.length === 0) throw new Error('No "Name: text" messages found in this file.');
  const start = Date.now() - messages.length * 60_000;
  return {
    format: 'text',
    title: fallbackTitle,
    userName,
    characterName: messages.find((m) => m.role === 'assistant')?.name ?? '',
    messages: orderTimes(messages.map((m, i) => ({ ...m, created_at: start + i * 60_000 }))),
  };
}

const NAME_LIKE = /^(?:(?:Dr|Mr|Mrs|Ms|Sir|Lady|Lord|Capt|Captain|Father|Mother|Sister|Brother)\.?\s+)?[\p{Lu}][\p{L}'’.-]*(?:\s+[\p{Lu}][\p{L}'’.-]*){0,3}$/u;

/**
 * People who speak in "Name: …" lines inside the replies: the card's own names, plus any
 * name-like speaker that does so at least twice (so "Note: …" once does not count).
 */
export function replySpeakers(messages: ImportedMessage[], cardNames: string[]): string[] {
  const counts = new Map<string, number>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const line of m.content.split('\n')) {
      const name = line.match(SPEAKER_LINE)?.[1].trim();
      if (name && NAME_LIKE.test(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const known = new Set(cardNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
  const names = [...counts.entries()].filter(([n, c]) => c >= 2 || known.has(n.toLowerCase())).map(([n]) => n);
  return [...new Set([...cardNames.map((n) => n.trim()).filter(Boolean), ...names])];
}

/**
 * Rewrite "Name: text" speaker lines into the app's form.
 * - world: a `[Name]` marker line, then the text; the section runs until the next marker.
 *   A repeat of the current speaker only loses its prefix.
 * - character: the main character's own prefix is dropped; other people's lines stay as written.
 * Returns the text and whether anything changed.
 */
export function convertSpeakerLines(
  content: string,
  speakers: string[],
  mode: 'world' | 'character',
  mainName: string
): { text: string; changed: boolean } {
  const byLower = new Map(speakers.map((s) => [s.toLowerCase(), s]));
  const main = mainName.trim().toLowerCase();
  let current: string | null = null;
  let changed = false;
  const out: string[] = [];
  for (const line of content.split('\n')) {
    const m = line.match(SPEAKER_LINE);
    const name = m ? byLower.get(m[1].trim().toLowerCase()) : undefined;
    if (!m || !name) {
      // An existing [Name] marker sets the current speaker too.
      const marker = line.match(/^\s*\[([^[\]\n]{1,60})\]\s*$/);
      if (marker) current = marker[1].trim().toLowerCase();
      out.push(line);
      continue;
    }
    if (mode === 'character') {
      const own = name.toLowerCase() === main;
      if (own) changed = true;
      out.push(own ? m[2] : line);
      continue;
    }
    changed = true;
    if (current !== name.toLowerCase()) {
      out.push(`[${name}]`);
      current = name.toLowerCase();
    }
    out.push(m[2]);
  }
  return { text: out.join('\n'), changed };
}

/** Messages worth sending through Fix Formatting: anything with asterisk markup. */
export function needsFormattingFix(content: string): boolean {
  return /\*[^*\n]+\*/.test(content);
}

/** Rough characters per token; the same rate the app uses to estimate prompt size. */
const CHARS_PER_TOKEN = 3.8;
/** Room for the <message id="N"> tags around each message. */
export const MESSAGE_WRAP_CHARS = 40;

/**
 * How much text one request may hold when the model has to write it all back: 90% of the
 * model's output limit, and at least 1,000 characters below it (tokenizers differ). Rounded down.
 */
export function outputBudgetChars(maxOutputTokens: number): number {
  const full = maxOutputTokens * CHARS_PER_TOKEN;
  return Math.max(0, Math.floor(Math.min(full - 1000, Math.floor(maxOutputTokens * 0.9) * CHARS_PER_TOKEN)));
}

/**
 * Split items into groups that each stay within `budget`, in order. Items are never split:
 * one larger than the budget gets a group of its own.
 */
export function groupByBudget<T>(items: T[], size: (item: T) => number, budget: number): T[][] {
  const groups: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const item of items) {
    const s = size(item);
    if (current.length > 0 && used + s > budget) {
      groups.push(current);
      current = [];
      used = 0;
    }
    current.push(item);
    used += s;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}
