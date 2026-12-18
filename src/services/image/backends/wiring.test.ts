import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../../db';
import type { ImageProfileConfig } from '../../../types';
import { registerPlatformFetch } from '../../platform/http';
import { defaultPortedConfig, imageBackendAccess, withImageConnection } from '../../llm/presets';
import { generateImageWithProfile, isTagBasedImageBackend } from '../index';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function mockJson(handler: (url: string) => unknown, captured: Captured[]) {
  registerPlatformFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    captured.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });
    return new Response(JSON.stringify(handler(url)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as never);
}

function nvidiaProfile(): ImageProfileConfig {
  return {
    ...DEFAULT_SETTINGS.image_profile,
    backend: 'nvidia',
    ported: {
      nvidia: {
        base_url: 'https://ai.api.nvidia.com/v1',
        api_key: 'nv-key',
        model: 'black-forest-labs/flux.1-schnell',
        width: 1024,
        height: 1024,
        negative_prompt: '',
      },
    },
  };
}

test('generateImageWithProfile runs a ported backend and returns blob + prompt + negative', async () => {
  const captured: Captured[] = [];
  mockJson(() => ({ artifacts: [{ base64: PNG_B64, finishReason: 'success' }] }), captured);
  try {
    const result = await generateImageWithProfile(nvidiaProfile(), { prompt: 'a forest', negativePromptOverride: 'blurry' });
    assert.ok(result.blob instanceof Blob);
    assert.ok(result.blob.size > 0);
    assert.equal(result.prompt, 'a forest');
    assert.equal(result.negativePrompt, 'blurry');
    assert.equal(captured[0].url, 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell');
    assert.equal(captured[0].headers.Authorization, 'Bearer nv-key');
  } finally {
    registerPlatformFetch(null);
  }
});

test('a ported backend with no URL and no account id asks for setup', async () => {
  const profile: ImageProfileConfig = {
    ...DEFAULT_SETTINGS.image_profile,
    backend: 'cloudflare',
    ported: {
      cloudflare: { base_url: '', api_key: '', model: '', width: 1024, height: 1024, negative_prompt: '' },
    },
  };
  await assert.rejects(generateImageWithProfile(profile, { prompt: 'x' }), /Set up Cloudflare Workers AI in Image settings first/);
});

test('an image connection overlays its URL and key onto the ported config', () => {
  const profile = nvidiaProfile();
  const overlaid = withImageConnection(profile, 'nvidia', {
    id: 'img-1',
    name: 'NVIDIA main',
    backend: 'nvidia',
    base_url: 'https://ai.api.nvidia.com/v1',
    api_key: 'conn-key',
  });
  assert.equal(overlaid.ported?.nvidia?.api_key, 'conn-key');
  assert.equal(overlaid.ported?.nvidia?.model, 'black-forest-labs/flux.1-schnell'); // other fields kept
  assert.deepEqual(imageBackendAccess(overlaid, 'nvidia'), { base_url: 'https://ai.api.nvidia.com/v1', api_key: 'conn-key' });
  // A connection for a different backend changes nothing.
  assert.equal(withImageConnection(profile, 'nvidia', { id: 'x', name: 'x', backend: 'sogni', base_url: 'u', api_key: 'k' }), profile);
});

test('defaultPortedConfig carries each provider default base URL', () => {
  assert.equal(defaultPortedConfig('cloudflare').base_url, 'https://api.cloudflare.com/client/v4/accounts');
  assert.equal(defaultPortedConfig('nvidia').base_url, 'https://ai.api.nvidia.com/v1');
  assert.equal(defaultPortedConfig('civitai').base_url, 'https://orchestration.civitai.com');
  assert.equal(defaultPortedConfig('gemini').base_url, 'https://generativelanguage.googleapis.com');
  assert.equal(defaultPortedConfig('chat_image').base_url, 'https://openrouter.ai/api/v1');
  assert.equal(defaultPortedConfig('sdnext').base_url, 'http://127.0.0.1:7860');
  assert.equal(defaultPortedConfig('nvidia').width, 1024);
  assert.equal(defaultPortedConfig('nvidia').height, 1024);
});

test('old settings without ported still load and generate on the existing backends', async () => {
  // A settings object saved before the ported backends existed has no `ported` key.
  const settings = normalizeSettings({
    image_profile: {
      ...DEFAULT_SETTINGS.image_profile,
      backend: 'a1111',
      a1111: { ...DEFAULT_SETTINGS.image_profile.a1111, base_url: 'http://127.0.0.1:7860' },
    },
  });
  assert.equal(settings.image_profile.ported, undefined);

  const captured: Captured[] = [];
  mockJson((url) => (url.includes('/sdapi/v1/txt2img') ? { images: [PNG_B64] } : {}), captured);
  try {
    const result = await generateImageWithProfile(settings.image_profile, { prompt: 'a castle' });
    assert.ok(result.blob instanceof Blob);
    assert.ok(result.blob.size > 0);
    assert.ok(captured.some((c) => c.url === 'http://127.0.0.1:7860/sdapi/v1/txt2img'));
  } finally {
    registerPlatformFetch(null);
  }
});

test('sdnext and civitai are tag-based; the cloud providers are natural', () => {
  assert.equal(isTagBasedImageBackend('a1111'), true);
  assert.equal(isTagBasedImageBackend('comfyui'), true);
  assert.equal(isTagBasedImageBackend('sdnext'), true);
  assert.equal(isTagBasedImageBackend('civitai'), true); // SD-family models, as Alembic declares
  assert.equal(isTagBasedImageBackend('openai'), false);
  assert.equal(isTagBasedImageBackend('sogni'), false);
  assert.equal(isTagBasedImageBackend('cloudflare'), false);
  assert.equal(isTagBasedImageBackend('nvidia'), false);
  assert.equal(isTagBasedImageBackend('gemini'), false);
  assert.equal(isTagBasedImageBackend('chat_image'), false);
});
