/**
 * Port of Alembic's src/providers/image/types.ts — the full ImageBackend interface
 * (txt2img, img2img incl. mask/reference mode, upscale, interrogate, model lists,
 * samplers, upscalers, modelDefaults, capabilities). Mezzanine's own image features
 * keep using the txt2img slice; the full interface is what the addon image engine
 * (src/services/image/engine.ts) exposes to addons in API v2.
 *
 * ProviderDefaults is defined here instead of imported from Alembic's lib/recommended
 * (which drags in the db schema); the shape is identical.
 */

/** Provider-published default steps / CFG / sampler and limits for a model (ArliAI, NanoGPT). */
export interface ProviderDefaults {
  steps?: number;
  cfg?: number;
  sampler?: string;
  maxSteps?: number;
  maxCfg?: number;
}

export interface GenParams {
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  steps?: number;
  cfg?: number;
  sampler?: string;
  seed?: number; // -1 / undefined = random
  count?: number;
  model?: string;
  /** pose skeleton (OpenPose image) for ControlNet, on backends with capabilities.pose */
  pose?: Blob;
}

export interface Img2ImgParams extends GenParams {
  image: Blob;
  /** 0..1, how much to change the image */
  denoise: number;
  /** white = repaint, black = keep */
  mask?: Blob;
  /** character reference mode: image is a reference, not a canvas. Output uses width/height, and these extra references go along. */
  reference?: boolean;
  references?: Blob[];
}

export interface GenImage {
  blob: Blob;
  seed?: number;
}

export interface GenContext {
  signal?: AbortSignal;
  onProgress?: (fraction: number, preview?: string) => void;
}

export interface BackendCapabilities {
  img2img: boolean;
  inpaint: boolean;
  upscale: boolean;
  interrogate: boolean;
  negative: boolean;
  steps: boolean;
  samplers: boolean;
  seed: boolean;
  denoise: boolean;
  /** prompt style the LLM should write */
  promptStyle: 'natural' | 'tags';
  /** takes an OpenPose skeleton through ControlNet (GenParams.pose) */
  pose?: boolean;
}

/** What a model is good for, when the provider says so (catalogue metadata). */
export interface ImageModelInfo {
  id: string;
  /** undefined = unknown (show everywhere) */
  slots?: ('generate' | 'edit' | 'upscale')[];
  inpaint?: boolean;
  /** model-specific size/resolution values, e.g. ["2k","4k"], ["1".."8"], ["scale","2k"] */
  resolutions?: string[];
  upscaleFactor?: { min: number; max: number };
  fixedFactor?: number;
  /** display name from the catalogue */
  name?: string;
  /** cheapest listed price per image in USD, when known */
  price?: number;
  /** parameter names the provider says this model accepts; undefined = unknown */
  params?: string[];
  /** most images one request may return (provider-declared) */
  maxImages?: number;
  /** most input/reference images one request may take (provider-declared) */
  maxInputImages?: number;
  /** provider-published default steps / CFG for this model */
  defaults?: ProviderDefaults;
  /** model takes a separate aspect_ratio parameter (optionally from a fixed list) */
  aspectParam?: boolean;
  aspectRatios?: string[];
}

export interface UpscaleOptions {
  model?: string;
  info?: ImageModelInfo;
}

export interface ImageBackend {
  readonly capabilities: BackendCapabilities;
  txt2img(p: GenParams, ctx?: GenContext): Promise<GenImage[]>;
  img2img(p: Img2ImgParams, ctx?: GenContext): Promise<GenImage[]>;
  /** capabilities.upscale = built-in upscaling without picking a model; model-based upscalers pass opts.model */
  upscale?(image: Blob, scale: number, ctx?: GenContext, opts?: UpscaleOptions): Promise<GenImage>;
  interrogate?(image: Blob): Promise<string>;
  listModels(): Promise<string[]>;
  /** richer listing with per-model capabilities, when the provider exposes them */
  listModelsDetailed?(): Promise<ImageModelInfo[]>;
  /** upscaler names for the Upscale slot (A1111 upscalers, ComfyUI upscale models) */
  listUpscalers?(): Promise<string[]>;
  listSamplers?(): Promise<string[]>;
  /** recommended steps / CFG / sampler and limits the provider publishes for a model */
  modelDefaults?(model: string): Promise<ProviderDefaults | undefined>;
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
