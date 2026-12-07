import type { OpenAIMessage } from './logic';

/** The exact request behind a reply, kept so it can be inspected ("why did it do that?"). */
export interface SentPrompt {
  messageId: string;
  model: string;
  host: string;
  sentAt: number;
  params: Record<string, unknown>;
  messages: OpenAIMessage[];
}

const KEY = 'mezzanine.sent_prompts';
const KEEP = 12;

function load(): SentPrompt[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const list = raw ? (JSON.parse(raw) as SentPrompt[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

let cache: SentPrompt[] | null = null;

/** Remember the request for a reply; only the most recent few are kept (on this device). */
export function recordSentPrompt(entry: SentPrompt): void {
  const list = (cache ??= load()).filter((p) => p.messageId !== entry.messageId);
  list.push(entry);
  cache = list.slice(-KEEP);
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // Storage full or unavailable: the in-memory copy still works this session.
  }
}

export function getSentPrompt(messageId: string): SentPrompt | undefined {
  return (cache ??= load()).find((p) => p.messageId === messageId);
}

/** The request as readable text: one block per message, with its role. */
export function sentPromptText(p: SentPrompt): string {
  const head = `Model: ${p.model} @ ${p.host}\nSent: ${new Date(p.sentAt).toLocaleString()}\nParameters: ${JSON.stringify(p.params)}`;
  const body = p.messages.map((m, i) => `===== ${i + 1}. ${m.role.toUpperCase()} =====\n${m.content}`).join('\n\n');
  return `${head}\n\n${body}`;
}
