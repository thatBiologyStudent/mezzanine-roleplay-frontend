import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySimilarities, memoryText, sceneChunks, textHash, type VectorStore } from './semantic';
import { matchMemories, rankMemories, recallMemories, recallMemoriesFromIds, SEMANTIC_MIN } from '../llm/logic';
import type { ChatMessage, MemoryEntry } from '../../types';

const memo = (id: string, content: string, keywords: string[] = [], pinned = false): MemoryEntry => ({
  id, chat_id: 'c1', content, keywords, pinned, source: 'auto', created_at: 1, updated_at: 1,
});
const said = (...lines: string[]): ChatMessage[] =>
  lines.map((content, i) => ({ id: `m${i}`, chat_id: 'c1', parent_id: i ? `m${i - 1}` : null, role: i % 2 ? 'assistant' : 'user', content, created_at: i, updated_at: i }));

/** A fake model: each text becomes a unit vector along the first topic word it contains. */
const TOPICS = ['sleep', 'coin', 'wight', 'mother'];
function fakeEmbed(texts: string[]): Promise<Float32Array[]> {
  return Promise.resolve(
    texts.map((t) => {
      const v = new Float32Array(384);
      const i = TOPICS.findIndex((w) => t.toLowerCase().includes(w));
      v[i < 0 ? 383 : i] = 1;
      return v;
    })
  );
}
function memoryStore(): VectorStore & { rows: Map<string, { memory_id: string; model: string; hash: string; vector: number[] }>; puts: number } {
  const rows = new Map();
  const store = {
    rows,
    puts: 0,
    get: async (ids: string[]) => ids.map((id) => rows.get(id)),
    put: async (list: Array<{ memory_id: string; model: string; hash: string; vector: number[] }>) => {
      store.puts += list.length;
      for (const r of list) rows.set(r.memory_id, r);
    },
  };
  return store;
}

test('scene chunks: one per message in the scan window, long ones split', () => {
  const long = Array.from({ length: 650 }, (_, i) => `w${i}`).join(' ');
  const chunks = sceneChunks(said('old', 'short one', long), 2);
  assert.equal(chunks.length, 6);
  assert.equal(chunks[0], 'short one');
  assert.equal(chunks[1].split(' ').length, 150);
  assert.equal(chunks[5].split(' ').length, 50);
});

test('memory text and hash change when the memory is edited', () => {
  assert.equal(memoryText({ content: 'Tam sleeps', keywords: ['sleep'] }), 'Tam sleeps (sleep)');
  assert.notEqual(textHash('a memory'), textHash('a memory!'));
});

test('memory vectors are stored once and reused; edits re-embed', async () => {
  const store = memoryStore();
  const memories = [memo('s', 'Tam fights sleep every night'), memo('c', 'Marius has five coins'), memo('p', 'pinned', [], true)];
  const sims = await memorySimilarities(memories, said('The boy nods off, refusing sleep.'), 4, store, fakeEmbed);
  assert.ok(sims);
  assert.equal(sims.get('s'), 1);
  assert.equal(sims.get('c'), 0);
  assert.equal(sims.has('p'), false, 'pinned memories always go and are not scored');
  assert.equal(store.puts, 2);
  await memorySimilarities(memories, said('Still about sleep.'), 4, store, fakeEmbed);
  assert.equal(store.puts, 2, 'nothing re-embedded');
  memories[1] = { ...memories[1], content: 'Marius has six coins' };
  await memorySimilarities(memories, said('Still about sleep.'), 4, store, fakeEmbed);
  assert.equal(store.puts, 3, 'only the edited memory');
});

test('a model failure falls back to text recall', async () => {
  const sims = await memorySimilarities([memo('a', 'x')], said('y'), 4, memoryStore(), async () => null);
  assert.equal(sims, undefined);
});

test('meaning recalls a memory with no word in common; weak meaning alone does not', () => {
  const memories = [
    memo('sleep', 'Tam fights sleep; tired is when you sit before you fall.', ['sleep']),
    memo('coins', 'Torvald gave Marius five crowns.', ['crowns']),
    memo('rope', 'Marius carries a green superchrome rope.', ['rope']),
  ];
  const scene = said("The boy's head nods against the cart; 'not tired,' he mutters, eyes closing.");
  const sims = new Map([['sleep', 0.45], ['coins', 0.12], ['rope', 0.25]]);
  assert.deepEqual(matchMemories(memories, scene, 4, 8).map((m) => m.id), ['sleep'], 'text alone: "tired" in both');
  const ranked = rankMemories(memories, scene, 4, sims);
  assert.deepEqual(ranked.map((r) => r.memory.id), ['sleep']);
  // Close to everything but not near the turn's best: dropped.
  const hubby = new Map([['sleep', 0.5], ['coins', 0.1], ['rope', SEMANTIC_MIN + 0.03]]);
  assert.deepEqual(rankMemories(memories, said('He dozes by the fire.'), 4, hubby).map((r) => r.memory.id), ['sleep']);
});

test('text and meaning together outrank either alone, and the cap still holds', () => {
  const memories = [
    memo('both', 'Bera keeps a honey crock for the porridge.'),
    memo('text', 'The honey trader in Aunmouth cheated Bera.'),
    memo('meaning', 'Daggot fed his guests first and left his own bowl untouched.'),
  ];
  const scene = said('At supper Bera passes the honey for the porridge while Daggot ladles out bowls.');
  const sims = new Map([['both', 0.5], ['text', 0.2], ['meaning', 0.45]]);
  const ranked = rankMemories(memories, scene, 4, sims);
  assert.equal(ranked[0].memory.id, 'both');
  assert.equal(matchMemories(memories, scene, 4, 1, sims).length, 1);
});

test('with meaning scores, a word-only match with unrelated meaning is dropped unless its keyword hit', () => {
  const memories = [
    memo('bees', 'The bees stay in town for the next keeper.', ['bees']),
    memo('promise', 'Marius promised Tam they would not part; they shook on it.', ['promise']),
    memo('eyes', 'Marius has aching eyes after drafting.', ['eyes']),
  ];
  const scene = said("'You won't leave me at the next town?' Tam asks, holding out his hand, eyes wide.");
  const sims = new Map([['bees', 0.2], ['promise', 0.43], ['eyes', 0.18]]);
  const textOnly = rankMemories(memories, scene, 4).map((r) => r.memory.id);
  assert.ok(textOnly.includes('bees') && textOnly.includes('eyes'), 'text alone takes the shared-word matches');
  const ids = rankMemories(memories, scene, 4, sims).map((r) => r.memory.id);
  assert.ok(ids.includes('promise'));
  assert.ok(!ids.includes('bees'), 'shared "next", unrelated meaning');
  // Next to a strong match it ranks too low anyway; on its own, its keyword still gets it past the veto.
  const alone = rankMemories(memories.filter((m) => m.id !== 'promise'), scene, 4, sims).map((r) => r.memory.id);
  assert.ok(!alone.includes('bees'), 'still vetoed');
  assert.ok(alone.includes('eyes'), 'its own keyword matched');
});

test('model calls never overlap', async () => {
  const { embedTexts } = await import('./semantic');
  // Without a loaded model both calls fail the same way, in order, instead of colliding.
  const results = await Promise.allSettled([embedTexts([]), embedTexts([])]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled']);
});

test('the recall log says why each memory goes with the reply', () => {
  const memories = [
    memo('pin', 'Marius is the chronicler.', [], true),
    memo('both', 'Bera keeps a honey crock for the porridge.'),
    memo('text', 'The honey trader in Aunmouth cheated Bera.', ['aunmouth']),
    memo('meaning', 'Daggot fed his guests first and left his own bowl untouched.'),
  ];
  const scene = said('At supper Bera passes the honey for the porridge in Aunmouth while the host ladles out stew.');
  const sims = new Map([['both', 0.5], ['text', 0.3], ['meaning', 0.45], ['pin', 0.1]]);
  const recall = recallMemories(memories, scene, 4, 8, sims);
  const via = Object.fromEntries(recall.log.map((r) => [r.id, r.via]));
  assert.deepEqual(via, { pin: 'pinned', both: 'both', text: 'words', meaning: 'meaning' });
  assert.equal(recall.log[0].id, 'pin', 'pinned first');
  assert.equal(recall.log.find((r) => r.id === 'text')?.keywordHit, true);
  assert.equal(recall.usedMeaning, true);
  assert.equal(recall.overLimit, 0);

  // The shown score is what the order follows; words are a share of the best word match.
  const scores = recall.log.filter((r) => r.via !== 'pinned').map((r) => r.score ?? -1);
  assert.deepEqual(scores, [...scores].sort((x, y) => y - x));
  for (const r of recall.log.filter((e) => e.via !== 'pinned')) assert.ok((r.words ?? -1) >= 0 && (r.words ?? 2) <= 1);
  assert.equal(Math.max(...recall.log.map((r) => r.words ?? 0)), 1);

  const capped = recallMemories(memories, scene, 4, 1, sims);
  assert.equal(capped.log.length, 2, 'pinned + 1');
  assert.equal(capped.overLimit, 2);

  const wordsOnly = recallMemories(memories, scene, 4, 8);
  assert.equal(wordsOnly.usedMeaning, false);
  assert.ok(wordsOnly.log.filter((r) => r.via !== 'pinned').every((r) => r.via === 'words'));
  const wordScores = wordsOnly.log.filter((r) => r.via !== 'pinned').map((r) => r.score ?? -1);
  assert.equal(wordScores[0], 1, 'without the model the best word match scores 1');
  assert.deepEqual(wordScores, [...wordScores].sort((x, y) => y - x));
});

test('a keyword most memories share does not pull them all in; a rare keyword still does', () => {
  const places = ['mill', 'ford', 'tower', 'orchard', 'quarry', 'harbor', 'chapel', 'forge', 'meadow', 'bridge'];
  const memories: MemoryEntry[] = [];
  for (let i = 0; i < 30; i++) {
    memories.push(memo(`m${i}`, `Marius waited at the ${places[i % 10]} on day ${i + 3} of the journey.`, ['Marius', places[i % 10]]));
  }
  memories.push(memo('crowns', 'Torvald gave Marius five crowns for the ferry.', ['Marius', 'crowns']));
  memories.push(memo('wren', 'Wren hides a letter in her boot.', ['Wren']));
  const scene = said('Marius counts out the crowns while the ferryman waits.');
  const words = recallMemories(memories, scene, 4, 40);
  assert.deepEqual(words.log.map((r) => r.id), ['crowns'], 'only the memory the scene is about');
  assert.equal(words.log[0].keywordHit, true, '"crowns" is a distinctive keyword');

  const sims = new Map(memories.map((m) => [m.id, m.id === 'crowns' ? 0.45 : 0.15]));
  assert.deepEqual(recallMemories(memories, scene, 4, 40, sims).log.map((r) => r.id), ['crowns'], 'with the model too');

  // A side character's name, on one memory only, still recalls it by itself.
  assert.deepEqual(recallMemories(memories, said('Someone calls for Wren across the yard.'), 4, 40).log.map((r) => r.id), ['wren']);
});

test('meaning counts only above what is typical for the chat', () => {
  // One story: every memory resembles the scene somewhat (0.45), one clearly more (0.62).
  const memories: MemoryEntry[] = [];
  // A long scene touches many things: each background memory shares two of them, so it passes on words.
  const things = ['rope', 'kettle', 'bench', 'saddle', 'barrel', 'ladder', 'bucket', 'anvil', 'basket', 'shovel', 'blanket', 'wagon',
    'hammer', 'lantern', 'mirror', 'needle', 'pillow', 'quiver', 'ribbon', 'satchel', 'thimble', 'trowel', 'whistle', 'zither'];
  for (let i = 0; i < 12; i++) memories.push(memo(`bg${i}`, `Marius once mended the ${things[2 * i]} and the ${things[2 * i + 1]}.`));
  memories.push(memo('lamp', 'Tam lit the blue lamp at dusk with the striker.'));
  const scene = said(`At dusk Tam reaches for the striker and the lamp. Around the room: ${things.join(', ')}.`);
  const sims = new Map(memories.map((m) => [m.id, m.id === 'lamp' ? 0.62 : 0.45]));
  const ids = rankMemories(memories, scene, 4, sims).map((r) => r.memory.id);
  assert.deepEqual(ids, ['lamp'], 'the typical resemblance of one story is no match');

  // With only a few memories there is no telling what is typical: the fixed scale applies.
  const few = memories.slice(0, 2);
  const fewSims = new Map([['bg0', 0.5], ['bg1', 0.48]]);
  assert.deepEqual(rankMemories(few, said('Quiet falls over the yard.'), 4, fewSims).map((r) => r.memory.id), ['bg0', 'bg1']);
});

test('recallMemoriesFromIds: pinned always in, unknown and duplicate ids dropped, limit and overLimit', () => {
  const memories = [
    memo('pin', 'Marius is the chronicler.', [], true),
    memo('a', 'Bera keeps a honey crock for the porridge.'),
    memo('b', 'The honey trader in Aunmouth cheated Bera.'),
    memo('c', 'Daggot fed his guests first and left his own bowl untouched.'),
  ];
  const sims = new Map([
    ['a', 0.5],
    ['b', 0.3],
    ['pin', 0.1],
  ]);
  const recall = recallMemoriesFromIds(
    memories,
    { ids: ['c', 'unknown', 'a', 'a', 'pin'], reasons: { a: 'the crock', c: 'the feeding' }, by: 'com.example.ext' },
    1,
    sims
  );
  // 'unknown' is dropped, the duplicate collapses, 'pin' is pinned (always in, not limited).
  assert.deepEqual(recall.memories.map((m) => m.id), ['pin', 'c'], 'pinned plus the one kept id, stored order');
  assert.equal(recall.overLimit, 1, 'one valid id did not fit under the limit');
  assert.equal(recall.usedMeaning, false, 'an addon pick is never a meaning ranking');
  assert.deepEqual(
    recall.log.map((r) => [r.id, r.via]),
    [
      ['pin', 'pinned'],
      ['c', 'addon'],
    ]
  );
  const addonEntry = recall.log.find((r) => r.id === 'c');
  assert.equal(addonEntry?.reason, 'the feeding');
  assert.equal(addonEntry?.keywordHit, false);
  assert.equal(addonEntry?.similarity, undefined, 'no score for c');
  assert.equal(recall.log.find((r) => r.id === 'pin')?.similarity, 0.1, 'pinned entries keep their similarity');
});

test('recallMemoriesFromIds: kept in stored order, reasons and similarity in the log', () => {
  const memories = [
    memo('a', 'Bera keeps a honey crock for the porridge.'),
    memo('b', 'The honey trader in Aunmouth cheated Bera.'),
    memo('c', 'Daggot fed his guests first and left his own bowl untouched.'),
  ];
  const sims = new Map([
    ['a', 0.4],
    ['b', 0.6],
  ]);
  const recall = recallMemoriesFromIds(memories, { ids: ['c', 'a', 'b'], reasons: { a: 'because a', b: 'because b' }, by: 'x' }, 8, sims);
  assert.deepEqual(recall.memories.map((m) => m.id), ['a', 'b', 'c'], 'stored order, not the override order');
  assert.deepEqual(recall.log.map((r) => r.id), ['a', 'b', 'c']);
  assert.ok(recall.log.every((r) => r.via === 'addon'));
  assert.equal(recall.log.find((r) => r.id === 'a')?.reason, 'because a');
  assert.equal(recall.log.find((r) => r.id === 'b')?.similarity, 0.6);
  assert.equal(recall.log.find((r) => r.id === 'c')?.reason, undefined);
  assert.equal(recall.overLimit, 0);

  const capped = recallMemoriesFromIds(memories, { ids: ['c', 'a', 'b'], by: 'x' }, 2);
  assert.deepEqual(capped.memories.map((m) => m.id), ['a', 'c'], 'the first two override ids, in stored order');
  assert.equal(capped.overLimit, 1);
});
