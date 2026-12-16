import test from 'node:test';
import assert from 'node:assert/strict';
import { reuseUnchanged } from './renderStability';

test('unchanged items keep their old object; changed ones come through', () => {
  const a = { id: 'a', content: 'hi', story_time: { day: 1 } };
  const b = { id: 'b', content: 'yo' };
  const prev = [a, b];
  // Fresh objects with the same data (as the database hands back): the old list itself returns.
  const same = reuseUnchanged(prev, [{ id: 'a', content: 'hi', story_time: { day: 1 } }, { id: 'b', content: 'yo' }]);
  assert.equal(same, prev);
  // One message grew: only it is new.
  const grown = reuseUnchanged(prev, [{ id: 'a', content: 'hi', story_time: { day: 1 } }, { id: 'b', content: 'yo there' }]);
  assert.notEqual(grown, prev);
  assert.equal(grown[0], a);
  assert.notEqual(grown[1], b);
  assert.equal(grown[1].content, 'yo there');
  // A new field counts as a change.
  const tagged = reuseUnchanged(prev, [{ ...a, plan: 1 } as typeof a, b]);
  assert.notEqual(tagged[0], a);
});
