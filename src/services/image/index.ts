import type { ArtStyle, ImageBackendType, ImageProfileConfig, PortedImageBackend, PortedImageConfig, StoryCard } from '../../types';
import { completeText } from '../llm/client';
import { defaultPortedConfig, IMAGE_BACKEND_LABELS, isPortedImageBackend } from '../llm/presets';
import { base64ToBlob } from '../platform/files';
import { platformFetch, readHttpErrorDetail } from '../platform/http';
import { createPortedBackend } from './backends';
import type { BackendConn } from './backends/conn';

function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export interface GenerateImageRequest {
  prompt: string;
  negativePromptOverride?: string;
  signal?: AbortSignal;
}

export interface GenerateImageResult {
  blob: Blob;
  prompt: string;
  negativePrompt?: string;
}

export async function fetchA1111Models(baseUrl: string): Promise<string[]> {
  const clean = trimTrailingSlash(baseUrl);
  if (!clean) throw new Error('Automatic1111 Base URL is required.');
  const res = await platformFetch(`${clean}/sdapi/v1/sd-models`, {
    method: 'GET',
    timeoutMs: 15000,
  });
  if (!res.ok) {
    throw new Error(`A1111 model list failed (${res.status}): ${await readHttpErrorDetail(res)}`);
  }
  const list = (await res.json()) as Array<{ title?: string; model_name?: string }>;
  return list
    .map((m) => m.title || m.model_name || '')
    .filter(Boolean);
}

/** OpenAI-compatible image providers: list ids from /image-models or GET /models (filtered to image models when possible). */
export async function fetchOpenAIImageModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const clean = trimTrailingSlash(baseUrl);
  if (!clean) throw new Error('Image Base URL is required.');
  const headers: Record<string, string> = {};
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

  const tryList = async (path: string): Promise<Array<Record<string, unknown>> | null> => {
    const res = await platformFetch(`${clean}${path}`, { method: 'GET', headers, timeoutMs: 20000 });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: unknown; models?: unknown };
    const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : null;
    return list as Array<Record<string, unknown>> | null;
  };

  // NanoGPT-style providers expose a dedicated image model list.
  const dedicated = await tryList('/image-models').catch(() => null);
  const list = dedicated && dedicated.length > 0 ? dedicated : await tryList('/models');
  if (!list) throw new Error('Could not list models from this provider (GET /models failed).');

  const idOf = (m: Record<string, unknown>) => String(m.id ?? m.name ?? '');
  const ids = list.map(idOf).filter(Boolean);
  if (dedicated && dedicated.length > 0) return Array.from(new Set(ids)).sort();

  const isImage = (m: Record<string, unknown>) => {
    const arch = m.architecture as { output_modalities?: unknown } | undefined;
    const outputs = Array.isArray(arch?.output_modalities) ? (arch?.output_modalities as unknown[]) : [];
    const type = String(m.type ?? '').toLowerCase();
    const id = idOf(m).toLowerCase();
    return (
      outputs.includes('image') ||
      type.includes('image') ||
      /(dall-e|gpt-image|flux|sdxl|stable-diffusion|sd3|imagen|recraft|ideogram|midjourney|hidream|pony|seedream|qwen-image|z-image|chroma)/.test(id)
    );
  };
  const filtered = list.filter(isImage).map(idOf).filter(Boolean);
  return Array.from(new Set(filtered.length > 0 ? filtered : ids)).sort();
}

/** ComfyUI: checkpoints available to CheckpointLoaderSimple. */
export async function fetchComfyCheckpoints(baseUrl: string): Promise<string[]> {
  const clean = trimTrailingSlash(baseUrl);
  if (!clean) throw new Error('ComfyUI Base URL is required.');
  const res = await platformFetch(`${clean}/object_info/CheckpointLoaderSimple`, {
    method: 'GET',
    timeoutMs: 15000,
  });
  if (!res.ok) {
    throw new Error(`ComfyUI object_info failed (${res.status}): ${await readHttpErrorDetail(res)}`);
  }
  const json = (await res.json()) as Record<string, { input?: { required?: { ckpt_name?: unknown[] } } }>;
  const options = json.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
  return Array.isArray(options) ? options.map(String) : [];
}

/** Sogni: public image model catalog (no API key needed). */
export async function fetchSogniImageModels(baseUrl: string): Promise<string[]> {
  const clean = trimTrailingSlash(baseUrl || 'https://api.sogni.ai/v1');
  const res = await platformFetch(`${clean}/model-catalog?mediaType=image`, {
    method: 'GET',
    timeoutMs: 20000,
    viaRelay: true,
  });
  if (!res.ok) {
    throw new Error(`Sogni model catalog failed (${res.status}): ${await readHttpErrorDetail(res)}`);
  }
  type SogniModel = { id?: string; name?: string; mediaType?: string };
  const json = (await res.json()) as { data?: { models?: SogniModel[] }; models?: SogniModel[] };
  const models = json.data?.models ?? json.models ?? [];
  return Array.from(
    new Set(
      models
        .filter((m) => !m.mediaType || m.mediaType === 'image')
        .map((m) => m.id || m.name || '')
        .filter(Boolean)
    )
  ).sort();
}

/** Fetch the selectable models for a backend, using that backend's connection settings in the profile. */
export async function fetchImageModelsForProfile(
  profile: ImageProfileConfig,
  backend: ImageProfileConfig['backend'] = profile.backend
): Promise<string[]> {
  switch (backend) {
    case 'openai':
      return fetchOpenAIImageModels(profile.openai.base_url, profile.openai.api_key);
    case 'a1111':
      return fetchA1111Models(profile.a1111.base_url);
    case 'comfyui':
      return fetchComfyCheckpoints(profile.comfyui.base_url);
    case 'sogni':
      return fetchSogniImageModels(profile.sogni.base_url);
    default:
      if (isPortedImageBackend(backend)) {
        return createPortedBackend(backend, portedConn(profile, backend)).listModels();
      }
      return [];
  }
}

export async function generateImageWithProfile(
  profile: ImageProfileConfig,
  req: GenerateImageRequest
): Promise<GenerateImageResult> {
  switch (profile.backend) {
    case 'openai':
      return generateViaOpenAI(profile, req);
    case 'a1111':
      return generateViaA1111(profile, req);
    case 'comfyui':
      return generateViaComfyUI(profile, req);
    case 'sogni':
      return generateViaSogni(profile, req);
    default:
      if (isPortedImageBackend(profile.backend)) {
        return generateViaPorted(profile, req, profile.backend);
      }
      throw new Error(`Unsupported image backend: ${String(profile.backend)}`);
  }
}

/** A ported backend's config: provider defaults under the stored values. */
function portedConfig(profile: ImageProfileConfig, backend: PortedImageBackend): PortedImageConfig {
  return { ...defaultPortedConfig(backend), ...profile.ported?.[backend] };
}

/** The connection a ported backend reads, built from the profile (connection URL/key already overlaid). */
function portedConn(profile: ImageProfileConfig, backend: PortedImageBackend): BackendConn {
  const cfg = portedConfig(profile, backend);
  if (!cfg.base_url.trim() && !cfg.account_id?.trim()) {
    throw new Error(`Set up ${IMAGE_BACKEND_LABELS[backend]} in Image settings first.`);
  }
  return {
    name: IMAGE_BACKEND_LABELS[backend],
    baseUrl: cfg.base_url,
    apiKey: cfg.api_key,
    model: cfg.model.trim() || undefined,
    accountId: cfg.account_id?.trim() || undefined,
  };
}

/** Text-to-image through one of the ported Alembic backends. */
async function generateViaPorted(
  profile: ImageProfileConfig,
  req: GenerateImageRequest,
  backend: PortedImageBackend
): Promise<GenerateImageResult> {
  const cfg = portedConfig(profile, backend);
  // Same negative handling as the A1111 backend; backends without negative support ignore it.
  const negative = req.negativePromptOverride ?? cfg.negative_prompt;
  const images = await createPortedBackend(backend, portedConn(profile, backend)).txt2img(
    {
      prompt: req.prompt,
      negative: negative.trim() || undefined,
      width: cfg.width || 1024,
      height: cfg.height || 1024,
      steps: cfg.steps,
      model: cfg.model.trim() || undefined,
      count: 1,
    },
    { signal: req.signal }
  );
  const first = images[0];
  if (!first) throw new Error(`${IMAGE_BACKEND_LABELS[backend]} returned no image.`);
  return { blob: first.blob, prompt: req.prompt, negativePrompt: negative };
}

async function generateViaOpenAI(
  profile: ImageProfileConfig,
  req: GenerateImageRequest
): Promise<GenerateImageResult> {
  const cfg = profile.openai;
  const clean = trimTrailingSlash(cfg.base_url);
  if (!clean) throw new Error('OpenAI-Compatible Image Base URL is required.');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.api_key.trim()) {
    headers.Authorization = `Bearer ${cfg.api_key.trim()}`;
  }

  const res = await platformFetch(`${clean}/images/generations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model || 'gpt-image-1',
      prompt: req.prompt,
      n: 1,
      size: cfg.size || '1024x1024',
      quality: cfg.quality || 'standard',
      response_format: 'b64_json',
    }),
    signal: req.signal,
    timeoutMs: 90000,
  });

  if (!res.ok) {
    throw new Error(`Image API error (${res.status}): ${await readHttpErrorDetail(res)}`);
  }

  const json = (await res.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const item = json.data?.[0];
  if (item?.b64_json) {
    return {
      blob: base64ToBlob(item.b64_json, 'image/png'),
      prompt: req.prompt,
    };
  }
  if (item?.url) {
    const imgRes = await platformFetch(item.url, { method: 'GET', signal: req.signal, timeoutMs: 45000 });
    if (!imgRes.ok) {
      throw new Error(`Failed to download generated image (${imgRes.status}).`);
    }
    return {
      blob: await imgRes.blob(),
      prompt: req.prompt,
    };
  }

  throw new Error('Image API response did not contain b64_json or an image URL.');
}

async function generateViaA1111(
  profile: ImageProfileConfig,
  req: GenerateImageRequest
): Promise<GenerateImageResult> {
  const cfg = profile.a1111;
  const clean = trimTrailingSlash(cfg.base_url);
  if (!clean) throw new Error('Automatic1111 / Forge Base URL is required.');

  const negative = req.negativePromptOverride ?? cfg.negative_prompt;
  const payload: Record<string, unknown> = {
    prompt: req.prompt,
    negative_prompt: negative,
    sampler_name: cfg.sampler || 'DPM++ 2M Karras',
    steps: cfg.steps || 26,
    cfg_scale: cfg.cfg_scale || 7,
    width: cfg.width || 832,
    height: cfg.height || 1216,
  };

  if (cfg.checkpoint.trim()) {
    payload.override_settings = {
      sd_model_checkpoint: cfg.checkpoint.trim(),
    };
  }

  const res = await platformFetch(`${clean}/sdapi/v1/txt2img`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: req.signal,
    timeoutMs: 120000,
  });

  if (!res.ok) {
    throw new Error(`A1111 txt2img error (${res.status}): ${await readHttpErrorDetail(res)}`);
  }

  const json = (await res.json()) as { images?: string[] };
  const b64 = json.images?.[0];
  if (!b64) {
    throw new Error('Automatic1111 returned no image data.');
  }

  return {
    blob: base64ToBlob(b64, 'image/png'),
    prompt: req.prompt,
    negativePrompt: negative,
  };
}

export function injectComfyWorkflowParams(
  workflowJson: string,
  mapping: ImageProfileConfig['comfyui']['mapping'],
  positivePrompt: string,
  negativePrompt: string,
  seed: number
): Record<string, unknown> {
  let workflow: Record<string, { inputs?: Record<string, unknown> }>;
  try {
    workflow = JSON.parse(workflowJson) as Record<string, { inputs?: Record<string, unknown> }>;
  } catch {
    throw new Error('ComfyUI workflow JSON is invalid. Check syntax in Settings.');
  }

  if (mapping.positive_node_id && workflow[mapping.positive_node_id]?.inputs) {
    workflow[mapping.positive_node_id].inputs![mapping.positive_field || 'text'] = positivePrompt;
  }
  if (mapping.negative_node_id && workflow[mapping.negative_node_id]?.inputs) {
    workflow[mapping.negative_node_id].inputs![mapping.negative_field || 'text'] = negativePrompt;
  }
  if (mapping.seed_node_id && workflow[mapping.seed_node_id]?.inputs) {
    workflow[mapping.seed_node_id].inputs![mapping.seed_field || 'seed'] = seed;
  }
  return workflow;
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    }
  });
}

async function generateViaComfyUI(
  profile: ImageProfileConfig,
  req: GenerateImageRequest
): Promise<GenerateImageResult> {
  const cfg = profile.comfyui;
  const clean = trimTrailingSlash(cfg.base_url);
  if (!clean) throw new Error('ComfyUI Base URL is required.');

  const negative = req.negativePromptOverride ?? cfg.negative_prompt;
  const seed = Math.floor(Math.random() * 2_147_483_647);
  const workflow = injectComfyWorkflowParams(
    cfg.workflow_json,
    cfg.mapping,
    req.prompt,
    negative,
    seed
  );
  if (cfg.checkpoint?.trim()) {
    for (const node of Object.values(workflow) as Array<{ class_type?: string; inputs?: Record<string, unknown> }>) {
      if (node?.class_type === 'CheckpointLoaderSimple' && node.inputs) {
        node.inputs.ckpt_name = cfg.checkpoint.trim();
      }
    }
  }

  const clientId = crypto.randomUUID();
  const queueRes = await platformFetch(`${clean}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    signal: req.signal,
    timeoutMs: 30000,
  });

  if (!queueRes.ok) {
    throw new Error(`ComfyUI /prompt error (${queueRes.status}): ${await readHttpErrorDetail(queueRes)}`);
  }

  const queueData = (await queueRes.json()) as { prompt_id?: string };
  const promptId = queueData.prompt_id;
  if (!promptId) {
    throw new Error('ComfyUI did not return a prompt_id.');
  }

  const maxAttempts = 90;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await sleep(1200, req.signal);
    const histRes = await platformFetch(`${clean}/history/${encodeURIComponent(promptId)}`, {
      method: 'GET',
      signal: req.signal,
      timeoutMs: 15000,
    });
    if (!histRes.ok) continue;
    const hist = (await histRes.json()) as Record<
      string,
      {
        outputs?: Record<
          string,
          { images?: Array<{ filename: string; subfolder?: string; type?: string }> }
        >;
      }
    >;
    const entry = hist[promptId];
    if (!entry?.outputs) continue;

    for (const nodeOutput of Object.values(entry.outputs)) {
      const img = nodeOutput.images?.[0];
      if (img?.filename) {
        const params = new URLSearchParams({
          filename: img.filename,
          subfolder: img.subfolder || '',
          type: img.type || 'output',
        });
        const viewRes = await platformFetch(`${clean}/view?${params.toString()}`, {
          method: 'GET',
          signal: req.signal,
          timeoutMs: 30000,
        });
        if (!viewRes.ok) {
          throw new Error(`ComfyUI /view failed (${viewRes.status}).`);
        }
        return {
          blob: await viewRes.blob(),
          prompt: req.prompt,
          negativePrompt: negative,
        };
      }
    }
  }

  throw new Error('ComfyUI generation timed out waiting for /history output.');
}

interface SogniWorkflowSnapshot {
  workflowId?: string;
  id?: string;
  status?: string;
  error?: string | { message?: string };
  waitingReason?: string;
  awaitingCostApproval?: boolean;
  costPreview?: unknown;
  preview?: unknown;
  pendingCostPreview?: unknown;
  steps?: Array<{
    status?: string;
    error?: string | { message?: string };
    artifacts?: Array<{ url?: string; uri?: string }>;
  }>;
}

function unwrapSogniWorkflow(json: unknown): SogniWorkflowSnapshot {
  const root = (json ?? {}) as {
    data?: { workflow?: SogniWorkflowSnapshot } & SogniWorkflowSnapshot;
    workflow?: SogniWorkflowSnapshot;
  };
  return root.data?.workflow ?? root.workflow ?? root.data ?? (root as SogniWorkflowSnapshot);
}

function sogniErrorText(err: SogniWorkflowSnapshot['error']): string {
  if (!err) return '';
  return typeof err === 'string' ? err : err.message || '';
}

/** Plain-language reason for a paused Sogni workflow. */
export function sogniPauseMessage(reason: string, allowMature: boolean): string {
  switch (reason) {
    case 'safety_review_required':
      return allowMature
        ? "Sogni's content filter stopped this image. Mature content needs an eligible Sogni account (subscription, Premium Spark or paying with SOGNI), and some models (GPT Image) refuse it regardless."
        : 'Sogni flagged this prompt as mature. Turn on "Allow mature content" for this Sogni profile in Settings → Images (needs an eligible Sogni account).';
    case 'insufficient_credit':
      return 'Sogni: not enough credit for this image. Top up in your Sogni dashboard.';
    case 'cost_approval_required':
    case 'cost_reauthorization_required':
      return 'Sogni asked to approve the cost of this image and the automatic approval failed. Try again.';
    default:
      return `Sogni paused the workflow and is waiting for input${reason ? ` (${reason})` : ''}.`;
  }
}

/**
 * Continue a paused Sogni workflow where the app can: approve the quoted cost, or release a
 * safety-review pause when mature content is allowed. Tried once per image.
 */
async function resolveSogniPause(
  base: string,
  headers: Record<string, string>,
  workflowId: string,
  snapshot: SogniWorkflowSnapshot,
  allowMature: boolean,
  alreadyTried: boolean,
  signal?: AbortSignal
): Promise<'continued' | 'stuck'> {
  if (alreadyTried) return 'stuck';
  const url = (action: string) => `${base}/creative-agent/workflows/${encodeURIComponent(workflowId)}/${action}`;
  try {
    if (snapshot.awaitingCostApproval) {
      const preview = snapshot.costPreview ?? snapshot.preview ?? snapshot.pendingCostPreview;
      if (!preview) return 'stuck';
      const res = await platformFetch(url('confirm-cost'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ decision: 'confirm', acceptedCostPreview: preview }),
        signal,
        timeoutMs: 20000,
        viaRelay: true,
      });
      return res.ok ? 'continued' : 'stuck';
    }
    if (snapshot.waitingReason === 'safety_review_required' && allowMature) {
      const res = await platformFetch(url('resume'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ safe_content_filter: false }),
        signal,
        timeoutMs: 20000,
        viaRelay: true,
      });
      return res.ok ? 'continued' : 'stuck';
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  return 'stuck';
}

/**
 * Sogni text-to-image through the documented Creative Workflows REST API:
 * POST /creative-agent/workflows with a single generate_image step, then poll
 * GET /creative-agent/workflows/:id until the step artifact URL is available.
 */
async function generateViaSogni(
  profile: ImageProfileConfig,
  req: GenerateImageRequest
): Promise<GenerateImageResult> {
  const cfg = profile.sogni;
  const clean = trimTrailingSlash(cfg.base_url || 'https://api.sogni.ai/v1');
  if (!cfg.bearer_token.trim()) {
    throw new Error('Sogni API key is required in Settings (dashboard.sogni.ai → API key).');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cfg.bearer_token.trim()}`,
  };

  const styledPrompt = cfg.style.trim() ? `${req.prompt}, ${cfg.style.trim()}` : req.prompt;
  const args: Record<string, unknown> = { prompt: styledPrompt };
  if (cfg.model.trim()) args.model = cfg.model.trim();
  if (cfg.width > 0) args.width = cfg.width;
  if (cfg.height > 0) args.height = cfg.height;
  const negative = (req.negativePromptOverride ?? cfg.negative_prompt).trim();
  if (negative) args.negativePrompt = negative;

  // Sogni's sensitive-content filter defaults to on for API calls (the web app setting does
  // not carry over); with it on, mature prompts pause the workflow for "safety review".
  const allowMature = cfg.allow_mature === true;

  const createRes = await platformFetch(`${clean}/creative-agent/workflows`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      input: {
        title: req.prompt.slice(0, 60),
        steps: [{ id: 'image1', toolName: 'generate_image', arguments: args }],
      },
      safe_content_filter: !allowMature,
    }),
    signal: req.signal,
    timeoutMs: 30000, viaRelay: true,
  });

  if (!createRes.ok) {
    throw new Error(`Sogni API error (${createRes.status}): ${await readHttpErrorDetail(createRes)}`);
  }

  let snapshot = unwrapSogniWorkflow(await createRes.json());
  const workflowId = snapshot.workflowId || snapshot.id;
  if (!workflowId) {
    throw new Error('Sogni did not return a workflowId.');
  }

  let resumedOnce = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const artifact = snapshot.steps?.[0]?.artifacts?.[0];
    const url = artifact?.url || artifact?.uri;
    const status = (snapshot.status || '').toLowerCase();
    if (url) {
      let imgRes = await platformFetch(url, { method: 'GET', signal: req.signal, timeoutMs: 30000, viaRelay: true });
      if (!imgRes.ok) {
        imgRes = await platformFetch(url, { method: 'GET', headers, signal: req.signal, timeoutMs: 30000, viaRelay: true });
      }
      if (!imgRes.ok) throw new Error(`Failed to download Sogni image (${imgRes.status}).`);
      return { blob: await imgRes.blob(), prompt: styledPrompt };
    }
    if (status === 'failed' || status === 'cancelled' || status === 'partial_failure') {
      const detail = sogniErrorText(snapshot.error) || sogniErrorText(snapshot.steps?.[0]?.error);
      throw new Error(`Sogni workflow ${status}${detail ? `: ${detail}` : ''}`);
    }
    if (status === 'waiting_for_user') {
      const reason = snapshot.waitingReason || '';
      const action = await resolveSogniPause(clean, headers, workflowId, snapshot, allowMature, resumedOnce, req.signal);
      if (action === 'continued') {
        resumedOnce = true;
      } else {
        throw new Error(sogniPauseMessage(reason, allowMature));
      }
    }
    if (status === 'completed') {
      throw new Error('Sogni workflow completed without an image artifact.');
    }

    await sleep(1500, req.signal);
    const pollRes = await platformFetch(
      `${clean}/creative-agent/workflows/${encodeURIComponent(workflowId)}`,
      { method: 'GET', headers, signal: req.signal, timeoutMs: 15000, viaRelay: true }
    );
    if (pollRes.ok) snapshot = unwrapSogniWorkflow(await pollRes.json());
  }

  throw new Error('Sogni image workflow timed out while polling.');
}

/** Someone who may appear in a scene image, described by look (image models do not know names). */
export interface SceneSubject {
  name: string;
  look: string;
}

function lookOf(visualTags: string, description = ''): string {
  const tags = visualTags.trim();
  if (tags) return tags;
  return description.replace(/\s+/g, ' ').trim().slice(0, 320);
}

/** Who a portrait is of: the appearance data the prompt writer works from. */
export interface PortraitSubject {
  name: string;
  /** 'npc' and 'character' are people; 'world' is a setting key-art image. */
  kind: 'character' | 'npc' | 'world';
  visualTags: string;
  description: string;
  personality?: string;
}

/** The world or card a portrait belongs to, for background and art style. */
export interface PortraitSetting {
  name: string;
  visualTags: string;
  description: string;
}

/** Deterministic portrait prompt, used without a prompt model or when it fails. */
export function fallbackPortraitPrompt(
  subject: PortraitSubject,
  setting: PortraitSetting | null,
  tagBased: boolean
): string {
  const look = lookOf(subject.visualTags, subject.description);
  const backdrop = setting ? lookOf(setting.visualTags, setting.description).slice(0, 160) : '';
  if (subject.kind === 'world') {
    return tagBased
      ? ['scenery, no humans, wide shot, establishing shot', look, 'atmospheric lighting, highly detailed, masterpiece'].filter(Boolean).join(', ')
      : `Wide establishing shot of ${look}. Atmospheric lighting, rich detail, cinematic composition.`;
  }
  return tagBased
    ? ['solo, portrait, upper body, looking at viewer', look, backdrop && `background: ${backdrop}`, 'detailed face, expressive eyes, soft rim lighting, depth of field, masterpiece']
        .filter(Boolean)
        .join(', ')
    : `Upper-body character portrait of a single person: ${look}. Facing the viewer with a characterful expression.${
        backdrop ? ` Softly blurred background hinting at ${backdrop}.` : ''
      } Soft rim lighting, detailed face, shallow depth of field.`;
}

/** System-prompt line telling the extractor model which art style to aim for ('' when none). */
export function artStyleInstruction(artStyle: ArtStyle | undefined): string {
  const style = artStyle?.prompt.trim();
  return style ? `Render everything in this art style: ${style}.` : '';
}

/** Append the art style to a finished prompt so it always reaches the image model. */
export function applyArtStyleToPrompt(prompt: string, artStyle: ArtStyle | undefined, tagBased: boolean): string {
  const style = artStyle?.prompt.trim();
  if (!style || !prompt.trim()) return prompt;
  return tagBased ? `${prompt.trim()}, ${style}` : `${prompt.trim()} Rendered in this art style: ${style}.`;
}

/** Backends whose models want comma-separated tags rather than natural language (SD-family). */
export function isTagBasedImageBackend(backend: ImageBackendType): boolean {
  return backend === 'a1111' || backend === 'comfyui' || backend === 'sdnext' || backend === 'civitai';
}

/**
 * Turn a character's or NPC's sheet into a real portrait prompt: one subject, face visible,
 * appearance spelled out (image models don't know names), background and style from the world.
 */
export async function buildPortraitPrompt(params: {
  promptModel: { baseUrl: string; apiKey: string; model: string };
  imageProfile: ImageProfileConfig;
  subject: PortraitSubject;
  setting?: PortraitSetting | null;
  /** Art style to render in; appended to the prompt and named in the extractor instructions. */
  artStyle?: ArtStyle;
  signal?: AbortSignal;
}): Promise<{ prompt: string; fallbackReason?: string }> {
  const { promptModel, imageProfile, subject } = params;
  const setting = params.setting ?? null;
  const tagBased = isTagBasedImageBackend(imageProfile.backend);
  const fallback = () => applyArtStyleToPrompt(fallbackPortraitPrompt(subject, setting, tagBased), params.artStyle, tagBased);

  if (!subject.visualTags.trim() && !subject.description.trim()) {
    return { prompt: fallback(), fallbackReason: 'No visual tags or description to work from.' };
  }
  const isLocal = promptModel.baseUrl.includes('127.0.0.1') || promptModel.baseUrl.includes('localhost');
  if (!promptModel.apiKey.trim() && !isLocal) {
    return {
      prompt: fallback(),
      fallbackReason: `No API key for the prompt model (${promptModel.model}). Assign one under Default Models → Scene image prompts.`,
    };
  }

  const isWorld = subject.kind === 'world';
  const formatHint = tagBased
    ? isWorld
      ? 'Write comma-separated Stable Diffusion / booru tags, 30-60 tags: "scenery, no humans", landmarks, architecture, landscape, weather, time of day, lighting, mood, composition, art style.'
      : 'Write comma-separated Stable Diffusion / booru tags, 35-60 tags: start with subject count and "solo, portrait, upper body, looking at viewer", then age, gender, hair (color, length, style), eyes, skin, face details, build, clothing and accessories, expression, a simple background, lighting, art style.'
    : isWorld
      ? 'Write one paragraph of 60-110 words of natural-language art direction: an establishing shot of the place, its landmarks, atmosphere, light and colors, composition and art style.'
      : 'Write one paragraph of 60-110 words of natural-language art direction for an upper-body portrait of ONE person facing the viewer: age, build, face, hair, eyes, skin, clothing and accessories, an expression that shows their personality, a simple softly blurred background that hints at their world, lighting and art style.';

  try {
    const raw = await completeText({
      baseUrl: promptModel.baseUrl,
      apiKey: promptModel.apiKey,
      model: promptModel.model,
      signal: params.signal,
      temperature: 0.5,
      maxTokens: 900,
      messages: [
        {
          role: 'system',
          content: [
            imageProfile.prompt_extractor_instructions,
            artStyleInstruction(params.artStyle),
            isWorld
              ? 'You write a prompt for key art of a fictional setting.'
              : 'You write a prompt for a character portrait. The image model has never read the story and does not know any names, so never use names: describe the person.',
            'Use the appearance details given; where they are missing, choose ones that fit the description and the world, and stay consistent with what is given.',
            'Match the art style to the world\'s genre and aesthetic.',
            formatHint,
            'Output ONLY the prompt, no preamble or quotes.',
          ]
            .filter(Boolean)
            .join('\n'),
        },
        {
          role: 'user',
          content: [
            `${isWorld ? 'Setting' : 'Character'}: ${subject.name}`,
            subject.visualTags.trim() && `Appearance tags: ${subject.visualTags.trim()}`,
            subject.description.trim() && `Description: ${subject.description.trim().slice(0, 1500)}`,
            subject.personality?.trim() && `Personality: ${subject.personality.trim().slice(0, 600)}`,
            setting &&
              `World: ${setting.name}${setting.visualTags.trim() ? ` (look: ${setting.visualTags.trim()})` : ''}${
                setting.description.trim() ? `\n${setting.description.trim().slice(0, 600)}` : ''
              }`,
          ]
            .filter(Boolean)
            .join('\n'),
        },
      ],
    });
    const cleaned = raw.replace(/^["'`]+|["'`]+$/g, '').replace(/^(prompt|image prompt)\s*:\s*/i, '').trim();
    if (!cleaned) throw new Error('The model returned an empty prompt.');
    return { prompt: applyArtStyleToPrompt(cleaned, params.artStyle, tagBased) };
  } catch (err) {
    if (params.signal?.aborted) throw err;
    return {
      prompt: fallback(),
      fallbackReason: `Portrait prompt writer failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function extractSceneImagePrompt(params: {
  utilityProvider: { baseUrl: string; apiKey: string; model: string };
  imageProfile: ImageProfileConfig;
  card: StoryCard;
  recentMessagesText: string;
  /** Characters and NPCs in the scene. Defaults to the card (and its active NPCs). */
  cast?: SceneSubject[];
  /** The player's persona ("you" in the story). */
  persona?: SceneSubject | null;
  location?: { name: string; description: string } | null;
  /** The moment the story model picked (its <scene_image> prompt); people still get described by look. */
  moment?: string;
  /** Art style to render in; appended to the prompt and named in the extractor instructions. */
  artStyle?: ArtStyle;
}): Promise<{ prompt: string; fallbackReason?: string }> {
  const { utilityProvider, imageProfile, card, recentMessagesText } = params;
  const moment = params.moment?.trim() || '';

  const isTagBased = isTagBasedImageBackend(imageProfile.backend);
  const formatHint = isTagBased
    ? 'Write comma-separated Stable Diffusion / booru tags: subject count (e.g. 1girl, 1boy, 2girls), each character\'s appearance tags, expression, pose, clothing, setting, lighting, framing, art style. 35-70 tags.'
    : 'Write flowing natural-language art direction in one paragraph of 70-130 words: who is in frame and what each looks like, what they are doing, the setting, lighting, mood, and camera framing.';

  const cast: SceneSubject[] =
    params.cast ??
    [
      ...(card.type === 'character' ? [{ name: card.name, look: lookOf(card.visual_tags, card.description) }] : []),
      ...card.npcs.filter((n) => n.active_in_scene).map((n) => ({ name: n.name, look: lookOf(n.visual_tags, n.short_description) })),
    ];
  const subjects = cast.filter((c) => c.look);
  const persona = params.persona && params.persona.look ? params.persona : null;

  const sheet = [
    ...subjects.map((c) => `- ${c.name}: ${c.look}`),
    ...(persona ? [`- ${persona.name} (the player, "you" in the story): ${persona.look}`] : []),
  ].join('\n');
  const setting = [
    card.type === 'world' ? `World: ${card.name}${card.visual_tags.trim() ? ` (${card.visual_tags.trim()})` : ''}` : '',
    params.location ? `Current location: ${params.location.name}${params.location.description ? `: ${params.location.description}` : ''}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const fallbackPrompt = () => {
    const excerpt = recentMessagesText.split('\n').slice(-6).join(' ').replace(/\s+/g, ' ').slice(-360);
    const base = [
      moment,
      ...subjects.map((c) => c.look),
      persona ? persona.look : '',
      params.location ? params.location.name : '',
      moment ? '' : excerpt,
    ]
      .filter(Boolean)
      .join(', ');
    return applyArtStyleToPrompt(base, params.artStyle, isTagBased);
  };

  const isLocal =
    utilityProvider.baseUrl.includes('127.0.0.1') || utilityProvider.baseUrl.includes('localhost');
  if (!utilityProvider.apiKey.trim() && !isLocal) {
    return {
      prompt: fallbackPrompt(),
      fallbackReason: `No API key for the scene prompt model (${utilityProvider.model}). Set one in Settings, or assign a model under Default Models → Scene image prompts.`,
    };
  }

  try {
    const prompt = await completeText({
      baseUrl: utilityProvider.baseUrl,
      apiKey: utilityProvider.apiKey,
      model: utilityProvider.model,
      temperature: 0.5,
      maxTokens: 900,
      messages: [
        {
          role: 'system',
          content: [
            imageProfile.prompt_extractor_instructions,
            artStyleInstruction(params.artStyle),
            'You write the prompt for an image generator that has never read this story and does not know any names.',
            moment
              ? 'Depict the moment described under "Moment to depict" (the story\'s own choice), as it happens in the latest message.'
              : 'Depict the single most visual moment of the LATEST message.',
            'Describe every character who is physically present in that moment by their appearance from the reference sheet (hair, face, build, clothing) plus their expression and pose. A name alone is useless to the image model.',
            persona
              ? `${persona.name} is the player and appears as "you" in the story. Include them, described by appearance, whenever they are physically part of the moment.`
              : '',
            'Include the setting (place, time of day, weather), lighting, mood and camera framing.',
            formatHint,
            'Output ONLY the prompt, no preamble or quotes.',
          ]
            .filter(Boolean)
            .join('\n'),
        },
        {
          role: 'user',
          content: `Character reference sheet:\n${sheet || '(no appearance data)'}\n\n${
            setting ? `${setting}\n\n` : ''
          }${moment ? `Moment to depict: ${moment}\n\n` : ''}Recent scene (latest message last):\n${recentMessagesText}`,
        },
      ],
    });
    const cleaned = prompt.replace(/^["'`]+|["'`]+$/g, '').replace(/^(prompt|image prompt)\s*:\s*/i, '').trim();
    if (!cleaned) throw new Error('The model returned an empty prompt.');
    return { prompt: applyArtStyleToPrompt(cleaned, params.artStyle, isTagBased) };
  } catch (err) {
    return {
      prompt: fallbackPrompt(),
      fallbackReason: `Scene prompt writer failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
