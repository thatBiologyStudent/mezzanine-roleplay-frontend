// Thin invoke wrappers for the addon commands, plus the mzaddon URL helpers.
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../platform/http';
import type { AddonInfo, InspectResult } from './types';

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
  return invoke('addons_remove', { id });
}

export async function setAddonEnabled(id: string, enabled: boolean): Promise<void> {
  requireTauri();
  return invoke('addons_set_enabled', { id, enabled });
}

export async function rollbackAddon(id: string): Promise<AddonInfo> {
  requireTauri();
  return invoke<AddonInfo>('addons_rollback', { id });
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
