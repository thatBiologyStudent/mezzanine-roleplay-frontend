import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { A1111Backend, SDNextBackend } from './a1111';
import { ChatImageBackend } from './chatImage';
import { ComfyBackend } from './comfy';
import { OpenAIImagesBackend, applyUpscaleSize } from './openaiImages';
import { base64ToBlob } from './types';

const PNG64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAf0lEQVR4nNXOQREAIAzAsFIh8y8FWYjgsWsU5NwZyiRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4twO/HpDdQGEAC7yUgAAAABJRU5ErkJggg==';
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const png64 = () => base64ToBlob(PNG64, 'image/png');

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

const imageResponse = () => new Response(base64ToBlob(PNG_B64, 'image/png'), { status: 200, headers: { 'content-type': 'image/png' } });

test('a1111 upscale: extra-single-image with scale and default upscaler; SD.Next default differs', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/sdapi/v1/extra-single-image') ? { image: PNG_B64 } : {}), captured);
  try {
    const backend = new A1111Backend({ name: 'up-a1111', baseUrl: 'http://127.0.0.1:7860', apiKey: '' });
    const out = await backend.upscale!(png64(), 2);
    assert.ok(out.blob.size > 0);
    const body = captured.find((c) => c.url.includes('extra-single-image'))!.body;
    assert.equal(body.image, PNG64);
    assert.equal(body.resize_mode, 0);
    assert.equal(body.upscaling_resize, 2);
    assert.equal(body.upscaler_1, 'R-ESRGAN 4x+');

    captured.length = 0;
    const sdnext = new SDNextBackend({ name: 'up-sdnext', baseUrl: 'http://127.0.0.1:7860', apiKey: '' });
    await sdnext.upscale!(png64(), 2);
    assert.equal(captured.find((c) => c.url.includes('extra-single-image'))!.body.upscaler_1, 'ESRGAN 4x Ultrasharp');

    // an explicit model wins over the default
    captured.length = 0;
    await backend.upscale!(png64(), 4, undefined, { model: '4x-UltraSharp' });
    const body2 = captured.find((c) => c.url.includes('extra-single-image'))!.body;
    assert.equal(body2.upscaler_1, '4x-UltraSharp');
    assert.equal(body2.upscaling_resize, 4);
  } finally {
    registerPlatformFetch(null);
  }
});

test('a1111 interrogate: clip caption; samplers and upscalers listed', async () => {
  const captured: Captured[] = [];
  mock((url) => {
    if (url.includes('/sdapi/v1/interrogate')) return { caption: 'a photo of a cat' };
    if (url.includes('/sdapi/v1/samplers')) return [{ name: 'Euler a' }, { name: 'DPM++ 2M Karras' }];
    if (url.includes('/sdapi/v1/upscalers')) return [{ name: 'None' }, { name: 'R-ESRGAN 4x+' }];
    return {};
  }, captured);
  try {
    const backend = new A1111Backend({ name: 'int-a1111', baseUrl: 'http://127.0.0.1:7860', apiKey: '' });
    assert.equal(await backend.interrogate!(png64()), 'a photo of a cat');
    const req = captured.find((c) => c.url.includes('/interrogate'))!;
    assert.equal(req.method, 'POST');
    assert.equal(req.body.image, PNG64);
    assert.equal(req.body.model, 'clip');
    assert.deepEqual(await backend.listSamplers!(), ['Euler a', 'DPM++ 2M Karras']);
    assert.deepEqual(await backend.listUpscalers!(), ['R-ESRGAN 4x+']); // 'None' filtered
  } finally {
    registerPlatformFetch(null);
  }
});

test('a1111 modelDefaults: recommended values from the model list', async () => {
  const captured: Captured[] = [];
  mock((url) => {
    if (url.includes('/sdapi/v1/sd-models')) {
      return [
        {
          title: 'bigModel.safetensors',
          recommendedSampler: { steps: 30, cfg_scale: 5, sampler_name: 'DPM++ 2M' },
          maxSteps: 50,
          maxCfgScale: 12,
        },
      ];
    }
    return {};
  }, captured);
  try {
    const backend = new A1111Backend({ name: 'defaults-a1111', baseUrl: 'http://127.0.0.1:7860', apiKey: '' });
    const d = await backend.modelDefaults!('bigModel.safetensors');
    assert.deepEqual(d, { steps: 30, cfg: 5, sampler: 'DPM++ 2M', maxSteps: 50, maxCfg: 12 });
    assert.equal(await backend.modelDefaults!('unknown-model'), undefined);
  } finally {
    registerPlatformFetch(null);
  }
});

test('comfyui upscale: lanczos workflow without a model, model workflow with one; upscaler list', async () => {
  const captured: Captured[] = [];
  mock((url) => {
    if (url.includes('/upload/image')) return { name: 'up.png' };
    if (url.endsWith('/prompt')) return { prompt_id: 'p1' };
    if (url.includes('/history/p1')) {
      return { p1: { status: { completed: true, status_str: 'success' }, outputs: { save: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } };
    }
    if (url.includes('/view?')) return imageResponse();
    if (url.includes('/object_info/UpscaleModelLoader')) {
      return { UpscaleModelLoader: { input: { required: { model_name: [['4x-UltraSharp.pth']] } } } };
    }
    return {};
  }, captured);
  try {
    const backend = new ComfyBackend({ name: 'up-comfy', baseUrl: 'http://127.0.0.1:8188', apiKey: '' });
    const out = await backend.upscale!(png64(), 2);
    assert.ok(out.blob.size > 0);
    const wf = captured.find((c) => c.url.endsWith('/prompt'))!.body.prompt;
    assert.equal(wf.scale.class_type, 'ImageScaleBy');
    assert.equal(wf.scale.inputs.upscale_method, 'lanczos');
    assert.equal(wf.scale.inputs.scale_by, 2);
    assert.equal(wf.load.inputs.image, 'up.png');

    captured.length = 0;
    await backend.upscale!(png64(), 2, undefined, { model: '4x-UltraSharp.pth' });
    const wf2 = captured.find((c) => c.url.endsWith('/prompt'))!.body.prompt;
    assert.equal(wf2.um.class_type, 'UpscaleModelLoader');
    assert.equal(wf2.um.inputs.model_name, '4x-UltraSharp.pth');
    assert.equal(wf2.up.class_type, 'ImageUpscaleWithModel');

    assert.deepEqual(await backend.listUpscalers!(), ['(lanczos, no model)', '4x-UltraSharp.pth']);
  } finally {
    registerPlatformFetch(null);
  }
});

test('comfyui listSamplers and listModels read object_info', async () => {
  const captured: Captured[] = [];
  mock((url) => {
    if (url.includes('/object_info/KSampler')) return { KSampler: { input: { required: { sampler_name: [['euler', 'dpmpp_2m']] } } } };
    if (url.includes('/object_info/CheckpointLoaderSimple')) return { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['v1-5.safetensors', 'xl.safetensors']] } } } };
    return {};
  }, captured);
  try {
    const backend = new ComfyBackend({ name: 'list-comfy', baseUrl: 'http://127.0.0.1:8188', apiKey: '' });
    assert.deepEqual(await backend.listSamplers!(), ['euler', 'dpmpp_2m']);
    assert.deepEqual(await backend.listModels(), ['v1-5.safetensors', 'xl.safetensors']);
  } finally {
    registerPlatformFetch(null);
  }
});

test('chat_image upscale: POST /images with input reference and declared size mapping', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.endsWith('/images') ? { data: [{ b64_json: PNG_B64, media_type: 'image/png' }] } : {}), captured);
  try {
    const backend = new ChatImageBackend({ name: 'up-chat', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'or-key' });
    await assert.rejects(backend.upscale!(png64(), 2), /Pick an upscale model/);
    await backend.upscale!(png64(), 2, undefined, {
      model: 'some/upscaler',
      info: { id: 'some/upscaler', resolutions: ['2k', '4k'] },
    });
    const req = captured.find((c) => c.url.endsWith('/images'))!;
    assert.equal(req.body.model, 'some/upscaler');
    assert.equal(req.body.prompt, 'upscale this image, keep everything identical');
    assert.ok(String(req.body.input_references[0].image_url.url).startsWith('data:image/png;base64,'));
    // 64px long edge × 2 = 128 → the smallest declared tier (2k) covers it
    assert.equal(req.body.resolution, '2K');
    assert.equal(req.body.size, undefined);
  } finally {
    registerPlatformFetch(null);
  }
});

test('openai images upscale: model required; dataurl style posts to /images/generations', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/images/generations') ? { data: [{ b64_json: PNG_B64 }] } : url.includes('/models') ? { data: [] } : {}), captured);
  try {
    const backend = new OpenAIImagesBackend({ name: 'up-oai', baseUrl: 'https://llm.example.com/v1', apiKey: 'k' });
    await assert.rejects(backend.upscale!(png64(), 2), /Pick an upscale model/);
    const dataurl = new OpenAIImagesBackend({ name: 'up-oai-du', baseUrl: 'https://llm.example.com/v1', apiKey: 'k', extra: { editStyle: 'dataurl' } });
    const out = await dataurl.upscale!(png64(), 2, undefined, { model: 'topaz/upscale', info: { id: 'topaz/upscale', upscaleFactor: { min: 1, max: 4 } } });
    assert.ok(out.blob.size > 0);
    const req = captured.find((c) => c.url.includes('/images/generations'))!;
    assert.equal(req.body.model, 'topaz/upscale');
    assert.equal(req.body.upscale_factor, 2);
    assert.ok(String(req.body.imageDataUrl).startsWith('data:image/png;base64,'));
  } finally {
    registerPlatformFetch(null);
  }
});

test('applyUpscaleSize maps scale onto the declared size controls', () => {
  const body: Record<string, any> = {};
  applyUpscaleSize(body, 3, 1000, { id: 'x', upscaleFactor: { min: 1, max: 4 }, resolutions: ['scale', '2k'] });
  assert.equal(body.upscale_factor, 3);
  assert.equal(body.size, 'scale');

  const numeric: Record<string, any> = {};
  applyUpscaleSize(numeric, 3, 1000, { id: 'x', resolutions: ['1', '2', '4', '8'] });
  assert.equal(numeric.size, '2'); // reduce keeps the first of the equally-close 2 and 4

  const ks: Record<string, any> = {};
  applyUpscaleSize(ks, 2, 1000, { id: 'x', resolutions: ['2k', '4k', '8k'] });
  assert.equal(ks.size, '2k'); // target 2000 → 2k (2048 ≥ 1900)

  const plain: Record<string, any> = {};
  applyUpscaleSize(plain, 2.5, 1000, { id: 'x' });
  assert.equal(plain.upscale_factor, 2.5);

  const fixed: Record<string, any> = {};
  applyUpscaleSize(fixed, 2, 1000, { id: 'x', fixedFactor: 4 });
  assert.deepEqual(fixed, {}); // fixed-factor models take no size control
});
