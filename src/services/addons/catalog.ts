/**
 * The curated addon catalog: catalog.json in the Mezzanine repo, read from
 * raw.githubusercontent.com. Phase 4's Addons page shows it as "Discover";
 * installing from it is the same as a GitHub link. The file stays empty until
 * Phase 8 adds the first addons.
 */
import { platformFetch } from '../platform/http';

export const CATALOG_URL =
  'https://raw.githubusercontent.com/thatBiologyStudent/mezzanine-roleplay-frontend/main/catalog.json';

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  /** "owner/repo" on GitHub. */
  repo: string;
  author: string;
  icon?: string;
  verified?: boolean;
  tags?: string[];
}

export interface Catalog {
  addons: CatalogEntry[];
  fetchedAt: number;
}

const MAX_CATALOG_BYTES = 1024 * 1024;
const CACHE_MS = 60 * 60 * 1000;

let cache: { at: number; catalog: Catalog } | null = null;

/** Fetch the catalog (cached in memory for 1 h unless forced). Plain-language errors. */
export async function fetchCatalog(opts: { force?: boolean } = {}): Promise<Catalog> {
  const now = Date.now();
  if (!opts.force && cache && now - cache.at < CACHE_MS) return cache.catalog;
  let res: Response;
  try {
    res = await platformFetch(CATALOG_URL, { timeoutMs: 15_000 });
  } catch (err) {
    throw new Error(
      `Could not load the addon catalog: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!res.ok) {
    throw new Error(`Could not load the addon catalog (HTTP ${res.status}).`);
  }
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_CATALOG_BYTES) {
    throw new Error('The addon catalog is too large.');
  }
  const text = await res.text();
  if (text.length > MAX_CATALOG_BYTES) {
    throw new Error('The addon catalog is too large.');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('The addon catalog is not valid JSON.');
  }
  const catalog: Catalog = { addons: parseCatalog(json), fetchedAt: now };
  cache = { at: now, catalog };
  return catalog;
}

/** The manifest id rule: lowercase reverse-domain, max 100 chars. */
const ID_RE = /^[a-z0-9]+(\.[a-z0-9-]+)+$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

function text(value: unknown, max: number, allowEmpty = false): string | null {
  if (typeof value !== 'string') return null;
  if (value.length > max) return null;
  if (!allowEmpty && value.trim().length === 0) return null;
  return value;
}

function parseEntry(item: unknown): CatalogEntry | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
  const r = item as Record<string, unknown>;
  const id = text(r.id, 100);
  if (!id || !ID_RE.test(id)) return null;
  const name = text(r.name, 100);
  const description = text(r.description, 500, true);
  const repo = text(r.repo, 201);
  const author = text(r.author, 100);
  if (!name || description === null || !repo || !author) return null;
  if (!REPO_RE.test(repo)) return null;
  const [owner, repoName] = repo.split('/');
  if (owner === '.' || owner === '..' || repoName === '.' || repoName === '..') return null;
  let icon: string | undefined;
  if (r.icon !== undefined && r.icon !== null) {
    if (typeof r.icon !== 'string' || !r.icon.startsWith('https://') || r.icon.length > 500) {
      return null;
    }
    icon = r.icon;
  }
  let tags: string[] | undefined;
  if (r.tags !== undefined && r.tags !== null) {
    if (!Array.isArray(r.tags)) return null;
    const clean = r.tags
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0 && t.length <= 40)
      .slice(0, 20);
    if (clean.length > 0) tags = clean;
  }
  return {
    id,
    name,
    description,
    repo,
    author,
    ...(icon ? { icon } : {}),
    ...(r.verified === true ? { verified: true } : {}),
    ...(tags ? { tags } : {}),
  };
}

/**
 * Validate a catalog document, dropping invalid entries and deduping by id.
 * Unknown versions are an error. Pure: unit-tested.
 */
export function parseCatalog(json: unknown): CatalogEntry[] {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error('The addon catalog has an unexpected shape.');
  }
  const r = json as Record<string, unknown>;
  if (r.version !== 1) {
    throw new Error('This catalog needs a newer Mezzanine.');
  }
  if (!Array.isArray(r.addons)) {
    throw new Error('The addon catalog has an unexpected shape.');
  }
  const seen = new Set<string>();
  const out: CatalogEntry[] = [];
  for (const item of r.addons) {
    const entry = parseEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}
