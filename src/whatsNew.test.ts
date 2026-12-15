import test from 'node:test';
import assert from 'node:assert/strict';
import { WHATS_NEW, compareVersions, entriesSince, startupDecision, type WhatsNewEntry } from './whatsNew';

const notes: WhatsNewEntry[] = [
  { version: '0.2.10', title: 'ten', items: [{ text: 'x' }] },
  { version: '0.3.0', title: 'three', items: [{ text: 'y' }] },
  { version: '0.2.9', title: 'nine', items: [{ text: 'z' }] },
];

test('compareVersions compares numbers, not text', () => {
  assert.equal(compareVersions('0.2.10', '0.2.9'), 1);
  assert.equal(compareVersions('0.3.0', '0.3'), 0);
  assert.equal(compareVersions('v1.0.0', '0.9.9'), 1);
  assert.equal(compareVersions('0.2.2', '0.2.3'), -1);
});

test('entriesSince lists the versions skipped, newest first, never past the current one', () => {
  assert.deepEqual(entriesSince('0.2.8', '0.2.10', notes).map((e) => e.version), ['0.2.10', '0.2.9']);
  assert.deepEqual(entriesSince('0.2.9', '0.3.0', notes).map((e) => e.version), ['0.3.0', '0.2.10']);
  assert.deepEqual(entriesSince('0.3.0', '0.3.0', notes), []);
});

test('startup: a first install stays quiet, an update shows its notes once', () => {
  assert.deepEqual(startupDecision(null, '0.3.0', notes), { kind: 'first-install' });
  assert.deepEqual(startupDecision('0.3.0', '0.3.0', notes), { kind: 'none' });
  assert.deepEqual(startupDecision('0.3.1', '0.3.0', notes), { kind: 'none' });
  const shown = startupDecision('0.2.10', '0.3.0', notes);
  assert.equal(shown.kind, 'show');
  assert.deepEqual(startupDecision('0.3.0', '0.3.1', notes), { kind: 'updated-silently' });
});

test('every release note is well formed, newest first', () => {
  for (const e of WHATS_NEW) {
    assert.match(e.version, /^\d+\.\d+\.\d+$/);
    assert.ok(e.title.trim() && e.items.length > 0);
  }
  for (let i = 1; i < WHATS_NEW.length; i += 1) assert.equal(compareVersions(WHATS_NEW[i - 1].version, WHATS_NEW[i].version), 1);
});
