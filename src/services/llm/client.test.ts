import test from 'node:test';
import assert from 'node:assert/strict';
import { keepsWording, unwrapMessages } from './client';

test('keepsWording accepts markup changes and rejects rewrites or empty answers', () => {
  const original = '*She walks in.* "Hello," she says. *I hope he notices.*';
  assert.equal(keepsWording(original, 'She walks in. "Hello," she says. *I hope he notices.*'), true);
  assert.equal(keepsWording(original, ''), false);
  assert.equal(keepsWording(original, 'A woman enters and greets him warmly, hoping to be seen.'), false);
  assert.equal(keepsWording(original, 'She walks in.'), false);
});

test('batched answers are matched to their messages by id', () => {
  const raw = '<think>plan</think>\n<message id="2">\nSecond.\n</message>\n<message id="1">First.</message>\n<message id="9">Stray.</message>';
  assert.deepEqual(unwrapMessages(raw, 3), ['First.', 'Second.', null]);
});
