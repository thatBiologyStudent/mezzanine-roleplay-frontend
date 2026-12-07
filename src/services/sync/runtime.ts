/**
 * Sync in the running app: hosting on the desktop, automatic syncing on clients, finding the
 * host on the network, and a small status store the UI subscribes to.
 */
import { db } from '../../db';
import { isTauriRuntime } from '../platform/http';
import { newPairingCode } from './crypto';
import {
  fetchHello,
  handleHostRequest,
  pairWithHost,
  startPairing,
  stopPairing,
  SyncError,
  syncWithHost,
  type HelloInfo,
  type SyncReport,
} from './protocol';
import { getSyncConfig, listPeers, resetSyncCursorsFor, updatePeer, type SyncPeer } from './state';
import { sweepUnusedImages } from '../media/imageCleanup';
import { fromBase64, toBase64 } from './crypto';
import { httpTransport } from './transport';

export type SyncPhase = 'idle' | 'syncing' | 'error' | 'offline';

export interface SyncStatus {
  phase: SyncPhase;
  message: string;
  lastSync?: number;
  lastReport?: SyncReport;
  /** While syncing: how far the current step is. No `total` = count only. */
  progress?: { done: number; total?: number };
  hosting: boolean;
  hostPort?: number;
  addresses: string[];
}

let status: SyncStatus = { phase: 'idle', message: '', hosting: false, addresses: [] };
const listeners = new Set<(s: SyncStatus) => void>();

function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((fn) => fn(status));
}

export function getSyncStatus(): SyncStatus {
  return status;
}

export function subscribeSyncStatus(fn: (s: SyncStatus) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Only the desktop app can host; Android and the browser build are clients. */
export function canHost(): boolean {
  return isTauriRuntime() && !/android|iphone|ipad/i.test(navigator.userAgent);
}

/** Sync needs the native HTTP plugin (browsers block plain-HTTP LAN requests from https pages). */
export function canSync(): boolean {
  return isTauriRuntime();
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
  return tauriInvoke<T>(cmd, args);
}

export async function localAddresses(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<string[]>('sync_local_addresses');
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------
// Hosting (desktop)

let unlistenHost: (() => void) | null = null;

export async function startHosting(): Promise<void> {
  if (!canHost()) throw new Error('Hosting is only available in the desktop app.');
  const config = await getSyncConfig(db);
  const port = await invoke<number>('sync_server_start', { port: config.port });
  if (!unlistenHost) {
    const { listen } = await import('@tauri-apps/api/event');
    unlistenHost = await listen<{ id: number; method: string; path: string; device: string; body: string }>(
      'foliorp-sync-request',
      async (event) => {
        const { id, method, path, device, body } = event.payload;
        const res = await handleHostRequest(
          db,
          { method, path, headers: { 'x-foliorp-device': device }, body: fromBase64(body) },
          {
            onPaired: (peer) => setStatus({ message: `Paired with ${peer.name}` }),
            onSynced: (peer) => setStatus({ message: `${peer.name} synced`, lastSync: Date.now() }),
          }
        );
        await invoke('sync_respond', {
          id,
          reply: { status: res.status, content_type: res.contentType, body: toBase64(res.body) },
        });
      }
    );
  }
  setStatus({ hosting: true, hostPort: port, addresses: await localAddresses(), phase: 'idle', message: '' });
}

export async function stopHosting(): Promise<void> {
  if (isTauriRuntime()) await invoke('sync_server_stop').catch(() => undefined);
  unlistenHost?.();
  unlistenHost = null;
  await stopPairing(db);
  setStatus({ hosting: false, hostPort: undefined });
}

/** Host: accept one new device for the next 10 minutes. */
export async function beginPairing(): Promise<string> {
  const code = newPairingCode();
  await startPairing(db, code);
  return code;
}

export async function cancelPairing(): Promise<void> {
  await stopPairing(db);
}

// ---------------------------------------------------------------------------------------------
// Finding a host (clients)

export interface FoundHost extends HelloInfo {
  address: string;
}

/**
 * Look for FolioRP hosts on this device's /24 network by asking every address for `/hello`.
 * Takes a few seconds; needs no multicast (which Android often blocks).
 */
export async function findHosts(port?: number, onFound?: (h: FoundHost) => void): Promise<FoundHost[]> {
  const config = await getSyncConfig(db);
  const p = port ?? config.port;
  const own = await localAddresses();
  const prefixes = [...new Set(own.map((ip) => ip.split('.').slice(0, 3).join('.')))];
  const targets: string[] = [];
  for (const prefix of prefixes) {
    for (let i = 1; i < 255; i++) {
      const ip = `${prefix}.${i}`;
      if (!own.includes(ip)) targets.push(`${ip}:${p}`);
    }
  }
  const found: FoundHost[] = [];
  const BATCH = 48;
  for (let i = 0; i < targets.length; i += BATCH) {
    await Promise.all(
      targets.slice(i, i + BATCH).map(async (address) => {
        try {
          const hello = await fetchHello(httpTransport(address, 1500));
          const host = { ...hello, address };
          found.push(host);
          onFound?.(host);
        } catch {
          // Nothing there.
        }
      })
    );
  }
  return found;
}

export async function pairWithAddress(address: string, code: string): Promise<SyncPeer> {
  const peer = await pairWithHost(db, httpTransport(address), code, address);
  void syncNow();
  return peer;
}

// ---------------------------------------------------------------------------------------------
// Syncing (clients)

let running: Promise<void> | null = null;
let lastRescan = 0;

function onSyncProgress(label: string, done?: number, total?: number) {
  const count = total ? ` ${Math.min(done ?? 0, total) + 1} of ${total}` : done ? ` (${done})` : '';
  setStatus({ phase: 'syncing', message: `${label}${count}…`, progress: done === undefined ? undefined : { done, total } });
}

async function syncPeer(peer: SyncPeer): Promise<SyncReport> {
  if (!peer.address) throw new SyncError('No address saved for this device.', 'unreachable');
  try {
    return await syncWithHost(db, peer, httpTransport(peer.address), onSyncProgress);
  } catch (err) {
    // The PC may have a new IP address: look for it once every few minutes.
    if (err instanceof SyncError && err.kind === 'unreachable' && Date.now() - lastRescan > 5 * 60_000) {
      lastRescan = Date.now();
      setStatus({ phase: 'syncing', message: `Looking for ${peer.name} on the network…` });
      const port = Number(peer.address.split(':')[1]) || undefined;
      const hosts = await findHosts(port);
      const moved = hosts.find((h) => h.deviceId === peer.deviceId);
      if (moved) {
        await updatePeer(db, peer.deviceId, { address: moved.address });
        return syncWithHost(db, { ...peer, address: moved.address }, httpTransport(moved.address), onSyncProgress);
      }
    }
    throw err;
  }
}

/**
 * Start over: forget what was already exchanged with every paired device and exchange
 * everything again. Nothing is deleted. On a phone this runs at once; on the hosting PC the
 * phones do it on their next sync (they see the PC's new epoch).
 */
export async function fullResync(): Promise<void> {
  await running?.catch(() => undefined);
  await resetSyncCursorsFor(db);
  setStatus({ message: canHost() ? 'Phones will do a full sync on their next sync' : '' });
  await syncNow();
}

/** Sync with every paired host now. Concurrent calls share one run. */
export function syncNow(): Promise<void> {
  if (!canSync()) return Promise.resolve();
  running ??= (async () => {
    const hosts = (await listPeers(db)).filter((p) => p.role === 'host');
    if (hosts.length === 0) return;
    setStatus({ phase: 'syncing', message: 'Syncing…', progress: undefined });
    const errors: string[] = [];
    let offline = 0;
    const total: SyncReport = { pushed: 0, pulled: 0, images: 0, conflicts: 0 };
    for (const peer of hosts) {
      try {
        const r = await syncPeer(peer);
        total.pushed += r.pushed;
        total.pulled += r.pulled;
        total.images += r.images;
        total.conflicts += r.conflicts;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof SyncError && err.kind === 'unreachable') offline++;
        errors.push(`${peer.name}: ${msg}`);
        await updatePeer(db, peer.deviceId, { lastError: msg });
      }
    }
    if (errors.length === 0) {
      setStatus({ phase: 'idle', message: describe(total), lastSync: Date.now(), lastReport: total });
      void sweepUnusedImages(db).catch(() => undefined);
    } else if (offline === hosts.length) {
      setStatus({ phase: 'offline', message: `${hosts.map((h) => h.name).join(', ')} not reachable` });
    } else {
      setStatus({ phase: 'error', message: errors.join(' · ') });
    }
  })().finally(() => {
    running = null;
    setStatus({ progress: undefined });
  });
  return running;
}

function describe(r: SyncReport): string {
  const parts: string[] = [];
  if (r.pushed) parts.push(`${r.pushed} sent`);
  if (r.pulled) parts.push(`${r.pulled} received`);
  if (r.images) parts.push(`${r.images} image${r.images === 1 ? '' : 's'}`);
  if (r.conflicts) parts.push(`${r.conflicts} conflict cop${r.conflicts === 1 ? 'y' : 'ies'}`);
  return parts.length > 0 ? `Synced: ${parts.join(', ')}` : 'Up to date';
}

// ---------------------------------------------------------------------------------------------
// Start-up and automatic sync

let started = false;

/** Call once at app start. */
export async function startSyncRuntime(): Promise<void> {
  if (started || !canSync()) return;
  started = true;
  const config = await getSyncConfig(db);
  if (config.hostEnabled && canHost()) {
    try {
      await startHosting();
    } catch (err) {
      setStatus({ phase: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  const auto = async () => (await getSyncConfig(db)).autoSync;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  db.onLocalChange(() => {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      if (await auto()) void syncNow();
    }, 4000);
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && (await auto())) void syncNow();
  });
  setInterval(async () => {
    if (document.visibilityState === 'visible' && (await auto())) void syncNow();
  }, 30_000);
  if (config.autoSync) void syncNow();
}
