import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeFinalInstructions } from './logic';

type M = { role: 'system' | 'user' | 'assistant'; content: string };
const base = (): M[] => [
  { role: 'system', content: 'MAIN' },
  { role: 'assistant', content: 'hi' },
  { role: 'user', content: 'hello' },
];
const trailing: M[] = [
  { role: 'system', content: 'RULES' },
  { role: 'system', content: '[note]' },
];

test('system_end keeps separate trailing system messages', () => {
  const m = base();
  placeFinalInstructions(m, trailing, 'system_end');
  assert.deepEqual(m.slice(3).map((x) => x.content), ['RULES', '[note]']);
});

test('user_note attaches to the last user message', () => {
  const m = base();
  placeFinalInstructions(m, trailing, 'user_note');
  assert.equal(m.length, 3);
  assert.equal(m[2].role, 'user');
  assert.ok(m[2].content.startsWith('hello\n\n(Instructions for your reply'));
  assert.ok(m[2].content.includes('RULES\n\n[note]'));
});

test('user_note adds a user message when the last one is not the user', () => {
  const m = base().slice(0, 2);
  placeFinalInstructions(m, trailing, 'user_note');
  assert.equal(m[2].role, 'user');
});

test('system_prompt appends to the main system prompt', () => {
  const m = base();
  placeFinalInstructions(m, trailing, 'system_prompt');
  assert.equal(m.length, 3);
  assert.equal(m[0].content, 'MAIN\n\nRULES\n\n[note]');
  assert.equal(m[2].content, 'hello');
});

import { responseLengthInstruction } from './logic';

test('response length instruction uses the range and can be turned off', () => {
  assert.match(
    responseLengthInstruction({ response_length_enabled: true, response_words_min: 250, response_words_max: 450 }),
    /about 250-450 words/
  );
  assert.match(
    responseLengthInstruction({ response_length_enabled: true, response_words_min: 500, response_words_max: 300 }),
    /about 500-500 words/
  );
  assert.equal(
    responseLengthInstruction({ response_length_enabled: false, response_words_min: 250, response_words_max: 450 }),
    ''
  );
});
