import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyThreadTags,
  assemblePromptMessages,
  cardRelationKey,
  isThreadForgotten,
  parseStructuredTags,
  stripStructuredTagsForDisplay,
  THREAD_FORGOTTEN_AFTER,
} from './logic';
import type { ChatSession, StoryCard, UserPersona } from '../../types';

test('thread, move and location tags are parsed and stripped', () => {
  const raw =
    'The bell tolls.\n<thread_open title="Find the lighthouse key" />\n<thread_resolve title="Pay Maren back" />\n<move_to name="Salt Wharf" />';
  const parsed = parseStructuredTags(raw);
  assert.equal(parsed.cleanContent, 'The bell tolls.');
  assert.deepEqual(parsed.threadsOpened, ['Find the lighthouse key']);
  assert.deepEqual(parsed.threadsResolved, ['Pay Maren back']);
  assert.equal(parsed.movedTo, 'Salt Wharf');
});

test('half-streamed tags are hidden, ordinary angle brackets are kept', () => {
  assert.equal(stripStructuredTagsForDisplay('Rain falls.\n<thread_op'), 'Rain falls.');
  assert.equal(stripStructuredTagsForDisplay('Rain falls.\n<move_to name="Wh'), 'Rain falls.');
  assert.equal(stripStructuredTagsForDisplay('3 <4'), '3 <4');
});

test('applyThreadTags opens, touches and resolves threads by fuzzy title', () => {
  let n = 0;
  const id = () => `t${n++}`;
  let threads = applyThreadTags([], ['Find the lighthouse key'], [], 4, 1, id);
  assert.equal(threads.length, 1);
  threads = applyThreadTags(threads, ['find the Lighthouse Key!'], [], 10, 2, id);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].touched_at_msg, 10);
  threads = applyThreadTags(threads, [], ['The lighthouse key'], 12, 3, id);
  assert.equal(threads[0].status, 'resolved');
});

test('open threads go forgotten after a long silence unless pinned', () => {
  const t = { id: 'a', title: 'x', status: 'open' as const, touched_at_msg: 0, created_at: 0, updated_at: 0 };
  assert.ok(!isThreadForgotten(t, THREAD_FORGOTTEN_AFTER - 1));
  assert.ok(isThreadForgotten(t, THREAD_FORGOTTEN_AFTER));
  assert.ok(!isThreadForgotten({ ...t, pinned: true }, 100));
});

const world: StoryCard = {
  id: 'w', type: 'world', name: 'Ashfall', description: 'Cliffs.', personality: '', scenario: '',
  first_message: '', mes_example: '', system_prompt: '', visual_tags: '', lorebook: [], tags: [],
  created_at: 0, updated_at: 0,
  npcs: [
    { id: 'k', name: 'Kaelen', short_description: 'Cartographer', visual_tags: '', active_in_scene: true, created_at: 0 },
    { id: 'm', name: 'Maren', short_description: 'Keeper', visual_tags: '', active_in_scene: true, created_at: 0 },
  ],
  persona_progress: { p: 'Owes the guild 40 crowns.' },
};
const chat = {
  id: 'c', card_id: 'w', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
  authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
  last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
  spicy_override: 'inherit', created_at: 0, updated_at: 0,
  npc_scene_overrides: { m: false },
  npc_relations: { k: { note: 'Trusts Rowan with the charts.', updated_at: 0 }, m: { note: 'Holds a grudge.', updated_at: 0 } },
  threads: [
    { id: 't1', title: 'Find the lighthouse key', status: 'open', pinned: true, touched_at_msg: 0, created_at: 0, updated_at: 0 },
    { id: 't2', title: 'Old debt', status: 'resolved', touched_at_msg: 0, created_at: 0, updated_at: 0 },
  ],
} as ChatSession;
const persona: UserPersona = { id: 'p', name: 'Rowan', bio: 'A courier.', created_at: 0 };

test('prompt carries in-scene relations, progress, open threads and a director note', () => {
  const { messages } = assemblePromptMessages({
    card: world, chat, branchMessages: [], memories: [], persona, contextBudget: 8000, maxTokens: 400,
    direction: 'Make it rain and have someone knock.', continueScene: true,
  });
  const sys = messages[0].content;
  assert.match(sys, /How they see Rowan: Trusts Rowan with the charts\./);
  assert.doesNotMatch(sys, /Holds a grudge/, 'offstage NPC notes stay out of the prompt');
  assert.match(sys, /Rowan's Progress in Ashfall\nOwes the guild 40 crowns\./);
  assert.match(sys, /- Find the lighthouse key \(bring this back into the story soon\)/);
  assert.doesNotMatch(sys, /Old debt/);
  assert.match(sys, /<thread_open/);
  assert.match(sys, /Being present does not mean taking part in every reply/);
  assert.match(sys, /passes over an uneventful stretch/);
  const last = messages[messages.length - 1].content;
  assert.match(last, /Director's note for this reply only/);
  assert.match(last, /Make it rain and have someone knock\./);
});

test('a character card gets its own "how they see you" section', () => {
  const aria: StoryCard = { ...world, id: 'a', type: 'character', name: 'Aria', npcs: [], persona_progress: undefined };
  const { messages } = assemblePromptMessages({
    card: aria,
    chat: { ...chat, card_id: 'a', npc_relations: { [cardRelationKey('a')]: { note: 'Curious about Rowan.', updated_at: 0 } } },
    branchMessages: [], memories: [], persona, contextBudget: 8000, maxTokens: 400,
  });
  assert.match(messages[0].content, /## How Aria Sees Rowan\nCurious about Rowan\./);
});

test('a formatting reminder comes right before the reply, unless the card brings its own prompts', () => {
  const opening = { ...world, first_message: '*The road gives up on gravel.*' };
  const { messages } = assemblePromptMessages({
    card: opening, chat, branchMessages: [], memories: [], persona, contextBudget: 8000, maxTokens: 400,
  });
  const finalSystem = [...messages].reverse().find((m) => m.role === 'system')!;
  assert.match(finalSystem.content, /Format this reply by the Formatting Rules/);
  assert.match(finalSystem.content, /single asterisks/);

  const own = assemblePromptMessages({
    card: { ...opening, custom_prompts: true, system_prompt: 'Own rules.' }, chat, branchMessages: [], memories: [],
    persona, contextBudget: 8000, maxTokens: 400,
  });
  assert.doesNotMatch(own.messages.map((m) => m.content).join('\n'), /Format this reply by the Formatting Rules/);
});
