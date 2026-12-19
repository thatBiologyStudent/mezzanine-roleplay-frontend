import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outcomeToast, updateGrants } from './updates';
import type { InspectResult, UpdateOutcome } from './types';

test('outcomeToast: updated becomes an info toast', () => {
  const outcome: UpdateOutcome = {
    outcome: 'updated',
    id: 'com.example.a',
    name: 'Dramatis',
    from: '1.0.0',
    to: '1.1.0',
  };
  assert.deepEqual(outcomeToast(outcome), {
    type: 'info',
    title: 'Dramatis updated to 1.1.0',
  });
});

test('outcomeToast: needsConsent asks for OK', () => {
  const outcome: UpdateOutcome = {
    outcome: 'needsConsent',
    id: 'com.example.a',
    name: 'Dramatis',
    version: '2.0.0',
    newPermissions: ['llm.chat'],
    newNetwork: [],
    newSlots: [],
    token: 't',
  };
  assert.deepEqual(outcomeToast(outcome), {
    type: 'info',
    title: 'Dramatis 2.0.0 needs your OK for new permissions',
  });
});

test('outcomeToast: incompatible is a warning carrying the message', () => {
  const outcome: UpdateOutcome = {
    outcome: 'incompatible',
    id: 'com.example.a',
    name: 'Dramatis',
    message: 'needs a newer Mezzanine',
  };
  assert.deepEqual(outcomeToast(outcome), {
    type: 'warning',
    title: "Dramatis has an update this Mezzanine can't run",
    description: 'needs a newer Mezzanine',
  });
});

test('outcomeToast: errors and upToDate stay quiet', () => {
  assert.equal(
    outcomeToast({ outcome: 'error', id: 'x', name: 'X', message: 'network down' }),
    null
  );
  assert.equal(outcomeToast({ outcome: 'upToDate', id: 'x', name: 'X' }), null);
});

function inspect(overrides: Partial<InspectResult> = {}): InspectResult {
  return {
    token: 't',
    manifest: {
      id: 'com.example.a',
      name: 'Dramatis',
      version: '2.0.0',
      apiVersion: 1,
      author: 'Me',
      description: '',
      entry: 'index.html',
      permissions: ['cards.read', 'llm.chat'],
      network: ['api.github.com'],
      contributes: { newCard: [], cardActions: [] },
    },
    existing: null,
    diff: null,
    source: { kind: 'github', owner: 'o', repo: 'r', tag: 'v2.0.0' },
    installed: null,
    newPermissions: ['llm.chat'],
    newNetwork: [],
    newSlots: [],
    ...overrides,
  };
}

test('updateGrants: existing grants plus the new items', () => {
  const result = updateGrants(['cards.read'], ['api.github.com'], inspect());
  assert.deepEqual(result, {
    permissions: ['cards.read', 'llm.chat'],
    network: ['api.github.com'],
  });
});

test('updateGrants: a granted permission the new manifest dropped is not committed', () => {
  const result = updateGrants(['cards.read', 'cards.write'], [], inspect());
  assert.deepEqual(result.permissions, ['cards.read', 'llm.chat']);
});

test('updateGrants: network hosts the new manifest dropped are not committed', () => {
  const result = updateGrants([], ['example.com', 'api.github.com'], inspect());
  assert.deepEqual(result.network, ['api.github.com']);
});

test('updateGrants: duplicates collapse', () => {
  const result = updateGrants(['cards.read'], [], inspect({ newPermissions: ['cards.read'] }));
  assert.deepEqual(result.permissions, ['cards.read']);
});
