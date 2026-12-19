import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bridge } from './bridge';
import {
  __resetBackgroundHost,
  callAddonSlot,
  emitAddonEvent,
  getBackgroundChatId,
  getRunningBackground,
  markBackgroundReady,
  setBackgroundBridge,
  startBackgroundAddon,
  stopBackgroundAddon,
  sweepIdle,
  syncBackgroundAddons,
} from './backgroundHost';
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
    events: ['chat.opened'],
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
    grantedPermissions: ['pipeline.provide', 'chat.read', 'memory.write'],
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

function fakeBridge(overrides: Partial<Bridge> = {}) {
  const calls: Array<{ slot: string; input: unknown; timeoutMs: number }> = [];
  const emitted: Array<{ name: string; data: unknown }> = [];
  let disposed = false;
  const bridge: Bridge = {
    callSlot: async (slot, input, timeoutMs) => {
      calls.push({ slot, input, timeoutMs });
      return { ok: true };
    },
    emit: (name, data) => {
      emitted.push({ name, data });
    },
    dispose: () => {
      disposed = true;
    },
    ...overrides,
  };
  return { bridge, calls, emitted, isDisposed: () => disposed };
}

/** Start an addon and drive it to ready with a fake bridge. */
async function startReady(addon: AddonInfo, bridge: Bridge): Promise<void> {
  const started = startBackgroundAddon(addon);
  setBackgroundBridge(addon.id, bridge);
  markBackgroundReady(addon.id);
  await started;
}

beforeEach(() => __resetBackgroundHost());

test('start -> ready -> callSlot: resolves on hello, call reaches the bridge', async () => {
  const addon = extensionAddon();
  const started = startBackgroundAddon(addon);
  assert.equal(getRunningBackground().length, 1, 'the entry is visible immediately');
  assert.equal(getRunningBackground()[0].id, addon.id);

  const { bridge, calls } = fakeBridge();
  setBackgroundBridge(addon.id, bridge);
  markBackgroundReady(addon.id);
  await started; // resolves when the hello arrives

  const result = await callAddonSlot(addon, 'summary', { chatId: 'chat-1', text: 'hi' }, 5000);
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].slot, 'summary');
  assert.equal(calls[0].timeoutMs, 5000);
  assert.equal(getBackgroundChatId(addon.id), 'chat-1', 'the input chatId is remembered');

  // A non-string chatId clears it.
  await callAddonSlot(addon, 'summary', { chatId: 42 }, 5000);
  assert.equal(getBackgroundChatId(addon.id), null);
});

test('start rejects after 15 s with "did not start" and removes the entry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const addon = extensionAddon();
  const started = startBackgroundAddon(addon);
  const assertion = assert.rejects(started, /did not start/);
  t.mock.timers.tick(15000);
  await assertion;
  assert.equal(getRunningBackground().length, 0, 'the entry is removed');
});

test('start of an already-running addon resolves immediately once ready', async () => {
  const addon = extensionAddon();
  await startReady(addon, fakeBridge().bridge);
  await startBackgroundAddon(addon); // no new wait, no new entry
  assert.equal(getRunningBackground().length, 1);
});

test('stopBackgroundAddon disposes the bridge and rejects pending starts', async () => {
  const addon = extensionAddon();
  const started = startBackgroundAddon(addon);
  const { bridge, isDisposed } = fakeBridge();
  setBackgroundBridge(addon.id, bridge);
  const assertion = assert.rejects(started, /was stopped/);
  stopBackgroundAddon(addon.id);
  await assertion;
  assert.ok(isDisposed());
  assert.equal(getRunningBackground().length, 0);
});

test('emitAddonEvent: only declared events start the addon and reach the bridge', async () => {
  const addon = extensionAddon();
  emitAddonEvent(addon, 'message.added', {}); // not declared
  assert.equal(getRunningBackground().length, 0, 'an undeclared event does not start the addon');

  emitAddonEvent(addon, 'chat.opened', { id: 'c1' }); // declared
  assert.equal(getRunningBackground().length, 1, 'a declared event starts the addon');
  const { bridge, emitted } = fakeBridge();
  setBackgroundBridge(addon.id, bridge);
  markBackgroundReady(addon.id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(emitted, [{ name: 'chat.opened', data: { id: 'c1' } }]);
});

test('sweepIdle stops idle entries but not busy ones', async () => {
  const addon = extensionAddon();
  let resolveCall: (value: unknown) => void = () => {};
  const { bridge, isDisposed } = fakeBridge({
    callSlot: () =>
      new Promise((resolve) => {
        resolveCall = resolve;
      }),
  });
  await startReady(addon, bridge);

  const pending = callAddonSlot(addon, 'summary', {}, 5000);
  await new Promise((resolve) => setTimeout(resolve, 0)); // let inFlight increment
  sweepIdle(Date.now() + 10 * 60 * 1000);
  assert.equal(getRunningBackground().length, 1, 'a call in flight blocks the sweep');

  resolveCall({ ok: true });
  await pending;
  sweepIdle(Date.now() + 10 * 60 * 1000);
  assert.equal(getRunningBackground().length, 0, 'once idle for 5 minutes the entry is stopped');
  assert.ok(isDisposed(), 'the sweep disposed the bridge');
});

test('sweepIdle keeps recently used entries', async () => {
  const addon = extensionAddon();
  await startReady(addon, fakeBridge().bridge);
  sweepIdle(Date.now() + 4 * 60 * 1000); // 4 minutes: under the 5 minute idle limit
  assert.equal(getRunningBackground().length, 1);
});

test('syncBackgroundAddons stops removed and non-extension addons but keeps disabled ones', async () => {
  const a = extensionAddon({ id: 'com.example.a' });
  const b = extensionAddon({ id: 'com.example.b' });
  await startReady(a, fakeBridge().bridge);
  await startReady(b, fakeBridge().bridge);
  assert.equal(getRunningBackground().length, 2);

  // b is gone from the list: it stops. a is globally disabled but stays running
  // (a chat override can switch it on for one chat; the idle sweep stops it once
  // nothing calls it).
  syncBackgroundAddons([{ ...a, enabled: false }]);
  assert.deepEqual(getRunningBackground().map((x) => x.id), ['com.example.a']);

  // An idle disabled addon is still stopped by the sweep.
  sweepIdle(Date.now() + 10 * 60 * 1000);
  assert.equal(getRunningBackground().length, 0);

  // An addon whose manifest no longer declares slots or events stops too.
  const c = extensionAddon({ id: 'com.example.c' });
  await startReady(c, fakeBridge().bridge);
  syncBackgroundAddons([{ ...c, manifest: extensionManifest({ slots: [], events: [] }) }]);
  assert.equal(getRunningBackground().length, 0);

  // A plain refresh (same addon still installed) keeps it running.
  const d = extensionAddon({ id: 'com.example.d' });
  await startReady(d, fakeBridge().bridge);
  syncBackgroundAddons([{ ...d, activeVersion: '1.0.1' }]);
  assert.deepEqual(getRunningBackground().map((x) => x.id), ['com.example.d']);
});
