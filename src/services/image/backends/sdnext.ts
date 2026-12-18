import type { BackendConn } from './conn';
import { ApiError, apiJson, trimUrl } from './http';
import { base64ToBlob, type GenContext, type GenImage, type GenParams, type ImageBackend } from './types';

/** providers that refused a multi-image batch (e.g. over a megapixel allowance) this session */
const batchRejected = new Set<string>();

/**
 * SD.Next (and A1111-compatible hosts): /sdapi/v1 endpoints.
 * Ported from Alembic's A1111Backend/SDNextBackend, txt2img only: no img2img, inpaint,
 * upscale, interrogate, ControlNet pose or ArliAI-hosted variants. Alembic's raw-fetch
 * interrupt call now goes through platformFetch like every other request.
 */
export class SDNextImageBackend implements ImageBackend {
  readonly promptStyle = 'tags' as const;

  constructor(private conn: BackendConn) {}

  private get base() {
    return trimUrl(this.conn.baseUrl || 'http://127.0.0.1:7860');
  }

  private u(path: string) {
    return this.base + path;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    // --api-auth user:pass is supported by putting "user:pass" in the key field
    if (this.conn.apiKey.trim()) {
      const key = this.conn.apiKey.trim();
      h.Authorization = key.includes(':') ? `Basic ${btoa(key)}` : `Bearer ${key}`;
    }
    return h;
  }

  async listModels(): Promise<string[]> {
    const j = await apiJson<{ title: string }[]>(this.u('/sdapi/v1/sd-models'), { headers: this.headers(), timeoutMs: 15_000 });
    return j.map((m) => m.title);
  }

  private common(p: GenParams) {
    const body: Record<string, unknown> = {
      prompt: p.prompt,
      negative_prompt: p.negative ?? '',
      width: Math.round(p.width / 8) * 8,
      height: Math.round(p.height / 8) * 8,
      steps: Math.min(p.steps ?? 25, this.conn.maxSteps ?? 150),
      cfg_scale: p.cfg ?? 6,
      seed: p.seed ?? -1,
      batch_size: Math.min(p.count ?? 1, this.maxBatch),
      n_iter: 1,
      send_images: true,
      save_images: false,
    };
    const model = p.model || this.conn.model;
    if (model) body.override_settings = { sd_model_checkpoint: model };
    return body;
  }

  private async run(endpoint: string, body: Record<string, unknown>, ctx?: GenContext): Promise<GenImage[]> {
    const hosted = this.conn.noProgress === true;
    let done = hosted;
    const poll = async () => {
      while (!done) {
        await new Promise((r) => setTimeout(r, 800));
        if (done) break;
        try {
          const pr = await apiJson<{ progress?: number; current_image?: string }>(this.u('/sdapi/v1/progress?skip_current_image=false'), {
            headers: this.headers(),
            timeoutMs: 15_000,
          });
          if (!done) ctx?.onProgress?.(pr.progress ?? 0, pr.current_image ? `data:image/png;base64,${pr.current_image}` : undefined);
        } catch {
          /* ignore */
        }
      }
    };
    void poll();
    const onAbort = () => {
      if (!hosted) void apiJson(this.u('/sdapi/v1/interrupt'), { method: 'POST', headers: this.headers(), timeoutMs: 10_000 }).catch(() => undefined);
    };
    ctx?.signal?.addEventListener('abort', onAbort);
    try {
      const j = await apiJson<{ images: string[]; info: string }>(this.u(endpoint), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: ctx?.signal,
      });
      let seeds: number[] = [];
      try {
        const info = JSON.parse(j.info) as { all_seeds?: number[]; seed?: number };
        seeds = info.all_seeds ?? (info.seed !== undefined ? [info.seed] : []);
      } catch {
        /* ignore */
      }
      const n = (body.batch_size as number) ?? 1;
      if (!j.images?.length) throw new Error('The server returned no images.');
      // A1111 may append grids / controlnet maps after the batch — keep the first n
      return j.images.slice(0, n).map((b64, i) => ({ blob: base64ToBlob(b64, 'image/png'), seed: seeds[i] }));
    } finally {
      done = true;
      ctx?.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** largest batch_size per request (conn.maxBatch; default 8) */
  private get maxBatch(): number {
    if (batchRejected.has(this.conn.name)) return 1;
    return Math.max(1, Math.min(8, this.conn.maxBatch ?? 8));
  }

  /** count images in as few requests as allowed: chunks of maxBatch, one image per request as a fallback. */
  private async runN(endpoint: string, body: Record<string, unknown>, count: number, ctx?: GenContext): Promise<GenImage[]> {
    const total = Math.max(1, Math.min(count, 8));
    const out: GenImage[] = [];
    while (out.length < total) {
      const n = Math.min(this.maxBatch, total - out.length);
      try {
        out.push(...(await this.run(endpoint, { ...body, batch_size: n }, ctx)));
      } catch (e) {
        if (n > 1 && e instanceof ApiError && [400, 402, 413, 422, 429].includes(e.status ?? 0)) {
          batchRejected.add(this.conn.name); // retry this chunk one image at a time (remembered for this session)
          continue;
        }
        throw e;
      }
      if (total > 1) ctx?.onProgress?.(out.length / total);
    }
    return out.slice(0, total);
  }

  async txt2img(p: GenParams, ctx?: GenContext): Promise<GenImage[]> {
    return this.runN('/sdapi/v1/txt2img', this.common(p), p.count ?? 1, ctx);
  }
}
