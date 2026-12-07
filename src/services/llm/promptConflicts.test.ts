import test from 'node:test';
import assert from 'node:assert/strict';
import { findPromptConflicts, locateQuote, removeConflicts, verifyConflicts } from './promptConflicts';
import { registerPlatformFetch } from '../platform/http';
import type { StoryCard } from '../../types';

const card: StoryCard = {
  id: 'r', type: 'character', name: 'Rosanne Weeks', description: 'The town clerk.\n\nShe hums when nervous.',
  personality: '', scenario: '', first_message: '', mes_example: '', visual_tags: '', npcs: [], tags: [],
  created_at: 0, updated_at: 0,
  system_prompt: 'Play Rosanne.\n\nFORMATTING:\n- Narration in *asterisks*.\n- Use bold exactly once.\n\nKeep it slow-burn.',
  post_history_instructions: 'AI RESPONSE INSTRUCTION: thoughts in ```triple backticks```. Never speak for {{user}}.',
  lorebook: [{ id: 'l1', keys: ['fog'], content: 'Fog rolls in at dusk.', enabled: true }],
};

test('locateQuote tolerates whitespace differences', () => {
  assert.equal(locateQuote(card.system_prompt, '- Narration in  *asterisks*.'), '- Narration in *asterisks*.');
  assert.equal(locateQuote(card.system_prompt, 'not there'), null);
});

test('verifyConflicts drops paraphrases and unknown fields', () => {
  const out = verifyConflicts(card, [
    { field: 'system_prompt', quote: 'FORMATTING:\n- Narration in *asterisks*.\n- Use bold exactly once.', reason: 'asterisks for narration' },
    { field: 'system_prompt', quote: 'Narrate using asterisks', reason: 'paraphrase' },
    { field: 'nope', quote: 'Play Rosanne.', reason: '' },
    { field: 'post_history_instructions', quote: 'thoughts in ```triple backticks```.', reason: 'backticks' },
  ]);
  assert.deepEqual(out.map((c) => c.field), ['system_prompt', 'post_history_instructions']);
});

test('removeConflicts removes only the quoted text and tidies blank lines', () => {
  const cleaned = removeConflicts(card, [
    { field: 'system_prompt', quote: 'FORMATTING:\n- Narration in *asterisks*.\n- Use bold exactly once.', reason: '' },
    { field: 'post_history_instructions', quote: 'thoughts in ```triple backticks```.', reason: '' },
  ]);
  assert.equal(cleaned.system_prompt, 'Play Rosanne.\n\nKeep it slow-burn.');
  assert.equal(cleaned.post_history_instructions, 'AI RESPONSE INSTRUCTION:  Never speak for {{user}}.');
  assert.equal(cleaned.description, card.description);
});

test('findPromptConflicts sends the fields and rules and verifies the answer', async () => {
  let sent = '';
  registerPlatformFetch(async (_input, init) => {
    sent = String(init?.body);
    const content = JSON.stringify({
      conflicts: [{ field: 'post_history_instructions', quote: 'thoughts in ```triple backticks```.', reason: 'rule says *asterisks*' }],
    });
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const out = await findPromptConflicts({ baseUrl: 'http://llm.test/v1', apiKey: 'k', model: 'm', card, rules: 'Plain text is narration.' });
  registerPlatformFetch(null);
  assert.equal(out.length, 1);
  assert.ok(sent.includes('lore:l1'));
  assert.ok(sent.includes('Plain text is narration.'));
});
