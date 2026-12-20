import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db';
import { buildExportCard } from './backup';
import type { Lorebook, LorebookEntry, StoryCard } from '../types';

const entry = (id: string): LorebookEntry => ({ id, keys: [id], content: `content-${id}`, enabled: true });

const makeCard = (id: string, extra: Partial<StoryCard> = {}): StoryCard =>
  ({
    id,
    type: 'character',
    name: id,
    description: '',
    personality: '',
    scenario: '',
    first_message: '',
    mes_example: '',
    system_prompt: '',
    visual_tags: '',
    lorebook: [],
    npcs: [],
    tags: [],
    created_at: 0,
    updated_at: 0,
    ...extra,
  }) as StoryCard;

const makeBook = (id: string, entryIds: string[]): Lorebook => ({
  id,
  name: id,
  description: '',
  entries: entryIds.map(entry),
  created_at: 0,
  updated_at: 0,
});

test('buildExportCard returns the card unchanged when nothing is linked', async () => {
  const card = makeCard('exp-plain', { lorebook: [entry('own')] });
  assert.equal(await buildExportCard(card), card);
});

test('buildExportCard merges linked standalone lorebook and linked card entries, deduped by entry id', async () => {
  const book = makeBook('exp-book', ['book-1', 'shared']);
  const linked = makeCard('exp-linked', { lorebook: [entry('card-1'), entry('shared')] });
  const card = makeCard('exp-main', {
    lorebook: [entry('own'), entry('shared')],
    linked_lorebook_ids: ['exp-book'],
    linked_card_ids: ['exp-linked'],
  });
  await db.lorebooks.put(book);
  await db.cards.put(linked);
  try {
    const exported = await buildExportCard(card);
    assert.deepEqual(
      exported.lorebook.map((e) => e.id),
      ['own', 'shared', 'book-1', 'card-1']
    );
  } finally {
    await db.lorebooks.delete('exp-book');
    await db.cards.delete('exp-linked');
  }
});

test('buildExportCard skips missing linked cards and self-references', async () => {
  const card = makeCard('exp-main2', {
    lorebook: [entry('own')],
    linked_card_ids: ['exp-main2', 'exp-gone'],
  });
  const exported = await buildExportCard(card);
  assert.deepEqual(exported.lorebook.map((e) => e.id), ['own']);
});

test('buildExportCard follows direct links only: no transitive merge', async () => {
  const c = makeCard('exp-c', { lorebook: [entry('c-1')] });
  const a = makeCard('exp-a', { lorebook: [entry('a-1')], linked_card_ids: ['exp-c'] });
  const b = makeCard('exp-b', { lorebook: [entry('b-1')], linked_card_ids: ['exp-a'] });
  await db.cards.bulkPut([a, b, c]);
  try {
    const exported = await buildExportCard(b);
    assert.deepEqual(exported.lorebook.map((e) => e.id), ['b-1', 'a-1']);
  } finally {
    await db.cards.bulkDelete(['exp-a', 'exp-b', 'exp-c']);
  }
});

test('buildExportCard dedupes entries shared by two linked cards', async () => {
  const a = makeCard('exp-da', { lorebook: [entry('dup')] });
  const c = makeCard('exp-dc', { lorebook: [entry('dup'), entry('dc-1')] });
  const b = makeCard('exp-db', { lorebook: [], linked_card_ids: ['exp-da', 'exp-dc'] });
  await db.cards.bulkPut([a, b, c]);
  try {
    const exported = await buildExportCard(b);
    assert.deepEqual(exported.lorebook.map((e) => e.id), ['dup', 'dc-1']);
  } finally {
    await db.cards.bulkDelete(['exp-da', 'exp-db', 'exp-dc']);
  }
});
