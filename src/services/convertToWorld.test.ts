import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorldConversion, memoriesForDraft, parseWorldDraft, worldDraftSources } from './convertToWorld';
import { ROOT_PARENT_KEY } from './llm/logic';
import type { ChatMessage, ChatSession, MemoryEntry, StoryCard } from '../types';

const card: StoryCard = {
  id: 'c', type: 'character', name: 'Mara Vell', nickname: 'Mara', description: '{{char}} runs the harbour tavern.',
  personality: 'Dry, loyal.', scenario: '{{char}} meets {{user}}.', first_message: 'Hi.', mes_example: '', system_prompt: 'Be Mara.',
  visual_tags: 'red hair', avatar_blob_id: 'blob1', lorebook: [{ id: 'l1' } as never], npcs: [], tags: ['tavern'],
  created_at: 0, updated_at: 0,
};

const chat = {
  id: 'chat1', card_id: 'c', title: 'Harbour nights', rolling_summary: 'Mara and Ash hunt a ledger with Captain Rook.',
  active_children: { [ROOT_PARENT_KEY]: 'm1', m1: 'm3' }, active_leaf_id: 'm3',
  threads: [
    { id: 't1', title: 'Who stole the ledger?', status: 'open', touched_at_msg: 1, created_at: 0, updated_at: 0 },
    { id: 't2', title: 'Old debt', status: 'resolved', touched_at_msg: 1, created_at: 0, updated_at: 0 },
  ],
  npc_relations: { 'card:c': { note: 'trusts you' } },
} as unknown as ChatSession;

const msg = (id: string, parent: string | null, created_at: number): ChatMessage =>
  ({ id, chat_id: 'chat1', parent_id: parent, role: 'assistant', content: id, created_at, updated_at: created_at }) as ChatMessage;

const mem = (content: string, created_at: number, pinned = false): MemoryEntry =>
  ({ id: content, chat_id: 'chat1', content, keywords: [], pinned, source: 'auto', created_at, updated_at: created_at });

test('memoriesForDraft puts pinned first, then newest, within the budget', () => {
  const out = memoriesForDraft([mem('old', 1), mem('new', 3), mem('pin', 0, true), mem('x'.repeat(50), 2)], 12);
  assert.deepEqual(out, ['pin', 'new', 'old']);
});

test('worldDraftSources uses summary, memories and open threads only', () => {
  const text = worldDraftSources({ card, chat, memories: [mem('Rook owes Mara', 1)] });
  assert.match(text, /Mara runs the harbour tavern/);
  assert.match(text, /hunt a ledger/);
  assert.match(text, /Rook owes Mara/);
  assert.match(text, /Who stole the ledger\?/);
  assert.doesNotMatch(text, /Old debt/);
});

test('parseWorldDraft reads the tags and skips the character and persona', () => {
  const draft = parseWorldDraft(
    `<name>Saltmarsh</name><premise>A harbour town.</premise><rules></rules>
<npc name="Captain Rook">A smuggler.</npc>
<npc name="Mara">Should be skipped.</npc>
<npc name="Ash">The player.</npc>
<npc name="Captain Rook">Duplicate.</npc>
<place name="The Gull">Mara's tavern.</place>`,
    ['Mara Vell', 'Mara', 'Ash']
  );
  assert.equal(draft.name, 'Saltmarsh');
  assert.equal(draft.rules, '');
  assert.deepEqual(draft.npcs, [{ name: 'Captain Rook', description: 'A smuggler.' }]);
  assert.deepEqual(draft.locations, [{ name: 'The Gull', description: "Mara's tavern." }]);
  assert.throws(() => parseWorldDraft('<name>x</name>', []));
});

test('buildWorldConversion copies the whole tree onto a new world card', () => {
  let n = 0;
  const out = buildWorldConversion({
    card,
    chat,
    messages: [msg('m1', null, 1), msg('m2', 'm1', 2), msg('m3', 'm1', 3)],
    memories: [mem('Rook owes Mara', 1)],
    draft: {
      name: 'Saltmarsh',
      premise: 'A harbour town.',
      rules: '',
      npcs: [{ name: 'Captain Rook', description: 'A smuggler.' }],
      locations: [{ name: 'The Gull', description: 'A tavern.' }],
    },
    now: 100,
    createId: (p) => `${p}-${++n}`,
  });

  assert.equal(out.card.type, 'world');
  assert.equal(out.card.name, 'Saltmarsh');
  assert.equal(out.card.system_prompt, '');
  assert.equal(out.card.lorebook.length, 1);
  const main = out.card.npcs[0];
  assert.equal(main.name, 'Mara');
  assert.equal(main.active_in_scene, true);
  assert.equal(main.avatar_blob_id, 'blob1');
  assert.match(main.short_description, /Mara runs the harbour tavern[\s\S]*Personality: Dry, loyal\./);
  assert.deepEqual(main.keywords, ['Mara Vell']);

  // Every message (both swipes) comes along with remapped ids.
  assert.equal(out.messages.length, 3);
  const ids = new Map(out.messages.map((m) => [m.content, m]));
  assert.equal(ids.get('m2')!.parent_id, ids.get('m1')!.id);
  assert.equal(ids.get('m3')!.parent_id, ids.get('m1')!.id);
  assert.ok(out.messages.every((m) => m.chat_id === out.chat.id && !['m1', 'm2', 'm3'].includes(m.id)));
  assert.equal(out.chat.active_children[ROOT_PARENT_KEY], ids.get('m1')!.id);
  assert.equal(out.chat.active_children[ids.get('m1')!.id], ids.get('m3')!.id);
  assert.equal(out.chat.active_leaf_id, ids.get('m3')!.id);

  assert.equal(out.chat.card_id, out.card.id);
  assert.equal(out.chat.title, 'Harbour nights (World)');
  assert.equal(out.chat.threads?.length, 2);
  assert.deepEqual(out.chat.chat_npcs?.map((x) => x.name), ['Captain Rook']);
  assert.deepEqual(out.chat.chat_locations?.map((x) => x.name), ['The Gull']);
  assert.deepEqual(out.chat.npc_relations, { [main.id]: { note: 'trusts you' } });
  assert.equal(out.memories[0].chat_id, out.chat.id);
  assert.notEqual(out.memories[0].id, 'Rook owes Mara');
  // The original is untouched.
  assert.equal(chat.id, 'chat1');
  assert.ok(chat.npc_relations?.['card:c']);
});

test('parseWorldDraft tolerates missing closing tags and Markdown answers', () => {
  const loose = parseWorldDraft(
    `<name>Saltmarsh\n<premise>A harbour town\nwith fog.\n<rules>\n<npc name='Captain Rook'>A smuggler.\n<place name="The Gull">A tavern.`,
    ['Mara']
  );
  assert.equal(loose.name, 'Saltmarsh');
  assert.equal(loose.premise, 'A harbour town\nwith fog.');
  assert.equal(loose.rules, '');
  assert.deepEqual(loose.npcs, [{ name: 'Captain Rook', description: 'A smuggler.' }]);
  assert.deepEqual(loose.locations, [{ name: 'The Gull', description: 'A tavern.' }]);

  const md = parseWorldDraft(`**Name:** Saltmarsh\n\n**Premise:** A harbour town with fog.\n\n**Rules:** Tide bell at dusk.`, []);
  assert.equal(md.name, 'Saltmarsh');
  assert.equal(md.premise, 'A harbour town with fog.');
  assert.equal(md.rules, 'Tide bell at dusk.');

  assert.throws(() => parseWorldDraft('I cannot help with that.', []), /began: "I cannot help with that\."/);
  assert.throws(() => parseWorldDraft('<think>hmm</think>', []), /empty answer/);
});
