/**
 * Banned words and phrases: a user list (one per line, optional "— note", `*` = any word ending),
 * shown to the model near the end of the prompt and checked after each reply.
 */

export interface BannedEntry {
  /** As the user wrote it, e.g. "arithmetic*". */
  phrase: string;
  /** Why it is banned or what to use instead; optional. */
  note?: string;
  regex: RegExp;
}

export interface BannedHit {
  phrase: string;
  /** The text that matched. */
  match: string;
  index: number;
}

const NOTE_SPLIT = /\s+(?:—|–|--|-)\s+/;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Parse the settings text. Blank lines and lines starting with # are skipped. */
export function parseBannedList(text: string | undefined): BannedEntry[] {
  const entries: BannedEntry[] = [];
  const seen = new Set<string>();
  for (const raw of (text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [phrasePart, ...noteParts] = line.split(NOTE_SPLIT);
    const phrase = phrasePart.trim().replace(/^["']|["']$/g, '');
    if (!phrase.replace(/\*/g, '').trim() || seen.has(phrase.toLowerCase())) continue;
    seen.add(phrase.toLowerCase());
    const body = phrase
      .split('*')
      .map((part) => escapeRegex(part).replace(/\s+/g, '\\s+'))
      .join("[\\p{L}\\p{N}'’-]*");
    const regex = new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
    const note = noteParts.join(' - ').trim();
    entries.push({ phrase, note: note || undefined, regex });
  }
  return entries;
}

/** Every banned match in the text, in order. */
export function findBannedHits(text: string, entries: BannedEntry[]): BannedHit[] {
  const hits: BannedHit[] = [];
  for (const entry of entries) {
    entry.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = entry.regex.exec(text)) !== null) {
      if (m[0].length === 0) {
        entry.regex.lastIndex++;
        continue;
      }
      hits.push({ phrase: entry.phrase, match: m[0], index: m.index });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

/** The prompt section; empty when the list is empty. */
export function bannedPromptSection(entries: BannedEntry[]): string {
  if (entries.length === 0) return '';
  const lines = entries.map((e) => `- ${e.phrase}${e.note ? ` (${e.note})` : ''}`);
  return [
    'Never use these words or phrases, in narration or dialogue (* stands for any word ending). Rephrase instead:',
    ...lines,
  ].join('\n');
}

/** Sentence boundaries: end punctuation (plus closing quotes/asterisks) followed by space, or a newline. */
const SENTENCE_END = /[.!?…]+["'”’*)\]]*(?=\s)|\n/g;

/** [start, end) spans of the sentences holding the hits, merged where they touch. */
export function sentenceSpans(text: string, hits: BannedHit[]): Array<[number, number]> {
  const ends: number[] = [];
  SENTENCE_END.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTENCE_END.exec(text)) !== null) ends.push(m.index + m[0].length);
  const spans: Array<[number, number]> = [];
  for (const hit of hits) {
    let start = 0;
    let end = text.length;
    for (const e of ends) {
      if (e <= hit.index) start = e;
      else if (e >= hit.index + hit.match.length) {
        end = e;
        break;
      }
    }
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && text[end - 1] === '\n') end--;
    const last = spans[spans.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else spans.push([start, end]);
  }
  return spans;
}

/** Read the model's rewritten sentences: a JSON array of strings, or numbered lines. */
export function parseRewrites(output: string, count: number): string[] | null {
  const cleaned = output.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try {
    const arr = JSON.parse(cleaned.slice(cleaned.indexOf('['), cleaned.lastIndexOf(']') + 1));
    if (Array.isArray(arr) && arr.length === count && arr.every((s) => typeof s === 'string')) return arr;
  } catch {
    /* fall through to numbered lines */
  }
  const lines = cleaned
    .split('\n')
    .map((l) => /^\s*(\d+)[.)]\s*(.*)$/.exec(l))
    .filter((x): x is RegExpExecArray => x !== null)
    .map((x) => x[2].trim());
  return lines.length === count ? lines : null;
}

/** Put the rewritten sentences back in place of the spans. */
export function replaceSpans(text: string, spans: Array<[number, number]>, rewrites: string[]): string {
  let out = text;
  for (let i = spans.length - 1; i >= 0; i--) {
    const [s, e] = spans[i];
    out = out.slice(0, s) + rewrites[i] + out.slice(e);
  }
  return out;
}

export function rewriteMessages(
  sentences: string[],
  entries: BannedEntry[]
): Array<{ role: 'system' | 'user'; content: string }> {
  return [
    {
      role: 'system',
      content:
        'You edit roleplay prose. Rewrite each sentence so it no longer uses any banned word or phrase. ' +
        'Keep the meaning, tone, tense, point of view and length. Keep all markup exactly as it is: ' +
        '*asterisks*, "quotes", [speaker names], {{macros}}. Change as few words as possible. ' +
        `Reply with ONLY a JSON array of ${sentences.length} strings, one per sentence, in the same order.\n\n` +
        bannedPromptSection(entries),
    },
    { role: 'user', content: JSON.stringify(sentences, null, 1) },
  ];
}

export interface BannedCheckResult {
  text: string;
  /** Sentences rewritten. */
  fixed: number;
  /** Phrases still in the text afterwards. */
  remaining: string[];
}

/**
 * Check a reply. In fix mode, rewrite only the offending sentences with `complete` (one retry);
 * whatever is left is returned in `remaining`.
 */
export async function enforceBannedPhrases(params: {
  text: string;
  entries: BannedEntry[];
  mode: 'fix' | 'mark';
  complete: (messages: Array<{ role: 'system' | 'user'; content: string }>) => Promise<string>;
}): Promise<BannedCheckResult> {
  let text = params.text;
  let fixed = 0;
  let hits = findBannedHits(text, params.entries);
  if (params.mode === 'fix') {
    for (let attempt = 0; attempt < 2 && hits.length > 0; attempt++) {
      const spans = sentenceSpans(text, hits);
      const sentences = spans.map(([s, e]) => text.slice(s, e));
      const rewrites = parseRewrites(await params.complete(rewriteMessages(sentences, params.entries)), spans.length);
      if (!rewrites) continue;
      text = replaceSpans(text, spans, rewrites);
      fixed += spans.length;
      hits = findBannedHits(text, params.entries);
    }
  }
  return { text, fixed, remaining: [...new Set(hits.map((h) => h.match.toLowerCase()))] };
}
