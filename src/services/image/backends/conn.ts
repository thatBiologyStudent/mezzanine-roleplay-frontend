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
  /** Fallback model when the request carries none. */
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
}
