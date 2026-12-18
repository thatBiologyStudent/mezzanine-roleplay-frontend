import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardActionsFor, newCardEntries, pageAddons } from './contributions';
import type { AddonInfo, Manifest } from './types';

function manifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    id: 'com.example.a',
    name: 'Example',
    version: '1.0.0',
    apiVersion: 1,
    author: 'Me',
    description: '',
    entry: 'index.html',
    permissions: [],
    network: [],
    contributes: { newCard: [], cardActions: [] },
    ...overrides,
  };
}

function addon(overrides: Partial<AddonInfo> = {}): AddonInfo {
  return {
    id: 'com.example.a',
    activeVersion: '1.0.0',
    previousVersion: null,
    source: { kind: 'file' },
    enabled: true,
    grantedPermissions: [],
    grantedNetwork: [],
    installedAt: 0,
    updatedAt: 0,
    autoUpdate: false,
    beta: false,
    pendingUpdate: null,
    manifest: manifest(),
    ...overrides,
  };
}

test('newCardEntries: enabled addons with newCard contributions produce entries', () => {
  const a = addon({
    manifest: manifest({
      contributes: { newCard: [{ id: 'one', label: 'One' }], cardActions: [] },
    }),
  });
  assert.deepEqual(newCardEntries([a]), [
    {
      addonId: 'com.example.a',
      addonName: 'Example',
      contributionId: 'one',
      label: 'One',
    },
  ]);
});

test('newCardEntries: disabled addons and missing manifests are excluded', () => {
  const withCards = manifest({
    contributes: { newCard: [{ id: 'one', label: 'One' }], cardActions: [] },
  });
  const disabled = addon({ enabled: false, manifest: withCards });
  const noManifest = addon({ manifest: null });
  assert.deepEqual(newCardEntries([disabled, noManifest]), []);
});

test('newCardEntries: dev addons are included like any other source', () => {
  const dev = addon({
    source: { kind: 'dev', url: 'http://localhost:5173' },
    manifest: manifest({
      contributes: { newCard: [{ id: 'one', label: 'One' }], cardActions: [] },
    }),
  });
  assert.equal(newCardEntries([dev]).length, 1);
});

test('newCardEntries: the icon resolver is applied when it returns a URL', () => {
  const a = addon({
    manifest: manifest({
      contributes: { newCard: [{ id: 'one', label: 'One' }], cardActions: [] },
    }),
  });
  const withIcon = newCardEntries([a], () => 'http://mzaddon.localhost/com.example.a/icon.png');
  assert.equal(withIcon[0].iconUrl, 'http://mzaddon.localhost/com.example.a/icon.png');
  const withoutIcon = newCardEntries([a], () => undefined);
  assert.equal(withoutIcon[0].iconUrl, undefined);
});

test('cardActionsFor: only actions whose kinds include the card type match', () => {
  const a = addon({
    manifest: manifest({
      contributes: {
        newCard: [],
        cardActions: [
          { id: 'both', label: 'Both', kinds: ['character', 'world'] },
          { id: 'char', label: 'Char', kinds: ['character'] },
          { id: 'world', label: 'World', kinds: ['world'] },
        ],
      },
    }),
  });
  assert.deepEqual(
    cardActionsFor([a], 'character').map((e) => e.contributionId),
    ['both', 'char']
  );
  assert.deepEqual(
    cardActionsFor([a], 'world').map((e) => e.contributionId),
    ['both', 'world']
  );
});

test('cardActionsFor: an empty kinds list never matches', () => {
  const a = addon({
    manifest: manifest({
      contributes: {
        newCard: [],
        cardActions: [{ id: 'none', label: 'None', kinds: [] }],
      },
    }),
  });
  assert.deepEqual(cardActionsFor([a], 'character'), []);
  assert.deepEqual(cardActionsFor([a], 'world'), []);
});

test('cardActionsFor: disabled addons are excluded, dev addons included', () => {
  const m = manifest({
    contributes: {
      newCard: [],
      cardActions: [{ id: 'act', label: 'Act', kinds: ['character'] }],
    },
  });
  const disabled = addon({ enabled: false, manifest: m });
  const dev = addon({ source: { kind: 'dev', url: 'http://localhost:5173' }, manifest: m });
  assert.deepEqual(cardActionsFor([disabled], 'character'), []);
  assert.equal(cardActionsFor([dev], 'character').length, 1);
});

test('pageAddons: only enabled addons with a page contribution', () => {
  const withPage = addon({
    manifest: manifest({ contributes: { page: { title: 'Page' }, newCard: [], cardActions: [] } }),
  });
  const noPage = addon({ id: 'com.example.b' });
  const disabled = addon({ id: 'com.example.c', enabled: false, manifest: withPage.manifest });
  assert.deepEqual(
    pageAddons([withPage, noPage, disabled]).map((a) => a.id),
    ['com.example.a']
  );
});
