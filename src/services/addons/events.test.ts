import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSession } from '../../types';
import { emitExtensionEvent } from './events';
import type { AddonRunSettings } from './extensions';
import type { AddonInfo, Manifest } from './types';

function extensionManifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    id: 'com.example.ext',
    name: 'Ext',
    version: '1.0.0',
    apiVersion: 2,
    author: 'me',
    description: '',
    entry: 'index.html',
    permissions: [],
    network: [],
    contributes: { newCard: [], cardActions: [] },
    background: true,
    slots: ['summary'],
    events: ['chat.opened', 'message.added', 'summary.updated'],
    ...overrides,
  };
}

function extensionAddon(overrides: Partial<AddonInfo> = {}): AddonInfo {
  return {
    id: 'com.example.ext',
    activeVersion: '1.0.0',
    previousVersion: null,
    source: { kind: 'file' },
    enabled: true,
    grantedPermissions: ['pipeline.provide', 'chat.read', 'memory.read', 'memory.write'],
    grantedNetwork: [],
    installedAt: 1000,
    updatedAt: 1000,
    autoUpdate: false,
    beta: false,
    pendingUpdate: null,
    manifest: extensionManifest(),
    ...overrides,
  };
}

const chat = { id: 'chat-1' } as unknown as ChatSession;
const settings: AddonRunSettings = { global_spicy_mode: false };

/** Collect the emissions instead of starting real background addons. */
function collector() {
  const emitted: Array<{ addonId: string; name: string; data: unknown }> = [];
  const emit = (addon: AddonInfo, name: string, data: unknown) => {
    emitted.push({ addonId: addon.id, name, data });
  };
  return { emitted, emit };
}

test('emits to every extension that declares the event and holds chat.read', () => {
  const { emitted, emit } = collector();
  const a = extensionAddon({ id: 'com.example.a' });
  const b = extensionAddon({ id: 'com.example.b' });
  emitExtensionEvent([a, b], settings, chat, 'message.added', { chatId: 'chat-1', messageId: 'm1', role: 'user' }, emit);
  assert.deepEqual(
    emitted.map((e) => e.addonId),
    ['com.example.a', 'com.example.b']
  );
  assert.equal(emitted[0].name, 'message.added');
});

test('skips non-extensions, undeclared events and missing chat.read', () => {
  const { emitted, emit } = collector();
  const plain = extensionAddon({ id: 'com.example.plain', manifest: extensionManifest({ slots: [], events: [] }) });
  const noDeclare = extensionAddon({ id: 'com.example.nd', manifest: extensionManifest({ events: ['chat.opened'] }) });
  const noRead = extensionAddon({ id: 'com.example.nr', grantedPermissions: ['pipeline.provide'] });
  emitExtensionEvent([plain, noDeclare, noRead], settings, chat, 'message.added', {}, emit);
  assert.equal(emitted.length, 0);
});

test('summary.updated and memories.changed also need memory.read', () => {
  const { emitted, emit } = collector();
  const noMemory = extensionAddon({ id: 'com.example.nm', grantedPermissions: ['chat.read'] });
  emitExtensionEvent([noMemory], settings, chat, 'summary.updated', { chatId: 'chat-1', by: null }, emit);
  assert.equal(emitted.length, 0, 'no memory.read: not emitted');
  emitExtensionEvent([noMemory], settings, chat, 'message.added', {}, emit);
  assert.equal(emitted.length, 1, 'chat.read alone is enough for other events');

  const withMemory = extensionAddon({
    id: 'com.example.wm',
    manifest: extensionManifest({ events: ['memories.changed'] }),
  });
  emitExtensionEvent([withMemory], settings, chat, 'memories.changed', { chatId: 'chat-1', added: 2 }, emit);
  assert.equal(emitted.length, 2);
});

test('a globally disabled addon is skipped unless a chat override enables it', () => {
  const { emitted, emit } = collector();
  const off = extensionAddon({ id: 'com.example.off', enabled: false });
  emitExtensionEvent([off], settings, chat, 'message.added', {}, emit);
  assert.equal(emitted.length, 0);

  const overrideChat = {
    id: 'chat-1',
    addon_overrides: { 'com.example.off': { enabled: true } },
  } as unknown as ChatSession;
  emitExtensionEvent([off], settings, overrideChat, 'message.added', {}, emit);
  assert.equal(emitted.length, 1, 'the chat override switches it on');
});

test('a spicy chat skips addons that have not opted in', () => {
  const { emitted, emit } = collector();
  const addon = extensionAddon({ id: 'com.example.ext' });
  const spicySettings: AddonRunSettings = { global_spicy_mode: true };
  const spicyChat = { id: 'chat-1', spicy_override: 'inherit' } as unknown as ChatSession;
  emitExtensionEvent([addon], spicySettings, spicyChat, 'message.added', {}, emit);
  assert.equal(emitted.length, 0, 'not allowed: no events in a spicy chat');

  const allowedSettings: AddonRunSettings = {
    global_spicy_mode: true,
    addon_extensions: { spicy_allowed: { 'com.example.ext': true } },
  };
  emitExtensionEvent([addon], allowedSettings, spicyChat, 'message.added', {}, emit);
  assert.equal(emitted.length, 1, 'allowed: events flow');

  // A chat whose spicy override is off is not spicy: no opt-in needed.
  const sfwChat = { id: 'chat-1', spicy_override: 'off' } as unknown as ChatSession;
  emitExtensionEvent([addon], spicySettings, sfwChat, 'message.added', {}, emit);
  assert.equal(emitted.length, 2, 'spicy override off: events flow without opt-in');
});
