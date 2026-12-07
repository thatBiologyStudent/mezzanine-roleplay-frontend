import type Dexie from 'dexie';
import type { Table, Transaction } from 'dexie';
import type { SyncClock } from './clock';

/** Tables whose rows travel between devices. */
export const SYNC_TABLES = [
  'cards',
  'chats',
  'messages',
  'memories',
  'personas',
  'mediaBlobs',
  'settings',
  'lorebooks',
] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

/** Fields every synced row carries. */
export interface SyncStamp {
  /** Who wrote this version, and when (hybrid logical clock). Higher wins. */
  hlc?: string;
  /** Device id that wrote this version. */
  origin?: string;
  /** This device's change number, for "what changed since". Never sent. */
  seq?: number;
}

export interface Tombstone {
  /** `${table}:${id}` */
  key: string;
  table: SyncTable;
  id: string;
  hlc: string;
  origin: string;
  seq: number;
  deleted_at: number;
}

/**
 * How a write transaction should be stamped.
 * - `local` (default): a normal edit on this device; new hlc, deletes leave tombstones.
 * - `remote`: applying another device's change; keep its hlc/origin, no tombstones.
 * - `quiet`: a local reset or restore; new hlc, but deletes leave no tombstones, so wiping
 *   this device does not wipe the others.
 */
export type WriteMode = 'local' | 'remote' | 'quiet';

const MODE = Symbol('foliorpSyncMode');

type TaggedTransaction = Transaction & { [MODE]?: WriteMode };

export function tagTransaction(tx: Transaction | null | undefined, mode: WriteMode): void {
  if (tx) (tx as TaggedTransaction)[MODE] = mode;
}

export function modeOf(tx: Transaction | null | undefined): WriteMode {
  let t = tx as (TaggedTransaction & { parent?: TaggedTransaction }) | null | undefined;
  while (t) {
    if (t[MODE]) return t[MODE]!;
    t = t.parent;
  }
  return 'local';
}

export interface SyncHookOptions {
  clock: SyncClock;
  tombstones: () => Table<Tombstone, string>;
  /** Called after a local change commits (used to schedule an automatic sync). */
  onLocalChange?: () => void;
}

export function installSyncHooks(db: Dexie, opts: SyncHookOptions): void {
  const { clock } = opts;
  for (const name of SYNC_TABLES) {
    const table = db.table(name);

    table.hook('creating', function (_pk, obj: SyncStamp, tx) {
      const mode = modeOf(tx);
      obj.seq = clock.nextSeq();
      if (mode === 'remote' && obj.hlc) {
        clock.observe(obj.hlc);
      } else {
        obj.hlc = clock.tick();
        obj.origin = clock.deviceId;
        if (mode === 'local') notifyOnComplete(tx, opts.onLocalChange);
      }
    });

    table.hook('updating', function (mods: Partial<SyncStamp>, _pk, obj: Record<string, unknown>, tx) {
      const mode = modeOf(tx);
      const seq = clock.nextSeq();
      if (mode === 'remote' && typeof mods.hlc === 'string') {
        clock.observe(mods.hlc);
        return { seq };
      }
      if (mode === 'remote') return { seq };
      if (mode === 'local') notifyOnComplete(tx, opts.onLocalChange);
      const hlc = clock.tick();
      if (name === 'settings') {
        return { seq, hlc, origin: clock.deviceId, ...stampSettingsFields(obj, mods as Record<string, unknown>, hlc) };
      }
      return { seq, hlc, origin: clock.deviceId };
    });

    table.hook('deleting', function (pk, _obj, tx) {
      const mode = modeOf(tx);
      if (mode !== 'local') return;
      const stone: Tombstone = {
        key: `${name}:${String(pk)}`,
        table: name,
        id: String(pk),
        hlc: clock.tick(),
        origin: clock.deviceId,
        seq: clock.nextSeq(),
        deleted_at: Date.now(),
      };
      // The delete may run in a transaction that does not include the tombstones table, so
      // the tombstone is written once the delete has committed.
      tx.on('complete', () => {
        void opts.tombstones().put(stone).catch(() => undefined);
        opts.onLocalChange?.();
      });
    });
  }
}

const notified = new WeakSet<Transaction>();

function notifyOnComplete(tx: Transaction, cb?: () => void) {
  if (!cb || notified.has(tx)) return;
  notified.add(tx);
  tx.on('complete', () => cb());
}

// ---------------------------------------------------------------------------------------------
// Settings: merged field by field
//
// Settings are one row holding everything (providers, saved models, prompts, image setup). Whole-
// row "newest wins" let a fresh install, saving its near-default settings once, wipe the setup on
// every other device. So each top-level field remembers when it was last changed on purpose, and
// devices merge the row field by field (see `mergeSettingsRows`).

/** Bookkeeping fields on the settings row; never merged as settings themselves. */
export const SETTINGS_META_FIELDS = new Set(['id', 'hlc', 'origin', 'seq', 'field_hlc', 'field_hlc_base']);

export interface SettingsFieldStamps {
  /** hlc of the last deliberate change, per top-level field. */
  field_hlc?: Record<string, string>;
  /** Stamp for fields not in `field_hlc`: the row's hlc when field tracking started. */
  field_hlc_base?: string;
}

/**
 * Field stamps for a local edit of the settings row. `mods` are Dexie's modifications: saving the
 * whole row lists every object field even when nothing in it changed, so values are compared.
 */
export function stampSettingsFields(
  old: Record<string, unknown> & SettingsFieldStamps,
  mods: Record<string, unknown>,
  hlc: string
): SettingsFieldStamps {
  const fields = new Set<string>();
  for (const [path, value] of Object.entries(mods)) {
    const field = path.split('.')[0];
    if (SETTINGS_META_FIELDS.has(field)) continue;
    // Dexie also lists unchanged arrays under nested paths ("text_provider.available_models").
    const before = path.split('.').reduce<unknown>(
      (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
      old
    );
    if (JSON.stringify(value) !== JSON.stringify(before)) fields.add(field);
  }
  const stamps: SettingsFieldStamps = {
    field_hlc: { ...(old.field_hlc ?? {}) },
    field_hlc_base: old.field_hlc_base ?? String(old.hlc ?? ''),
  };
  for (const f of fields) stamps.field_hlc![f] = hlc;
  return stamps;
}

function fieldStamp(row: Record<string, unknown> & SettingsFieldStamps, field: string): string {
  return row.field_hlc?.[field] ?? row.field_hlc_base ?? String(row.hlc ?? '');
}

/**
 * Merge two versions of the settings row: for each field, the more recently changed value wins.
 * `localWon` is true when the result keeps a value of ours that the other device lacks, so it
 * has to be sent back.
 */
export function mergeSettingsRows(
  local: Record<string, unknown> & SettingsFieldStamps,
  incoming: Record<string, unknown> & SettingsFieldStamps,
  /** Compare values for "does the other device lack ours" (e.g. ignoring API keys). */
  sameValue: (a: unknown, b: unknown) => boolean = (a, b) => JSON.stringify(a) === JSON.stringify(b)
): { merged: Record<string, unknown> & SettingsFieldStamps; localWon: boolean } {
  const merged: Record<string, unknown> & SettingsFieldStamps = {};
  const stamps: Record<string, string> = {};
  let localWon = false;
  const fields = new Set([...Object.keys(local), ...Object.keys(incoming)].filter((f) => !SETTINGS_META_FIELDS.has(f)));
  for (const f of fields) {
    const ls = fieldStamp(local, f);
    const is = fieldStamp(incoming, f);
    const takeIncoming = f in incoming && (!(f in local) || is > ls);
    merged[f] = takeIncoming ? incoming[f] : local[f];
    stamps[f] = takeIncoming ? is : ls;
    if (!takeIncoming && ls > is && !sameValue(local[f], incoming[f])) localWon = true;
  }
  merged.field_hlc = stamps;
  const bases = [local.field_hlc_base, incoming.field_hlc_base].filter((b): b is string => typeof b === 'string');
  merged.field_hlc_base = bases.length > 0 ? bases.sort()[0] : '';
  return { merged, localWon };
}
