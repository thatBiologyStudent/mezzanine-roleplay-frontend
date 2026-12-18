import type { AppSettings, ImageBackendType, ImageConnection, ImageProfileConfig, PortedImageBackend } from '../../types';
import { findImageConnection, IMAGE_BACKEND_LABELS, normalizeBase, resolveActiveImageProfile } from '../llm/presets';
import { A1111Backend, SDNextBackend } from './backends/a1111';
import { ChatImageBackend } from './backends/chatImage';
import { CivitaiImageBackend } from './backends/civitai';
import { CloudflareImageBackend } from './backends/cloudflare';
import { ComfyBackend } from './backends/comfy';
import type { BackendConn } from './backends/conn';
import { GeminiImageBackend } from './backends/gemini';
import { NvidiaImageBackend } from './backends/nvidia';
import { OpenAIImagesBackend } from './backends/openaiImages';
import { SogniBackend } from './backends/sogni';
import type { BackendCapabilities, ImageBackend } from './backends/types';

/**
 * The addon image engine (PLAN §7a): for any of the user's image connections, build an
 * object implementing Alembic's full ImageBackend interface (txt2img, img2img with mask
 * and reference mode, upscale, interrogate, model lists, samplers, upscalers,
 * modelDefaults, capabilities). Addons reach it through the addon API v2 (PLAN §7c).
 *
 * Mezzanine's own image features (portraits, scene images, generateImageWithProfile)
 * do NOT go through this engine — they keep their existing code paths.
 *
 * Networking: every request goes through platformFetch (via backends/http.ts), which
 * enforces Mezzanine's per-host parallel limits, so no separate limiter is needed
 * (Alembic's withSlot is superseded by the host queue).
 */

/** The BackendConn an engine class reads, built from a Mezzanine image connection. */
function connOf(connection: ImageConnection, model?: string): BackendConn {
  return {
    id: connection.id,
    name: connection.name,
    baseUrl: connection.base_url,
    apiKey: connection.api_key,
    model: model?.trim() || undefined,
  };
}

/** Build the full engine for a backend type. Throws for unknown/excluded backends. */
function createEngine(backend: ImageBackendType, conn: BackendConn): ImageBackend {
  switch (backend) {
    case 'openai':
      return new OpenAIImagesBackend(conn);
    case 'a1111':
      return new A1111Backend(conn);
    case 'comfyui':
      return new ComfyBackend(conn);
    case 'sogni':
      return new SogniBackend(conn);
    case 'sdnext':
      return new SDNextBackend(conn);
    case 'cloudflare':
      return new CloudflareImageBackend(conn);
    case 'nvidia':
      return new NvidiaImageBackend(conn);
    case 'civitai':
      return new CivitaiImageBackend(conn);
    case 'gemini':
      return new GeminiImageBackend(conn);
    case 'chat_image':
      return new ChatImageBackend(conn);
    default:
      throw new Error(`No image engine for backend "${String(backend)}".`);
  }
}

/**
 * The full image engine for one of the user's image connections, resolved the same way
 * Mezzanine resolves saved image models: the connection carries the backend type, URL
 * and key. `model` optionally picks the model (else the backend's own default applies).
 */
export function getImageEngineForConnection(connection: ImageConnection, model?: string): ImageBackend {
  return createEngine(connection.backend, connOf(connection, model));
}

/** getImageEngineForConnection by connection id; clear error when the id is unknown. */
export function getImageEngine(connectionId: string, settings: AppSettings, model?: string): ImageBackend {
  const connection = findImageConnection(settings, connectionId);
  if (!connection) throw new Error('That image connection does not exist (it may have been removed).');
  return getImageEngineForConnection(connection, model);
}

/** The user's image connections with what each engine can do — no URL, no key. */
export function listImageConnectionsForEngine(
  settings: AppSettings
): { id: string; name: string; backend: ImageBackendType; capabilities: BackendCapabilities }[] {
  return (settings.image_connections ?? []).map((c) => {
    let capabilities: BackendCapabilities;
    try {
      capabilities = getImageEngineForConnection(c).capabilities;
    } catch {
      // A connection whose engine cannot be constructed still lists, with all-false capabilities.
      capabilities = {
        img2img: false,
        inpaint: false,
        upscale: false,
        interrogate: false,
        negative: false,
        steps: false,
        samplers: false,
        seed: false,
        denoise: false,
        promptStyle: 'natural',
      };
    }
    return { id: c.id, name: c.name || IMAGE_BACKEND_LABELS[c.backend] || c.backend, backend: c.backend, capabilities };
  });
}

/** The effective URL/key the normal (non-spicy) image profile resolves to. */
function profileConnFields(profile: ImageProfileConfig): { baseUrl: string; apiKey: string } {
  switch (profile.backend) {
    case 'openai':
      return { baseUrl: profile.openai.base_url, apiKey: profile.openai.api_key };
    case 'a1111':
      return { baseUrl: profile.a1111.base_url, apiKey: '' };
    case 'comfyui':
      return { baseUrl: profile.comfyui.base_url, apiKey: '' };
    case 'sogni':
      return { baseUrl: profile.sogni.base_url, apiKey: profile.sogni.bearer_token };
    default: {
      const cfg = profile.ported?.[profile.backend as PortedImageBackend];
      return { baseUrl: cfg?.base_url ?? '', apiKey: cfg?.api_key ?? '' };
    }
  }
}

/**
 * The connection behind Mezzanine's normal (non-spicy) image profile — what the
 * addon images.* methods use when no connectionId is given (Phase 7c). Undefined
 * when no image provider is configured. A synthesized connection (old settings
 * without a linked connection) gets id '', which matches no listed connection id.
 */
export function defaultImageConnection(settings: AppSettings): ImageConnection | undefined {
  const profile = resolveActiveImageProfile(settings, false, undefined);
  const direct = findImageConnection(settings, profile.connection_id);
  if (direct && direct.backend === profile.backend) return direct;
  const { baseUrl, apiKey } = profileConnFields(profile);
  if (!baseUrl.trim()) return undefined;
  const norm = normalizeBase(baseUrl);
  const key = apiKey.trim();
  const match = (settings.image_connections ?? []).find(
    (c) =>
      c.backend === profile.backend &&
      normalizeBase(c.base_url) === norm &&
      (!key || !c.api_key || c.api_key === key)
  );
  if (match) return match;
  return {
    id: '',
    name: IMAGE_BACKEND_LABELS[profile.backend] || profile.backend,
    backend: profile.backend,
    base_url: baseUrl,
    api_key: apiKey,
  };
}
