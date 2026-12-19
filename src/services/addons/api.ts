// Thin invoke wrappers for the addon commands, plus the mzaddon URL helpers.
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { db, normalizeSettings } from '../../db';
import { isTauriRuntime } from '../platform/http';
import type { AddonInfo, AddonSource, InspectResult, Manifest, UpdateOutcome } from './types';

const NOT_TAURI = 'Addons need the Mezzanine app.';

function requireTauri(): void {
  if (!isTauriRuntime()) throw new Error(NOT_TAURI);
}

/** Outside Tauri (browser / vite dev) there are no addons; the other calls throw. */
export async function listAddons(): Promise<AddonInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AddonInfo[]>('addons_list');
}

export async function inspectAddonFile(path: string): Promise<InspectResult> {
  requireTauri();
  return invoke<InspectResult>('addons_inspect_file', { path });
}

/** Fetch the latest GitHub release of `repo` (owner/repo or a github.com URL) and stage it. */
export async function inspectAddonGithub(repo: string, beta: boolean): Promise<InspectResult> {
  requireTauri();
  return invoke<InspectResult>('addons_inspect_github', { repo, beta });
}

export async function commitAddon(
  token: string,
  grantedPermissions: string[],
  grantedNetwork: string[],
): Promise<AddonInfo> {
  requireTauri();
  return invoke<AddonInfo>('addons_commit', { token, grantedPermissions, grantedNetwork });
}

export async function discardAddon(token: string): Promise<void> {
  requireTauri();
  return invoke('addons_discard', { token });
}

export async function removeAddon(id: string): Promise<void> {
  requireTauri();
  await invoke('addons_remove', { id });
  // Drop the addon's extension state from the app settings: its global setting
  // values and any slot_owners pick naming it. Chat overrides stay (4b cleans up).
  const stored = await db.settings.get('app_settings');
  const settings = normalizeSettings(stored);
  const ext = settings.addon_extensions;
  if (!ext || (!ext.values?.[id] && !Object.values(ext.slot_owners ?? {}).includes(id))) return;
  const values = { ...(ext.values ?? {}) };
  delete values[id];
  const slotOwners = Object.fromEntries(
    Object.entries(ext.slot_owners ?? {}).filter(([, ownerId]) => ownerId !== id),
  );
  await db.settings.put({
    ...settings,
    addon_extensions: { ...ext, values, slot_owners: slotOwners },
  });
}

export async function setAddonEnabled(id: string, enabled: boolean): Promise<void> {
  requireTauri();
  return invoke('addons_set_enabled', { id, enabled });
}

export async function rollbackAddon(id: string): Promise<AddonInfo> {
  requireTauri();
  return invoke<AddonInfo>('addons_rollback', { id });
}

/** Check every auto-updating GitHub install for a newer release (6 h skip unless forced). */
export async function checkAddonUpdates(force: boolean): Promise<UpdateOutcome[]> {
  requireTauri();
  return invoke<UpdateOutcome[]>('addons_check_updates', { force });
}

/** Turn automatic updates on or off (GitHub installs only). */
export async function setAddonAutoUpdate(id: string, on: boolean): Promise<void> {
  requireTauri();
  return invoke('addons_set_auto_update', { id, on });
}

/** Turn beta (pre-release) updates on or off. */
export async function setAddonBeta(id: string, on: boolean): Promise<void> {
  requireTauri();
  return invoke('addons_set_beta', { id, on });
}

/** Add or update a developer-mode record pointing at a local dev server URL. */
export async function addDevAddon(url: string, manifestJson: string): Promise<AddonInfo> {
  requireTauri();
  return invoke<AddonInfo>('addons_add_dev', { url, manifestJson });
}

/** Per-addon key-value storage (Rust: src-tauri/src/addons/storage.rs). */
export async function addonStorageGet(id: string, key: string): Promise<unknown | null> {
  requireTauri();
  return invoke<unknown | null>('addons_storage_get', { id, key });
}

export async function addonStorageSet(id: string, key: string, value: unknown): Promise<void> {
  requireTauri();
  return invoke('addons_storage_set', { id, key, value });
}

export async function addonStorageRemove(id: string, key: string): Promise<void> {
  requireTauri();
  return invoke('addons_storage_remove', { id, key });
}

export async function addonStorageKeys(id: string): Promise<string[]> {
  requireTauri();
  return invoke<string[]>('addons_storage_keys', { id });
}

/** Per-addon large binary blobs (Rust: src-tauri/src/addons/blobs.rs). */
export interface AddonBlobMeta {
  key: string;
  size: number;
  mime: string;
  updatedAt: number;
}

export interface AddonBlobGetResult {
  mime: string;
  size: number;
  updatedAt: number;
  dataBase64: string;
}

/** Store a blob; returns its size in bytes. `dataBase64` is the raw base64 payload. */
export async function addonBlobsPut(id: string, key: string, mime: string, dataBase64: string): Promise<number> {
  requireTauri();
  return invoke<number>('addons_blobs_put', { id, key, mime, dataBase64 });
}

export async function addonBlobsGet(id: string, key: string): Promise<AddonBlobGetResult | null> {
  requireTauri();
  return invoke<AddonBlobGetResult | null>('addons_blobs_get', { id, key });
}

export async function addonBlobsRemove(id: string, key: string): Promise<void> {
  requireTauri();
  return invoke('addons_blobs_remove', { id, key });
}

export async function addonBlobsList(id: string, prefix?: string): Promise<AddonBlobMeta[]> {
  requireTauri();
  return invoke<AddonBlobMeta[]>('addons_blobs_list', { id, prefix: prefix ?? null });
}

export async function addonBlobsUsage(id: string): Promise<{ used: number; quota: number }> {
  requireTauri();
  return invoke<{ used: number; quota: number }>('addons_blobs_usage', { id });
}

/** Storage + blob usage of one addon, for Settings → Addons. */
export async function addonDataUsage(
  id: string
): Promise<{ storageBytes: number; blobsUsed: number; blobsQuota: number }> {
  requireTauri();
  return invoke<{ storageBytes: number; blobsUsed: number; blobsQuota: number }>('addons_data_usage', { id });
}

/** Delete an addon's key-value storage and all its blobs (the addon stays installed). */
export async function addonClearData(id: string): Promise<void> {
  requireTauri();
  return invoke('addons_clear_data', { id });
}

let cachedBase: string | null = null;

/**
 * The origin the mzaddon protocol maps to on this platform
 * (http://mzaddon.localhost/ on Windows, https://mzaddon.localhost/ on Android).
 * convertFileSrc percent-encodes '/', so only ever pass it a single character and
 * strip that character off — never a path.
 */
export function addonBaseUrl(): string {
  if (cachedBase === null) {
    const probe = convertFileSrc('x', 'mzaddon');
    cachedBase = probe.endsWith('x') ? probe.slice(0, -'x'.length) : probe;
  }
  return cachedBase;
}

/**
 * The URL of a file inside an installed addon: base + <id>/ + path, with each path
 * segment encodeURIComponent-ed separately (the Rust handler percent-decodes).
 * An empty path addresses the addon root, which serves the manifest's entry file.
 * `base` is injectable for tests.
 */
export function addonUrl(id: string, path = '', base?: string): string {
  const root = base ?? addonBaseUrl();
  const segments = path
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => encodeURIComponent(s));
  const suffix = segments.length > 0 ? segments.join('/') : '';
  return `${root}${encodeURIComponent(id)}/${suffix}`;
}

/**
 * The iframe src for an addon. Installed addons (file/github) are served by the
 * mzaddon protocol from disk; dev records load from the author's dev server
 * ( `${url}/${manifest.entry}` ), where the protocol's CSP does not apply.
 * Pure: unit-tested. `protocolBase` is only used for installed addons.
 */
export function addonFrameSrc(
  addon: { id: string; source: AddonSource },
  manifest: Manifest | null,
  protocolBase: string
): string {
  if (addon.source.kind === 'dev') {
    const entry = manifest?.entry?.trim() || 'index.html';
    return `${addon.source.url}/${entry}`;
  }
  return addonUrl(addon.id, '', protocolBase);
}
