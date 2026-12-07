import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Laptop, Link2, Loader2, RefreshCw, Search, Smartphone, Trash2, Wifi, WifiOff } from 'lucide-react';
import { db } from '../../db';
import {
  beginPairing,
  canHost,
  canSync,
  cancelPairing,
  findHosts,
  getSyncStatus,
  pairWithAddress,
  startHosting,
  stopHosting,
  subscribeSyncStatus,
  syncNow,
  fullResync,
  type FoundHost,
  type SyncStatus,
} from '../../services/sync/runtime';
import {
  clearConflicts,
  DEFAULT_SYNC_PORT,
  removePeer,
  saveSyncConfig,
  type ConflictEntry,
  type SyncConfig,
  type SyncPeer,
} from '../../services/sync/state';
import type { PairingState } from '../../services/sync/state';
import {
  conflictVersions,
  pruneResolvedConflicts,
  resolveConflict,
  type ConflictChoice,
} from '../../services/sync/conflicts';
import { PAIRING_CODE_LENGTH } from '../../services/sync/crypto';
import { deleteUnusedImagesNow, findUnusedImages, type UnusedImages } from '../../services/media/imageCleanup';
import { useToast } from '../ui/ToastProvider';

const card = 'rounded-lg border border-[#262630] bg-[#15151B] p-4';
const h3 = 'text-sm font-semibold text-[#ECEAE4]';
const hint = 'mt-1 text-xs leading-relaxed text-[#9C988D]';
const input =
  'w-full rounded-lg border border-[#282832] bg-[#0E0E12] px-2.5 py-2 text-xs text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none';
const primary =
  'inline-flex items-center gap-2 rounded-lg bg-[#D99B3E] px-3.5 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-50';
const secondary =
  'inline-flex items-center gap-2 rounded-lg border border-[#2E2E38] bg-[#1C1C23] px-3.5 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#252530] disabled:opacity-50';

function ago(ts?: number): string {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}

function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-1.5">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 accent-[#D99B3E]"
      />
      <span>
        <span className="block text-xs font-medium text-[#ECEAE4]">{label}</span>
        {description && <span className="block text-[11px] leading-relaxed text-[#9C988D]">{description}</span>}
      </span>
    </label>
  );
}

export function SyncPanel() {
  const { notify, confirm } = useToast();
  const meta = useLiveQuery(() => db.syncMeta.toArray(), []) ?? [];
  const config = meta.find((m) => m.id === 'config') as unknown as SyncConfig | undefined;
  const peers = meta.filter((m) => m.id.startsWith('peer:')) as unknown as SyncPeer[];
  const pairing = meta.find((m) => m.id === 'pairing') as unknown as PairingState | undefined;
  const conflicts = ((meta.find((m) => m.id === 'conflicts') as unknown as { items?: ConflictEntry[] })?.items ?? []);
  const [status, setStatus] = useState<SyncStatus>(getSyncStatus());
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [found, setFound] = useState<FoundHost[]>([]);
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [, setNow] = useState(Date.now());

  useEffect(() => subscribeSyncStatus(setStatus), []);
  useEffect(() => {
    if (config && !name) setName(config.deviceName);
  }, [config, name]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    // Make sure the config record exists (it also picks the default device name).
    void import('../../services/sync/state').then(({ getSyncConfig }) => getSyncConfig(db));
  }, []);

  if (!canSync()) {
    return (
      <div className={card}>
        <h3 className={h3}>Devices &amp; Sync</h3>
        <p className={hint}>
          Local sync works in the Mezzanine desktop and Android apps, not in the browser version.
        </p>
      </div>
    );
  }
  if (!config) return <Loader2 className="h-4 w-4 animate-spin text-[#9C988D]" />;

  const save = (patch: Partial<SyncConfig>) => saveSyncConfig(db, patch);
  const hosts = peers.filter((p) => p.role === 'host');
  const clients = peers.filter((p) => p.role === 'client');
  const pairingActive = pairing && pairing.expiresAt > Date.now();

  const askFullResync = async () => {
    const ok = await confirm({
      title: 'Full resync?',
      description: canHost()
        ? 'Paired phones send and receive everything again on their next sync. Nothing is deleted. Use this if something seems to be missing on one device.'
        : 'This device sends and receives everything again. Nothing is deleted. Use this if something seems to be missing on one device.',
      confirmLabel: 'Full resync',
    });
    if (ok) await run('Full resync', fullResync);
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Android 17 blocks LAN connections until "Nearby devices / local network" access is allowed.
      const lanBlocked = /android/i.test(navigator.userAgent) && /error sending request/i.test(message);
      notify({
        type: 'error',
        title: label,
        description: lanBlocked
          ? `Couldn't reach the PC. Check that both devices are on the same Wi-Fi and that Mezzanine may use the local network (Android Settings → Apps → Mezzanine → Permissions).`
          : message,
      });
    } finally {
      setBusy(null);
    }
  };

  const toggleHosting = (on: boolean) =>
    run('Hosting', async () => {
      await save({ hostEnabled: on });
      if (on) await startHosting();
      else await stopHosting();
    });

  const scan = () =>
    run('Searching', async () => {
      setFound([]);
      const list = await findHosts(undefined, (h) => setFound((prev) => [...prev, h]));
      if (list.length === 0) {
        notify({
          type: 'warning',
          title: 'No PC found',
          description: 'Check that Mezzanine is open on the PC with "Host sync" on, and both are on the same Wi-Fi. You can also type the address shown on the PC.',
        });
      } else if (list.length === 1) {
        setAddress(list[0].address);
      }
    });

  const pair = () =>
    run('Pairing', async () => {
      const addr = address.trim().includes(':') ? address.trim() : `${address.trim()}:${DEFAULT_SYNC_PORT}`;
      const peer = await pairWithAddress(addr, code);
      setCode('');
      notify({ type: 'success', title: `Paired with ${peer.name}`, description: 'The first sync is running now.' });
    });

  const unpair = async (peer: SyncPeer) => {
    const ok = await confirm({
      title: `Remove ${peer.name}?`,
      description: 'The two devices stop syncing. Nothing is deleted on either device. You can pair them again later.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (ok) await removePeer(db, peer.deviceId);
  };

  const StatusIcon = status.phase === 'offline' ? WifiOff : status.phase === 'syncing' ? Loader2 : Wifi;

  return (
    <div className="space-y-4">
      <div className={card}>
        <h3 className={h3}>Devices &amp; Sync</h3>
        <p className={hint}>
          Keep your cards, chats, lorebooks, personas, images and settings the same on your PC and
          phone. Sync runs directly over your home Wi-Fi, encrypted, without any cloud service.
          The PC app hosts; phones connect to it. Changes go both ways.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
          <label className="block">
            <span className="text-[11px] text-[#9C988D]">This device&apos;s name</span>
            <input
              className={input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() && save({ deviceName: name.trim().slice(0, 60) })}
            />
          </label>
          {hosts.length > 0 && (
            <button type="button" className={secondary} disabled={status.phase === 'syncing'} onClick={() => void syncNow()}>
              <RefreshCw className={`h-3.5 w-3.5 ${status.phase === 'syncing' ? 'animate-spin' : ''}`} />
              Sync now
            </button>
          )}
        </div>
        {peers.length > 0 && (
          <button
            type="button"
            className="mt-2 text-[11px] text-[#9C988D] underline decoration-dotted underline-offset-2 hover:text-[#ECEAE4] disabled:opacity-50"
            disabled={status.phase === 'syncing'}
            onClick={() => void askFullResync()}
          >
            Full resync…
          </button>
        )}
        {(status.message || status.lastSync) && (
          <p
            className={`mt-3 flex items-center gap-1.5 text-[11px] ${
              status.phase === 'error' ? 'text-[#F4B8C0]' : status.phase === 'offline' ? 'text-[#C9A76B]' : 'text-[#9C988D]'
            }`}
          >
            <StatusIcon className={`h-3.5 w-3.5 shrink-0 ${status.phase === 'syncing' ? 'animate-spin' : ''}`} />
            {status.message}
            {status.lastSync && status.phase === 'idle' ? ` · ${ago(status.lastSync)}` : ''}
          </p>
        )}
        {status.phase === 'syncing' && (
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#2A2620]"
            role="progressbar"
            aria-label="Sync progress"
            aria-valuemin={0}
            aria-valuemax={status.progress?.total}
            aria-valuenow={status.progress?.total ? status.progress.done : undefined}
          >
            {status.progress?.total ? (
              <div
                className="h-full rounded-full bg-[#D99B3E] transition-[width] duration-300"
                style={{ width: `${Math.round((Math.min(status.progress.done + 1, status.progress.total) / status.progress.total) * 100)}%` }}
              />
            ) : (
              <div className="h-full w-1/3 animate-[sync-slide_1.2s_ease-in-out_infinite] rounded-full bg-[#D99B3E]/70" />
            )}
          </div>
        )}
      </div>

      {canHost() && (
        <div className={card}>
          <h3 className={`${h3} flex items-center gap-2`}>
            <Laptop className="h-4 w-4 text-[#D99B3E]" /> Host sync on this PC
          </h3>
          <Toggle
            checked={config.hostEnabled}
            onChange={(v) => void toggleHosting(v)}
            label="Let my other devices sync with this PC"
            description="Mezzanine needs to be open on the PC while the other devices sync. Windows may ask once to allow Mezzanine through the firewall: allow it for private networks."
          />
          {config.hostEnabled && status.hosting && (
            <>
              <p className="mt-2 text-xs text-[#ECEAE4]">
                Address:{' '}
                <span className="font-mono text-[#D99B3E]">
                  {status.addresses.length > 0
                    ? status.addresses.map((a) => `${a}:${status.hostPort}`).join(', ')
                    : `port ${status.hostPort}`}
                </span>
              </p>
              {pairingActive ? (
                <div className="mt-3 rounded-lg border border-[#D99B3E]/40 bg-[#1B160E] p-3">
                  <p className="text-xs text-[#ECEAE4]">On the other device, open Settings → Devices &amp; Sync and enter:</p>
                  <p className="mt-2 select-all font-mono text-3xl font-semibold tracking-[0.4em] text-[#D99B3E]">{pairing!.code}</p>
                  <p className="mt-1 text-[11px] text-[#9C988D]">
                    Valid for {Math.max(1, Math.round((pairing!.expiresAt - Date.now()) / 60000))} more minutes, for one device.
                  </p>
                  <button type="button" className={`${secondary} mt-2`} onClick={() => void cancelPairing()}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button type="button" className={`${primary} mt-3`} onClick={() => void run('Pairing', async () => void (await beginPairing()))}>
                  <Link2 className="h-3.5 w-3.5" /> Add a device
                </button>
              )}
            </>
          )}
          <details className="mt-3">
            <summary className="cursor-pointer text-[11px] text-[#9C988D]">Port</summary>
            <input
              type="number"
              className={`${input} mt-1.5 w-32`}
              defaultValue={config.port}
              min={1024}
              max={65535}
              onBlur={(e) => {
                const port = Number(e.target.value);
                if (port >= 1024 && port <= 65535 && port !== config.port) {
                  void run('Port', async () => {
                    await save({ port });
                    if (config.hostEnabled) await startHosting();
                  });
                }
              }}
            />
          </details>
        </div>
      )}

      <div className={card}>
        <h3 className={`${h3} flex items-center gap-2`}>
          <Smartphone className="h-4 w-4 text-[#D99B3E]" /> Connect to a PC
        </h3>
        <p className={hint}>
          On the PC, turn on &quot;Host sync&quot; and press &quot;Add a device&quot;. Then find it here and
          enter the code it shows.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={secondary} disabled={busy === 'Searching'} onClick={() => void scan()}>
            {busy === 'Searching' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            Find PC on this network
          </button>
        </div>
        {found.length > 0 && (
          <div className="mt-2 space-y-1">
            {found.map((h) => (
              <button
                key={h.address}
                type="button"
                onClick={() => setAddress(h.address)}
                className={`block w-full rounded-md border px-2.5 py-1.5 text-left text-xs ${
                  address === h.address ? 'border-[#D99B3E] text-[#ECEAE4]' : 'border-[#2E2E38] text-[#CFCBC0]'
                }`}
              >
                {h.name} <span className="font-mono text-[#9C988D]">{h.address}</span>
                {h.pairing ? <span className="ml-1 text-[#D99B3E]">· ready to pair</span> : null}
              </button>
            ))}
          </div>
        )}
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-[11px] text-[#9C988D]">PC address</span>
            <input
              className={`${input} font-mono`}
              placeholder={`192.168.1.20:${DEFAULT_SYNC_PORT}`}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              inputMode="url"
              autoCapitalize="off"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-[#9C988D]">Code shown on the PC</span>
            <input
              className={`${input} font-mono text-lg tracking-[0.4em]`}
              placeholder="0000"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, PAIRING_CODE_LENGTH))}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={PAIRING_CODE_LENGTH}
            />
          </label>
        </div>
        <button
          type="button"
          className={`${primary} mt-3`}
          disabled={!address.trim() || code.length !== PAIRING_CODE_LENGTH || busy === 'Pairing'}
          onClick={() => void pair()}
        >
          {busy === 'Pairing' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
          Pair
        </button>
      </div>

      {peers.length > 0 && (
        <div className={card}>
          <h3 className={h3}>Paired devices</h3>
          <ul className="mt-2 divide-y divide-[#23232B]">
            {[...hosts, ...clients].map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[#ECEAE4]">
                    {p.name}{' '}
                    <span className="font-normal text-[#9C988D]">
                      {p.role === 'host' ? `· PC this device syncs with${p.address ? ` (${p.address})` : ''}` : '· syncs with this PC'}
                    </span>
                  </p>
                  <p className="text-[11px] text-[#9C988D]">Last sync: {ago(p.lastSync)}</p>
                  {p.lastError && <p className="text-[11px] text-[#F4B8C0]">{p.lastError}</p>}
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${p.name}`}
                  onClick={() => void unpair(p)}
                  className="rounded-md p-1.5 text-[#9C988D] hover:bg-[#252530] hover:text-[#F4B8C0]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className={card}>
        <h3 className={h3}>What to sync</h3>
        <Toggle
          checked={config.autoSync}
          onChange={(v) => void save({ autoSync: v })}
          label="Sync automatically"
          description="When the app opens or comes back, every 30 seconds while it is open, and a few seconds after you change something."
        />
        <Toggle
          checked={config.syncSettings}
          onChange={(v) => void save({ syncSettings: v })}
          label="Sync settings"
          description="Providers, saved models, default models, prompts and image settings. Turn off if the devices need different setups (for example a local model server that only the PC can reach)."
        />
        <Toggle
          checked={config.syncApiKeys}
          onChange={(v) => void save({ syncApiKeys: v })}
          label="Also sync API keys"
          description="Off: each device keeps its own keys. The keys are encrypted in transit either way. Only applies to settings this device sends."
        />
      </div>

      <ImageCleanup />

      {conflicts.length > 0 && (
        <div className={card}>
          <div className="flex items-center justify-between">
            <h3 className={h3}>Conflicts</h3>
            <button type="button" className="text-[11px] text-[#9C988D] hover:text-[#ECEAE4]" onClick={() => void clearConflicts(db)}>
              Dismiss all
            </button>
          </div>
          <p className={hint}>
            Edited on two devices before they synced. Pick the version to keep; the other is removed
            on both devices. &quot;Keep both&quot; leaves the &quot;(conflict copy)&quot; next to it.
          </p>
          <ul className="mt-2 space-y-2">
            {conflicts.map((c) => (
              <ConflictItem key={`${c.copyId}-${c.at}`} entry={c} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function versionLabel(when: number | undefined, other: number | undefined): string {
  if (!when) return '';
  const tag = other && when !== other ? (when > other ? 'newer' : 'older') : '';
  return `${tag ? `${tag}, ` : ''}edited ${ago(when)}`;
}

function ConflictItem({ entry }: { entry: ConflictEntry }) {
  const versions = useLiveQuery(() => conflictVersions(db, entry), [entry.copyId, entry.id]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // Resolved here or on the other device: the copy is gone, so is the entry.
    if (versions && !versions.copy) void pruneResolvedConflicts(db, [entry]);
  }, [versions, entry]);
  if (!versions?.copy) return null;
  const { original, copy } = versions;
  const originalFrom = entry.kept === 'this device' ? 'This device' : entry.otherDevice;
  const copyFrom = entry.kept === 'this device' ? entry.otherDevice : 'This device';
  const choose = async (choice: ConflictChoice) => {
    setBusy(true);
    try {
      await resolveConflict(db, entry, choice);
    } finally {
      setBusy(false);
    }
  };
  const btn =
    'rounded-md border border-[#3A352C] bg-[#1F1C17] px-2 py-1 text-left text-[11px] text-[#ECEAE4] hover:border-[#D99B3E]/60 disabled:opacity-50';
  return (
    <li className="rounded-lg border border-[#3A352C] p-2">
      <p className="text-xs text-[#ECEAE4]">
        {String(original?.name ?? entry.name)} <span className="text-[#9C988D]">({entry.table})</span>
      </p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {original && (
          <button type="button" className={btn} disabled={busy} onClick={() => void choose('original')}>
            Keep {originalFrom}&apos;s
            <span className="block text-[10px] text-[#9C988D]">{versionLabel(original.updated_at, copy.updated_at)}</span>
          </button>
        )}
        <button type="button" className={btn} disabled={busy} onClick={() => void choose('copy')}>
          Keep {copyFrom}&apos;s
          <span className="block text-[10px] text-[#9C988D]">{versionLabel(copy.updated_at, original?.updated_at)}</span>
        </button>
        <button type="button" className={btn} disabled={busy} onClick={() => void choose('both')}>
          Keep both
          <span className="block text-[10px] text-[#9C988D]">as two separate {entry.table}</span>
        </button>
      </div>
    </li>
  );
}

function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

/** Replaced and deleted images that are still stored: shows how many and removes them on request. */
function ImageCleanup() {
  const { notify, confirm } = useToast();
  const [found, setFound] = useState<UnusedImages | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkedAt, setCheckedAt] = useState(0);

  useEffect(() => {
    let active = true;
    setFound(null);
    void findUnusedImages(db)
      .then((r) => active && setFound(r))
      .catch(() => active && setFound({ ids: [], bytes: 0 }));
    return () => {
      active = false;
    };
  }, [checkedAt]);

  const clean = async () => {
    if (!found || found.ids.length === 0) return;
    const ok = await confirm({
      title: `Delete ${found.ids.length} unused image${found.ids.length === 1 ? '' : 's'}?`,
      description: `Frees ${formatMb(found.bytes)}. These are old avatars, portraits, backdrops and scene images that nothing uses any more. Your paired devices delete them too on their next sync. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const done = await deleteUnusedImagesNow(db);
      notify({ type: 'success', title: `Deleted ${done.ids.length} unused image${done.ids.length === 1 ? '' : 's'}`, description: `Freed ${formatMb(done.bytes)}.` });
    } catch (err) {
      notify({ type: 'error', title: 'Cleanup failed', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
      setCheckedAt(Date.now());
    }
  };

  return (
    <div className={card}>
      <h3 className={h3}>Unused images</h3>
      <p className={hint}>
        Images that were replaced or belonged to deleted cards and chats. They are removed on their own a day after they
        stop being used; this removes them now.
      </p>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-xs text-[#CFCBC0]">
          {found === null ? (
            <span className="inline-flex items-center gap-1.5 text-[#9C988D]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking…
            </span>
          ) : found.ids.length === 0 ? (
            'Nothing to clean up'
          ) : (
            `${found.ids.length} unused image${found.ids.length === 1 ? '' : 's'} · ${formatMb(found.bytes)}`
          )}
        </span>
        <button
          type="button"
          className={secondary}
          disabled={busy || !found || found.ids.length === 0}
          onClick={() => void clean()}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          Clean up now
        </button>
      </div>
    </div>
  );
}
