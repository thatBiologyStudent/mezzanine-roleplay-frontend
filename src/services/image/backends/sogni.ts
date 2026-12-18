import { connOpt, type BackendConn } from './conn';
import { apiFetch, apiJson, sleep, trimUrl } from './http';
import { resizeBlob } from './imgutil';
import type { BackendCapabilities, GenContext, GenImage, GenParams, ImageBackend, ImageModelInfo, Img2ImgParams } from './types';

/**
 * Port of the image paths of Alembic's providers/image/sogni.ts: Sogni AI
 * (https://docs.sogni.ai/api-reference/) one-step creative workflows on api.sogni.ai.
 * POST /v1/creative-agent/workflows with a single generate_image / edit_image step, poll
 * the workflow, download the artifact URLs. Edit sources are uploaded first (signed PUT)
 * and passed as media_references.
 *
 * Not ported: Alembic's animate_photo video path (not part of the ImageBackend interface).
 *
 * Adapted to Mezzanine:
 * - requests go through platformFetch with viaRelay (Mezzanine's convention for Sogni,
 *   whose API sends no CORS headers; ignored on Tauri). Alembic's via() proxy is dropped.
 * - the base URL is normalised: a Mezzanine connection may carry .../v1 already, so a
 *   trailing /v1 is stripped and the /v1/... paths below are appended (Alembic keeps the
 *   /v1 in its paths and defaults the base to https://api.sogni.ai).
 * - app branding is "mezzanine" instead of "alembic-generative-studio" (X-App-Source,
 *   app_source, upload job ids).
 * - the model is conn.model (Alembic's imageModels[0]); options via connOpt.
 * - unlike Mezzanine's old generateViaSogni, the engine does not auto-resolve paused
 *   workflows (cost approval / safety review): it throws Alembic's detailed message.
 *   The old path keeps its auto-resume behaviour untouched.
 *
 * Billing: an active Unlimited plan covers every Sogni-run model; external vendor models
 * (GPT Image, Seedream) are never plan-covered and always cost Premium Spark. Z-Image Turbo
 * also runs on the free daily credits.
 */

interface Model {
  id: string;
  name: string;
  /** txt2img */
  gen?: boolean;
  /** edit_image model (reference images, the source as picture 1) */
  edit?: boolean;
  /** base model that does img2img through generate_image + starting_image_strength */
  i2i?: boolean;
  /** most reference images per edit */
  refs?: number;
  /** external vendor model: Premium Spark only, never covered by the Unlimited plan */
  premium?: boolean;
  free?: boolean;
  /** largest edge the model supports (default 4096) */
  maxEdge?: number;
}

/** Sogni models render noise below ~512 px (MOSS documents 512–2048), and the API does not refuse such sizes. */
const MIN_EDGE = 512;

/**
 * The size sent to Sogni: multiples of 16, the short edge at least 512 and the long edge within the model's limit,
 * keeping the ratio.
 */
function sogniSize(w: number, h: number, m: Model): { width: number; height: number } {
  const max = m.maxEdge ?? 4096;
  let s = Math.max(1, MIN_EDGE / Math.min(w, h));
  s = Math.min(s, max / Math.max(w, h));
  const px = (v: number) => Math.max(MIN_EDGE, Math.min(max, Math.round(v / 16) * 16));
  return { width: px(w * s), height: px(h * s) };
}

const MODELS: Model[] = [
  { id: 'z-turbo', name: 'Z-Image Turbo', gen: true, i2i: true, free: true },
  { id: 'z-image', name: 'Z-Image', gen: true, i2i: true },
  { id: 'krea-2-turbo', name: 'Krea 2 Turbo', gen: true, i2i: true },
  { id: 'moss-image', name: 'MOSS Image', gen: true, maxEdge: 2048 },
  { id: 'moss-image-8step', name: 'MOSS Image 8-step', gen: true, maxEdge: 2048 },
  { id: 'flux-3-klein', name: 'FLUX 3 Image Klein', gen: true, edit: true, refs: 10 },
  { id: 'qwen-2512', name: 'Qwen Image 2512', gen: true },
  { id: 'qwen-2512-lightning', name: 'Qwen Image 2512 Lightning', gen: true },
  { id: 'chroma-v46-flash', name: 'Chroma v46 Flash', gen: true },
  { id: 'chroma1-hd', name: 'Chroma1-HD', gen: true },
  { id: 'chroma-detail', name: 'Chroma v48 Detail', gen: true },
  { id: 'dark-beast-krea2', name: 'Dark Beast Krea 2', gen: true },
  { id: 'dark-beast-z-turbo', name: 'Dark Beast Z-Image Turbo', gen: true },
  { id: 'pony-v7', name: 'Pony v7', gen: true },
  { id: 'animagine-xl', name: 'Animagine XL', gen: true },
  { id: 'anima-pencil-xl', name: 'Anima Pencil XL', gen: true },
  { id: 'one-obsession-v22', name: 'One Obsession v22', gen: true },
  { id: 'art-universe-xl', name: 'Art Universe XL', gen: true },
  { id: 'albedo-xl', name: 'AlbedoBase XL', gen: true },
  { id: 'dreamshaper-xl', name: 'DreamShaper XL', gen: true },
  { id: 'faetastic-xl', name: 'Faetastic XL', gen: true },
  { id: 'zavychroma-xl', name: 'ZavyChroma XL', gen: true },
  { id: 'pony-faetality', name: 'Pony Faetality', gen: true },
  { id: 'cyberrealistic-xl', name: 'CyberRealistic XL', gen: true },
  { id: 'real-dream-xl', name: 'Real Dream XL', gen: true },
  { id: 'analog-madness-xl', name: 'Analog Madness XL', gen: true },
  { id: 'hyphoria-real', name: 'Hyphoria Real', gen: true },
  { id: 'qwen-lightning', name: 'Qwen Image Edit Lightning', edit: true, refs: 3 },
  { id: 'qwen', name: 'Qwen Image Edit', edit: true, refs: 3 },
  { id: 'krea-identity-edit', name: 'Krea 2 Identity Edit', edit: true, refs: 2 },
  { id: 'dark-beast-krea2-identity-edit', name: 'Dark Beast Krea 2 Identity Edit', edit: true, refs: 2 },
  { id: 'gpt-image-2', name: 'GPT Image 2', gen: true, edit: true, refs: 16, premium: true },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', gen: true, edit: true, refs: 16, premium: true },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', gen: true, edit: true, refs: 16, premium: true },
  { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', gen: true, edit: true, refs: 16, premium: true },
  { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', gen: true, edit: true, refs: 16, premium: true },
];

const DEFAULT_MODEL = 'z-turbo';
const DEFAULT_EDIT = 'qwen-lightning';
const TERMINAL = new Set(['completed', 'failed', 'partial_failure', 'cancelled']);

const modelOf = (id: string): Model => MODELS.find((m) => m.id === id) ?? { id, name: id, gen: true, i2i: true };

/** "Unlimited" (covered by the Unlimited plan) or "Premium Spark" (vendor model), plus free credits for Z-Image Turbo. */
function billingLabel(m: Model): string {
  if (m.premium) return 'Premium Spark, not in Unlimited';
  return m.free ? 'Unlimited · free credits' : 'Unlimited';
}

interface Workflow {
  workflowId: string;
  status?: string;
  waitingReason?: string;
  steps?: { status?: string; error?: unknown; artifacts?: { url?: string; mediaType?: string; type?: string; mimeType?: string }[] }[];
  artifacts?: { url?: string; mediaType?: string; type?: string; mimeType?: string }[];
  events?: unknown[];
  error?: unknown;
}

export class SogniBackend implements ImageBackend {
  readonly capabilities: BackendCapabilities = {
    img2img: true,
    inpaint: false,
    upscale: false,
    interrogate: false,
    negative: true,
    steps: false,
    samplers: false,
    seed: true,
    denoise: true,
    promptStyle: 'natural',
  };

  constructor(private conn: BackendConn) {}

  private get base() {
    // Mezzanine connections may carry the /v1 suffix already; the paths below include it.
    return trimUrl(this.conn.baseUrl || 'https://api.sogni.ai').replace(/\/v1$/, '');
  }
  private u(path: string) {
    return this.base + path;
  }
  private headers(): Record<string, string> {
    if (!this.conn.apiKey.trim()) throw new Error('Sogni: add your API key (dashboard.sogni.ai → API Keys, a sogni_dev_… key).');
    return { Authorization: `Bearer ${this.conn.apiKey.trim()}`, 'X-App-Source': 'mezzanine' };
  }

  async listModelsDetailed(): Promise<ImageModelInfo[]> {
    return MODELS.map((m) => ({
      id: m.id,
      name: `${m.name} [${billingLabel(m)}]`,
      slots: [...(m.gen ? (['generate'] as const) : []), ...(m.edit || m.i2i ? (['edit'] as const) : [])],
      ...(m.refs ? { maxInputImages: m.refs } : {}),
      maxImages: 16,
      ...(m.free ? { price: 0 } : {}),
    }));
  }

  async listModels(): Promise<string[]> {
    return MODELS.map((m) => m.id);
  }

  txt2img(p: GenParams, ctx?: GenContext): Promise<GenImage[]> {
    const model = modelOf(p.model || this.conn.model || DEFAULT_MODEL);
    if (!model.gen) throw new Error(`Sogni: ${model.name} is an edit model. Pick it in the Edit or img2img slot, or choose a text-to-image model.`);
    return this.run('generate_image', { ...this.common(p, model.id) }, [], ctx);
  }

  async img2img(p: Img2ImgParams, ctx?: GenContext): Promise<GenImage[]> {
    if (p.mask) throw new Error('Sogni: masked inpainting is not supported here. Describe the change and edit the whole image instead.');
    let model = modelOf(p.model || this.conn.model || DEFAULT_EDIT);
    if (!model.edit && !model.i2i) model = modelOf(DEFAULT_EDIT);
    const images = [p.image, ...(p.references ?? [])].slice(0, model.refs ?? 1);
    const media = await this.upload(images, ctx?.signal);
    if (model.edit) {
      // edit models take the images as pictures 1…n; the first one is the source
      return this.run('edit_image', { ...this.common(p, model.id), sourceImageIndex: -1 }, media, ctx);
    }
    // base models: img2img through generate_image with a starting image (strength = how much of the source to keep)
    const keep = Math.max(0.05, Math.min(0.95, 1 - (p.denoise ?? 0.5)));
    return this.run('generate_image', { ...this.common(p, model.id), sourceImageIndex: -1, starting_image_strength: +keep.toFixed(2) }, media, ctx);
  }

  private common(p: GenParams, model: string): Record<string, unknown> {
    const { width, height } = sogniSize(p.width, p.height, modelOf(model));
    return {
      prompt: p.prompt,
      model,
      width,
      height,
      numberOfVariations: Math.max(1, Math.min(16, p.count ?? 1)),
      ...(p.negative?.trim() ? { negativePrompt: p.negative.trim() } : {}),
      ...(p.seed != null && p.seed >= 0 ? { seed: Math.floor(p.seed) } : {}),
    };
  }

  /** Uploads images to Sogni storage and returns media_references for the workflow. */
  private async upload(images: Blob[], signal?: AbortSignal): Promise<{ kind: 'image'; url: string }[]> {
    const jobId = `mezzanine-${crypto.randomUUID()}`;
    const out: { kind: 'image'; url: string }[] = [];
    for (const [i, img] of images.entries()) {
      // the hosted proxy takes ~4 MB per request
      const blob = img.size > 3_500_000 || !/^image\/(png|jpeg|webp)$/.test(img.type) ? await resizeBlob(img, 2048, 'image/jpeg', 0.92) : img;
      const q = new URLSearchParams({ jobId, type: `contextImage${i + 1}`, contentType: blob.type });
      const up = await apiJson<{ data: { uploadUrl: string } }>(this.u(`/v1/image/uploadUrl?${q}`), { headers: this.headers(), signal, viaRelay: true });
      await apiFetch(up.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob, signal, viaRelay: true });
      const down = await apiJson<{ data: { downloadUrl: string } }>(this.u(`/v1/image/downloadUrl?${q}`), { headers: this.headers(), signal, viaRelay: true });
      out.push({ kind: 'image', url: down.data.downloadUrl });
    }
    return out;
  }

  private async run(tool: 'generate_image' | 'edit_image', args: Record<string, unknown>, media: { kind: 'image'; url: string }[], ctx?: GenContext): Promise<GenImage[]> {
    const { wf, id } = await this.workflow(tool, args, media, ctx, 10, (w) => artifactUrls(w, media).length > 0);
    return this.collect(wf, id, media, ctx);
  }

  /** Starts a one-step workflow and polls it until it ends (minutes = give up after). */
  private async workflow(
    tool: string,
    args: Record<string, unknown>,
    media: { kind: 'image'; url: string }[],
    ctx: { signal?: AbortSignal; onProgress?: (p: number) => void } | undefined,
    minutes: number,
    /** the result is already there (the workflow's own status can lag a minute or two behind its steps) */
    ready?: (wf: Workflow) => boolean
  ): Promise<{ wf: Workflow; id: string }> {
    const signal = ctx?.signal;
    const title = tool === 'edit_image' ? 'edit' : 'image';
    const body = {
      input: { title: `Mezzanine ${title}`, steps: [{ id: 'img', toolName: tool, arguments: args }] },
      token_type: 'auto',
      app_source: 'mezzanine',
      // per request on the API (the website's switch does not apply here); on unless the connection turns it off
      safe_content_filter: connOpt(this.conn, 'safeContentFilter') !== false,
      ...(media.length ? { media_references: media } : {}),
    };
    const start = await apiJson<{ data: { workflow: Workflow; warnings?: string[] } }>(this.u('/v1/creative-agent/workflows'), {
      method: 'POST',
      headers: { ...this.headers(), 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(body),
      signal,
      viaRelay: true,
    });
    let wf = start.data.workflow;
    if (start.data.warnings?.length) console.warn('Sogni:', start.data.warnings.join('; '));
    const id = wf.workflowId;
    const started = Date.now();
    let tick = 0;
    try {
      while (!TERMINAL.has(wf.status ?? '')) {
        if (wf.status === 'waiting_for_user') {
          // say what Sogni is waiting for in its own words (workflow fields and the event log), plus what was asked
          const ev = await apiJson<any>(this.u(`/v1/creative-agent/workflows/${encodeURIComponent(id)}/events`), { headers: this.headers(), signal, viaRelay: true }).catch(() => undefined);
          console.warn('Sogni workflow waiting for the user:', wf, ev);
          const said = pauseDetails([wf, ev?.data ?? ev]);
          const model = modelOf(String(args.model ?? ''));
          const filterOff = connOpt(this.conn, 'safeContentFilter') === false;
          throw new Error(
            `Sogni paused the generation: ${waiting(wf.waitingReason)}` +
              `${said.length ? `. Sogni says: ${said.join(' · ')}` : ''}. ` +
              `Model: ${model.name}${model.premium ? ' (external vendor model, Premium Spark)' : ''}; Sensitive Content Filter ${filterOff ? 'off' : 'on'}.` +
              (wf.waitingReason === 'permission_required'
                ? ` Open sogni.ai with the same account and confirm it there${model.premium ? ' (run this model once and accept its terms)' : ''}${filterOff ? ', or tick the Sensitive Content Filter on this provider: turning it off needs a one-time mature-content confirmation' : ''}, then try again.`
                : '')
          );
        }
        if (Date.now() - started > minutes * 60_000) throw new Error(`Sogni did not finish within ${minutes} minutes. Try again, or pick a model with more workers online.`);
        ctx?.onProgress?.(Math.min(0.9, 0.08 + tick++ * (minutes > 10 ? 0.01 : 0.04)));
        await sleep(2000);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        wf = (await apiJson<{ data: { workflow: Workflow } }>(this.u(`/v1/creative-agent/workflows/${encodeURIComponent(id)}`), { headers: this.headers(), signal, viaRelay: true })).data.workflow;
        // Sogni shows the result as soon as the step has it; the workflow may still say "running" for a while
        if (!TERMINAL.has(wf.status ?? '') && stepsDone(wf) && ready?.(wf)) {
          console.info(`Sogni: step finished while the workflow still says "${wf.status}"; taking the result now.`);
          break;
        }
      }
    } catch (e) {
      // stop the paid work too when the user cancels or it times out
      void apiFetch(this.u(`/v1/creative-agent/workflows/${encodeURIComponent(id)}/cancel`), { method: 'POST', headers: this.headers(), viaRelay: true }).catch(() => undefined);
      throw e;
    }
    return { wf, id };
  }

  /** The result images of a finished image workflow. */
  private async collect(wf: Workflow, id: string, media: { kind: 'image'; url: string }[], ctx?: GenContext): Promise<GenImage[]> {
    const signal = ctx?.signal;
    // result links live in "artifacts" (top level and/or per step); field names vary, so collect every link in them
    let urls = artifactUrls(wf, media);
    let ev: any;
    if (!urls.length) {
      // fall back to the event log: artifact_created / step_completed events carry the same links
      ev = await apiJson<any>(this.u(`/v1/creative-agent/workflows/${encodeURIComponent(id)}/events`), { headers: this.headers(), signal, viaRelay: true }).catch(() => undefined);
      urls = artifactUrls(ev?.data ?? ev, media, true);
    }
    if (!urls.length) {
      console.warn('Sogni workflow without image links:', wf, ev);
      // a failed run: say why, in Sogni's own words (steps and failure events carry the reason)
      const reasons = failureReasons([wf.error, wf.steps, wf.events, ev?.data ?? ev]);
      if (wf.status !== 'completed' || reasons.length) {
        const why = reasons.length ? reasons.join(' · ') : 'Sogni gave no reason';
        throw new Error(`Sogni could not generate the image (${wf.status}): ${why}${hint(why)}`);
      }
      throw new Error(`Sogni finished the workflow but Mezzanine found no image link in it. Workflow ${id}; fields: ${describeShape(wf)}. Please report this.`);
    }
    const out: GenImage[] = [];
    for (const u of urls) out.push({ blob: await (await apiFetch(u, { signal, viaRelay: true })).blob() });
    ctx?.onProgress?.(1);
    return out;
  }
}

const NOT_IMAGE = /\.(mp4|webm|mov|mp3|wav|flac|m4a|glb|gltf|json|txt)(\?|$)/i;

/**
 * Error texts from a failed workflow: error / message / reason fields in steps, failure events and the event log.
 * Ordinary progress messages ("step started") are skipped: only objects that say they failed or carry an error count.
 */
function failureReasons(roots: unknown[]): string[] {
  const out: string[] = [];
  const add = (s: unknown) => {
    const t = typeof s === 'string' ? s.trim() : typeof s === 'number' ? `code ${s}` : '';
    if (t && !out.includes(t) && out.length < 4) out.push(t.slice(0, 240));
  };
  const walk = (v: unknown, failing: boolean, depth: number) => {
    if (depth > 7 || v == null) return;
    if (typeof v === 'string') return failing ? add(v) : undefined;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, failing, depth + 1));
    if (typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    const failed = failing || /fail|error|cancel/i.test(`${o.status ?? ''} ${o.type ?? ''} ${o.event ?? ''}`);
    for (const [k, x] of Object.entries(o)) {
      if (/^(input|arguments|plan|media_?references|billingPreviews?|dispatchLedger|agentTelemetry|llmAttribution)$/i.test(k)) continue;
      if (/^(error|errorMessage|error_message|failureReason|reason|lastError|detail)$/i.test(k)) walk(x, true, depth + 1);
      else if (failed && /^(message|errorCode|error_code|code)$/i.test(k)) walk(x, true, depth + 1);
      else if (typeof x === 'object') walk(x, failed && /data|payload|result/i.test(k), depth + 1);
    }
  };
  roots.forEach((r) => walk(r, false, 0));
  return out;
}

/** What to do about the failures Sogni documents. */
function hint(why: string): string {
  if (/4103|consent|likeness/i.test(why)) return '. This model needs the one-time likeness and consent agreement, accepted in the Sogni app.';
  if (/insufficient|balance|credit|402/i.test(why)) return '. Top up Spark, use Z-Image Turbo on the free credits, or a model your plan covers.';
  if (/filter|sensitive|nsfw|safety|moderat/i.test(why)) return '. Sogni\'s content filter refused it; the Sensitive Content Filter option on the connection only works for eligible accounts.';
  if (/subscription|eligible|not allowed|forbidden|403/i.test(why)) return '. Your Sogni account may not be eligible for this (e.g. turning the content filter off needs a subscription or Premium Spark).';
  return '.';
}

/** Every step of the workflow reports success (and none is still running or failed). */
function stepsDone(wf: Workflow): boolean {
  return !!wf.steps?.length && wf.steps.every((st) => /complete|succe|done|finish/i.test(st.status ?? '') && !st.error);
}

/**
 * Every http(s) link found inside "artifacts" arrays (any depth, any field name: url, uri, downloadUrl, urls[]…),
 * minus the uploaded inputs and obvious non-images. anywhere=true also reads links outside artifacts (event logs).
 */
function artifactUrls(root: unknown, inputs: { url: string }[], anywhere = false): string[] {
  const skip = new Set(inputs.map((m) => m.url));
  const found: string[] = [];
  const walk = (v: unknown, inArtifacts: boolean, depth: number) => {
    if (depth > 8 || v == null) return;
    if (typeof v === 'string') {
      if ((inArtifacts || anywhere) && /^https?:\/\//i.test(v) && !skip.has(v) && !NOT_IMAGE.test(v)) found.push(v);
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => walk(x, inArtifacts, depth + 1));
    if (typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      // the request's own inputs and media references are not results
      if (/^(input|arguments|media_?references|mediaReferences|plan)$/i.test(k)) continue;
      const media = `${(v as any).mediaType ?? ''} ${(v as any).type ?? ''} ${(v as any).mimeType ?? ''}`;
      if (/video|audio/i.test(media) && !/image/i.test(media)) return;
      walk(x, inArtifacts || /artifact|result|output|image/i.test(k), depth + 1);
    }
  };
  walk(root, false, 0);
  return [...new Set(found)];
}

/** Top-level keys and the keys of the first artifact, for error reports. */
function describeShape(wf: any): string {
  const first = wf?.artifacts?.[0] ?? wf?.steps?.find((s: any) => s?.artifacts?.length)?.artifacts?.[0];
  return `${Object.keys(wf ?? {}).join(', ')}${first ? `; artifact: ${Object.keys(first).join(', ')}` : '; no artifacts'}`;
}

/**
 * Texts that explain a pause: message / reason / detail / description fields and links anywhere in the workflow
 * or its events, except the request's own inputs.
 */
function pauseDetails(roots: unknown[]): string[] {
  const out: string[] = [];
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 7 || v == null || out.length >= 4) return;
    if (typeof v === 'string') {
      const t = v.trim();
      if (t && t.length > 3 && (/(reason|message|detail|description|permission|agreement|consent|terms|action|url|link)$/i.test(key)) && !out.includes(t)) out.push(t.slice(0, 240));
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => walk(x, key, depth + 1));
    if (typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (/^(input|arguments|media_?references|mediaReferences|plan|billingPreviews|dispatchLedger|agentTelemetry|llmAttribution|waitingReason)$/i.test(k)) continue;
      walk(x, k, depth + 1);
    }
  };
  for (const r of roots) walk(r, '', 0);
  return out;
}

function waiting(reason?: string): string {
  switch (reason) {
    case 'insufficient_credit':
      return 'not enough credit: top up Spark, or use a model your plan covers';
    case 'cost_approval_required':
    case 'cost_reauthorization_required':
      return 'it needs a cost approval in Sogni';
    case 'safety_review_required':
      return 'the content filter flagged it';
    case 'permission_required':
      return 'it needs your one-time permission in Sogni';
    default:
      return reason ?? 'waiting for input';
  }
}
