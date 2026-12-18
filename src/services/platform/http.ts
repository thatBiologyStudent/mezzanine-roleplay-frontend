export type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

let customFetchImpl: FetchImpl | null = null;

export function registerPlatformFetch(impl: FetchImpl | null): void {
  customFetchImpl = impl;
}

/** Default simultaneous requests per host when no connection sets a limit. */
export const DEFAULT_MAX_PARALLEL = 4;

interface HostSlot {
  active: number;
  queue: (() => void)[];
}

const hostSlots = new Map<string, HostSlot>();
const hostLimits = new Map<string, number>();

/**
 * Per-host parallel request limits, keyed by the connection base URL's host so every model
 * and connection on the same provider shares one pool. Called from App when settings change.
 */
export function configureProviderConcurrency(entries: { baseUrl: string; limit: number }[]): void {
  hostLimits.clear();
  for (const e of entries) {
    const host = hostOf(e.baseUrl);
    if (host && Number.isFinite(e.limit) && e.limit > 0) hostLimits.set(host, Math.floor(e.limit));
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

function acquireSlot(host: string): Promise<() => void> {
  const limit = hostLimits.get(host) ?? DEFAULT_MAX_PARALLEL;
  let slot = hostSlots.get(host);
  if (!slot) {
    slot = { active: 0, queue: [] };
    hostSlots.set(host, slot);
  }
  if (slot.active < limit) {
    slot.active += 1;
    return Promise.resolve(() => releaseSlot(host));
  }
  return new Promise((resolve) => {
    slot!.queue.push(() => resolve(() => releaseSlot(host)));
  });
}

function releaseSlot(host: string): void {
  const slot = hostSlots.get(host);
  if (!slot) return;
  slot.active -= 1;
  const next = slot.queue.shift();
  if (next) {
    slot.active += 1;
    next();
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
}

export interface PlatformFetchOptions extends RequestInit {
  timeoutMs?: number;
  /**
   * The API sends no CORS headers (e.g. Sogni). In a plain browser, route the request
   * through the dev/preview server's same-origin relay. Ignored on Tauri / custom fetch.
   */
  viaRelay?: boolean;
  /**
   * Tauri http plugin only: maximum redirects to follow; 0 returns a 3xx response as-is
   * instead of following it. Passed through to the plugin's fetch. Plain window.fetch
   * ignores it (browser dev) — callers that need it (addon net.fetch) run in the app.
   */
  maxRedirections?: number;
}

export class PlatformHttpError extends Error {
  status?: number;
  url: string;
  isNetworkError: boolean;

  constructor(message: string, url: string, status?: number, isNetworkError = false) {
    super(message);
    this.name = 'PlatformHttpError';
    this.url = url;
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

export async function platformFetch(
  url: string,
  options: PlatformFetchOptions = {}
): Promise<Response> {
  const { timeoutMs, viaRelay, signal: externalSignal, ...init } = options;

  // Queue per host: every request through platformFetch waits for a free slot, so no
  // call site can bypass the provider's parallel limit. Keyed on the original URL.
  const release = await acquireSlot(hostOf(url));

  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let signal = externalSignal;

  try {
    // The timeout starts only once the request leaves the queue, not while waiting for a slot.
    if (timeoutMs && timeoutMs > 0) {
      controller = new AbortController();
      const onExternalAbort = () => controller?.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }
      signal = controller.signal;
      timer = setTimeout(() => {
        controller?.abort();
      }, timeoutMs);
    }

    const impl: FetchImpl = customFetchImpl ?? ((input, reqInit) => window.fetch(input, reqInit));
    const useRelay = Boolean(viaRelay) && !customFetchImpl && !isTauriRuntime();
    const requestUrl = useRelay ? `/__proxy?url=${encodeURIComponent(url)}` : url;
    const requestInit: RequestInit = useRelay
      ? { ...init, headers: { ...(init.headers as Record<string, string> | undefined), 'x-folio-proxy': '1' } }
      : init;

    const response = await impl(requestUrl, { ...requestInit, signal });
    return response;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (externalSignal?.aborted) {
        throw err;
      }
      throw new PlatformHttpError(
        `Request to ${url} timed out. Verify the endpoint is running and reachable.`,
        url,
        undefined,
        true
      );
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new PlatformHttpError(
      `Could not reach ${url} (${detail}). Check your network connection, CORS headers, or local server status.`,
      url,
      undefined,
      true
    );
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    release();
  }
}

export async function readHttpErrorDetail(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `HTTP ${res.status} ${res.statusText}`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: string };
      if (typeof parsed.error === 'string') return parsed.error;
      if (parsed.error && typeof parsed.error.message === 'string') return parsed.error.message;
      if (typeof parsed.message === 'string') return parsed.message;
      if (typeof parsed.detail === 'string') return parsed.detail;
    } catch {
      // Fall through to raw text snippet
    }
    return text.slice(0, 260);
  } catch {
    return `HTTP ${res.status} ${res.statusText}`;
  }
}
