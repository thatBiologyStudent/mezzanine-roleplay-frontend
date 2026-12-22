import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArchiveBlob, readArchive, readArchiveStats, DAMAGED_BACKUP_MESSAGE } from './backupStream';

async function blobToText(blob: Blob): Promise<string> {
  return new TextDecoder('utf-8').decode(await blob.arrayBuffer());
}

function makeFile(text: string): File {
  return new File([text], 'backup.json', { type: 'application/json' });
}

test('buildArchiveBlob output is valid for plain JSON.parse', async () => {
  const blob = await buildArchiveBlob(
    { format: 'foliorp_backup_v1', exported_at: 123 },
    [
      { key: 'cards', rows: [{ id: 'a' }, { id: 'b' }] },
      { key: 'empty', rows: [] },
    ]
  );
  const text = await blobToText(blob);
  const parsed = JSON.parse(text);
  assert.equal(parsed.format, 'foliorp_backup_v1', 'format key should be present');
  assert.equal(parsed.exported_at, 123, 'exported_at should be present');
  assert.deepEqual(parsed.cards, [{ id: 'a' }, { id: 'b' }], 'cards should round-trip');
  assert.deepEqual(parsed.empty, [], 'empty list should be an empty array');
});

test('buildArchiveBlob skips undefined rows and keeps commas correct', async () => {
  const blob = await buildArchiveBlob(
    { format: 'x' },
    [{ key: 'items', rows: [{ id: 1 }, undefined, { id: 2 }, undefined] }]
  );
  const parsed = JSON.parse(await blobToText(blob));
  assert.deepEqual(parsed.items, [{ id: 1 }, { id: 2 }], 'undefined rows should be skipped');
});

test('buildArchiveBlob flushes large archives into multiple parts', async () => {
  const bigRow = { id: 'big', data: 'x'.repeat(5000) };
  const blob = await buildArchiveBlob(
    { format: 'x' },
    [{ key: 'items', rows: Array.from({ length: 10 }, () => bigRow) }],
    1024 // tiny flush limit to force multiple parts
  );
  assert.ok(blob.size > 1024, 'blob should be larger than the flush limit');
  const parsed = JSON.parse(await blobToText(blob));
  assert.equal(parsed.items.length, 10, 'all rows should be present');
});

test('readArchive handles pretty-printed JSON with whitespace', async () => {
  const text = JSON.stringify(
    { format: 'foliorp_backup_v1', cards: [{ id: 'a', name: 'A' }, { id: 'b' }] },
    null,
    2
  );
  const items: [string, unknown][] = [];
  const result = await readArchive(makeFile(text), (k, v) => {
    items.push([k, v]);
  });
  assert.equal(result.format, 'foliorp_backup_v1', 'format should be parsed');
  assert.equal(items.length, 2, 'two card items should be delivered');
  assert.equal(items[0][0], 'cards', 'key should be cards');
  assert.deepEqual(items[0][1], { id: 'a', name: 'A' }, 'first card should match');
});

test('readArchive handles a BOM at the start', async () => {
  const text = '﻿{"format":"x","cards":[{"id":"a"}]}';
  const items: unknown[] = [];
  const result = await readArchive(makeFile(text), (k, v) => {
    items.push(v);
  });
  assert.equal(result.format, 'x', 'format should be parsed despite BOM');
  assert.equal(items.length, 1, 'one item should be delivered');
});

test('readArchive handles empty arrays and arrays of primitives', async () => {
  const text = '{"format":"x","empty":[],"nums":[1,2,3],"strs":["a","b"]}';
  const items: [string, unknown][] = [];
  const result = await readArchive(makeFile(text), (k, v) => {
    items.push([k, v]);
  });
  assert.deepEqual(result.empty, undefined, 'empty array key should not appear in result');
  assert.equal(items.filter(([k]) => k === 'empty').length, 0, 'no items for empty array');
  assert.equal(items.filter(([k]) => k === 'nums').length, 3, 'three number items');
  assert.equal(items.filter(([k]) => k === 'strs').length, 2, 'two string items');
});

test('readArchive handles nested objects and arrays inside elements', async () => {
  const text = '{"format":"x","cards":[{"id":"a","lorebook":[{"k":"v"}],"nested":{"deep":[1,2,{ "x": "y" }]}}]}';
  const items: unknown[] = [];
  await readArchive(makeFile(text), (k, v) => {
    items.push(v);
  });
  assert.equal(items.length, 1, 'one card item');
  const card = items[0] as Record<string, unknown>;
  assert.equal(card.id, 'a', 'card id should match');
  assert.deepEqual(card.nested, { deep: [1, 2, { x: 'y' }] }, 'nested structure should match');
});

test('readArchive handles tricky strings with escapes and braces', async () => {
  const tricky = '"}]\\\\\\"';
  const text = JSON.stringify({ format: 'x', cards: [{ id: 'a', note: tricky }] });
  const items: unknown[] = [];
  await readArchive(makeFile(text), (k, v) => {
    items.push(v);
  });
  const card = items[0] as Record<string, unknown>;
  assert.equal(card.note, tricky, 'tricky string should round-trip');
});

test('readArchive handles UTF-8 characters split across tiny slices', async () => {
  const text = JSON.stringify({
    format: 'x',
    cards: [{ id: 'a', emoji: '🎭😀', umlauts: 'äöüß', mixed: 'héllo wörld 🎭' }],
  });
  const file = makeFile(text);
  for (const sliceSize of [1, 2, 3, 7]) {
    const items: unknown[] = [];
    await readArchive(file, (k, v) => {
      items.push(v);
    }, sliceSize);
    const card = items[0] as Record<string, unknown>;
    assert.equal(card.emoji, '🎭😀', `emoji should survive slice size ${sliceSize}`);
    assert.equal(card.umlauts, 'äöüß', `umlauts should survive slice size ${sliceSize}`);
    assert.equal(card.mixed, 'héllo wörld 🎭', `mixed text should survive slice size ${sliceSize}`);
  }
});

test('readArchive throws on a cut-off file', async () => {
  const text = '{"format":"x","cards":[{"id":"a"';
  await assert.rejects(
    readArchive(makeFile(text), () => {}),
    (err: Error) => err.message === DAMAGED_BACKUP_MESSAGE,
    'cut-off file should throw the damaged message'
  );
});

test('readArchive throws on trailing garbage after the closing brace', async () => {
  const text = '{"format":"x"} extra';
  await assert.rejects(
    readArchive(makeFile(text), () => {}),
    (err: Error) => err.message === DAMAGED_BACKUP_MESSAGE,
    'trailing garbage should throw'
  );
});

test('readArchive throws on invalid JSON inside an element', async () => {
  const text = '{"format":"x","cards":[{invalid}]}';
  await assert.rejects(
    readArchive(makeFile(text), () => {}),
    (err: Error) => err.message === DAMAGED_BACKUP_MESSAGE,
    'invalid element JSON should throw'
  );
});

test('round trip: buildArchiveBlob then readArchive preserves data', async () => {
  const head = { format: 'foliorp_backup_v1', exported_at: 42, settings: { theme: 'dark' } };
  const lists = [
    { key: 'cards', rows: [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob 🎭' }] },
    { key: 'empty', rows: [] as unknown[] },
    { key: 'nums', rows: [1, 2, 3] },
  ];
  const blob = await buildArchiveBlob(head, lists, 64); // tiny flush limit
  const items: [string, unknown][] = [];
  const result = await readArchive(blob, (k, v) => {
    items.push([k, v]);
  }, 7); // tiny slice size

  assert.equal(result.format, 'foliorp_backup_v1', 'format should match');
  assert.equal(result.exported_at, 42, 'exported_at should match');
  assert.deepEqual(result.settings, { theme: 'dark' }, 'settings should match');

  const cards = items.filter(([k]) => k === 'cards').map(([, v]) => v);
  assert.deepEqual(cards, [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob 🎭' }], 'cards should match');

  const nums = items.filter(([k]) => k === 'nums').map(([, v]) => v);
  assert.deepEqual(nums, [1, 2, 3], 'nums should match');

  assert.equal(items.filter(([k]) => k === 'empty').length, 0, 'no items for empty list');
});

test('readArchive handles an element larger than one slice', async () => {
  const bigData = 'x'.repeat(10000);
  const text = JSON.stringify({ format: 'x', cards: [{ id: 'big', data: bigData }] });
  const items: unknown[] = [];
  await readArchive(makeFile(text), (k, v) => {
    items.push(v);
  }, 128); // small slices force the element to span many
  const card = items[0] as Record<string, unknown>;
  assert.equal(card.data, bigData, 'large element should survive small slices');
});

test('readArchive keeps the decode buffer bounded by the slice size', async () => {
  const sliceSize = 1024;
  const manyRows = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, data: 'x'.repeat(50) }));
  const bigRow = { id: 'big', data: 'y'.repeat(256 * 1024) }; // 256x the slice size
  const blob = await buildArchiveBlob(
    { format: 'foliorp_backup_v1' },
    [{ key: 'items', rows: [...manyRows, bigRow] }],
    512
  );

  let count = 0;
  await readArchive(blob, () => {
    count++;
  }, sliceSize);

  assert.equal(count, manyRows.length + 1, 'every element should be delivered');
  assert.ok(
    readArchiveStats.maxBufferLength <= sliceSize + 64,
    `buffer should stay within one slice plus a small constant; got ${readArchiveStats.maxBufferLength} with slice size ${sliceSize}`
  );
});

test('readArchive buffer stays bounded with tiny slices and UTF-8 content', async () => {
  const sliceSize = 7;
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: `u${i}`,
    text: `Zeile "${i}" \\ {[ü😀`.repeat(30),
  }));
  const blob = await buildArchiveBlob({ format: 'x' }, [{ key: 'items', rows }], 64);

  let count = 0;
  await readArchive(blob, () => {
    count++;
  }, sliceSize);

  assert.equal(count, rows.length, 'every element should be delivered');
  assert.ok(
    readArchiveStats.maxBufferLength <= sliceSize + 64,
    `buffer should stay within one slice plus a small constant; got ${readArchiveStats.maxBufferLength} with slice size ${sliceSize}`
  );
});
