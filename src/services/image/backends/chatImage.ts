import { type BackendConn } from './conn';
import { ApiError, apiFetch, apiJson, trimUrl } from './http';
import { MASK_HINT, nearestAspect, tierFor } from './aspect';
import { blobToDataUrl, imageSize, resizeBlob, toPng } from './imgutil';
import { extractModelList, imageModelInfo, isImageModel } from './classify';
import { applyUpscaleSize } from './openaiImages';
import { base64ToBlob, type BackendCapabilities, type GenContext, type GenImage, type GenParams, type ImageBackend, type ImageModelInfo, type Img2ImgParams, type UpscaleOptions } from './types';

/**
 * OpenRouter-style image generation through a chat-completions endpoint. Uses the dedicated
 * POST /images endpoint when available (OpenRouter: every image model), else /chat/completions
 * with modalities ["image","text"] where images come back in choices[0].message.images[].image_url.url.
 * Port of Alembic's providers/image/chatImage.ts: txt2img, img2img (source + optional mask as
 * input references, MASK_HINT in the prompt) and model-based upscale through POST /images.
 *
 * Adapted: Alembic gates the /images attempt on the connection preset (openrouter) or an
 * extra flag; Mezzanine's image connections carry no preset, so this port always tries
 * POST /images first and falls back to chat completions when it answers 404/405.
 * Alembic's OpenRouter X-Title header is dropped (app branding).
 */
export class ChatImageBackend implements ImageBackend {
  readonly capabilities: BackendCapabilities = {
    img2img: true,
    inpaint: true,
    upscale: false,
    interrogate: false,
    negative: false,
    steps: false,
    samplers: false,
    seed: false,
    denoise: false,
    promptStyle: 'natural',
  };

  constructor(private conn: BackendConn) {}

  private get base() {
    return trimUrl(this.conn.baseUrl);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.conn.apiKey.trim()) h.Authorization = `Bearer ${this.conn.apiKey.trim()}`;
    return h;
  }

  private model(p: GenParams) {
    const m = p.model || this.conn.model;
    if (!m) throw new Error(`Pick an image model for ${this.conn.name} in the image settings.`);
    return m;
  }

  /** Whether to try the dedicated POST /images endpoint first (default true; 404/405 falls back to chat). */
  private get imagesApi(): boolean {
    return this.conn.imagesApi ?? true;
  }

  async listModels(): Promise<string[]> {
    return (await this.listModelsDetailed()).map((m) => m.id);
  }

  async listModelsDetailed(): Promise<ImageModelInfo[]> {
    const urls = [...(this.imagesApi ? [`${this.base}/images/models`] : []), `${this.base}/models?output_modalities=image`];
    let lastErr: unknown;
    for (const u of urls) {
      try {
        const j = await apiJson(u, { headers: this.headers(), timeoutMs: 20_000 });
        const seen = new Set<string>();
        const list = extractModelList(j).filter((m) => isImageModel(m.id, m.meta) && !seen.has(m.id) && seen.add(m.id));
        if (list.length) return list.map((m) => imageModelInfo(m.id, m.meta)).sort((a, b) => a.id.localeCompare(b.id));
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) throw lastErr;
    return [];
  }

  /** Upscaler models through POST /images with the source as input reference. */
  async upscale(image: Blob, scale: number, ctx?: GenContext, opts?: UpscaleOptions): Promise<GenImage> {
    if (!opts?.model) throw new Error(`Pick an upscale model for ${this.conn.name} in the Upscale tab.`);
    if (!this.imagesApi) throw new Error(`${this.conn.name} has no image endpoint for upscaling.`);
    const { width, height } = await imageSize(image);
    const body: Record<string, any> = {
      model: opts.model,
      prompt: 'upscale this image, keep everything identical',
      input_references: [{ type: 'image_url', image_url: { url: await blobToDataUrl(await toPng(image)) } }],
    };
    applyUpscaleSize(body, scale, Math.max(width, height), opts.info);
    if (body.size && /k$/i.test(body.size)) body.resolution = String(body.size).toUpperCase();
    delete body.size;
    ctx?.onProgress?.(0.1);
    const j = await apiJson<any>(`${this.base}/images`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal: ctx?.signal });
    const d = j.data?.[0];
    if (!d) throw new Error('The provider returned no image.');
    return { blob: d.b64_json ? base64ToBlob(d.b64_json, d.media_type ?? 'image/png') : await (await apiFetch(d.url, { timeoutMs: 60_000 })).blob() };
  }

  /** POST /images. Returns undefined when the endpoint does not exist (→ fall back to chat). */
  private async imagesEndpoint(model: string, prompt: string, refs: string[], w: number, h: number, n: number, ctx?: GenContext): Promise<GenImage[] | undefined> {
    if (!this.imagesApi) return undefined;
    const body: Record<string, any> = { model, prompt, aspect_ratio: nearestAspect(w, h) };
    if (tierFor(w, h) !== '1K') body.resolution = tierFor(w, h);
    if (refs.length) body.input_references = refs.map((url) => ({ type: 'image_url', image_url: { url } }));
    const out: GenImage[] = [];
    // ask for all n at once; models that return fewer per request get topped up with more requests
    for (let round = 0; out.length < n && round < n; round++) {
      let j: { data?: { b64_json?: string; media_type?: string; url?: string }[] };
      try {
        j = await apiJson(`${this.base}/images`, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ ...body, n: n - out.length }),
          signal: ctx?.signal,
        });
      } catch (e) {
        if (round === 0 && e instanceof ApiError && (e.status === 404 || e.status === 405)) return undefined;
        throw e;
      }
      const before = out.length;
      for (const d of j.data ?? []) {
        if (d.b64_json) out.push({ blob: base64ToBlob(d.b64_json, d.media_type ?? 'image/png') });
        else if (d.url) out.push({ blob: d.url.startsWith('data:') ? base64ToBlob(d.url) : await (await apiFetch(d.url, { signal: ctx?.signal, timeoutMs: 60_000 })).blob() });
      }
      if (out.length === before) break;
      ctx?.onProgress?.(Math.min(1, out.length / n));
    }
    if (!out.length) throw new Error('The provider returned no images.');
    return out;
  }

  private async once(model: string, content: any[], w: number, h: number, ctx?: GenContext): Promise<GenImage[]> {
    const j = await apiJson<{
      choices?: { message?: { content?: string | { type?: string; image_url?: { url?: string } }[]; images?: ({ image_url?: { url?: string } } | { url?: string } | string)[] } }[];
    }>(`${this.base}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      signal: ctx?.signal,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content }],
        modalities: ['image', 'text'],
        image_config: { aspect_ratio: nearestAspect(w, h), ...(tierFor(w, h) !== '1K' ? { image_size: tierFor(w, h) } : {}) },
        stream: false,
      }),
    });
    const msg = j.choices?.[0]?.message;
    const urls: string[] = [];
    for (const im of msg?.images ?? []) {
      const u = typeof im === 'string' ? im : (im as { image_url?: { url?: string }; url?: string }).image_url?.url ?? (im as { url?: string }).url;
      if (u) urls.push(u);
    }
    // some providers put images in content parts instead
    if (Array.isArray(msg?.content)) for (const c of msg.content) if (c?.type === 'image_url' && c.image_url?.url) urls.push(c.image_url.url);
    if (!urls.length) {
      const text = typeof msg?.content === 'string' ? msg.content : '';
      throw new Error(`The model returned no image${text ? `: ${text.slice(0, 300)}` : '. Is this an image-output model?'}`);
    }
    const out: GenImage[] = [];
    for (const u of urls) {
      if (u.startsWith('data:')) out.push({ blob: base64ToBlob(u) });
      else out.push({ blob: await (await apiFetch(u, { signal: ctx?.signal, timeoutMs: 60_000 })).blob() });
    }
    return out;
  }

  async txt2img(p: GenParams, ctx?: GenContext): Promise<GenImage[]> {
    const model = this.model(p);
    const n = Math.min(p.count ?? 1, 4);
    const out: GenImage[] = [];
    ctx?.onProgress?.(0.1);
    const viaImages = await this.imagesEndpoint(model, p.prompt, [], p.width, p.height, n, ctx);
    if (viaImages) return viaImages.slice(0, n);
    for (let i = 0; i < n; i++) {
      out.push(...(await this.once(model, [{ type: 'text', text: p.prompt }], p.width, p.height, ctx)));
      ctx?.onProgress?.((i + 1) / n);
    }
    return out.slice(0, n);
  }

  async img2img(p: Img2ImgParams, ctx?: GenContext): Promise<GenImage[]> {
    const model = this.model(p);
    const refs = [await blobToDataUrl(await resizeBlob(p.image, 2048, 'image/jpeg', 0.92))];
    let prompt = p.prompt;
    if (p.mask) {
      refs.push(await blobToDataUrl(await toPng(p.mask)));
      prompt = `${p.prompt}\n\n${MASK_HINT}`;
    }
    const n = Math.min(p.count ?? 1, 4);
    ctx?.onProgress?.(0.1);
    const viaImages = await this.imagesEndpoint(model, prompt, refs, p.width, p.height, n, ctx);
    if (viaImages) return viaImages.slice(0, n);
    const content: any[] = [...refs.map((url) => ({ type: 'image_url', image_url: { url } })), { type: 'text', text: prompt }];
    const out: GenImage[] = [];
    for (let i = 0; i < n; i++) out.push(...(await this.once(model, content, p.width, p.height, ctx)));
    return out.slice(0, n);
  }
}
