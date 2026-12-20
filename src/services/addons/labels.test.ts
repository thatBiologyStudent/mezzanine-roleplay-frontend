import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addonSourceLabel, eventLabel, permissionIsRisky, permissionLabel, slotLabel, sourceLabel, EVENT_LABELS, SLOT_LABELS } from './labels';
import type { AddonInfo } from './types';

test('permissionLabel: every known permission has plain words', () => {
  const known = [
    'cards.read',
    'cards.write',
    'lorebooks.read',
    'lorebooks.write',
    'llm.chat',
    'images.generate',
    'chat.read',
    'personas.read',
    'memory.read',
    'memory.write',
    'pipeline.provide',
    'prompt.write',
  ];
  for (const p of known) {
    const label = permissionLabel(p);
    assert.notEqual(label, p, `${p} should have a plain-word label`);
    assert.ok(label.length > 0);
  }
});

test('permissionLabel: prompt.write is live and warning-styled', () => {
  assert.equal(permissionLabel('prompt.write'), 'Can change what is sent to the AI');
  assert.equal(permissionIsRisky('prompt.write'), true);
  assert.equal(permissionIsRisky('chat.read'), false);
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

test('slotLabel: every known slot has plain words', () => {
  const known = [
    'summary',
    'memory.extract',
    'memory.recall',
    'memory.embed',
    'memory.keywords',
    'relations',
    'scene.prompt',
    'threads',
    'storyPlan.create',
    'storyPlan.check',
    'clock',
    'discovery',
    'presence',
    'prompt.block',
    'lorebook.match',
    'speaker.pick',
    'impersonate',
    'scene.trigger',
    'backdrop.prompt',
    'reply.post',
    'prompt.final',
    'card.assist',
    'world.convert',
    'import.format',
  ];
  for (const s of known) {
    assert.ok(SLOT_LABELS[s], `${s} should be in SLOT_LABELS`);
    const label = slotLabel(s);
    assert.notEqual(label, s, `${s} should have a plain-word label`);
    assert.ok(label.length > 0);
  }
});

test('slotLabel: unknown slots fall back to the raw name', () => {
  assert.equal(slotLabel('nonsense'), 'nonsense');
  assert.equal(slotLabel(''), '');
});

test('eventLabel: every known event has plain words', () => {
  const known = [
    'chat.opened',
    'message.added',
    'reply.finished',
    'message.edited',
    'message.deleted',
    'chat.rewound',
    'summary.updated',
    'memories.changed',
  ];
  for (const e of known) {
    assert.ok(EVENT_LABELS[e], `${e} should be in EVENT_LABELS`);
    const label = eventLabel(e);
    assert.notEqual(label, e, `${e} should have a plain-word label`);
    assert.ok(label.length > 0);
  }
});

test('eventLabel: unknown events fall back to the raw name', () => {
  assert.equal(eventLabel('nonsense'), 'nonsense');
  assert.equal(eventLabel(''), '');
});
