import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSession } from '../../types';
import type { AddonInfo, Manifest, SettingDecl } from './types';
import {
  coerceSettingValue,
  effectiveEnabled,
  effectiveSettings,
  extendSlotProviders,
  isExtension,
  contestedSlots,
  resolveSlotProvider,
  settingDefault,
  slotConflicts,
  type AddonChatContext,
} from './extensions';

function manifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    id: 'com.example.a',
    name: 'A',
    version: '1.0.0',
    apiVersion: 2,
    author: 'me',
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
    installedAt: 1000,
    updatedAt: 1000,
    autoUpdate: false,
    beta: false,
    pendingUpdate: null,
    manifest: manifest(),
    ...overrides,
  };
}

function decl(overrides: Partial<SettingDecl> = {}): SettingDecl {
  return { id: 's', label: 'S', type: 'text', ...overrides };
}

function chatWith(overrides: Record<string, { enabled?: boolean; values?: Record<string, unknown> }>): Pick<ChatSession, 'addon_overrides'> {
  return { addon_overrides: overrides };
}

test('isExtension: slots or events make a manifest an extension', () => {
  assert.equal(isExtension(null), false);
  assert.equal(isExtension(undefined), false);
  assert.equal(isExtension(manifest()), false);
  assert.equal(isExtension(manifest({ slots: ['summary'] })), true);
  assert.equal(isExtension(manifest({ events: ['chat.opened'] })), true);
});

test('coerceSettingValue: boolean', () => {
  const d = decl({ type: 'boolean' });
  assert.equal(coerceSettingValue(d, true), true);
  assert.equal(coerceSettingValue(d, false), false);
  assert.equal(coerceSettingValue(d, 'true'), undefined);
  assert.equal(coerceSettingValue(d, 1), undefined);
  assert.equal(coerceSettingValue(d, undefined), undefined);
});

test('coerceSettingValue: number clamps, rounds to step, rejects bad types', () => {
  const d = decl({ type: 'number', min: 0, max: 10, step: 0.5 });
  assert.equal(coerceSettingValue(d, 5), 5);
  assert.equal(coerceSettingValue(d, -3), 0, 'clamped to min');
  assert.equal(coerceSettingValue(d, 99), 10, 'clamped to max');
  assert.equal(coerceSettingValue(d, 5.3), 5.5, 'rounded to the nearest step from min');
  assert.equal(coerceSettingValue(d, 5.2), 5, 'rounded down');
  assert.equal(coerceSettingValue(d, NaN), undefined);
  assert.equal(coerceSettingValue(d, Infinity), undefined);
  assert.equal(coerceSettingValue(d, '5'), undefined);
});

test('coerceSettingValue: number step rounding is relative to min', () => {
  // Multiples from min=1 with step 2: 1, 3, 5.
  const d = decl({ type: 'number', min: 1, max: 5, step: 2 });
  assert.equal(coerceSettingValue(d, 2), 3, 'round((2-1)/2)=round(0.5)=1 -> 1*2+1');
  assert.equal(coerceSettingValue(d, 4), 5, 'round((4-1)/2)=round(1.5)=2 -> 2*2+1');
  assert.equal(coerceSettingValue(d, 1), 1);
  assert.equal(coerceSettingValue(d, 5), 5);
});

test('coerceSettingValue: select must be one of the options', () => {
  const d = decl({
    type: 'select',
    options: [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ],
  });
  assert.equal(coerceSettingValue(d, 'a'), 'a');
  assert.equal(coerceSettingValue(d, 'c'), undefined, 'not an option');
  assert.equal(coerceSettingValue(d, 1), undefined);
  assert.equal(coerceSettingValue(decl({ type: 'select' }), 'a'), undefined, 'no options at all');
});

test('coerceSettingValue: text/textarea cut to maxLength (default 10000)', () => {
  const d = decl({ type: 'text', maxLength: 5 });
  assert.equal(coerceSettingValue(d, 'hello world'), 'hello');
  assert.equal(coerceSettingValue(d, 'hi'), 'hi');
  assert.equal(coerceSettingValue(d, 42), undefined);
  const big = decl({ type: 'textarea' });
  assert.equal((coerceSettingValue(big, 'x'.repeat(10001)) as string).length, 10000);
});

test('coerceSettingValue: connection is a string of at most 400 chars', () => {
  const d = decl({ type: 'connection' });
  assert.equal(coerceSettingValue(d, 'conn-1'), 'conn-1');
  assert.equal(coerceSettingValue(d, 'x'.repeat(401)), undefined);
  assert.equal((coerceSettingValue(d, 'x'.repeat(400)) as string).length, 400);
  assert.equal(coerceSettingValue(d, 7), undefined);
});

test('coerceSettingValue: unknown kind yields undefined', () => {
  assert.equal(coerceSettingValue(decl({ type: 'color' }), 'red'), undefined);
});

test('settingDefault: valid declared default wins, else kind fallback', () => {
  assert.equal(settingDefault(decl({ type: 'boolean', default: true })), true);
  assert.equal(settingDefault(decl({ type: 'boolean', default: 'yes' })), false, 'invalid default -> fallback');
  assert.equal(settingDefault(decl({ type: 'boolean' })), false);
  assert.equal(settingDefault(decl({ type: 'number', min: 2, max: 9 })), 2, 'number falls back to min');
  assert.equal(settingDefault(decl({ type: 'number' })), 0);
  assert.equal(
    settingDefault(
      decl({
        type: 'select',
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
      }),
    ),
    'a',
    'select falls back to the first option value',
  );
  assert.equal(settingDefault(decl({ type: 'text' })), '');
  assert.equal(settingDefault(decl({ type: 'textarea' })), '');
  assert.equal(settingDefault(decl({ type: 'connection' })), '');
  // A declared default outside the kind rules is not used.
  assert.equal(
    settingDefault(
      decl({
        type: 'select',
        default: 'zzz',
        options: [{ value: 'a', label: 'A' }],
      }),
    ),
    'a',
  );
});

test('effectiveSettings: chat scope prefers the chat value, then global, then default', () => {
  const m = manifest({
    settings: [
      decl({ id: 'mode', type: 'select', scope: 'chat', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }),
      decl({ id: 'temp', type: 'number', scope: 'chat', min: 0, max: 2 }),
      decl({ id: 'notes', type: 'text' }),
    ],
  });
  const result = effectiveSettings(
    m,
    { mode: 'a', temp: 1, notes: 'global note' },
    { mode: 'b', temp: 'hot', notes: 'chat note' },
  );
  assert.equal(result.mode, 'b', 'chat-scoped: chat value wins');
  assert.equal(result.temp, 1, 'chat value not a number -> falls back to the global value');
  assert.equal(result.notes, 'global note', 'not chat-scoped: the chat value is ignored');

  // An out-of-range chat number clamps into [min, max] instead of falling back.
  const clamped = effectiveSettings(m, { temp: 1 }, { temp: 99 });
  assert.equal(clamped.temp, 2);
});

test('effectiveSettings: falls back to the default when nothing coerces', () => {
  const m = manifest({
    settings: [
      decl({ id: 'on', type: 'boolean' }),
      decl({ id: 'temp', type: 'number', min: 1, max: 2 }),
    ],
  });
  assert.deepEqual(effectiveSettings(m, { on: 'yes', temp: 'hot' }), { on: false, temp: 1 });
  assert.deepEqual(effectiveSettings(m), { on: false, temp: 1 });
});

test('effectiveEnabled: chat override wins, else the global flag; null manifest is always off', () => {
  const a = addon({ enabled: true });
  assert.equal(effectiveEnabled(a), true);
  assert.equal(effectiveEnabled(a, chatWith({ 'com.example.a': { enabled: false } })), false);
  assert.equal(effectiveEnabled(a, chatWith({ 'com.example.a': { enabled: true } })), true);
  assert.equal(effectiveEnabled(a, chatWith({ 'com.example.a': { enabled: 'yes' as unknown as boolean } })), true, 'non-boolean override ignored');
  const off = addon({ enabled: false });
  assert.equal(effectiveEnabled(off), false);
  assert.equal(effectiveEnabled(off, chatWith({ 'com.example.a': { enabled: true } })), true);
  assert.equal(effectiveEnabled(addon({ manifest: null })), false);
  assert.equal(effectiveEnabled(addon({ manifest: null }), chatWith({ 'com.example.a': { enabled: true } })), false);
});

test('resolveSlotProvider: none, one, missing permission, disabled per chat', () => {
  const provider = (id: string, installedAt: number, extra: Partial<AddonInfo> = {}) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide', 'chat.read', 'memory.write'],
      manifest: manifest({ id, slots: ['summary'] }),
      ...extra,
    });
  const settings = {};

  assert.equal(resolveSlotProvider('summary', [], settings), null, 'no addons');
  assert.equal(
    resolveSlotProvider('summary', [provider('com.example.a', 1000)], settings)?.addon.id,
    'com.example.a',
  );
  assert.equal(
    resolveSlotProvider('summary', [provider('com.example.a', 1000)], settings)?.conflict,
    false,
  );
  assert.equal(
    resolveSlotProvider(
      'summary',
      [provider('com.example.a', 1000, { grantedPermissions: ['pipeline.provide', 'chat.read'] })],
      settings,
    ),
    null,
    'missing memory.write excludes the candidate',
  );
  assert.equal(
    resolveSlotProvider(
      'summary',
      [provider('com.example.a', 1000, { enabled: false })],
      settings,
    ),
    null,
    'globally disabled is excluded',
  );
  assert.equal(
    resolveSlotProvider(
      'summary',
      [provider('com.example.a', 1000)],
      settings,
      chatWith({ 'com.example.a': { enabled: false } }),
    ),
    null,
    'disabled for this chat is excluded',
  );
  assert.equal(
    resolveSlotProvider('memory.recall', [provider('com.example.a', 1000)], settings),
    null,
    'a different slot has different requirements',
  );
});

test('resolveSlotProvider: two candidates — owner pick wins, else earliest + conflict', () => {
  const provider = (id: string, installedAt: number) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide', 'chat.read', 'memory.write'],
      manifest: manifest({ id, slots: ['summary'] }),
    });
  const a = provider('com.example.a', 1000);
  const b = provider('com.example.b', 2000);

  const owned = resolveSlotProvider(
    'summary',
    [a, b],
    { addon_extensions: { slot_owners: { summary: 'com.example.b' } } },
  );
  assert.equal(owned?.addon.id, 'com.example.b');
  assert.equal(owned?.conflict, false);

  const noOwner = resolveSlotProvider('summary', [a, b], {});
  assert.equal(noOwner?.addon.id, 'com.example.a', 'earliest installedAt wins');
  assert.equal(noOwner?.conflict, true);

  // An owner pick that is not a candidate is ignored.
  const staleOwner = resolveSlotProvider(
    'summary',
    [a, b],
    { addon_extensions: { slot_owners: { summary: 'com.example.c' } } },
  );
  assert.equal(staleOwner?.addon.id, 'com.example.a');
  assert.equal(staleOwner?.conflict, true);
});

test('slotConflicts: other enabled extensions declaring the same slot', () => {
  const a = addon({ id: 'com.example.a', manifest: manifest({ id: 'com.example.a', slots: ['summary'] }) });
  const b = addon({ id: 'com.example.b', manifest: manifest({ id: 'com.example.b', slots: ['summary', 'relations'] }) });
  const c = addon({ id: 'com.example.c', enabled: false, manifest: manifest({ id: 'com.example.c', slots: ['summary'] }) });
  const d = addon({ id: 'com.example.d', manifest: manifest({ id: 'com.example.d' }) }); // not an extension

  const conflicts = slotConflicts(a, [a, b, c, d]);
  assert.deepEqual(
    conflicts.map((c2) => [c2.slot, c2.other.id]),
    [['summary', 'com.example.b']],
    'only the globally enabled extension declaring the slot counts',
  );

  // b declares summary and relations; a declares only summary.
  const bConflicts = slotConflicts(b, [a, b]);
  assert.deepEqual(
    bConflicts.map((c2) => [c2.slot, c2.other.id]),
    [['summary', 'com.example.a']],
  );
});

test('contestedSlots: slots another enabled extension already provides', () => {
  const provider = (id: string, installedAt: number, slots: string[]) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide', 'chat.read', 'memory.write', 'memory.read'],
      manifest: manifest({ id, slots }),
    });
  const y = provider('com.example.y', 1000, ['summary', 'memory.recall']);
  const x = provider('com.example.x', 2000, ['summary', 'relations']);
  const all = [y, x];

  // x is off: without it, y provides summary; relations has no one.
  const off = { ...x, enabled: false };
  assert.deepEqual(contestedSlots(off, [y, off], {}), [{ slot: 'summary', ownerId: 'com.example.y' }]);

  // x is on and earliest-free: y still provides summary without x; relations is uncontested.
  assert.deepEqual(contestedSlots(x, all, {}), [{ slot: 'summary', ownerId: 'com.example.y' }]);

  // No other provider: nothing contested.
  const solo = provider('com.example.solo', 3000, ['relations']);
  assert.deepEqual(contestedSlots(solo, [solo], {}), []);

  // The user already picked x as owner: already decided, not contested.
  const owned = contestedSlots(x, all, { addon_extensions: { slot_owners: { summary: 'com.example.x' } } });
  assert.deepEqual(owned, []);

  // A disabled other extension provides nothing.
  const yOff = { ...y, enabled: false };
  assert.deepEqual(contestedSlots(x, [yOff, x], {}), []);
});

test('spicy chats: an addon without the opt-in is off, an allowed one runs', () => {
  const provider = addon({
    id: 'com.example.a',
    grantedPermissions: ['pipeline.provide', 'chat.read', 'memory.write'],
    manifest: manifest({ id: 'com.example.a', slots: ['summary'] }),
  });
  const spicySettings = { global_spicy_mode: true };
  const spicyChat = { addon_overrides: {}, spicy_override: 'inherit' } satisfies AddonChatContext;

  assert.equal(resolveSlotProvider('summary', [provider], spicySettings, spicyChat), null, 'spicy chat, not allowed');
  // A chat override that switches the addon on does not bypass the spicy opt-in.
  const overrideOn = {
    addon_overrides: { 'com.example.a': { enabled: true } },
    spicy_override: 'inherit',
  } satisfies AddonChatContext;
  assert.equal(resolveSlotProvider('summary', [provider], spicySettings, overrideOn), null, 'override on is still off in a spicy chat');

  const allowed = {
    global_spicy_mode: true,
    addon_extensions: { spicy_allowed: { 'com.example.a': true } },
  };
  assert.equal(
    resolveSlotProvider('summary', [provider], allowed, spicyChat)?.addon.id,
    'com.example.a',
    'allowed: provider',
  );

  // A chat whose spicy override is off is not spicy: no opt-in needed.
  const sfwChat = { addon_overrides: {}, spicy_override: 'off' } satisfies AddonChatContext;
  assert.equal(
    resolveSlotProvider('summary', [provider], spicySettings, sfwChat)?.addon.id,
    'com.example.a',
    'spicy override off: provider without opt-in',
  );

  // Global spicy mode with no chat (Settings) hides the addon too.
  assert.equal(resolveSlotProvider('summary', [provider], spicySettings, null), null, 'global spicy, no opt-in');
  assert.equal(
    resolveSlotProvider('summary', [provider], allowed, null)?.addon.id,
    'com.example.a',
    'global spicy, allowed: provider',
  );
});

test('extendSlotProviders: slot_order first, then install time; permissions and spicy filter', () => {
  const provider = (id: string, installedAt: number, extra: Partial<AddonInfo> = {}) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide', 'chat.read', 'prompt.write'],
      manifest: manifest({ id, slots: ['prompt.block'] }),
      ...extra,
    });
  const a = provider('com.example.a', 1000);
  const b = provider('com.example.b', 2000);
  const c = provider('com.example.c', 3000);
  const noPermission = provider('com.example.no', 500, { grantedPermissions: ['pipeline.provide', 'chat.read'] });
  const off = provider('com.example.off', 100, { enabled: false });
  const addons = [a, b, c, noPermission, off];

  assert.equal(resolveSlotProvider('prompt.block', [a], {}), null, 'extend slots have no single owner');
  assert.deepEqual(contestedSlots(a, [a, b], {}), [], 'extend slots do not trigger replace-slot conflicts');
  assert.deepEqual(
    extendSlotProviders('prompt.block', addons, {}, null).map((addon) => addon.id),
    ['com.example.a', 'com.example.b', 'com.example.c'],
  );
  assert.deepEqual(
    extendSlotProviders(
      'prompt.block',
      addons,
      { addon_extensions: { slot_order: { 'prompt.block': ['com.example.c', 'com.example.a'] } } },
      null,
    ).map((addon) => addon.id),
    ['com.example.c', 'com.example.a', 'com.example.b'],
  );

  const spicy = { global_spicy_mode: true, addon_extensions: { spicy_allowed: { 'com.example.a': true } } };
  assert.deepEqual(
    extendSlotProviders('prompt.block', [a, b], spicy, null).map((addon) => addon.id),
    ['com.example.a'],
  );
});

test('reply.post and import.format are extend slots with no single-owner conflict', () => {
  for (const slot of ['reply.post', 'import.format'] as const) {
    const provider = (id: string) =>
      addon({
        id,
        grantedPermissions: ['pipeline.provide', 'chat.read', 'prompt.write'],
        manifest: manifest({ id, slots: [slot] }),
      });
    const a = provider('com.example.a');
    const b = provider('com.example.b');
    assert.equal(resolveSlotProvider(slot, [a], {}), null);
    assert.deepEqual(contestedSlots(a, [a, b], {}), []);
    assert.deepEqual(
      extendSlotProviders(slot, [a, b], {}, null).map((addon) => addon.id),
      ['com.example.a', 'com.example.b'],
    );
  }
});
