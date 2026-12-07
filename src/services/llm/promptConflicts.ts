import type { StoryCard } from '../../types';
import { completeText, parseModelJson } from './client';

/** A formatting instruction in a card that fights the app's formatting rules. */
export interface PromptConflict {
  /** Field key: a StoryCard text field, or `lore:<entry id>`. */
  field: string;
  /** Exact text from the field, removed as a whole. */
  quote: string;
  reason: string;
}

const CARD_FIELDS: Array<{ key: keyof StoryCard; label: string }> = [
  { key: 'system_prompt', label: 'System Prompt' },
  { key: 'post_history_instructions', label: 'Final Instructions' },
  { key: 'description', label: 'Description' },
  { key: 'personality', label: 'Personality' },
  { key: 'scenario', label: 'Scenario' },
];

/** The card's instruction-bearing texts: prompt fields, then enabled lorebook entries. */
export function conflictFields(card: StoryCard): Array<{ key: string; label: string; text: string }> {
  const fields = CARD_FIELDS.map(({ key, label }) => ({ key: String(key), label, text: String(card[key] ?? '') }));
  const lore = (card.lorebook ?? [])
    .filter((e) => e.enabled && e.content.trim())
    .map((e) => ({ key: `lore:${e.id}`, label: `Lorebook: ${e.name || e.keys.slice(0, 2).join(', ') || e.id}`, text: e.content }));
  return [...fields, ...lore].filter((f) => f.text.trim());
}

export function conflictFieldLabel(card: StoryCard, key: string): string {
  return conflictFields(card).find((f) => f.key === key)?.label ?? key;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Find a quote in the text, tolerating differences in whitespace. Returns the exact span. */
export function locateQuote(text: string, quote: string): string | null {
  const q = quote.trim();
  if (!q) return null;
  if (text.includes(q)) return q;
  const parts = q.split(/\s+/).map(escapeRegex);
  const m = new RegExp(parts.join('\\s+')).exec(text);
  return m ? m[0] : null;
}

/** Remove a quote and tidy what is left (no stray blank runs or dangling spaces). */
export function removeQuote(text: string, quote: string): string {
  const span = locateQuote(text, quote);
  if (!span) return text;
  return text
    .replace(span, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \t]*\n+/, '')
    .trimEnd();
}

/** The card with the chosen conflicts removed from their fields. */
export function removeConflicts(card: StoryCard, conflicts: PromptConflict[]): StoryCard {
  let next: StoryCard = { ...card, lorebook: card.lorebook.map((e) => ({ ...e })) };
  for (const c of conflicts) {
    if (c.field.startsWith('lore:')) {
      const id = c.field.slice(5);
      next = {
        ...next,
        lorebook: next.lorebook.map((e) => (e.id === id ? { ...e, content: removeQuote(e.content, c.quote) } : e)),
      };
    } else {
      const key = c.field as keyof StoryCard;
      const value = next[key];
      if (typeof value === 'string') next = { ...next, [key]: removeQuote(value, c.quote) };
    }
  }
  return next;
}

export const PROMPT_CONFLICT_SYSTEM = `You review a roleplay character card before it is used in an app. The app adds its own Formatting Rules (below) to every prompt and they must win. Find instructions in the card that tell the model to format its replies differently: how narration, actions, thoughts or dialogue are marked (asterisks, quotes, backticks, code blocks, bold, italics), speaker name labels, headings, response templates, or rules that say to apply a different style "strictly". Instructions that agree with the Formatting Rules are not conflicts. Story content, character facts, tone, pacing, length and rules about what to write are not conflicts, even inside a formatting block.

Quote each conflicting instruction exactly as it appears, so it can be removed by search: a whole sentence, a whole bullet line, or a whole block (heading plus its lines) when everything in the block is formatting that conflicts. Never quote text that should stay.

Answer only with JSON: {"conflicts":[{"field":"<field key>","quote":"<exact text>","reason":"<short: what it says vs. the rule>"}]}. Use {"conflicts":[]} when there are none.`;

/** Ask a model which instructions in the card conflict with the formatting rules. */
export async function findPromptConflicts(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  card: StoryCard;
  rules: string;
  signal?: AbortSignal;
}): Promise<PromptConflict[]> {
  const fields = conflictFields(params.card);
  if (fields.length === 0 || !params.rules.trim()) return [];
  const body = fields.map((f) => `<field key="${f.key}" label="${f.label}">\n${f.text}\n</field>`).join('\n\n');
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    messages: [
      { role: 'system', content: PROMPT_CONFLICT_SYSTEM },
      { role: 'user', content: `# Formatting Rules\n${params.rules.trim()}\n\n# Card: ${params.card.name}\n${body}` },
    ],
    temperature: 0.1,
    maxTokens: 3000,
    signal: params.signal,
    timeoutMs: 180000,
  });
  return verifyConflicts(params.card, parseModelJson<{ conflicts?: unknown }>(raw).conflicts);
}

/** Keep only conflicts whose quote really is in the named field (models paraphrase sometimes). */
export function verifyConflicts(card: StoryCard, list: unknown): PromptConflict[] {
  if (!Array.isArray(list)) return [];
  const texts = new Map(conflictFields(card).map((f) => [f.key, f.text]));
  const seen = new Set<string>();
  const out: PromptConflict[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const { field, quote, reason } = item as Record<string, unknown>;
    if (typeof field !== 'string' || typeof quote !== 'string') continue;
    const text = texts.get(field);
    const span = text ? locateQuote(text, quote) : null;
    if (!span || seen.has(`${field}\n${span}`)) continue;
    seen.add(`${field}\n${span}`);
    out.push({ field, quote: span, reason: typeof reason === 'string' ? reason : '' });
  }
  return out;
}
