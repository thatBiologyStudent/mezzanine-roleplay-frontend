/**
 * Resolving sync conflicts by hand.
 *
 * When a card, lorebook or persona was edited on two devices before they synced, the host keeps
 * the newer edit under the original id and saves the other as a "(conflict copy)". Here the user
 * picks which one to keep, so copies do not pile up.
 */
import type { FolioDatabase } from '../../db';
import type { ConflictEntry } from './state';

const COPY_SUFFIX = / \(conflict copy\)$/;

export type ConflictChoice = 'original' | 'copy' | 'both';

type Row = Record<string, unknown> & { id: string; name?: string; updated_at?: number };

/** The two versions of a conflict as they are now; `copy` is missing once it was resolved. */
export async function conflictVersions(
  db: FolioDatabase,
  entry: ConflictEntry
): Promise<{ original?: Row; copy?: Row }> {
  const table = db.table(entry.table);
  const copy = (await table.get(entry.copyId)) as Row | undefined;
  let original = entry.id ? ((await table.get(entry.id)) as Row | undefined) : undefined;
  if (!original && !entry.id) {
    // Entries from older versions only name the row.
    const name = String(copy?.name ?? entry.name).replace(COPY_SUFFIX, '');
    original = (await table.filter((r: Row) => r.name === name && r.id !== entry.copyId).first()) as Row | undefined;
  }
  return { original, copy };
}

async function forget(db: FolioDatabase, entry: ConflictEntry) {
  const log = (await db.syncMeta.get('conflicts')) as unknown as { id: 'conflicts'; items: ConflictEntry[] } | undefined;
  if (!log) return;
  log.items = log.items.filter((e) => e.copyId !== entry.copyId);
  await db.syncMeta.put(log as unknown as { id: string });
}

/**
 * - `original`: keep the version in place, delete the copy.
 * - `copy`: move the copy's content into the original (chats and links stay attached), delete the copy.
 * - `both`: keep both as they are.
 * The result syncs to the other devices like any edit.
 */
export async function resolveConflict(db: FolioDatabase, entry: ConflictEntry, choice: ConflictChoice): Promise<void> {
  const table = db.table(entry.table);
  const { original, copy } = await conflictVersions(db, entry);
  await db.transaction('rw', table, async () => {
    if (!copy || choice === 'both') return;
    if (choice === 'copy' && original) {
      const { id: _id, seq: _seq, hlc: _hlc, origin: _origin, ...content } = copy;
      await table.put({
        ...content,
        id: original.id,
        name: String(copy.name ?? '').replace(COPY_SUFFIX, '') || original.name,
        created_at: original.created_at ?? copy.created_at,
        updated_at: Date.now(),
      });
    } else if (choice === 'copy') {
      // The original is gone: the copy simply loses its "(conflict copy)" label.
      await table.update(copy.id, { name: String(copy.name ?? '').replace(COPY_SUFFIX, ''), updated_at: Date.now() });
      return;
    }
    await table.delete(copy.id);
  });
  await forget(db, entry);
}

/** Drop log entries whose copy no longer exists (resolved here or on the other device). */
export async function pruneResolvedConflicts(db: FolioDatabase, entries: ConflictEntry[]): Promise<void> {
  for (const e of entries) {
    const copy = await db.table(e.table).get(e.copyId);
    if (!copy) await forget(db, e);
  }
}
