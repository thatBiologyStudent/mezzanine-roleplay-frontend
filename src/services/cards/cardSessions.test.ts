import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../../db';
import { deleteCardWithChats, mergeCardEdits } from './cardSessions';
import type { StoryCard } from '../../types';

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

test('mergeCardEdits preserves linked_card_ids and linked_lorebook_ids the edit does not set', () => {
  const previous = makeCard('b', { linked_card_ids: ['a'], linked_lorebook_ids: ['book1'] });
  // An edit built from card JSON carries neither field.
  const edited = makeCard('b', { name: 'renamed' });
  const merged = mergeCardEdits(previous, edited);
  assert.deepEqual(merged.linked_card_ids, ['a']);
  assert.deepEqual(merged.linked_lorebook_ids, ['book1']);
  assert.equal(merged.name, 'renamed');
});

test('mergeCardEdits lets an explicit linked_card_ids in the edit win', () => {
  const previous = makeCard('b', { linked_card_ids: ['a'] });
  const edited = makeCard('b', { linked_card_ids: ['c', 'd'] });
  const merged = mergeCardEdits(previous, edited);
  assert.deepEqual(merged.linked_card_ids, ['c', 'd']);
});

test('mergeCardEdits returns the edit as-is when there is no previous card', () => {
  const edited = makeCard('b', { linked_card_ids: ['a'] });
  assert.equal(mergeCardEdits(undefined, edited), edited);
});

test('deleteCardWithChats removes the deleted card id from other cards linked_card_ids', async () => {
  const a = makeCard('del-a');
  const b = makeCard('del-b', { linked_card_ids: ['del-a', 'del-c'] });
  const c = makeCard('del-c');
  await db.cards.bulkPut([a, b, c]);
  try {
    await deleteCardWithChats('del-a');
    assert.equal(await db.cards.get('del-a'), undefined);
    const afterB = await db.cards.get('del-b');
    assert.deepEqual(afterB?.linked_card_ids, ['del-c']);
    const afterC = await db.cards.get('del-c');
    assert.deepEqual(afterC?.linked_card_ids, undefined);
  } finally {
    await db.cards.bulkDelete(['del-a', 'del-b', 'del-c']);
  }
});
