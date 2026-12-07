import type { FolioDatabase } from '../../db';
import { applyChanges, collectChanges, storeBlob, type Change } from './changes';
import { fromBase64, open, pairingKey, randomBytes, seal, SealError, sessionKey, toBase64 } from './crypto';
import {
  getPeer,
  getSyncConfig,
  logConflicts,
  savePeer,
  updatePeer,
  type ConflictEntry,
  type PairingState,
  type SyncPeer,
} from './state';

export const PROTOCOL_VERSION = 1;
/** Bump together with the Dexie schema when synced row shapes change incompatibly. */
export const SCHEMA_VERSION = 3;

export interface WireRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface WireResponse {
  status: number;
  contentType: string;
  body: Uint8Array;
}

/** How a client reaches a host. HTTP for real devices; direct calls in tests. */
export interface Transport {
  send(req: WireRequest): Promise<WireResponse>;
}

export interface HelloInfo {
  app: 'foliorp';
  protocol: number;
  schema: number;
  deviceId: string;
  name: string;
  epoch: string;
  pairing: boolean;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const DEVICE_HEADER = 'x-foliorp-device';

function jsonResponse(status: number, value: unknown): WireResponse {
  return { status, contentType: 'application/json', body: enc.encode(JSON.stringify(value)) };
}

function sealedResponse(body: Uint8Array): WireResponse {
  return { status: 200, contentType: 'application/octet-stream', body };
}

type RpcRequest =
  | { type: 'push'; changes: Change[]; knownUpTo: number }
  | { type: 'pull'; cursor: number; full: boolean; limit?: number }
  | { type: 'blob-get'; id: string }
  | { type: 'blob-put'; meta: Change; data: string; mime: string };

const PAIRING_TTL_MS = 10 * 60_000;

/** Host: start accepting one new device. Returns the code to show. */
export async function startPairing(db: FolioDatabase, code: string): Promise<PairingState> {
  const state: PairingState = { id: 'pairing', code, expiresAt: Date.now() + PAIRING_TTL_MS, failures: 0 };
  await db.syncMeta.put(state as unknown as { id: string });
  return state;
}

export async function stopPairing(db: FolioDatabase): Promise<void> {
  await db.syncMeta.delete('pairing');
}

async function activePairing(db: FolioDatabase): Promise<PairingState | null> {
  const p = (await db.syncMeta.get('pairing')) as unknown as PairingState | undefined;
  if (!p || p.expiresAt < Date.now()) return null;
  return p;
}

export async function helloInfo(db: FolioDatabase): Promise<HelloInfo> {
  const config = await getSyncConfig(db);
  return {
    app: 'foliorp',
    protocol: PROTOCOL_VERSION,
    schema: SCHEMA_VERSION,
    deviceId: db.clock.deviceId,
    name: config.deviceName,
    epoch: config.epoch,
    pairing: Boolean(await activePairing(db)),
  };
}

/** Host side: answer one request from a client. */
export async function handleHostRequest(
  db: FolioDatabase,
  req: WireRequest,
  hooks: { onPaired?: (peer: SyncPeer) => void; onSynced?: (peer: SyncPeer) => void } = {}
): Promise<WireResponse> {
  try {
    if (req.method === 'GET' && req.path === '/hello') return jsonResponse(200, await helloInfo(db));
    if (req.method !== 'POST') return jsonResponse(405, { error: 'Method not allowed' });
    const deviceId = req.headers[DEVICE_HEADER] ?? '';
    if (!deviceId) return jsonResponse(400, { error: 'Missing device id' });

    if (req.path === '/pair') {
      const pairing = await activePairing(db);
      if (!pairing) return jsonResponse(403, { error: 'This device is not accepting new devices right now.' });
      const key = await pairingKey(pairing.code);
      let body: { deviceId: string; name: string; secret: string; protocol: number; schema: number };
      try {
        body = await open(key, req.body);
      } catch {
        const failures = pairing.failures + 1;
        if (failures >= 5) await db.syncMeta.delete('pairing');
        else await db.syncMeta.put({ ...pairing, failures } as unknown as { id: string });
        return jsonResponse(403, { error: 'Wrong pairing code.' });
      }
      if (body.schema !== SCHEMA_VERSION || body.protocol !== PROTOCOL_VERSION) {
        return sealedResponse(await seal(key, { ok: false, error: 'The two apps are different versions. Update both.' }));
      }
      const peer: SyncPeer = {
        id: `peer:${body.deviceId}`,
        deviceId: body.deviceId,
        name: String(body.name || 'Device').slice(0, 60),
        secret: body.secret,
        role: 'client',
        pullCursor: 0,
        pushCursor: 0,
        knownUpTo: 0,
        pairedAt: Date.now(),
      };
      await savePeer(db, peer);
      await db.syncMeta.delete('pairing');
      hooks.onPaired?.(peer);
      const config = await getSyncConfig(db);
      return sealedResponse(await seal(key, { ok: true, deviceId: db.clock.deviceId, name: config.deviceName }));
    }

    if (req.path === '/rpc') {
      const peer = await getPeer(db, deviceId);
      if (!peer || peer.role !== 'client') return jsonResponse(401, { error: 'Unknown device. Pair it again.' });
      const key = await sessionKey(peer.secret);
      let rpc: RpcRequest;
      try {
        rpc = await open(key, req.body);
      } catch {
        return jsonResponse(401, { error: 'Could not decrypt. Pair the device again.' });
      }
      const reply = await handleRpc(db, peer, rpc);
      if (rpc.type === 'pull') hooks.onSynced?.(peer);
      return sealedResponse(await seal(key, reply));
    }
    return jsonResponse(404, { error: 'Not found' });
  } catch (err) {
    return jsonResponse(500, { error: err instanceof Error ? err.message : String(err) });
  }
}

async function handleRpc(db: FolioDatabase, peer: SyncPeer, rpc: RpcRequest): Promise<unknown> {
  const config = await getSyncConfig(db);
  switch (rpc.type) {
    case 'push': {
      const result = await applyChanges(db, rpc.changes, {
        syncSettings: config.syncSettings,
        fromName: peer.name,
        senderKnownUpTo: rpc.knownUpTo,
      });
      await logConflicts(db, result.conflicts);
      await updatePeer(db, peer.deviceId, { knownUpTo: rpc.knownUpTo, lastSync: Date.now(), lastError: undefined });
      return {
        applied: result.applied,
        conflicts: result.conflicts.length,
        entries: result.conflicts,
        needBlobs: result.needBlobs.map((c) => c.id),
      };
    }
    case 'pull': {
      const res = await collectChanges(db, {
        cursor: rpc.cursor,
        limit: Math.min(rpc.limit ?? 400, 1000),
        // The client already has its own changes, unless it was reset and wants everything.
        excludeOrigin: rpc.full ? undefined : peer.deviceId,
        syncSettings: config.syncSettings,
        syncApiKeys: config.syncApiKeys,
      });
      const cursor = res.more ? res.maxSeq : db.clock.safeCursor(res.maxSeq);
      await updatePeer(db, peer.deviceId, { lastSync: Date.now(), lastError: undefined });
      return { changes: res.changes, cursor: Math.max(cursor, 0), more: res.more, epoch: config.epoch };
    }
    case 'blob-get': {
      const rec = await db.mediaBlobs.get(rpc.id);
      if (!rec?.blob) return { found: false };
      const bytes = new Uint8Array(await rec.blob.arrayBuffer());
      return { found: true, mime: rec.mime_type || rec.blob.type, data: toBase64(bytes) };
    }
    case 'blob-put': {
      await storeBlob(db, rpc.meta, new Blob([fromBase64(rpc.data) as BlobPart], { type: rpc.mime }));
      return { ok: true };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Client side

export class SyncError extends Error {
  constructor(
    message: string,
    readonly kind: 'unreachable' | 'unpaired' | 'version' | 'other' = 'other'
  ) {
    super(message);
  }
}

async function readError(res: WireResponse): Promise<string> {
  try {
    return (JSON.parse(dec.decode(res.body)) as { error?: string }).error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function fetchHello(transport: Transport): Promise<HelloInfo> {
  let res: WireResponse;
  try {
    res = await transport.send({ method: 'GET', path: '/hello', headers: {}, body: new Uint8Array() });
  } catch (err) {
    throw new SyncError(err instanceof Error ? err.message : 'Host not reachable', 'unreachable');
  }
  if (res.status !== 200) throw new SyncError(await readError(res), 'unreachable');
  const info = JSON.parse(dec.decode(res.body)) as HelloInfo;
  if (info.app !== 'foliorp') throw new SyncError('That address is not a Mezzanine device.', 'unreachable');
  return info;
}

/** Client: join a host using the code it shows. */
export async function pairWithHost(
  db: FolioDatabase,
  transport: Transport,
  code: string,
  address?: string
): Promise<SyncPeer> {
  const hello = await fetchHello(transport);
  if (hello.schema !== SCHEMA_VERSION || hello.protocol !== PROTOCOL_VERSION) {
    throw new SyncError('The two apps are different versions. Update both.', 'version');
  }
  if (!hello.pairing) throw new SyncError('Turn on "Add a device" on the other device first.', 'unpaired');
  const key = await pairingKey(code);
  const config = await getSyncConfig(db);
  const secret = toBase64(randomBytes(32));
  const res = await transport.send({
    method: 'POST',
    path: '/pair',
    headers: { [DEVICE_HEADER]: db.clock.deviceId },
    body: await seal(key, {
      deviceId: db.clock.deviceId,
      name: config.deviceName,
      secret,
      protocol: PROTOCOL_VERSION,
      schema: SCHEMA_VERSION,
    }),
  });
  if (res.status !== 200) throw new SyncError(await readError(res), 'unpaired');
  const reply = await open<{ ok: boolean; error?: string; deviceId: string; name: string }>(key, res.body);
  if (!reply.ok) throw new SyncError(reply.error ?? 'Pairing refused', 'version');
  const peer: SyncPeer = {
    id: `peer:${reply.deviceId}`,
    deviceId: reply.deviceId,
    name: reply.name,
    secret,
    role: 'host',
    address,
    pullCursor: 0,
    pushCursor: 0,
    pairedAt: Date.now(),
  };
  await savePeer(db, peer);
  return peer;
}

async function rpc<T>(transport: Transport, db: FolioDatabase, key: CryptoKey, body: RpcRequest): Promise<T> {
  let res: WireResponse;
  try {
    res = await transport.send({
      method: 'POST',
      path: '/rpc',
      headers: { [DEVICE_HEADER]: db.clock.deviceId },
      body: await seal(key, body),
    });
  } catch (err) {
    throw new SyncError(err instanceof Error ? err.message : 'Host not reachable', 'unreachable');
  }
  if (res.status === 401) throw new SyncError(await readError(res), 'unpaired');
  if (res.status !== 200) throw new SyncError(await readError(res));
  try {
    return await open<T>(key, res.body);
  } catch (err) {
    if (err instanceof SealError) throw new SyncError('Could not read the reply. Pair the devices again.', 'unpaired');
    throw err;
  }
}

export interface SyncReport {
  pushed: number;
  pulled: number;
  images: number;
  conflicts: number;
}

/**
 * Client: one full sync round with a host. Push first (the host resolves conflicts and keeps
 * both versions where needed), then pull everything new, then fetch missing images.
 */
export async function syncWithHost(
  db: FolioDatabase,
  peer: SyncPeer,
  transport: Transport,
  /** `done`/`total`: images counted one by one; rows only have `done` (the total is unknown). */
  onProgress?: (label: string, done?: number, total?: number) => void
): Promise<SyncReport> {
  const report: SyncReport = { pushed: 0, pulled: 0, images: 0, conflicts: 0 };
  const config = await getSyncConfig(db);
  const hello = await fetchHello(transport);
  if (hello.deviceId !== peer.deviceId) {
    throw new SyncError(`A different device (${hello.name}) answers at this address.`, 'unreachable');
  }
  if (hello.schema !== SCHEMA_VERSION || hello.protocol !== PROTOCOL_VERSION) {
    throw new SyncError('The two apps are different versions. Update both.', 'version');
  }
  const key = await sessionKey(peer.secret);

  // The host's data was reset or restored: send everything again and re-read everything.
  let pushCursor = peer.pushCursor;
  let pullCursor = peer.pullCursor;
  const hostReset = Boolean(peer.hostEpoch && peer.hostEpoch !== hello.epoch);
  if (hostReset) {
    pushCursor = 0;
    pullCursor = 0;
  }
  const pushEverything = pushCursor === 0;

  // 1. Push.
  let sent = 0;
  for (;;) {
    onProgress?.('Sending changes', sent);
    const batch = await collectChanges(db, {
      cursor: pushCursor,
      limit: 300,
      // Normally only our own edits; after a reset, everything we hold.
      onlyOrigin: pushEverything ? undefined : db.clock.deviceId,
      syncSettings: config.syncSettings,
      syncApiKeys: config.syncApiKeys,
    });
    if (batch.changes.length > 0) {
      const reply = await rpc<{ applied: number; conflicts: number; entries?: ConflictEntry[]; needBlobs: string[] }>(transport, db, key, {
        type: 'push',
        changes: batch.changes,
        knownUpTo: pullCursor,
      });
      report.pushed += reply.applied;
      report.conflicts += reply.conflicts;
      // The host decided; log it here too, from this device's side, so it can be resolved here.
      await logConflicts(
        db,
        (reply.entries ?? []).map((e) => ({
          ...e,
          kept: e.kept === 'this device' ? ('other device' as const) : ('this device' as const),
          otherDevice: peer.name,
        }))
      );
      sent += batch.changes.length;
      let imageNo = 0;
      for (const id of reply.needBlobs) {
        onProgress?.('Sending images', imageNo++, reply.needBlobs.length);
        const meta = batch.changes.find((c) => c.t === 'mediaBlobs' && c.id === id);
        const rec = await db.mediaBlobs.get(id);
        if (!meta || !rec?.blob) continue;
        await rpc(transport, db, key, {
          type: 'blob-put',
          meta,
          mime: rec.mime_type || rec.blob.type || 'image/png',
          data: toBase64(new Uint8Array(await rec.blob.arrayBuffer())),
        });
        report.images++;
      }
    }
    pushCursor = batch.more ? batch.maxSeq : db.clock.safeCursor(batch.maxSeq);
    await updatePeer(db, peer.deviceId, { pushCursor });
    if (!batch.more) break;
  }

  // 2. Pull.
  let received = 0;
  for (;;) {
    onProgress?.('Receiving changes', received);
    const page = await rpc<{ changes: Change[]; cursor: number; more: boolean; epoch: string }>(transport, db, key, {
      type: 'pull',
      cursor: pullCursor,
      full: pullCursor === 0,
    });
    const result = await applyChanges(db, page.changes, { syncSettings: config.syncSettings, fromName: peer.name });
    report.pulled += result.applied;
    received += page.changes.length;
    let imageNo = 0;
    for (const meta of result.needBlobs) {
      onProgress?.('Receiving images', imageNo++, result.needBlobs.length);
      const blob = await rpc<{ found: boolean; mime?: string; data?: string }>(transport, db, key, {
        type: 'blob-get',
        id: meta.id,
      });
      if (blob.found && blob.data) {
        await storeBlob(db, meta, new Blob([fromBase64(blob.data) as BlobPart], { type: blob.mime || 'image/png' }));
        report.images++;
      }
    }
    // Our own pushed rows came back with new host seqs; skip past them next time.
    pullCursor = page.cursor;
    await updatePeer(db, peer.deviceId, { pullCursor, hostEpoch: page.epoch });
    if (!page.more) break;
  }

  // Rows just pulled got fresh local seqs, but they are not ours: the next push sends only
  // rows this device wrote, so they are not echoed back.
  await updatePeer(db, peer.deviceId, { lastSync: Date.now(), lastError: undefined });
  return report;
}
