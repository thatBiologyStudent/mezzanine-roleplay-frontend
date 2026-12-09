import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameInGreetings } from './logic';

const msgs = [
  { id: 'g1', parent_id: null, role: 'assistant' as const, content: '"Rowan Mercer, you came." Rowan Mercers are rare.' },
  { id: 'g2', parent_id: null, role: 'assistant' as const, content: 'No name here.' },
  { id: 'r1', parent_id: 'g1', role: 'assistant' as const, content: 'Later reply to Rowan Mercer.' },
  { id: 'u1', parent_id: 'g1', role: 'user' as const, content: 'I am Rowan Mercer.' },
];

test('switching persona renames whole words in the openings only', () => {
  const out = renameInGreetings(msgs, 'Rowan Mercer', 'Lukas');
  assert.deepEqual(out, [{ id: 'g1', content: '"Lukas, you came." Rowan Mercers are rare.' }]);
});

test('names with regex characters and no-op switches are safe', () => {
  assert.deepEqual(renameInGreetings([{ id: 'g', parent_id: null, role: 'assistant', content: 'Hi Dr. (K)!' }], 'Dr. (K)', 'Ann'), [
    { id: 'g', content: 'Hi Ann!' },
  ]);
  assert.deepEqual(renameInGreetings(msgs, 'Lukas', 'Lukas'), []);
  assert.deepEqual(renameInGreetings(msgs, '', 'Lukas'), []);
});
