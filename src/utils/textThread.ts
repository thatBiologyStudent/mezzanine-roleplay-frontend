/**
 * Text-message thread format, as used by "phone" cards:
 *
 *   *✓✓ Read 14:21*
 *   **Brian Arceneaux 14:24**
 *   > Another echo?
 *
 *   > Second message under the same header.
 *
 * Headers name the sender and time, `> ` lines are the messages, lone `*italic*` lines are status
 * lines (read receipts, typing, "you waited 17 minutes").
 */

export type ThreadItem =
  | { kind: 'bubble'; sender: string; time: string; text: string }
  | { kind: 'meta'; text: string; strong?: boolean };

const HEADER = /^\s*\*\*([^*\n]+?)\*\*\s*$/;
const HEADER_TIME = /^(.+?)\s+(\d{1,2}:\d{2}(?:\s?[AP]M)?|\d+\s+\w+\s+ago|yesterday|today|just now)$/i;

/** A bold line is a sender header when it carries a time, or when a quoted message follows it. */
function readHeader(lines: string[], i: number): { sender: string; time: string } | null {
  const m = HEADER.exec(lines[i]);
  if (!m) return null;
  const label = m[1].trim();
  const timed = HEADER_TIME.exec(label);
  if (timed) return { sender: timed[1].trim(), time: timed[2].trim() };
  const next = lines.slice(i + 1).find((l) => l.trim());
  return next && QUOTE.test(next) ? { sender: label, time: '' } : null;
}
const META = /^\s*\*{1,3}([^*\n].*?)\*{1,3}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;

/**
 * A whole line that is a status, not a message, even without asterisks: dash-framed notes
 * ("—— you waited 1 hour ——") and bracketed phone events ("[typing…]", "(Missed call)").
 */
export function statusLine(text: string): string | null {
  const t = text.trim();
  if (/^[—–-]{1,3}\s*\S.*?\s*[—–-]{1,3}$/.test(t) && /[—–]|--/.test(t)) return t;
  const bracketed = /^[[(]\s*([^[\]()]{1,60}?)\s*[\])]$/.exec(t);
  if (
    bracketed &&
    /\b(typing|read|seen|delivered|sent|waited|missed|call|calling|voicemail|offline|online|left|joined|deleted|unread|no signal|signal|failed|blocked)\b/i.test(bracketed[1])
  ) {
    return bracketed[1];
  }
  if (/^(\S+\s+)?(is\s+)?typing\s*(…|\.{2,3})?$/i.test(t)) return t;
  return null;
}

export function parseTextThread(content: string): ThreadItem[] {
  const items: ThreadItem[] = [];
  let sender = '';
  let time = '';
  let open: { kind: 'bubble'; sender: string; time: string; text: string } | null = null;

  const close = () => {
    if (open && open.text.trim()) items.push({ ...open, text: open.text.trim() });
    open = null;
  };

  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const header = readHeader(lines, i);
    if (header) {
      close();
      sender = header.sender;
      time = header.time;
      continue;
    }
    if (!line.trim()) {
      // A blank line ends a message; the next quote under the same header is a new bubble.
      close();
      continue;
    }
    const quote = QUOTE.exec(line);
    const status = statusLine(quote ? quote[1] : line);
    if (status) {
      close();
      items.push({ kind: 'meta', text: status });
      continue;
    }
    if (quote) {
      if (!open) open = { kind: 'bubble', sender, time, text: '' };
      open.text += (open.text ? '\n' : '') + quote[1];
      continue;
    }
    const meta = META.exec(line);
    if (meta) {
      close();
      items.push({ kind: 'meta', text: meta[1].trim(), strong: /^\s*\*\*\*/.test(line) });
      continue;
    }
    // Plain text: part of the current sender's message, or narration outside the thread.
    if (sender) {
      if (!open) open = { kind: 'bubble', sender, time, text: '' };
      open.text += (open.text ? '\n' : '') + line.trim();
    } else {
      items.push({ kind: 'meta', text: line.trim() });
    }
  }
  close();
  return items;
}

/** True when a bubble's sender is the user (by persona name, case-insensitive, first name ok). */
export function isOwnSender(sender: string, userName: string): boolean {
  const a = sender.trim().toLowerCase();
  const b = userName.trim().toLowerCase();
  if (!a || !b) return false;
  return a === b || a === b.split(/\s+/)[0] || a === '{{user}}' || a === 'you';
}
