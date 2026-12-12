import test from 'node:test';
import assert from 'node:assert/strict';
import { coerceMaintenanceScan } from './client';

test('all four sections are read out of one combined JSON reply', () => {
  const result = coerceMaintenanceScan({
    memories: [
      { content: 'She stole the key.', keywords: ['key', 'stole'] },
      { content: '', keywords: ['x'] },
      { content: 'No keywords here', keywords: [] },
      { content: 'Kept', keywords: ['kept', '  ', 'KEY'] },
    ],
    relations: { 'Aria': 'Trusts you more now.', '': '' },
    progress: 'Met the harbourmaster.',
    summary: 'The story so far.',
  });
  assert.deepEqual(result.memories, [
    { content: 'She stole the key.', keywords: ['key', 'stole'] },
    { content: 'Kept', keywords: ['kept', 'key'] },
  ]);
  assert.deepEqual(result.relations, { Aria: 'Trusts you more now.' });
  assert.equal(result.progress, 'Met the harbourmaster.');
  assert.equal(result.summary, 'The story so far.');
});

test('missing or wrong-typed sections cost only themselves', () => {
  const result = coerceMaintenanceScan({ summary: 42, memories: 'nope' });
  assert.deepEqual(result.memories, []);
  assert.deepEqual(result.relations, {});
  assert.equal(result.progress, '');
  assert.equal(result.summary, '');
  const empty = coerceMaintenanceScan({} as Record<string, unknown>);
  assert.deepEqual(empty, { memories: [], relations: {}, progress: '', summary: '' });
});
