import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outcomeToast } from './updates';
import type { UpdateOutcome } from './types';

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
