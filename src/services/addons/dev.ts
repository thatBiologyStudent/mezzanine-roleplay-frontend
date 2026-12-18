/**
 * Developer mode: load an addon straight from the author's local dev server
 * (http://localhost:5173). The URL rule matches the Rust side exactly. Note: the
 * mzaddon protocol's CSP does NOT apply to pages served by a dev server — only
 * net.fetch's host check still limits what the addon can reach.
 */
import { platformFetch } from '../platform/http';
import { addDevAddon } from './api';
import type { AddonInfo, Manifest } from './types';

const MAX_MANIFEST_BYTES = 256 * 1024;

/**
 * Normalise and validate a dev server URL: http://localhost:<port> or
 * http://127.0.0.1:<port>, no path; trailing slashes are dropped. Matches the
 * Rust rule (valid_dev_url). Pure: unit-tested.
 */
export function normalizeDevUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  const m = /^http:\/\/(localhost|127\.0\.0\.1):(\d+)$/.exec(trimmed);
  if (!m) {
    throw new Error('Use a local dev server URL like http://localhost:5173.');
  }
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('That port is not valid.');
  }
  return trimmed;
}

async function fetchDevManifestText(base: string): Promise<string> {
  let res: Response;
  try {
    res = await platformFetch(`${base}/manifest.json`, { timeoutMs: 5000 });
  } catch (err) {
    throw new Error(
      `Could not reach the dev server: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!res.ok) {
    throw new Error(`The dev server answered HTTP ${res.status} for manifest.json.`);
  }
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_MANIFEST_BYTES) {
    throw new Error('The dev manifest is too large (max 256 KB).');
  }
  const text = await res.text();
  if (text.length > MAX_MANIFEST_BYTES) {
    throw new Error('The dev manifest is too large (max 256 KB).');
  }
  return text;
}

/** Fetch and parse the manifest a dev server serves at /manifest.json. */
export async function fetchDevManifest(url: string): Promise<Manifest> {
  const base = normalizeDevUrl(url);
  const text = await fetchDevManifestText(base);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('The dev manifest is not valid JSON.');
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error('The dev manifest has an unexpected shape.');
  }
  return json as Manifest;
}

/** Load a dev addon: validate the URL, fetch its manifest, register the record. */
export async function loadDevAddon(url: string): Promise<AddonInfo> {
  const inspected = await inspectDevAddon(url);
  return addDevAddon(inspected.url, inspected.manifestText);
}

export interface DevInspection {
  /** The normalized dev server URL. */
  url: string;
  manifest: Manifest;
  /** The raw manifest JSON, ready for addDevAddon. */
  manifestText: string;
}

/**
 * Fetch and validate a dev server's manifest without registering anything, so the
 * UI can show the consent panel before adding. Pure network + parsing; the Rust
 * side re-validates on addDevAddon.
 */
export async function inspectDevAddon(url: string): Promise<DevInspection> {
  const base = normalizeDevUrl(url);
  const manifestText = await fetchDevManifestText(base);
  let json: unknown;
  try {
    json = JSON.parse(manifestText);
  } catch {
    throw new Error('The dev manifest is not valid JSON.');
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error('The dev manifest has an unexpected shape.');
  }
  return { url: base, manifest: json as Manifest, manifestText };
}
