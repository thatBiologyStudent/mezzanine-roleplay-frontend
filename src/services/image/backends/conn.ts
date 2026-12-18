/**
 * The connection a ported backend reads. Replaces Alembic's `Connection` (db/schema.ts)
 * with only the fields the ported backends actually use. Extra fields beyond the planned
 * { name, baseUrl, apiKey, model?, accountId? } are marked with a comment.
 */
export interface BackendConn {
  /** Provider name, used in error messages. */
  name: string;
  /** Base URL; for Cloudflare either the full .../accounts/<id> form or any explicit URL. */
  baseUrl: string;
  apiKey: string;
  /** Fallback model when the request carries none (Alembic's imageModels[0]). */
  model?: string;
  /** Cloudflare account id, used when baseUrl has no /accounts/<id> segment. */
  accountId?: string;
  /** chat_image: try the dedicated POST /images endpoint before chat completions (default true). */
  imagesApi?: boolean;
  /** civitai: offer the free tier when the model's AIR is on it (default true). */
  freeTier?: boolean;
  /** sdnext: step cap (default 150). */
  maxSteps?: number;
  /** sdnext: largest batch per request (default 8). */
  maxBatch?: number;
  /** sdnext: skip the /sdapi/v1/progress polling (hosted variants without it). */
  noProgress?: boolean;
  /** Cache/limiter key (Alembic's Connection.id); defaults to name + baseUrl. */
  id?: string;
  /**
   * Alembic-style provider options Mezzanine does not expose in its settings UI
   * (checkpointField, noInpaint, editStyle, sdParams, workflows, upscaler, …).
   * Read through connOpt so the flat fields above stay the fallback.
   */
  extra?: Record<string, unknown>;
}

/** Stable cache key for a connection (Alembic keys its caches on Connection.id). */
export function connKey(conn: BackendConn): string {
  return conn.id ?? `${conn.name}|${conn.baseUrl}`;
}

/**
 * Alembic reads provider options from Connection.extra; Mezzanine exposes a few of them
 * as flat BackendConn fields. The extra bag wins; the flat field is the fallback.
 */
export function connOpt(conn: BackendConn, key: string): unknown {
  const v = conn.extra?.[key];
  if (v !== undefined) return v;
  switch (key) {
    case 'maxSteps':
      return conn.maxSteps;
    case 'maxBatch':
      return conn.maxBatch;
    case 'noProgress':
      return conn.noProgress;
    case 'imagesApi':
      return conn.imagesApi;
    case 'freeTier':
      return conn.freeTier;
    case 'accountId':
      return conn.accountId;
    default:
      return undefined;
  }
}
