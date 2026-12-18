/**
 * Thin wrappers over Mezzanine's platformFetch replacing Alembic's lib/http.ts helpers.
 * Dropped from the original: the `via()` proxy rewrite and `checkProxy()` (browser CORS
 * workarounds — requests run natively in Tauri through platformFetch), and the CORS hint
 * in the network-error text.
 */
import { platformFetch, readHttpErrorDetail } from '../../platform/http';

export class ApiError extends Error {
  constructor(
    message: string,
    public status?: number,
    public kind: 'network' | 'auth' | 'http' | 'other' = 'other'
  ) {
    super(message);
  }
}

export function trimUrl(u: string): string {
  return u.trim().replace(/\/+$/, '');
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch wrapper that turns failures into readable messages (auth vs http vs network). */
export async function apiFetch(
  url: string,
  init: RequestInit & { timeoutMs?: number; viaRelay?: boolean } = {}
): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  let res: Response;
  try {
    res = await platformFetch(url, { ...rest, timeoutMs: timeoutMs ?? 120_000 });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    let origin = url;
    try {
      origin = new URL(url).origin;
    } catch {
      /* keep */
    }
    throw new ApiError(`Could not reach ${origin}. Either the server is offline or the URL is wrong.`, undefined, 'network');
  }
  if (!res.ok) {
    const detail = await readHttpErrorDetail(res);
    const kind = res.status === 401 || res.status === 403 ? 'auth' : 'http';
    throw new ApiError(`${res.status} ${res.statusText}${detail ? `: ${detail.slice(0, 500)}` : ''}`, res.status, kind);
  }
  return res;
}

export async function apiJson<T = unknown>(url: string, init: RequestInit & { timeoutMs?: number; viaRelay?: boolean } = {}): Promise<T> {
  const res = await apiFetch(url, init);
  return (await res.json()) as T;
}
