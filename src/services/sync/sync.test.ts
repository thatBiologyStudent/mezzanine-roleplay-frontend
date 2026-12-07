import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, demoteSeededRows, FolioDatabase } from '../../db';
import { memoryStore } from './clock';
import { newPairingCode } from './crypto';
import { pairWithHost, startPairing, syncWithHost } from './protocol';
import { getConflicts, getPeer, listPeers, resetSyncCursorsFor, saveSyncConfig } from './state';
import { directTransport } from './transport';
import { resolveConflict } from './conflicts';

let n = 0;
async function device(name: string) {
  const db = new FolioDatabase(`test-${name}-${++n}`, memoryStore());
  await db.open();
  await saveSyncConfig(db, { deviceName: name });
  return db;
}

const tick = () => new Promise((r) => setTimeout(r, 5));

function card(id: string, name: string, extra: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id,
    type: 'character',
    name,
    description: '',
    personality: '',
    scenario: '',
    first_message: '',
    mes_example: '',
    system_prompt: '',
    visual_tags: '',
    tags: [],
    created_at: now,
    updated_at: now,
    ...extra,
  } as never;
}

async function pair(host: FolioDatabase, client: FolioDatabase) {
  const code = newPairingCode();
  await startPairing(host, code);
  await pairWithHost(client, directTransport(host), code.toLowerCase().replace(/-/g, ' '));
  return (await listPeers(client)).find((p) => p.role === 'host')!;
}

async function sync(host: FolioDatabase, client: FolioDatabase) {
  const peer = (await listPeers(client)).find((p) => p.role === 'host')!;
  return syncWithHost(client, peer, directTransport(host));
}

test('writes are stamped and deletes leave tombstones', async () => {
  const db = await device('solo');
  await db.cards.put(card('c1', 'Aria'));
  const a = (await db.cards.get('c1')) as unknown as { hlc: string; origin: string; seq: number };
  assert.ok(a.hlc && a.seq > 0);
  assert.equal(a.origin, db.clock.deviceId);
  await tick();
  await db.cards.update('c1', { name: 'Aria Vance' });
  const b = (await db.cards.get('c1')) as unknown as { hlc: string; seq: number };
  assert.ok(b.hlc > a.hlc && b.seq > a.seq);
  await db.cards.delete('c1');
  await tick();
  const stone = await db.tombstones.get('cards:c1');
  assert.ok(stone && stone.hlc > b.hlc);
});

test('pairing needs the right code', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  await startPairing(host, newPairingCode());
  await assert.rejects(pairWithHost(phone, directTransport(host), 'ABCD'), /Wrong pairing code/);
  const peer = await pair(host, phone);
  assert.equal(peer.name, 'pc');
  assert.equal((await getPeer(host, phone.clock.deviceId))?.name, 'phone');
});

test('two-way sync: rows, deletes and images travel both ways', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  await host.cards.put(card('pc-card', 'Ashfall'));
  await host.cards.put(card('doomed', 'Delete me'));
  await phone.cards.put(card('phone-card', 'Harrow'));
  await phone.chats.put({ id: 'chat1', card_id: 'phone-card', title: 'Session', updated_at: Date.now() } as never);
  await phone.messages.put({ id: 'm1', chat_id: 'chat1', parent_id: null, role: 'assistant', content: 'Hi', created_at: 1, updated_at: 1 } as never);
  await phone.mediaBlobs.put({ id: 'img1', blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }), mime_type: 'image/png', created_at: 1 });
  await pair(host, phone);

  const first = await sync(host, phone);
  assert.ok(first.pushed >= 3 && first.pulled >= 2, JSON.stringify(first));
  assert.equal((await host.cards.get('phone-card'))?.name, 'Harrow');
  assert.equal((await host.messages.get('m1'))?.content, 'Hi');
  assert.equal((await phone.cards.get('pc-card'))?.name, 'Ashfall');
  const img = await host.mediaBlobs.get('img1');
  assert.deepEqual([...new Uint8Array(await img!.blob.arrayBuffer())], [1, 2, 3, 4]);

  // Edits on both sides, and a delete on the host.
  await tick();
  await host.cards.delete('doomed');
  await phone.messages.update('m1', { content: 'Hello there' });
  await tick();
  await sync(host, phone);
  assert.equal(await phone.cards.get('doomed'), undefined);
  assert.equal((await host.messages.get('m1'))?.content, 'Hello there');

  // A quiet round moves nothing.
  const idle = await sync(host, phone);
  assert.equal(idle.pushed + idle.pulled, 0, JSON.stringify(idle));
});

test('both devices edit the same card offline: newest wins, the other is kept as a copy', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  await host.cards.put(card('shared', 'Kael'));
  await pair(host, phone);
  await sync(host, phone);

  await tick();
  await host.cards.update('shared', { description: 'pc version' });
  await tick();
  await phone.cards.update('shared', { description: 'phone version' });
  await tick();
  const r = await sync(host, phone);
  assert.equal(r.conflicts, 1);
  await sync(host, phone);

  for (const db of [host, phone]) {
    const all = await db.cards.toArray();
    assert.equal((await db.cards.get('shared'))?.description, 'phone version', 'newer edit wins');
    const copy = all.find((c) => c.name === 'Kael (conflict copy)');
    assert.equal(copy?.description, 'pc version', 'older edit kept as a copy');
  }
  assert.equal((await getConflicts(host)).length, 1);
});

test('chats continued on both devices become branches, nothing is lost', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  await host.messages.put({ id: 'root', chat_id: 'c', parent_id: null, role: 'assistant', content: 'Start', created_at: 1, updated_at: 1 } as never);
  await pair(host, phone);
  await sync(host, phone);
  await host.messages.put({ id: 'pc-reply', chat_id: 'c', parent_id: 'root', role: 'user', content: 'PC', created_at: 2, updated_at: 2 } as never);
  await phone.messages.put({ id: 'phone-reply', chat_id: 'c', parent_id: 'root', role: 'user', content: 'Phone', created_at: 2, updated_at: 2 } as never);
  await sync(host, phone);
  for (const db of [host, phone]) {
    const kids = await db.messages.where('parent_id').equals('root').toArray();
    assert.deepEqual(kids.map((m) => m.id).sort(), ['pc-reply', 'phone-reply']);
  }
});

test('settings sync but API keys stay per device unless allowed', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  await phone.settings.put({ id: 'app_settings', text_provider: { base_url: 'old', api_key: 'PHONE-KEY' } } as never);
  await pair(host, phone);
  await sync(host, phone);
  await tick();
  await host.settings.put({ id: 'app_settings', text_provider: { base_url: 'https://new', api_key: 'PC-KEY' } } as never);
  await tick();
  await sync(host, phone);
  const s = (await phone.settings.get('app_settings')) as unknown as { text_provider: { base_url: string; api_key: string } };
  assert.equal(s.text_provider.base_url, 'https://new');
  assert.equal(s.text_provider.api_key, 'PHONE-KEY');

  await saveSyncConfig(host, { syncApiKeys: true });
  await tick();
  await host.settings.update('app_settings', { 'text_provider.api_key': 'PC-KEY-2' } as never);
  await tick();
  await sync(host, phone);
  const s2 = (await phone.settings.get('app_settings')) as unknown as { text_provider: { api_key: string } };
  assert.equal(s2.text_provider.api_key, 'PC-KEY-2');
});

test('resetting a phone does not wipe the PC, and the phone gets everything back', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  await host.cards.put(card('keep', 'Keep me'));
  await pair(host, phone);
  await sync(host, phone);
  assert.ok(await phone.cards.get('keep'));

  await phone.quietly([phone.cards], () => phone.cards.clear());
  await resetSyncCursorsFor(phone);
  await sync(host, phone);
  assert.ok(await host.cards.get('keep'), 'host keeps its card');
  assert.ok(await phone.cards.get('keep'), 'phone receives it again');
});

test('the host relays one client\'s changes to another', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  const tablet = await device('tablet');
  await pair(host, phone);
  await pair(host, tablet);
  await phone.cards.put(card('from-phone', 'Phone card'));
  await sync(host, phone);
  await sync(host, tablet);
  assert.equal((await tablet.cards.get('from-phone'))?.name, 'Phone card');
  await tablet.cards.delete('from-phone');
  await tick();
  await sync(host, tablet);
  await sync(host, phone);
  assert.equal(await phone.cards.get('from-phone'), undefined);
});

test('upgrading an existing database stamps old rows and keeps them', async () => {
  const { default: Dexie } = await import('dexie');
  const name = `test-upgrade-${++n}`;
  const old = new Dexie(name);
  old.version(2).stores({
    cards: 'id, type, name, updated_at',
    chats: 'id, card_id, updated_at',
    messages: 'id, chat_id, parent_id, created_at',
    memories: 'id, chat_id, pinned, created_at',
    personas: 'id, name',
    mediaBlobs: 'id, created_at',
    settings: 'id',
    lorebooks: 'id, name, updated_at',
  });
  await old.table('cards').put(card('legacy', 'Legacy card', { updated_at: 1_700_000_000_000 }));
  await old.table('personas').put({ id: 'p1', name: 'Rowan', bio: '', created_at: 1_600_000_000_000 });
  old.close();

  const db = new FolioDatabase(name, memoryStore());
  await db.open();
  const row = (await db.cards.get('legacy')) as unknown as { name: string; hlc: string; seq: number };
  assert.equal(row.name, 'Legacy card');
  assert.ok(row.hlc && row.seq > 0, 'backfilled');
  const persona = (await db.personas.get('p1')) as unknown as { hlc: string };
  assert.ok(persona.hlc < row.hlc, 'older data keeps an older stamp');
  assert.equal((await db.cards.where('seq').above(0).count()), 1, 'indexed for sync');
});

test('starter content on a fresh device never overrides the PC', async () => {
  const { demoteSeededRows } = await import('../../db');
  const host = await device('pc');
  const phone = await device('phone');
  await host.settings.put({ id: 'app_settings', text_provider: { base_url: 'https://my-provider' } } as never);
  await host.cards.put(card('starter', 'Starter'));
  await host.cards.delete('starter');
  await tick();
  // The phone is installed later and seeds its defaults.
  const before = phone.clock.currentSeq();
  await phone.settings.put({ id: 'app_settings', text_provider: { base_url: 'default' } } as never);
  await phone.cards.put(card('starter', 'Starter'));
  await demoteSeededRows(phone, before);
  await pair(host, phone);
  await sync(host, phone);
  const s = (await phone.settings.get('app_settings')) as unknown as { text_provider: { base_url: string } };
  assert.equal(s.text_provider.base_url, 'https://my-provider');
  assert.equal(await host.cards.get('starter'), undefined, 'deleted starter stays deleted');
  assert.equal(await phone.cards.get('starter'), undefined);
});

test('pairing codes are four digits', () => {
  for (let i = 0; i < 200; i++) assert.match(newPairingCode(), /^\d{4}$/);
});

test('a fresh install never wipes a configured device; settings merge field by field', async () => {
  // Phone: set up long ago (an older version, so no per-field stamps).
  const phone = await device('phone-cfg');
  await phone.settings.put({
    ...DEFAULT_SETTINGS,
    saved_text_models: [{ id: 'm1', name: 'DeepSeek', model: 'deepseek-v4.1-flash' }],
    text_provider: { ...DEFAULT_SETTINGS.text_provider, api_key: 'phone-key', model: 'deepseek-v4.1-flash' },
  } as never);
  await tick();

  // PC: fresh install. Starter settings, then the user flips one option, saving the whole row.
  const pc = await device('pc-fresh');
  const before = pc.clock.currentSeq();
  await pc.settings.put(DEFAULT_SETTINGS);
  await demoteSeededRows(pc, before);
  await tick();
  const pcRow = (await pc.settings.get('app_settings'))!;
  await pc.settings.put({ ...pcRow, spicy_blur_images: !pcRow.spicy_blur_images });

  await pair(pc, phone);
  await sync(pc, phone);
  await sync(pc, phone);

  const phoneNow = (await phone.settings.get('app_settings'))!;
  const pcNow = (await pc.settings.get('app_settings'))!;
  for (const [who, row] of [['phone', phoneNow], ['pc', pcNow]] as const) {
    assert.equal(row.saved_text_models.length, 1, `${who} keeps the phone's saved model`);
    assert.equal(row.text_provider.model, 'deepseek-v4.1-flash', `${who} has the phone's provider`);
    assert.equal(row.spicy_blur_images, !DEFAULT_SETTINGS.spicy_blur_images, `${who} has the PC's change`);
  }
  assert.equal(phoneNow.text_provider.api_key, 'phone-key', 'keys stay on the phone');
  assert.equal(pcNow.text_provider.api_key, '', 'keys are not sent unless asked');

  // A later edit on either side wins for that field only, and the sync settles (no ping-pong).
  await tick();
  await pc.settings.update('app_settings', { global_spicy_mode: true });
  await sync(pc, phone);
  const r1 = await sync(pc, phone);
  assert.equal((await phone.settings.get('app_settings'))!.global_spicy_mode, true);
  assert.equal((await phone.settings.get('app_settings'))!.saved_text_models.length, 1);
  assert.equal(r1.pushed + r1.pulled, 0, 'nothing left to exchange');
});

async function conflictedPair() {
  const host = await device('pc');
  const phone = await device('phone');
  await host.cards.put(card('shared', 'Kael'));
  await pair(host, phone);
  await sync(host, phone);
  await tick();
  await host.cards.update('shared', { description: 'pc version' });
  await tick();
  await phone.cards.update('shared', { description: 'phone version' });
  await tick();
  await sync(host, phone);
  await sync(host, phone);
  return { host, phone };
}

test('a conflict can be resolved by hand on either device, and the copy disappears everywhere', async () => {
  // Keep the older (PC) version, chosen on the phone.
  const { host, phone } = await conflictedPair();
  const [entry] = await getConflicts(phone);
  assert.ok(entry, 'the phone logs the conflict too');
  assert.equal(entry.kept, 'this device', "the phone's newer edit kept its place");
  await resolveConflict(phone, entry, 'copy');
  await sync(host, phone);
  await sync(host, phone);
  for (const db of [host, phone]) {
    const all = await db.cards.toArray();
    assert.equal(all.length, 1, 'no copy left');
    assert.equal(all[0].id, 'shared', 'the original id (and its chats) stays');
    assert.equal(all[0].name, 'Kael');
    assert.equal(all[0].description, 'pc version');
  }
  assert.equal((await getConflicts(phone)).length, 0);

  // Keep the version in place, chosen on the PC.
  const second = await conflictedPair();
  const [hostEntry] = await getConflicts(second.host);
  await resolveConflict(second.host, hostEntry, 'original');
  await sync(second.host, second.phone);
  for (const db of [second.host, second.phone]) {
    const all = await db.cards.toArray();
    assert.equal(all.length, 1);
    assert.equal(all[0].description, 'phone version');
  }
});

test('no conflict copies for identical edits or untouched starter content', async () => {
  const host = await device('pc');
  const phone = await device('phone');
  // Starter content: the same ids on both fresh installs.
  for (const db of [host, phone]) {
    const before = db.clock.currentSeq();
    await db.cards.put(card('card-aria-vance', 'Aria Vance'));
    await demoteSeededRows(db, before);
  }
  await host.cards.put(card('shared', 'Kael'));
  await pair(host, phone);
  await sync(host, phone);
  // Both devices make the same edit offline.
  await tick();
  await host.cards.update('shared', { description: 'same' });
  await tick();
  await phone.cards.update('shared', { description: 'same' });
  await tick();
  const r = await sync(host, phone);
  await sync(host, phone);
  assert.equal(r.conflicts, 0);
  for (const db of [host, phone]) {
    assert.equal((await db.cards.toArray()).filter((c) => /conflict copy/.test(c.name)).length, 0);
  }
});
