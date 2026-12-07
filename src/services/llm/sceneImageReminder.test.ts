import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ADVANCED_SETTINGS, normalizeAdvancedSettings } from './promptDefaults';
import { assemblePromptMessages, repliesSinceSceneImage } from './logic';
import type { ChatMessage, ChatSession, StoryCard, UserPersona } from '../../types';

test('saved old default prompt texts are upgraded, edited ones kept', () => {
  const oldFormatting = DEFAULT_ADVANCED_SETTINGS.formatting_rules.replace(' Never use backticks or code blocks.', '');
  assert.notEqual(oldFormatting, DEFAULT_ADVANCED_SETTINGS.formatting_rules);
  const up = normalizeAdvancedSettings({ ...DEFAULT_ADVANCED_SETTINGS, formatting_rules: oldFormatting });
  assert.equal(up.formatting_rules, DEFAULT_ADVANCED_SETTINGS.formatting_rules);
  const mine = normalizeAdvancedSettings({ ...DEFAULT_ADVANCED_SETTINGS, formatting_rules: 'My own rules.' });
  assert.equal(mine.formatting_rules, 'My own rules.');
});

const msg = (id: string, role: 'user' | 'assistant', image = false): ChatMessage => ({
  id, chat_id: 'c', parent_id: null, role, content: `${role} ${id}`, created_at: 0, updated_at: 0,
  ...(image ? { scene_image: { blob_id: 'b', prompt: 'p', created_at: 0 } as never } : {}),
});

test('repliesSinceSceneImage counts assistant replies after the last picture', () => {
  assert.equal(repliesSinceSceneImage([msg('1', 'assistant'), msg('2', 'user')]), null);
  assert.equal(repliesSinceSceneImage([msg('1', 'assistant', true), msg('2', 'user'), msg('3', 'assistant'), msg('4', 'user')]), 1);
});

test('the scene picture reminder is added right before the reply only when a picture is due', () => {
  const card: StoryCard = {
    id: 'a', type: 'character', name: 'Aria', description: 'x', personality: '', scenario: '', first_message: '',
    mes_example: '', system_prompt: '', visual_tags: '', lorebook: [], npcs: [], tags: [], created_at: 0, updated_at: 0,
  };
  const chat = {
    id: 'c', card_id: 'a', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0,
  } as ChatSession;
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  const run = (branch: ChatMessage[], allow = true) => {
    const m = assemblePromptMessages({
      card, chat, branchMessages: branch, memories: [], persona, contextBudget: 8000, maxTokens: 400,
      advanced: { ...DEFAULT_ADVANCED_SETTINGS, ai_scene_min_gap: 3 }, allowSceneImages: allow,
    }).messages;
    return m[m.length - 1].content;
  };
  assert.ok(run([msg('1', 'assistant'), msg('2', 'user')]).includes('Scene pictures are on'));
  assert.ok(!run([msg('1', 'assistant'), msg('2', 'user')], false).includes('Scene pictures are on'));
  const recent = [msg('1', 'assistant', true), msg('2', 'user'), msg('3', 'assistant'), msg('4', 'user')];
  assert.ok(!run(recent).includes('Scene pictures are on'));
});

test('firstSentence does not stop at titles like Dr. or initials', async () => {
  const { firstSentence } = await import('./logic');
  assert.equal(firstSentence('Dr. Julian Ward is the town physician. He hides things.'), 'Dr. Julian Ward is the town physician.');
  assert.equal(firstSentence('Mr. J. Smith runs the shop. Grumpy.'), 'Mr. J. Smith runs the shop.');
  assert.equal(firstSentence('Short one. Second.'), 'Short one.');
});

test('world prompts: {{char}} is the main character, NPC texts get macros', () => {
  const world: StoryCard = {
    id: 'w', type: 'world', name: 'Rosanne Weeks | Oceans of Ennsbrook', description: '{{char}} lives here.',
    personality: '', scenario: '', first_message: '', mes_example: '', system_prompt: '', visual_tags: '', lorebook: [],
    npcs: [{ id: 'n1', name: 'Phil Rothwell', short_description: 'Hints that {{char}} and {{user}} should leave.', visual_tags: '', active_in_scene: true, created_at: 0 }],
    tags: [], created_at: 0, updated_at: 0,
  };
  const chat = {
    id: 'c', card_id: 'w', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0,
  } as ChatSession;
  const persona: UserPersona = { id: 'p', name: 'Lukas', bio: '', created_at: 0 };
  const sys = assemblePromptMessages({
    card: world, chat, branchMessages: [], memories: [], persona, contextBudget: 8000, maxTokens: 400,
    advanced: DEFAULT_ADVANCED_SETTINGS,
  }).messages[0].content;
  assert.ok(sys.includes('Rosanne Weeks lives here.'));
  assert.ok(sys.includes('Hints that Rosanne Weeks and Lukas should leave.'));
  assert.ok(!sys.includes('{{user}}'));
});
