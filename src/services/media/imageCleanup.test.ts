import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { FolioDatabase } from '../../db';
import { memoryStore } from '../sync/clock';
import { savePeer } from '../sync/state';
import { deleteUnusedImagesNow, findUnusedImages, imageRefs, sweepUnusedImages } from './imageCleanup';

let n = 0;
async function freshDb() {
  const db = new FolioDatabase(`img-${++n}`, memoryStore());
  await db.open();
  return db;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const img = (id: string) => ({ id, blob: new Blob(['x']), mime_type: 'image/png', created_at: Date.now() });
function card(id: string, extra: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id, type: 'world', name: id, description: '', personality: '', scenario: '', first_message: '',
    mes_example: '', system_prompt: '', visual_tags: '', tags: [], lorebook: [], npcs: [],
    created_at: now, updated_at: now, ...extra,
  } as never;
}

test('imageRefs finds every *_blob_id, nested too', () => {
  const refs = imageRefs({
    avatar_blob_id: 'a',
    npcs: [{ avatar_blob_id: 'b' }],
    locations: [{ background_blob_id: 'c' }],
    scene_image: { blob_id: 'd' },
    name: 'not-an-id',
  });
  assert.deepEqual([...refs].sort(), ['a', 'b', 'c', 'd']);
});

test('a replaced or deleted image is removed, a shared one is kept', async () => {
  const db = await freshDb();
  await db.mediaBlobs.bulkPut([img('old'), img('new'), img('shared'), img('npc')]);
  await db.cards.put(card('w', { avatar_blob_id: 'old', npcs: [{ id: 'k', avatar_blob_id: 'npc' }] }));
  await db.cards.put(card('copy', { avatar_blob_id: 'shared' }));

  // Replace the world's avatar (put over the existing row, as the editor saves).
  await db.cards.put(card('w', { avatar_blob_id: 'new', npcs: [{ id: 'k', avatar_blob_id: 'npc' }] }));
  await wait(1800);
  assert.equal(await db.mediaBlobs.get('old'), undefined, 'replaced avatar is deleted');
  assert.ok(await db.mediaBlobs.get('new'));
  assert.ok(await db.mediaBlobs.get('npc'), 'unchanged NPC portrait stays');

  // Another card shares an image: deleting one card keeps it.
  await db.cards.put(card('w2', { avatar_blob_id: 'shared' }));
  await db.cards.delete('w2');
  await wait(1800);
  assert.ok(await db.mediaBlobs.get('shared'), 'still used by "copy"');

  // Deleting the world removes its images.
  await db.cards.delete('w');
  await wait(1800);
  assert.equal(await db.mediaBlobs.get('new'), undefined);
  assert.equal(await db.mediaBlobs.get('npc'), undefined);
  // The deletes are local, so they leave tombstones and reach the other devices.
  assert.ok(await db.tombstones.get('mediaBlobs:old'));
});

test('the sweep only removes images unused for a day and synced since', async () => {
  const db = await freshDb();
  await db.mediaBlobs.bulkPut([img('orphan'), img('used')]);
  await db.cards.put(card('c', { avatar_blob_id: 'used' }));
  const later = Date.now() + 2 * 24 * 60 * 60_000;

  // Just arrived: kept, even with no paired devices.
  assert.equal(await sweepUnusedImages(db), 0);

  // A paired device we never finished a sync with: nothing is swept, however old.
  await savePeer(db, {
    id: 'peer:p', deviceId: 'p', name: 'PC', secret: '', role: 'host', pullCursor: 0, pushCursor: 0, knownUpTo: 0, pairedAt: 0,
  });
  assert.equal(await sweepUnusedImages(db, later), 0);

  // Synced, but before the image arrived: still kept.
  await db.syncMeta.update('peer:p', { lastSync: 1 });
  assert.equal(await sweepUnusedImages(db, later), 0);

  // Synced after it arrived, a day later: the orphan goes, the used image stays.
  await db.syncMeta.update('peer:p', { lastSync: later });
  assert.equal(await sweepUnusedImages(db, later), 1);
  assert.equal(await db.mediaBlobs.get('orphan'), undefined);
  assert.ok(await db.mediaBlobs.get('used'));
});

test('arrival time is stamped once and not reset by later sync bookkeeping', async () => {
  const db = await freshDb();
  await db.mediaBlobs.put(img('a'));
  const first = ((await db.mediaBlobs.get('a')) as { arrived_at?: number }).arrived_at!;
  assert.ok(first > 0);
  await wait(5);
  await db.mediaBlobs.update('a', { hlc: 'x' } as never);
  assert.equal(((await db.mediaBlobs.get('a')) as { arrived_at?: number }).arrived_at, first);
});

test('cleaning up by hand removes every unused image except ones that just arrived', async () => {
  const db = await freshDb();
  await db.mediaBlobs.bulkPut([img('old-orphan'), img('fresh-orphan'), img('used')]);
  await db.cards.put(card('c', { avatar_blob_id: 'used' }));
  // Pretend "old-orphan" arrived an hour ago (raw write, as an old version would have left it).
  await db.mediaBlobs.toCollection().modify((r: { id: string; arrived_at?: number }) => {
    if (r.id === 'old-orphan') r.arrived_at = Date.now() - 60 * 60_000;
  });
  const found = await findUnusedImages(db);
  assert.deepEqual(found.ids, ['old-orphan']);
  assert.equal(found.bytes, 1);
  await deleteUnusedImagesNow(db);
  assert.equal(await db.mediaBlobs.get('old-orphan'), undefined);
  assert.ok(await db.mediaBlobs.get('fresh-orphan'));
  assert.ok(await db.mediaBlobs.get('used'));
  assert.ok(await db.tombstones.get('mediaBlobs:old-orphan'), 'the delete syncs');
});
