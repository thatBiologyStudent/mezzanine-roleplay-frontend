/**
 * Streaming backup archive reader/writer.
 *
 * `buildArchiveBlob` writes a JSON object piece by piece into an array of Blob
 * parts, so no single string ever holds the whole archive. `readArchive` reads
 * a Blob in fixed-size slices, finds the top-level keys, and hands each element
 * of a top-level array to `onItem` after parsing it on its own. Both keep the
 * `foliorp_backup_v1` file format: one JSON object.
 *
 * Reading never keeps consumed text: every refill drops everything before the
 * current position first, so the decode buffer stays within one slice plus a
 * small remainder no matter how large the file or a single element is. All
 * scanners therefore never hold an index across a refill — they re-read
 * `state.pos` after every `ensure`, and compaction preserves the character at
 * `state.pos` (it becomes index 0).
 */

export const DAMAGED_BACKUP_MESSAGE = 'The backup file is damaged or incomplete.';

const DEFAULT_SLICE_SIZE = 4 * 1024 * 1024; // 4 MB
const DEFAULT_FLUSH_LIMIT = 4 * 1024 * 1024; // 4 MB

/**
 * Write a backup archive as a Blob without building one big string.
 *
 * `head` holds the non-array top-level values (format, exported_at, settings).
 * `lists` holds the array-valued keys with their rows. Rows that are `undefined`
 * are skipped. Whenever about `flushLimit` characters have collected, they are
 * turned into a Blob part and the string is dropped.
 */
export async function buildArchiveBlob(
  head: Record<string, unknown>,
  lists: { key: string; rows: AsyncIterable<unknown> | Iterable<unknown> }[],
  flushLimit: number = DEFAULT_FLUSH_LIMIT
): Promise<Blob> {
  const parts: Blob[] = [];
  let buffer = '';

  const flush = () => {
    if (buffer.length > 0) {
      parts.push(new Blob([buffer]));
      buffer = '';
    }
  };

  const append = (text: string) => {
    if (text.length === 0) return;
    buffer += text;
    if (buffer.length >= flushLimit) flush();
  };

  const appendJson = (value: unknown) => {
    const text = JSON.stringify(value);
    append(text === undefined ? 'null' : text);
  };

  append('{');
  let firstKey = true;

  for (const [key, value] of Object.entries(head)) {
    if (!firstKey) append(',');
    firstKey = false;
    append('\n"');
    append(key.replace(/\\/g, '\\\\').replace(/"/g, '\\"'));
    append('": ');
    appendJson(value);
  }

  for (const { key, rows } of lists) {
    if (!firstKey) append(',');
    firstKey = false;
    append('\n"');
    append(key.replace(/\\/g, '\\\\').replace(/"/g, '\\"'));
    append('": [');
    let firstRow = true;
    for await (const row of rows) {
      if (row === undefined) continue;
      if (!firstRow) append(',');
      firstRow = false;
      append('\n  ');
      appendJson(row);
    }
    if (!firstRow) append('\n');
    append(']');
  }

  append('\n}');
  flush();

  return new Blob(parts, { type: 'application/json' });
}

/** Test hook: largest decode-buffer length observed during the last readArchive call. */
export const readArchiveStats = { maxBufferLength: 0 };

interface SliceReader {
  buffer: string;
  pos: number;
  eof: boolean;
  blob: Blob;
  offset: number;
  sliceSize: number;
  decoder: TextDecoder;
}

// Module-level regexes, one per scanning case. Every exec resets lastIndex
// from state.pos immediately before use with no await in between, so scanners
// never share stale state and concurrent readers cannot interfere.
const STRUCT_RE = /["\[\]{}]/g; // structural characters outside strings
const STRING_RE = /["\\]/g; // inside strings: closing quote or escape
const LITERAL_END_RE = /[,}\] \t\n\r]/g; // end of a number or literal

function damaged(): Error {
  return new Error(DAMAGED_BACKUP_MESSAGE);
}

/**
 * Decode the next slice into the buffer. Everything already consumed is dropped
 * first, so the buffer never grows past one slice plus the unconsumed remainder
 * (which ensure() keeps smaller than the requested character count).
 */
async function fillMore(s: SliceReader): Promise<void> {
  if (s.eof) return;
  if (s.pos > 0) {
    s.buffer = s.buffer.slice(s.pos);
    s.pos = 0;
  }
  if (s.offset >= s.blob.size) {
    s.buffer += s.decoder.decode();
    s.eof = true;
  } else {
    const end = Math.min(s.offset + s.sliceSize, s.blob.size);
    const bytes = new Uint8Array(await s.blob.slice(s.offset, end).arrayBuffer());
    s.offset = end;
    s.buffer += s.decoder.decode(bytes, { stream: true });
  }
  if (s.buffer.length > readArchiveStats.maxBufferLength) {
    readArchiveStats.maxBufferLength = s.buffer.length;
  }
}

async function ensure(s: SliceReader, n: number): Promise<void> {
  while (s.buffer.length - s.pos < n && !s.eof) {
    await fillMore(s);
  }
}

async function skipWhitespace(s: SliceReader): Promise<void> {
  for (;;) {
    await ensure(s, 1);
    if (s.pos >= s.buffer.length) return;
    const ch = s.buffer[s.pos];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      s.pos++;
    } else {
      return;
    }
  }
}

/**
 * Scan one JSON value starting at s.pos and return its raw text.
 * Advances s.pos past the value. Handles strings (with escapes), nested
 * objects/arrays, numbers, and literals.
 */
async function scanValueRaw(s: SliceReader): Promise<string> {
  await ensure(s, 1);
  if (s.pos >= s.buffer.length) throw damaged();
  const ch = s.buffer[s.pos];

  if (ch === '"') {
    return scanStringRaw(s);
  }

  if (ch === '{' || ch === '[') {
    return scanCompositeRaw(s);
  }

  // Number or literal: jump to the next delimiter instead of reading bytes.
  const parts: string[] = [];
  for (;;) {
    await ensure(s, 1);
    if (s.pos >= s.buffer.length) break;
    LITERAL_END_RE.lastIndex = s.pos;
    const m = LITERAL_END_RE.exec(s.buffer);
    if (m === null) {
      // No delimiter until the end of the buffer: consume it all so the next
      // refill drops it.
      parts.push(s.buffer.slice(s.pos));
      s.pos = s.buffer.length;
      continue;
    }
    if (m.index > s.pos) {
      parts.push(s.buffer.slice(s.pos, m.index));
      s.pos = m.index;
    }
    break; // delimiter found; leave it for the caller
  }
  if (parts.length === 0) throw damaged();
  return parts.join('');
}

/** Scan a string starting at s.pos (pointing at "), return raw text including quotes. */
async function scanStringRaw(s: SliceReader): Promise<string> {
  await ensure(s, 1);
  if (s.pos >= s.buffer.length || s.buffer[s.pos] !== '"') throw damaged();
  const parts: string[] = ['"'];
  s.pos++;

  for (;;) {
    await ensure(s, 1);
    if (s.pos >= s.buffer.length) throw damaged();

    STRING_RE.lastIndex = s.pos;
    const m = STRING_RE.exec(s.buffer);
    if (m === null) {
      // No quote or backslash until the end of the buffer: consume all of it
      // so the next refill drops the consumed text.
      parts.push(s.buffer.slice(s.pos));
      s.pos = s.buffer.length;
      continue;
    }
    if (m.index > s.pos) {
      parts.push(s.buffer.slice(s.pos, m.index));
      s.pos = m.index;
    }

    if (s.buffer[s.pos] === '\\') {
      await ensure(s, 2);
      if (s.pos + 1 >= s.buffer.length) throw damaged();
      parts.push(s.buffer.slice(s.pos, s.pos + 2));
      s.pos += 2;
    } else {
      parts.push('"');
      s.pos++;
      return parts.join('');
    }
  }
}

/**
 * Scan a composite value ({ or [) starting at s.pos, return raw text.
 * Depth is counted over both bracket kinds; strings are skipped whole, so
 * braces inside strings never affect the count.
 */
async function scanCompositeRaw(s: SliceReader): Promise<string> {
  const parts: string[] = [];
  let depth = 0;

  for (;;) {
    await ensure(s, 1);
    if (s.pos >= s.buffer.length) throw damaged();

    STRUCT_RE.lastIndex = s.pos;
    const m = STRUCT_RE.exec(s.buffer);
    if (m === null) {
      // No structural character until the end of the buffer: consume it all
      // so the next refill drops the consumed text.
      parts.push(s.buffer.slice(s.pos));
      s.pos = s.buffer.length;
      continue;
    }
    if (m.index > s.pos) {
      parts.push(s.buffer.slice(s.pos, m.index));
      s.pos = m.index;
    }

    const ch = s.buffer[s.pos];
    if (ch === '"') {
      parts.push(await scanStringRaw(s));
    } else if (ch === '{' || ch === '[') {
      depth++;
      parts.push(ch);
      s.pos++;
    } else {
      depth--;
      parts.push(ch);
      s.pos++;
      if (depth === 0) return parts.join('');
    }
  }
}

/**
 * Read a backup archive Blob in slices of `sliceSize` bytes and parse it
 * incrementally.
 *
 * For each top-level key whose value is an array, `onItem` is called once per
 * element (each element parsed on its own). Other top-level values are
 * returned in the resulting object. Throws a plain-words error when the file
 * is damaged or cut off.
 */
export async function readArchive(
  file: Blob,
  onItem: (key: string, item: unknown) => void | Promise<void>,
  sliceSize: number = DEFAULT_SLICE_SIZE
): Promise<Record<string, unknown>> {
  readArchiveStats.maxBufferLength = 0;
  const state: SliceReader = {
    buffer: '',
    pos: 0,
    eof: false,
    blob: file,
    offset: 0,
    sliceSize: Math.max(1, sliceSize),
    decoder: new TextDecoder('utf-8'),
  };

  const result: Record<string, unknown> = {};

  // Skip a UTF-8 BOM if one survived decoding (TextDecoder strips a leading
  // BOM by default; this covers the case where it arrived split across slices).
  await ensure(state, 1);
  if (state.pos < state.buffer.length && state.buffer.charCodeAt(state.pos) === 0xfeff) {
    state.pos++;
  }

  await skipWhitespace(state);
  await ensure(state, 1);
  if (state.buffer[state.pos] !== '{') throw damaged();
  state.pos++;

  await skipWhitespace(state);
  await ensure(state, 1);

  if (state.pos < state.buffer.length && state.buffer[state.pos] === '}') {
    state.pos++;
  } else {
    for (;;) {
      // Key: scan the raw string and let JSON.parse decode it. scanStringRaw
      // never holds an index across a refill, so buffer compaction is safe.
      const keyRaw = await scanStringRaw(state);
      let key: unknown;
      try {
        key = JSON.parse(keyRaw);
      } catch {
        throw damaged();
      }
      if (typeof key !== 'string') throw damaged();

      await skipWhitespace(state);
      await ensure(state, 1);
      if (state.buffer[state.pos] !== ':') throw damaged();
      state.pos++;

      await skipWhitespace(state);
      await ensure(state, 1);
      if (state.pos >= state.buffer.length) throw damaged();

      if (state.buffer[state.pos] === '[') {
        // Top-level array: hand each element to onItem.
        state.pos++;
        await skipWhitespace(state);
        await ensure(state, 1);

        if (state.pos < state.buffer.length && state.buffer[state.pos] === ']') {
          state.pos++; // empty array: no onItem calls
        } else {
          for (;;) {
            const raw = await scanValueRaw(state);
            let item: unknown;
            try {
              item = JSON.parse(raw);
            } catch {
              throw damaged();
            }
            await onItem(key, item);

            await skipWhitespace(state);
            await ensure(state, 1);
            if (state.pos >= state.buffer.length) throw damaged();
            const sep = state.buffer[state.pos];
            if (sep === ',') {
              state.pos++;
              await skipWhitespace(state);
              await ensure(state, 1);
              continue;
            }
            if (sep === ']') {
              state.pos++;
              break;
            }
            throw damaged();
          }
        }
      } else {
        // Non-array top-level value: collect it in the result object.
        const raw = await scanValueRaw(state);
        let value: unknown;
        try {
          value = JSON.parse(raw);
        } catch {
          throw damaged();
        }
        result[key] = value;
      }

      await skipWhitespace(state);
      await ensure(state, 1);
      if (state.pos >= state.buffer.length) throw damaged();
      const sep = state.buffer[state.pos];
      if (sep === ',') {
        state.pos++;
        await skipWhitespace(state);
        await ensure(state, 1);
        continue;
      }
      if (sep === '}') {
        state.pos++;
        break;
      }
      throw damaged();
    }
  }

  // Only whitespace may follow the closing brace.
  await skipWhitespace(state);
  await ensure(state, 1);
  if (state.pos < state.buffer.length) throw damaged();

  return result;
}
