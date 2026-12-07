import type { FolioDatabase } from '../../db';
import { randomBytes, toBase64 } from './crypto';

/** This device's sync settings. Stored in `syncMeta`, never synced. */
export interface SyncConfig {
  id: 'config';
  deviceName: string;
  /** Desktop only: run the sync server so other devices can connect. */
  hostEnabled: boolean;
  port: number;
  /** Sync automatically (on start, on resume, every 30 s, and shortly after edits). */
  autoSync: boolean;
  /** Share providers, models and prompt settings. */
  syncSettings: boolean;
  /** Also share provider API keys (off: each device keeps its own keys). */
  syncApiKeys: boolean;
  /** Changes when this device's data is reset or restored, so peers resend everything. */
  epoch: string;
}

export interface SyncPeer {
  id: string; // `peer:<deviceId>`
  deviceId: string;
  name: string;
  /** base64 shared secret from pairing. */
  secret: string;
  /** `host`: the device we sync to. `client`: a device that syncs to us. */
  role: 'host' | 'client';
  /** For a host: `ip:port` we last reached it at. */
  address?: string;
  /** For a host: its change cursor we have pulled up to. */
  pullCursor: number;
  /** For a host: our own change cursor we have pushed up to. */
  pushCursor: number;
  /** For a host: its epoch when we last synced. */
  hostEpoch?: string;
  /** For a client: how far it had pulled from us at its last push (for conflict detection). */
  knownUpTo?: number;
  lastSync?: number;
  lastError?: string;
  pairedAt: number;
}

export interface ConflictEntry {
  at: number;
  table: string;
  name: string;
  /** Which version stayed under the original id. */
  kept: 'this device' | 'other device';
  /** Id of the row that kept its place (missing in entries from older versions). */
  id?: string;
  copyId: string;
  otherDevice: string;
}

interface ConflictLog {
  id: 'conflicts';
  items: ConflictEntry[];
}

export interface PairingState {
  id: 'pairing';
  code: string;
  expiresAt: number;
  failures: number;
}

export const DEFAULT_SYNC_PORT = 47321;

function defaultDeviceName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/android/i.test(ua)) return 'Android phone';
  if (/windows/i.test(ua)) return 'Windows PC';
  if (/mac os/i.test(ua)) return 'Mac';
  return 'Mezzanine device';
}

export function newEpoch(): string {
  return toBase64(randomBytes(9));
}

export async function getSyncConfig(db: FolioDatabase): Promise<SyncConfig> {
  const saved = (await db.syncMeta.get('config')) as Partial<SyncConfig> | undefined;
  const config: SyncConfig = {
    id: 'config',
    deviceName: defaultDeviceName(),
    hostEnabled: false,
    port: DEFAULT_SYNC_PORT,
    autoSync: true,
    syncSettings: true,
    syncApiKeys: false,
    epoch: '',
    ...saved,
  };
  if (!config.epoch) {
    config.epoch = newEpoch();
    await db.syncMeta.put(config as unknown as { id: string });
  }
  return config;
}

export async function saveSyncConfig(db: FolioDatabase, patch: Partial<Omit<SyncConfig, 'id'>>): Promise<SyncConfig> {
  const next = { ...(await getSyncConfig(db)), ...patch, id: 'config' as const };
  await db.syncMeta.put(next as unknown as { id: string });
  return next;
}

export async function listPeers(db: FolioDatabase): Promise<SyncPeer[]> {
  const rows = await db.syncMeta.where('id').startsWith('peer:').toArray();
  return rows as unknown as SyncPeer[];
}

export async function getPeer(db: FolioDatabase, deviceId: string): Promise<SyncPeer | undefined> {
  return (await db.syncMeta.get(`peer:${deviceId}`)) as unknown as SyncPeer | undefined;
}

export async function savePeer(db: FolioDatabase, peer: SyncPeer): Promise<void> {
  await db.syncMeta.put(peer as unknown as { id: string });
}

export async function updatePeer(db: FolioDatabase, deviceId: string, patch: Partial<SyncPeer>): Promise<void> {
  const peer = await getPeer(db, deviceId);
  if (peer) await savePeer(db, { ...peer, ...patch });
}

export async function removePeer(db: FolioDatabase, deviceId: string): Promise<void> {
  await db.syncMeta.delete(`peer:${deviceId}`);
}

export async function logConflicts(db: FolioDatabase, entries: ConflictEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const log = ((await db.syncMeta.get('conflicts')) as unknown as ConflictLog | undefined) ?? {
    id: 'conflicts',
    items: [],
  };
  log.items = [...entries, ...log.items].slice(0, 50);
  await db.syncMeta.put(log as unknown as { id: string });
}

export async function getConflicts(db: FolioDatabase): Promise<ConflictEntry[]> {
  return ((await db.syncMeta.get('conflicts')) as unknown as ConflictLog | undefined)?.items ?? [];
}

export async function clearConflicts(db: FolioDatabase): Promise<void> {
  await db.syncMeta.delete('conflicts');
}

/**
 * After this device's data was reset or restored: start every exchange from scratch, so this
 * device receives everything again and sends all of its data. A new epoch tells clients of
 * this device (when it hosts) to do the same.
 */
export async function resetSyncCursorsFor(db: FolioDatabase): Promise<void> {
  const peers = await listPeers(db);
  for (const p of peers) await savePeer(db, { ...p, pullCursor: 0, pushCursor: 0, knownUpTo: 0 });
  await saveSyncConfig(db, { epoch: newEpoch() });
}

/** Same, for the app's own database. */
export async function resetSyncCursors(): Promise<void> {
  const { db } = await import('../../db');
  await resetSyncCursorsFor(db);
}
