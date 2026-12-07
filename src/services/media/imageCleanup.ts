/**
 * Removes images nothing points to any more.
 *
 * Images live in `mediaBlobs` and are referenced by id from cards (avatar, NPC portraits,
 * location backdrops), personas, chats and messages (scene images). Replacing or deleting any of
 * those leaves the old image behind; it would still take space and still travel on every first
 * sync. Two passes clean that up:
 *
 * - Right after a local edit: images the edited or deleted rows pointed to are deleted at once,
 *   unless something else still uses them (a copied card can share its portrait).
 * - A full sweep, after a successful sync and at start-up: catches leftovers from older versions.
 *   It only removes an image that arrived on this device more than a day ago and has been through
 *   a completed sync with every paired device since. An image that arrived just before its card
 *   (a sync cut off half-way) is not mistaken for an unused one.
 * - By hand ("Clean up unused images now"): everything unused, without the day's wait.
 *
 * "Arrived" is `arrived_at`, stamped once when the image row is created on this device (made
 * here, restored, or received by sync). Later sync bookkeeping on the row does not reset it.
 *
 * Deletes are normal local deletes, so they reach the other devices through sync.
 */
import type Dexie from 'dexie';
import type { Transaction } from 'dexie';
import type { FolioDatabase } from '../../db';
import { modeOf } from '../sync/hooks';
import { listPeers } from '../sync/state';

/** Tables whose rows can point at images. */
const REFERENCING_TABLES = ['cards', 'chats', 'messages', 'personas', 'lorebooks', 'settings'] as const;
/** Tables where replacing or deleting a row can orphan an image. */
const WATCHED_TABLES = ['cards', 'chats', 'messages', 'personas'] as const;

const SWEEP_GRACE_MS = 24 * 60 * 60_000;
/** Images younger than this are left alone even by hand: a sync may still be delivering their cards. */
const MANUAL_GRACE_MS = 10 * 60_000;

/** When the image arrived on this device; older rows fall back to when it was made. */
function arrivedAt(rec: { arrived_at?: number; created_at?: number } | undefined, fallback: number): number {
  return Number(rec?.arrived_at ?? rec?.created_at ?? fallback);
}

/** Every image id in a row: any string under a key ending in `blob_id`. */
export function imageRefs(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) imageRefs(v, out);
  } else if (value && typeof value === 'object' && !(value instanceof Blob)) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string') {
        if (v && /blob_id$/i.test(k)) out.add(v);
      } else {
        imageRefs(v, out);
      }
    }
  }
  return out;
}

/** Of `candidates`, the ids that some row still uses. */
async function stillUsed(db: FolioDatabase, candidates: Set<string>): Promise<Set<string>> {
  const used = new Set<string>();
  // Any string field counts, not only `*_blob_id`, so an unknown field never loses its image.
  const scan = (v: unknown) => {
    if (typeof v === 'string') {
      if (candidates.has(v)) used.add(v);
    } else if (Array.isArray(v)) {
      for (const x of v) scan(x);
    } else if (v && typeof v === 'object' && !(v instanceof Blob)) {
      for (const x of Object.values(v)) scan(x);
    }
  };
  for (const name of REFERENCING_TABLES) {
    await db.table(name).each((row: unknown) => scan(row));
    if (used.size === candidates.size) break;
  }
  return used;
}

/** Delete the given images if nothing uses them. Returns how many were deleted. */
export async function deleteImagesIfUnused(db: FolioDatabase, ids: Iterable<string>): Promise<number> {
  const candidates = new Set([...ids].filter(Boolean));
  if (candidates.size === 0) return 0;
  const used = await stillUsed(db, candidates);
  const unused = [...candidates].filter((id) => !used.has(id));
  if (unused.length === 0) return 0;
  const existing = (await db.mediaBlobs.bulkGet(unused)).filter(Boolean).map((r) => r!.id);
  if (existing.length > 0) await db.mediaBlobs.bulkDelete(existing);
  return existing.length;
}

/** Full sweep for images nothing uses (see the file comment for the safety rules). */
export async function sweepUnusedImages(db: FolioDatabase, now = Date.now()): Promise<number> {
  const peers = await listPeers(db);
  // A device we have never finished a sync with may still send the cards for these images.
  if (peers.some((p) => !p.lastSync)) return 0;
  const syncedSince = peers.length > 0 ? Math.min(...peers.map((p) => p.lastSync!)) : Infinity;
  const rows = (await db.mediaBlobs.toCollection().primaryKeys()) as string[];
  if (rows.length === 0) return 0;
  const used = await stillUsed(db, new Set(rows));
  const candidates: string[] = [];
  for (const id of rows) {
    if (used.has(id)) continue;
    const rec = (await db.mediaBlobs.get(id)) as { arrived_at?: number; created_at?: number } | undefined;
    const arrived = arrivedAt(rec, now);
    if (now - arrived < SWEEP_GRACE_MS) continue;
    if (arrived >= syncedSince) continue;
    candidates.push(id);
  }
  if (candidates.length > 0) await db.mediaBlobs.bulkDelete(candidates);
  return candidates.length;
}

export interface UnusedImages {
  ids: string[];
  bytes: number;
}

/** Images nothing uses, except ones that arrived in the last few minutes. */
export async function findUnusedImages(db: FolioDatabase, now = Date.now()): Promise<UnusedImages> {
  const rows = (await db.mediaBlobs.toCollection().primaryKeys()) as string[];
  if (rows.length === 0) return { ids: [], bytes: 0 };
  const used = await stillUsed(db, new Set(rows));
  const result: UnusedImages = { ids: [], bytes: 0 };
  for (const id of rows) {
    if (used.has(id)) continue;
    const rec = (await db.mediaBlobs.get(id)) as { arrived_at?: number; created_at?: number; blob?: Blob } | undefined;
    if (now - arrivedAt(rec, now) < MANUAL_GRACE_MS) continue;
    result.ids.push(id);
    result.bytes += rec?.blob?.size ?? 0;
  }
  return result;
}

/** "Clean up unused images now": delete what `findUnusedImages` found. The deletes sync. */
export async function deleteUnusedImagesNow(db: FolioDatabase): Promise<UnusedImages> {
  const found = await findUnusedImages(db);
  if (found.ids.length > 0) await db.mediaBlobs.bulkDelete(found.ids);
  return found;
}

/**
 * Watch local edits: when a row that pointed at images is changed or deleted, check those
 * images shortly after and delete the ones nothing uses any more.
 */
export function installImageCleanupHooks(db: Dexie, getDb: () => FolioDatabase): void {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const ids = [...pending];
      pending.clear();
      void deleteImagesIfUnused(getDb(), ids).catch(() => undefined);
    }, 1500);
  };
  const remember = (old: unknown, tx: Transaction) => {
    // Another device's edit: that device cleans up and its deletes arrive through sync.
    if (modeOf(tx) !== 'local') return;
    const refs = imageRefs(old);
    if (refs.size === 0) return;
    tx.on('complete', () => {
      refs.forEach((id) => pending.add(id));
      schedule();
    });
  };
  // Stamp each image row once, when it first exists on this device, however it got here.
  db.table('mediaBlobs').hook('creating', function (_pk, obj: { arrived_at?: number }) {
    obj.arrived_at = Date.now();
  });

  for (const name of WATCHED_TABLES) {
    const table = db.table(name);
    table.hook('updating', function (_mods, _pk, obj, tx) {
      remember(obj, tx);
    });
    table.hook('deleting', function (_pk, obj, tx) {
      remember(obj, tx);
    });
  }
}
