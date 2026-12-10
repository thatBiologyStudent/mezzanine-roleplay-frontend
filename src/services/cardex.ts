import { platformFetch, readHttpErrorDetail } from './platform/http';

/**
 * Client for the public cardex.zip card index (JSON API, CORS-enabled).
 * cardex forbids iframe embedding, so the app renders its own browser UI.
 */
export const CARDEX_ORIGIN = 'https://cardex.zip';

export interface CardexItem {
  slug: string;
  url: string;
  name: string;
  tagline: string;
  tags: string[];
  nsfw: boolean;
  kind: string;
  token_count: number | null;
  creator: { name: string; source: string; url?: string } | null;
  thumbnail_url: string | null;
  image_url: string | null;
  version: string;
  download_modes: string[];
  popularity: number | null;
}

export interface CardexSearchParams {
  q: string;
  nsfw: 'exclude' | 'include' | 'only';
  sort: 'relevance' | 'newest' | 'popular';
  tags: string[];
  source?: string;
  cursor?: string | null;
  limit?: number;
}

export interface CardexSearchResult {
  items: CardexItem[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number | null;
}

export const CARDEX_SOURCES = [
  'janitorai', 'chub', 'botbooru', 'catbox', 'pephop', 'caveduck', 'crushon', 'wyvern',
  'char_tavern', 'risuai', 'venusai', 'pygmalion', 'webring', 'backyard', 'booru', 'generic',
  'nyaime', 'aicc',
];

export function cardexAbsolute(path: string | null | undefined): string | null {
  if (!path) return null;
  return path.startsWith('http') ? path : `${CARDEX_ORIGIN}${path}`;
}

export async function searchCardex(params: CardexSearchParams): Promise<CardexSearchResult> {
  const qs = new URLSearchParams();
  if (params.q.trim()) qs.set('q', params.q.trim());
  qs.set('nsfw', params.nsfw);
  // An empty query has no relevance ranking; fall back to newest.
  qs.set('sort', params.sort === 'relevance' && !params.q.trim() ? 'newest' : params.sort);
  qs.set('limit', String(params.limit ?? 24));
  qs.set('kind', 'character');
  for (const tag of params.tags) qs.append('tags', tag);
  if (params.source) qs.set('source', params.source);
  if (params.cursor) qs.set('cursor', params.cursor);

  // cardex's edge intermittently answers 502/504/520 (sometimes without CORS headers, seen as a
  // network error in browsers) when its search backend is busy. The same query usually works a few
  // seconds later, once the backend has warmed up, so back off patiently; the last tries ask for
  // a smaller page, which is cheaper for the backend.
  let res: Response | null = null;
  let lastError: unknown = null;
  const delays = [0, 2000, 4000, 8000];
  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    const retryAfter = Number(res?.headers.get('retry-after'));
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 15000) : delays[attempt];
    if (wait) await new Promise((r) => setTimeout(r, wait));
    if (attempt >= 2 && !params.cursor) qs.set('limit', String(Math.min(12, params.limit ?? 24)));
    try {
      res = await platformFetch(`${CARDEX_ORIGIN}/api/v1/search?${qs.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs: 45000,
      });
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      res = null;
      lastError = err;
    }
  }
  if (!res) {
    throw new Error(
      `cardex is not responding right now (it may be busy). Please try again shortly. ${
        lastError instanceof Error ? `(${lastError.message})` : ''
      }`
    );
  }
  if (res.status >= 500) {
    throw new Error(
      `cardex's search timed out on its side (${res.status}) several times in a row; it is overloaded right now. Try again in a minute, or with fewer filters.`
    );
  }
  if (!res.ok) {
    const retry = res.headers.get('retry-after');
    throw new Error(
      `cardex search failed (${res.status})${retry ? `, retry in ${retry}s` : ''}: ${await readHttpErrorDetail(res)}`
    );
  }
  type RawItem = {
    slug?: string; url?: string; name?: string; tagline?: string; tags?: unknown; nsfw?: boolean;
    kind?: string; token_count?: number; version?: string; download_modes?: unknown;
    thumbnail_url?: string; image_url?: string;
    creator?: { name?: string; source?: string; url?: string } | null;
    stats?: { popularity?: number };
  };
  const json = (await res.json()) as {
    items?: RawItem[];
    next_cursor?: string | null;
    has_more?: boolean;
    total?: number | null;
  };
  const items: CardexItem[] = (json.items ?? [])
    .filter((it) => it.version && it.name)
    .map((it) => ({
      slug: it.slug ?? '',
      url: it.url ?? '',
      name: it.name ?? '',
      tagline: it.tagline ?? '',
      tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
      nsfw: Boolean(it.nsfw),
      kind: it.kind ?? 'character',
      token_count: typeof it.token_count === 'number' ? it.token_count : null,
      creator: it.creator ? { name: it.creator.name ?? '', source: it.creator.source ?? '', url: it.creator.url } : null,
      thumbnail_url: it.thumbnail_url ?? null,
      image_url: it.image_url ?? null,
      version: it.version!,
      download_modes: Array.isArray(it.download_modes) ? it.download_modes.map(String) : [],
      popularity: typeof it.stats?.popularity === 'number' ? it.stats.popularity : null,
    }));
  return {
    items,
    nextCursor: json.next_cursor ?? null,
    hasMore: Boolean(json.has_more),
    total: typeof json.total === 'number' ? json.total : null,
  };
}

export interface CardexCardDetail {
  name: string;
  creator: string | null;
  sourceLabel: string | null;
  sourceUrl: string | null;
  coverUrl: string | null;
  nsfw: boolean;
  tags: string[];
  tokenBudget: number | null;
  favorites: number | null;
  chats: number | null;
  createdAt: string | null;
  description: string;
  personality: string;
  scenario: string;
  greetings: string[];
  exampleDialogue: string;
  creatorNotes: string;
  lorebook: Array<{ name: string; keys: string[]; content: string; constant: boolean }>;
  lorebookTotal: number;
}

/** Creator notes arrive as HTML; show them as plain text. */
function htmlToText(html: string): string {
  if (!/<[a-z][\s\S]*>/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(
    html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d|li)>/gi, '\n'),
    'text/html'
  );
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Full card page data (definition, greetings, lorebook) for the in-app details view. */
export async function fetchCardexCardDetail(slug: string): Promise<CardexCardDetail> {
  // cardex often answers 5xx or drops the connection mid-body on large cards; retry the whole read.
  let body: unknown = null;
  let lastError = '';
  for (let attempt = 0; attempt < 3 && body === null; attempt += 1) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1500 * attempt));
    try {
      const res = await platformFetch(`${CARDEX_ORIGIN}/api/v1/cards/${encodeURIComponent(slug)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs: 30000,
      });
      if (res.status >= 500) {
        lastError = `cardex returned an error (${res.status}).`;
        continue;
      }
      if (!res.ok) throw new Error(`Could not load card details (${res.status}): ${await readHttpErrorDetail(res)}`);
      body = await res.json();
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Could not load card details')) throw err;
      lastError = 'The connection to cardex dropped.';
    }
  }
  if (body === null) {
    throw new Error(`${lastError} cardex is busy or slow right now. Try again in a moment.`);
  }

  type Str = string | null | undefined;
  const json = body as {
    card?: { nsfw?: boolean; token_budget?: number; tags?: Array<{ label?: string; slug?: string }> };
    top?: {
      name?: { value?: Str };
      creator?: { value?: Str };
      description?: { value?: Str };
      cover?: { image?: { url?: Str } | null } | null;
    };
    definition?: {
      name?: Str; description?: Str; personality?: Str; scenario?: Str; first_mes?: Str;
      alternate_greetings?: Str[]; mes_example?: Str; creator_notes?: Str;
    };
    lorebook?: { total?: number; entries?: Array<{ name?: Str; keys?: unknown; content?: Str; constant?: boolean }> };
    origins?: Array<{
      source_label?: Str; source_url?: Str; created_at?: Str; source_created_at?: Str;
      stats?: { favorite_count?: number | null; chat_count?: number | null };
    }>;
    estimated_creation?: { at?: Str };
  };
  const def = json.definition ?? {};
  const origin = json.origins?.[0];
  const greetings = [def.first_mes, ...(def.alternate_greetings ?? [])]
    .map((g) => (g ?? '').trim())
    .filter(Boolean);
  return {
    name: def.name || json.top?.name?.value || 'Untitled',
    creator: json.top?.creator?.value ?? null,
    sourceLabel: origin?.source_label ?? null,
    sourceUrl: origin?.source_url ?? null,
    coverUrl: cardexAbsolute(json.top?.cover?.image?.url),
    nsfw: Boolean(json.card?.nsfw),
    tags: (json.card?.tags ?? []).map((t) => t.label || t.slug || '').filter(Boolean),
    tokenBudget: typeof json.card?.token_budget === 'number' ? json.card.token_budget : null,
    favorites: origin?.stats?.favorite_count ?? null,
    chats: origin?.stats?.chat_count ?? null,
    createdAt: json.estimated_creation?.at ?? origin?.source_created_at ?? null,
    description: (def.description || json.top?.description?.value || '').trim(),
    personality: (def.personality ?? '').trim(),
    scenario: (def.scenario ?? '').trim(),
    greetings,
    exampleDialogue: (def.mes_example ?? '').trim(),
    creatorNotes: htmlToText(def.creator_notes ?? '').trim(),
    lorebook: (json.lorebook?.entries ?? []).map((e) => ({
      name: (e.name ?? '').trim(),
      keys: Array.isArray(e.keys) ? e.keys.map((k) => String(k).trim()).filter(Boolean) : [],
      content: (e.content ?? '').trim(),
      constant: Boolean(e.constant),
    })),
    lorebookTotal: json.lorebook?.total ?? 0,
  };
}

/** cardex asked us to slow down; trying other formats would only add load. */
export class CardexRateLimitError extends Error {}

export interface CardexDownload {
  file: File;
  /** Cover image to use when the file carries none (bare JSON cards). */
  cover?: Blob;
}

async function fetchCardexFile(item: CardexItem, mode: string): Promise<File> {
  const res = await platformFetch(
    `${CARDEX_ORIGIN}/api/v1/download/${encodeURIComponent(item.version)}?mode=${mode}`,
    { method: 'GET', timeoutMs: 120000 }
  );
  if (res.status === 429) {
    const wait = res.headers.get('retry-after') || res.headers.get('ratelimit-reset');
    throw new CardexRateLimitError(
      `cardex download limit reached. Please wait${wait ? ` about ${wait}s` : ' a minute'} and try again.`
    );
  }
  if (!res.ok) {
    throw new Error(`cardex download failed (${res.status}): ${await readHttpErrorDetail(res)}`);
  }
  const blob = await res.blob();
  const expected = Number(res.headers.get('content-length') || 0);
  if (expected > 0 && blob.size < expected) {
    throw new Error('cardex cut the download off part-way. Try again in a moment.');
  }
  const type = res.headers.get('content-type') || blob.type || '';
  const disposition = res.headers.get('content-disposition') || '';
  const nameMatch = disposition.match(/filename="?([^";]+)"?/i);
  const ext = type.includes('json') ? 'json' : type.includes('charx') ? 'charx' : 'png';
  const filename = nameMatch?.[1] || `${item.slug || 'card'}.${ext}`;
  return new File([blob], filename, { type: type || 'application/octet-stream' });
}

/**
 * Download a card for import. Prefers cardex's rebuilt PNG ("mirrored": text +
 * image in one file), then the bare JSON definition plus the cover image, then
 * the original upload (PNG, JSON, or RisuAI .charx).
 */
export async function downloadCardexCard(item: CardexItem): Promise<CardexDownload> {
  const modes = item.download_modes.length > 0 ? item.download_modes : ['original', 'json'];
  const errors: string[] = [];

  if (modes.includes('mirrored')) {
    try {
      return { file: await fetchCardexFile(item, 'mirrored') };
    } catch (err) {
      if (err instanceof CardexRateLimitError) throw err;
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (modes.includes('json')) {
    try {
      const file = await fetchCardexFile(item, 'json');
      let cover: Blob | undefined;
      // Image files on cardex send no CORS headers, so fetch them via the same-origin relay.
      for (const url of [cardexAbsolute(item.image_url), cardexAbsolute(item.thumbnail_url)]) {
        if (!url || cover) continue;
        const res = await platformFetch(url, { method: 'GET', timeoutMs: 60000, viaRelay: true }).catch(
          () => null
        );
        if (res?.ok && (res.headers.get('content-type') ?? '').startsWith('image/')) cover = await res.blob();
      }
      return { file, cover };
    } catch (err) {
      if (err instanceof CardexRateLimitError) throw err;
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (modes.includes('original')) {
    try {
      return { file: await fetchCardexFile(item, 'original') };
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(errors[errors.length - 1] ?? 'No downloadable format offered for this card.');
}
