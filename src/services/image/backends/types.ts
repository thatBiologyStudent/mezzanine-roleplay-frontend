/**
 * Slim port of Alembic's src/providers/image/types.ts: text-to-image only.
 * Mezzanine has no img2img, inpaint, upscale or interrogate, so those paths are not ported.
 */

export interface GenParams {
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  steps?: number;
  cfg?: number;
  seed?: number; // -1 / undefined = random
  count?: number;
  model?: string;
}

export interface GenImage {
  blob: Blob;
  seed?: number;
}

export interface GenContext {
  signal?: AbortSignal;
  onProgress?: (fraction: number, preview?: string) => void;
}

/** What a model is good for, when the provider says so (catalogue metadata). */
export interface ImageModelInfo {
  id: string;
  /** undefined = unknown (show everywhere) */
  slots?: ('generate' | 'edit' | 'upscale')[];
  /** display name from the catalogue */
  name?: string;
  /** cheapest listed price per image in USD, when known */
  price?: number;
  /** model-specific size/resolution values */
  resolutions?: string[];
}

/** Text-to-image slice of Alembic's ImageBackend. */
export interface ImageBackend {
  /** prompt style the prompt writer should use */
  readonly promptStyle: 'natural' | 'tags';
  txt2img(p: GenParams, ctx?: GenContext): Promise<GenImage[]>;
  listModels(): Promise<string[]>;
  /** richer listing with per-model capabilities, when the provider exposes them */
  listModelsDetailed?(): Promise<ImageModelInfo[]>;
}

/**
 * base64 (or data URL) to Blob. Like Alembic's lib/image base64ToBlob: a data URL's own
 * mime type wins over the fallback. (Mezzanine's platform/files base64ToBlob strips the
 * data-URL head but keeps the caller's mime type, so this local copy preserves Alembic's
 * behaviour for data URLs coming back from providers.)
 */
export function base64ToBlob(b64: string, type = 'image/png'): Blob {
  let data = b64;
  const m = /^data:([^;]+);base64,/.exec(b64);
  if (m) {
    type = m[1];
    data = b64.slice(m[0].length);
  }
  const bin = atob(data);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type });
}
