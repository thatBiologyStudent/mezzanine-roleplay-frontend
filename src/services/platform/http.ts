export type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

let customFetchImpl: FetchImpl | null = null;

export function registerPlatformFetch(impl: FetchImpl | null): void {
  customFetchImpl = impl;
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

  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let signal = externalSignal;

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

  try {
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
