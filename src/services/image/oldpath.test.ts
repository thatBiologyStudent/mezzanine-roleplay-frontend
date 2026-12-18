import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../db';
import type { ImageProfileConfig } from '../../types';
import { registerPlatformFetch } from '../platform/http';
import { generateImageWithProfile } from './index';

/**
 * Regression tests: the request shapes generateImageWithProfile sends for the four
 * original backends (openai, a1111, comfyui, sogni) must stay exactly as they were
 * before the full engine port — the old paths were not rerouted through the engine.
 */

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

function mock(handler: (url: string, init?: RequestInit) => Response | unknown, captured: Captured[]) {
  registerPlatformFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let body: any = init?.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        /* keep raw */
      }
    }
    captured.push({ url, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body });
    const out = handler(url, init);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as never);
}

const imageResponse = () =>
  new Response(
    Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0)),
    { status: 200, headers: { 'content-type': 'image/png' } }
  );

function profile(backend: ImageProfileConfig['backend'], patch: Partial<ImageProfileConfig>): ImageProfileConfig {
  return { ...DEFAULT_SETTINGS.image_profile, backend, ...patch };
}

test('old path openai: /images/generations body unchanged', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/images/generations') ? { data: [{ b64_json: PNG_B64 }] } : {}), captured);
  try {
    const p = profile('openai', {
      openai: { base_url: 'https://llm.example.com/v1', api_key: 'k', model: 'gpt-image-1', size: '1024x1024', quality: 'standard' },
    });
    const result = await generateImageWithProfile(p, { prompt: 'a forest' });
    assert.ok(result.blob.size > 0);
    const req = captured.find((c) => c.url.includes('/images/generations'))!;
    assert.equal(req.url, 'https://llm.example.com/v1/images/generations');
    assert.equal(req.headers.Authorization, 'Bearer k');
    assert.deepEqual(req.body, {
      model: 'gpt-image-1',
      prompt: 'a forest',
      n: 1,
      size: '1024x1024',
      quality: 'standard',
      response_format: 'b64_json',
    });
  } finally {
    registerPlatformFetch(null);
  }
});

test('old path a1111: txt2img body unchanged (sampler, steps, cfg, size, checkpoint)', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/sdapi/v1/txt2img') ? { images: [PNG_B64] } : {}), captured);
  try {
    const p = profile('a1111', {
      a1111: {
        ...DEFAULT_SETTINGS.image_profile.a1111,
        base_url: 'http://127.0.0.1:7860',
        checkpoint: 'bigModel.safetensors',
        negative_prompt: 'blurry',
      },
    });
    const result = await generateImageWithProfile(p, { prompt: 'a castle' });
    assert.ok(result.blob.size > 0);
    assert.equal(result.negativePrompt, 'blurry');
    const req = captured.find((c) => c.url.includes('/sdapi/v1/txt2img'))!;
    assert.deepEqual(req.body, {
      prompt: 'a castle',
      negative_prompt: 'blurry',
      sampler_name: 'DPM++ 2M Karras',
      steps: 26,
      cfg_scale: 7,
      width: 832,
      height: 1216,
      override_settings: { sd_model_checkpoint: 'bigModel.safetensors' },
    });
  } finally {
    registerPlatformFetch(null);
  }
});

test('old path comfyui: custom workflow + node mapping unchanged', async () => {
  const captured: Captured[] = [];
  mock((url) => {
    if (url.endsWith('/prompt')) return { prompt_id: 'p1' };
    if (url.includes('/history/p1')) {
      return { p1: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } };
    }
    if (url.includes('/view?')) return imageResponse();
    return {};
  }, captured);
  try {
    const workflowJson = JSON.stringify({
      '3': { class_type: 'KSampler', inputs: { seed: 0, steps: 20 } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: 'old' } },
      '7': { class_type: 'CLIPTextEncode', inputs: { text: 'oldneg' } },
      '8': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'orig.safetensors' } },
      '9': { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
    });
    const p = profile('comfyui', {
      comfyui: {
        ...DEFAULT_SETTINGS.image_profile.comfyui,
        base_url: 'http://127.0.0.1:8188',
        workflow_json: workflowJson,
        checkpoint: 'picked.safetensors',
        mapping: { positive_node_id: '6', positive_field: 'text', negative_node_id: '7', negative_field: 'text', seed_node_id: '3', seed_field: 'seed' },
        negative_prompt: 'neg',
      },
    });
    const result = await generateImageWithProfile(p, { prompt: 'a dragon' });
    assert.ok(result.blob.size > 0);
    const req = captured.find((c) => c.url.endsWith('/prompt'))!;
    assert.equal(req.url, 'http://127.0.0.1:8188/prompt');
    const wf = req.body.prompt;
    assert.equal(wf['6'].inputs.text, 'a dragon'); // positive node mapped
    assert.equal(wf['7'].inputs.text, 'neg'); // negative node mapped
    assert.equal(typeof wf['3'].inputs.seed, 'number'); // seed node mapped
    assert.equal(wf['8'].inputs.ckpt_name, 'picked.safetensors'); // checkpoint injected
    assert.ok(req.body.client_id); // client_id still sent
  } finally {
    registerPlatformFetch(null);
  }
});

test('old path sogni: creative-agent workflow body unchanged', async () => {
  const captured: Captured[] = [];
  mock((url, init) => {
    if (url.includes('/creative-agent/workflows') && init?.method === 'POST') {
      return { workflowId: 'w1', status: 'completed', steps: [{ artifacts: [{ url: 'https://cdn.sogni.example/out.png' }] }] };
    }
    if (url === 'https://cdn.sogni.example/out.png') return imageResponse();
    return {};
  }, captured);
  try {
    const p = profile('sogni', {
      sogni: {
        ...DEFAULT_SETTINGS.image_profile.sogni,
        base_url: 'https://api.sogni.ai/v1',
        bearer_token: 'sogni-key',
        model: 'z-turbo',
        style: 'cinematic',
        width: 896,
        height: 1152,
        negative_prompt: 'blurry',
        allow_mature: true,
      },
    });
    const result = await generateImageWithProfile(p, { prompt: 'a harbor' });
    assert.ok(result.blob.size > 0);
    const req = captured.find((c) => c.url.includes('/creative-agent/workflows') && c.method === 'POST')!;
    assert.equal(req.url, 'https://api.sogni.ai/v1/creative-agent/workflows');
    assert.equal(req.headers.Authorization, 'Bearer sogni-key');
    assert.equal(req.body.safe_content_filter, false); // allow_mature on the old path
    const step = req.body.input.steps[0];
    assert.equal(step.toolName, 'generate_image');
    assert.equal(step.arguments.prompt, 'a harbor, cinematic'); // style appended
    assert.equal(step.arguments.model, 'z-turbo');
    assert.equal(step.arguments.width, 896);
    assert.equal(step.arguments.height, 1152);
    assert.equal(step.arguments.negativePrompt, 'blurry');
  } finally {
    registerPlatformFetch(null);
  }
});

test('old settings without ported still generate on the existing backends', async () => {
  const settings = normalizeSettings({
    image_profile: {
      ...DEFAULT_SETTINGS.image_profile,
      backend: 'a1111',
      a1111: { ...DEFAULT_SETTINGS.image_profile.a1111, base_url: 'http://127.0.0.1:7860' },
    },
  });
  assert.equal(settings.image_profile.ported, undefined);
  const captured: Captured[] = [];
  mock((url) => (url.includes('/sdapi/v1/txt2img') ? { images: [PNG_B64] } : {}), captured);
  try {
    const result = await generateImageWithProfile(settings.image_profile, { prompt: 'a castle' });
    assert.ok(result.blob.size > 0);
    assert.ok(captured.some((c) => c.url === 'http://127.0.0.1:7860/sdapi/v1/txt2img'));
  } finally {
    registerPlatformFetch(null);
  }
});
