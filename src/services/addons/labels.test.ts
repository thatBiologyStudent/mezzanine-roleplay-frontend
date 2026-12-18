import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addonSourceLabel, permissionLabel, sourceLabel } from './labels';
import type { AddonInfo } from './types';

test('permissionLabel: every known permission has plain words', () => {
  const known = [
    'cards.read',
    'cards.write',
    'llm.chat',
    'images.generate',
    'chat.read',
    'personas.read',
  ];
  for (const p of known) {
    const label = permissionLabel(p);
    assert.notEqual(label, p, `${p} should have a plain-word label`);
    assert.ok(label.length > 0);
  }
});

test('permissionLabel: unknown permissions fall back to the raw name', () => {
  assert.equal(permissionLabel('cards.delete'), 'cards.delete');
  assert.equal(permissionLabel(''), '');
});

test('sourceLabel: github, file and dev', () => {
  assert.equal(
    sourceLabel({ kind: 'github', owner: 'someone', repo: 'dramatis', tag: 'v1.2.0' }),
    'GitHub · someone/dramatis'
  );
  assert.equal(sourceLabel({ kind: 'file' }), 'File');
  assert.equal(sourceLabel({ kind: 'dev', url: 'http://localhost:5173' }), 'Developer · http://localhost:5173');
});

test('addonSourceLabel: labels an installed record', () => {
  const addon = { source: { kind: 'file' } } as AddonInfo;
  assert.equal(addonSourceLabel(addon), 'File');
});
