import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyJson } from './fileDrop';

test('dropped JSON files are told apart by content', () => {
  assert.equal(classifyJson({ format: 'foliorp_backup_v1', cards: [] }), 'backup');
  assert.equal(classifyJson({ spec: 'chara_card_v2', data: { name: 'Ilsa', first_mes: 'Hi' } }), 'card');
  assert.equal(classifyJson({ name: 'Ilsa', description: 'A smuggler', first_mes: 'Hi' }), 'card');
  assert.equal(classifyJson({ name: 'Harbor lore', description: 'Places', entries: { 0: { key: ['pier'], content: 'x' } } }), 'lorebook');
  assert.equal(classifyJson({ entries: [] }), 'lorebook');
  assert.equal(classifyJson({ user_name: 'Lukas', character_name: 'Rosanne', chat_metadata: {} }), 'chat');
  assert.equal(classifyJson([1, 2]), 'unknown');
  assert.equal(classifyJson({ foo: 1 }), 'unknown');
});
