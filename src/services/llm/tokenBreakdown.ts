import { estimateTokens, type OpenAIMessage } from './logic';

export interface BreakdownRow {
  label: string;
  tokens: number;
  /** Prompt parts are grouped: system sections, chat history, instructions after the history. */
  group: 'prompt' | 'history' | 'after';
}

/**
 * Where the prompt behind a reply spent its tokens: each `#`/`##` section of the system prompt,
 * the chat history, and anything placed after the history. Estimates (~3.8 characters a token).
 */
export function promptBreakdown(messages: OpenAIMessage[]): BreakdownRow[] {
  const rows: BreakdownRow[] = [];
  const lastChat = messages.reduce((idx, m, i) => (m.role === 'system' ? idx : i), -1);
  const firstChat = messages.findIndex((m) => m.role !== 'system');
  let historyTokens = 0;
  let historyCount = 0;

  messages.forEach((m, i) => {
    const inHistory = firstChat >= 0 && i >= firstChat && i <= lastChat;
    if (m.role === 'system') {
      const group: BreakdownRow['group'] = firstChat >= 0 && i > lastChat ? 'after' : inHistory ? 'history' : 'prompt';
      if (group === 'history') {
        rows.push({ label: 'Note inside the history', tokens: 4 + estimateTokens(m.content), group: 'history' });
        return;
      }
      for (const section of splitSections(m.content)) {
        rows.push({ label: group === 'after' ? `After history: ${section.title}` : section.title, tokens: section.tokens, group });
      }
      return;
    }
    historyTokens += 4 + estimateTokens(m.content);
    historyCount += 1;
  });

  if (historyCount > 0) {
    const insertAt = rows.findIndex((r) => r.group !== 'prompt');
    const row: BreakdownRow = {
      label: `Chat history (${historyCount} message${historyCount === 1 ? '' : 's'})`,
      tokens: historyTokens,
      group: 'history',
    };
    if (insertAt < 0) rows.push(row);
    else rows.splice(insertAt, 0, row);
  }
  return rows.filter((r) => r.tokens > 0);
}

function splitSections(content: string): Array<{ title: string; tokens: number }> {
  const out: Array<{ title: string; text: string }> = [];
  let current = { title: 'Main prompt', text: '' };
  for (const line of content.split('\n')) {
    const heading = /^#{1,3}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      if (current.text.trim()) out.push(current);
      current = { title: heading[1].replace(/[*_`]/g, '').trim().slice(0, 60), text: '' };
    } else {
      current.text += `${line}\n`;
    }
  }
  if (current.text.trim()) out.push(current);
  // Repeated headings (one per lore entry, say) read better as one row.
  const merged = new Map<string, number>();
  for (const s of out) merged.set(s.title, (merged.get(s.title) ?? 0) + estimateTokens(s.text));
  return [...merged].map(([title, tokens]) => ({ title, tokens }));
}
