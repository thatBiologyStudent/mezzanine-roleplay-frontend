import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { A1111Backend } from './a1111';
import { ChatImageBackend } from './chatImage';
import { CivitaiImageBackend } from './civitai';
import { CloudflareImageBackend } from './cloudflare';
import { ComfyBackend } from './comfy';
import { GeminiImageBackend } from './gemini';
import { NvidiaImageBackend } from './nvidia';
import { OpenAIImagesBackend } from './openaiImages';
import { SogniBackend } from './sogni';
import { base64ToBlob } from './types';

/** Real test images (generated with PIL): 64×64 red PNG, 64×64 half-white mask PNG, 32×32 JPEG. */
const PNG64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAf0lEQVR4nNXOQREAIAzAsFIh8y8FWYjgsWsU5NwZyiRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4twO/HpDdQGEAC7yUgAAAABJRU5ErkJggg==';
const MASK64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAgUlEQVR4nNXOgQkAIBCAQN/9d/6GiAhvAHF2l5dm5mlf4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iRO4iTO3wO3DgJTA4CtJKW2AAAAAElFTkSuQmCC';
const JPG32 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAgACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDxaiiiv2E88KKKKACiiigAooooA//Z';
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const png64 = () => base64ToBlob(PNG64, 'image/png');
const mask64 = () => base64ToBlob(MASK64, 'image/png');
const jpg32 = () => base64ToBlob(JPG32, 'image/jpeg');

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

/** Mock platformFetch; `handler` answers per URL. Bodies: JSON parsed, FormData kept as-is. */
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
  new Response(base64ToBlob(PNG_B64, 'image/png'), { status: 200, headers: { 'content-type': 'image/png' } });

test('a1111 img2img: init_images, denoising_strength, mask fields, size from the image', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/sdapi/v1/img2img') ? { images: [PNG_B64], info: '{"all_seeds":[7]}' } : {}), captured);
  try {
    const backend = new A1111Backend({ name: 'i2i-a1111', baseUrl: 'http://127.0.0.1:7860', apiKey: '' });
    const out = await backend.img2img({
      prompt: 'a castle',
      image: png64(),
      mask: mask64(),
      denoise: 0.4,
      width: 999,
      height: 999,
      count: 1,
    });
    assert.equal(out.length, 1);
    assert.equal(out[0].seed, 7);
    const req = captured.find((c) => c.url.includes('/img2img'))!;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'http://127.0.0.1:7860/sdapi/v1/img2img');
    const body = req.body;
    assert.equal(body.prompt, 'a castle');
    assert.equal(body.denoising_strength, 0.4);
    assert.equal(body.width, 64); // from the image, not the requested 999
    assert.equal(body.height, 64);
    assert.equal(body.init_images.length, 1);
    assert.equal(body.init_images[0], PNG64); // PNG passthrough, no re-encode
    assert.equal(body.mask, MASK64);
    assert.equal(body.mask_blur, 4);
    assert.equal(body.inpainting_fill, 1);
    assert.equal(body.inpaint_full_res, true);
    assert.equal(body.inpainting_mask_invert, 0);
  } finally {
    registerPlatformFetch(null);
  }
});

test('a1111 img2img reference mode: requested size wins, extra references go along', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/sdapi/v1/img2img') ? { images: [PNG_B64], info: '{}' } : {}), captured);
  try {
    const backend = new A1111Backend({ name: 'i2i-a1111-ref', baseUrl: 'http://127.0.0.1:7860', apiKey: '' });
    await backend.img2img({
      prompt: 'same character, new pose',
      image: png64(),
      references: [png64()],
      reference: true,
      denoise: 0.5,
      width: 512,
      height: 768,
      count: 1,
    });
    const body = captured.find((c) => c.url.includes('/img2img'))!.body;
    assert.equal(body.width, 512);
    assert.equal(body.height, 768);
    assert.equal(body.init_images.length, 2);
    assert.equal(body.mask, undefined);
  } finally {
    registerPlatformFetch(null);
  }
});

test('cloudflare img2img: sd family sends image_b64 + strength; mask and flux1 refused', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/ai/run/') ? { result: { image: PNG_B64 } } : {}), captured);
  try {
    const backend = new CloudflareImageBackend({
      name: 'i2i-cf',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acc1',
      apiKey: 'cf-key',
    });
    await backend.img2img({
      prompt: 'make it night',
      image: png64(),
      denoise: 0.3,
      width: 1024,
      height: 1024,
      model: '@cf/stabilityai/stable-diffusion-xl-base-1.0',
      count: 1,
    });
    const req = captured.find((c) => c.url.includes('/ai/run/'))!;
    assert.equal(req.url, 'https://api.cloudflare.com/client/v4/accounts/acc1/ai/run/@cf/stabilityai/stable-diffusion-xl-base-1.0');
    assert.equal(req.headers.Authorization, 'Bearer cf-key');
    assert.equal(req.body.image_b64, PNG64);
    assert.equal(req.body.strength, 0.3);

    // flux2 takes the source as multipart input_image_0
    captured.length = 0;
    await backend.img2img({
      prompt: 'make it night',
      image: png64(),
      denoise: 0.5,
      width: 1024,
      height: 1024,
      model: '@cf/black-forest-labs/flux-2-dev',
      count: 1,
    });
    const form = captured.find((c) => c.url.includes('flux-2-dev'))!.body as FormData;
    assert.ok(form instanceof FormData);
    assert.ok(form.get('input_image_0'));

    await assert.rejects(
      backend.img2img({ prompt: 'x', image: png64(), mask: mask64(), denoise: 0.5, width: 512, height: 512, model: '@cf/black-forest-labs/flux-2-dev', count: 1 }),
      /masked inpainting is not supported/
    );
    await assert.rejects(
      backend.img2img({ prompt: 'x', image: png64(), denoise: 0.5, width: 512, height: 512, model: '@cf/black-forest-labs/flux-1-schnell', count: 1 }),
      /can only create images from text/
    );
  } finally {
    registerPlatformFetch(null);
  }
});

test('nvidia img2img: Kontext body with the source as a small data URL', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/genai/') ? { artifacts: [{ base64: PNG_B64, finishReason: 'success' }] } : {}), captured);
  try {
    const backend = new NvidiaImageBackend({ name: 'i2i-nv', baseUrl: 'https://ai.api.nvidia.com/v1', apiKey: 'nv-key' });
    await backend.img2img({ prompt: 'turn him into a woman', image: jpg32(), denoise: 0.5, width: 1024, height: 1024, count: 1 });
    const req = captured.find((c) => c.url.includes('/genai/'))!;
    assert.equal(req.url, 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-kontext-dev');
    assert.equal(req.body.prompt, 'turn him into a woman');
    assert.ok(String(req.body.image).startsWith('data:image/jpeg;base64,'));
    assert.equal(req.body.aspect_ratio, 'match_input_image');
    assert.equal(req.body.steps, 30);
    await assert.rejects(
      backend.img2img({ prompt: 'x', image: jpg32(), mask: mask64(), denoise: 0.5, width: 512, height: 512, count: 1 }),
      /masked inpainting is not supported/
    );
  } finally {
    registerPlatformFetch(null);
  }
});

test('civitai img2img: createVariant with the source as data URL + strength', async () => {
  const captured: Captured[] = [];
  mock((url, init) => {
    if (url.includes('/v2/consumer/workflows?wait=55')) {
      return {
        id: 'wf1',
        status: 'succeeded',
        steps: [{ status: 'succeeded', output: { images: [{ url: 'https://cdn.civitai.com/out.png' }] } }],
      };
    }
    if (url.includes('cdn.civitai.com')) return imageResponse();
    return {};
  }, captured);
  try {
    const backend = new CivitaiImageBackend({ name: 'i2i-civ', baseUrl: 'https://orchestration.civitai.com', apiKey: 'civ-key' });
    const out = await backend.img2img({
      prompt: 'add a hat',
      image: png64(),
      denoise: 0.25,
      width: 1024,
      height: 1024,
      model: 'urn:air:sdxl:checkpoint:civitai:101055@128078',
      count: 1,
    });
    assert.equal(out.length, 1);
    const req = captured.find((c) => c.url.includes('workflows?wait=55'))!;
    const input = req.body.steps[0].input;
    assert.equal(input.operation, 'createVariant');
    assert.ok(String(input.image).startsWith('data:image/png;base64,'));
    assert.equal(input.strength, 0.25);
    assert.equal(input.checkpointModel, 'urn:air:sdxl:checkpoint:civitai:101055@128078');
    await assert.rejects(
      backend.img2img({ prompt: 'x', image: png64(), mask: mask64(), denoise: 0.5, width: 512, height: 512, count: 1 }),
      /masked inpainting is not supported/
    );
  } finally {
    registerPlatformFetch(null);
  }
});

test('gemini img2img: inline source + mask parts with the mask hint in the prompt', async () => {
  const captured: Captured[] = [];
  mock((url) =>
    url.includes(':generateContent')
      ? { candidates: [{ content: { parts: [{ inlineData: { data: PNG_B64, mimeType: 'image/png' } }] } }] }
      : {},
    captured
  );
  try {
    const backend = new GeminiImageBackend({ name: 'i2i-gem', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'g-key' });
    await backend.img2img({
      prompt: 'change the background',
      image: jpg32(),
      mask: mask64(),
      denoise: 0.5,
      width: 1024,
      height: 1024,
      model: 'gemini-2.5-flash-image',
      count: 1,
    });
    const req = captured.find((c) => c.url.includes(':generateContent'))!;
    assert.equal(req.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent');
    assert.equal(req.headers['x-goog-api-key'], 'g-key');
    const parts = req.body.contents[0].parts;
    assert.equal(parts[0].inlineData.mimeType, 'image/jpeg');
    assert.ok(parts[0].inlineData.data.length > 100);
    assert.equal(parts[1].inlineData.mimeType, 'image/png');
    assert.equal(parts[1].inlineData.data, MASK64);
    assert.ok(parts[2].text.startsWith('change the background'));
    assert.ok(parts[2].text.includes('The second image is a mask'));
    await assert.rejects(
      backend.img2img({ prompt: 'x', image: jpg32(), denoise: 0.5, width: 512, height: 512, model: 'imagen-3.0-generate-002', count: 1 }),
      /Imagen models only generate from text/
    );
  } finally {
    registerPlatformFetch(null);
  }
});

test('chat_image img2img: input references + mask hint via POST /images', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.endsWith('/images') ? { data: [{ b64_json: PNG_B64, media_type: 'image/png' }] } : {}), captured);
  try {
    const backend = new ChatImageBackend({ name: 'i2i-chat', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'or-key' });
    await backend.img2img({
      prompt: 'make it snowy',
      image: jpg32(),
      mask: mask64(),
      denoise: 0.5,
      width: 1024,
      height: 1024,
      model: 'some/image-model',
      count: 1,
    });
    const req = captured.find((c) => c.url.endsWith('/images'))!;
    assert.equal(req.url, 'https://openrouter.ai/api/v1/images');
    assert.equal(req.headers.Authorization, 'Bearer or-key');
    assert.equal(req.body.model, 'some/image-model');
    assert.equal(req.body.input_references.length, 2);
    assert.ok(String(req.body.input_references[0].image_url.url).startsWith('data:image/jpeg;base64,'));
    assert.ok(String(req.body.input_references[1].image_url.url).startsWith('data:image/png;base64,'));
    assert.ok(req.body.prompt.includes('The second image is a mask'));
  } finally {
    registerPlatformFetch(null);
  }
});

test('sogni img2img: upload flow then edit_image with media_references', async () => {
  const captured: Captured[] = [];
  mock((url, init) => {
    if (url.includes('/v1/image/uploadUrl')) return { data: { uploadUrl: 'https://storage.sogni.example/up' } };
    if (url.includes('/v1/image/downloadUrl')) return { data: { downloadUrl: 'https://cdn.sogni.example/src1.png' } };
    if (url === 'https://storage.sogni.example/up') return new Response('ok', { status: 200 });
    if (url.includes('/v1/creative-agent/workflows') && init?.method === 'POST') {
      return { data: { workflow: { workflowId: 'wf-1', status: 'completed', artifacts: [{ url: 'https://cdn.sogni.example/out.png' }] } } };
    }
    if (url === 'https://cdn.sogni.example/out.png') return imageResponse();
    return {};
  }, captured);
  try {
    const backend = new SogniBackend({ name: 'i2i-sogni', baseUrl: 'https://api.sogni.ai/v1', apiKey: 'sogni-key' });
    const out = await backend.img2img({
      prompt: 'same woman, smiling',
      image: png64(),
      denoise: 0.5,
      width: 1024,
      height: 1024,
      model: 'qwen-lightning',
      count: 1,
    });
    assert.equal(out.length, 1);
    // the source was uploaded (signed PUT) before the workflow started
    const put = captured.find((c) => c.url === 'https://storage.sogni.example/up');
    assert.equal(put?.method, 'PUT');
    const req = captured.find((c) => c.url.includes('/v1/creative-agent/workflows') && c.method === 'POST')!;
    assert.equal(req.url, 'https://api.sogni.ai/v1/creative-agent/workflows'); // /v1 normalised, not doubled
    assert.equal(req.headers.Authorization, 'Bearer sogni-key');
    assert.equal(req.body.app_source, 'mezzanine');
    assert.equal(req.body.token_type, 'auto');
    assert.equal(req.body.safe_content_filter, true);
    const step = req.body.input.steps[0];
    assert.equal(step.toolName, 'edit_image');
    assert.equal(step.arguments.model, 'qwen-lightning');
    assert.equal(step.arguments.sourceImageIndex, -1);
    assert.deepEqual(req.body.media_references, [{ kind: 'image', url: 'https://cdn.sogni.example/src1.png' }]);
  } finally {
    registerPlatformFetch(null);
  }
});

test('sogni img2img on a base model: generate_image with starting_image_strength', async () => {
  const captured: Captured[] = [];
  mock((url, init) => {
    if (url.includes('/v1/image/uploadUrl')) return { data: { uploadUrl: 'https://storage.sogni.example/up2' } };
    if (url.includes('/v1/image/downloadUrl')) return { data: { downloadUrl: 'https://cdn.sogni.example/src2.png' } };
    if (url === 'https://storage.sogni.example/up2') return new Response('ok', { status: 200 });
    if (url.includes('/v1/creative-agent/workflows') && init?.method === 'POST') {
      return { data: { workflow: { workflowId: 'wf-2', status: 'completed', artifacts: [{ url: 'https://cdn.sogni.example/out2.png' }] } } };
    }
    if (url === 'https://cdn.sogni.example/out2.png') return imageResponse();
    return {};
  }, captured);
  try {
    const backend = new SogniBackend({ name: 'i2i-sogni2', baseUrl: 'https://api.sogni.ai', apiKey: 'sogni-key' });
    await backend.img2img({
      prompt: 'oil painting style',
      image: png64(),
      denoise: 0.25,
      width: 1024,
      height: 1024,
      model: 'z-turbo',
      count: 1,
    });
    const req = captured.find((c) => c.url.includes('/v1/creative-agent/workflows') && c.method === 'POST')!;
    const step = req.body.input.steps[0];
    assert.equal(step.toolName, 'generate_image');
    assert.equal(step.arguments.starting_image_strength, 0.75); // keep = 1 - denoise
    assert.equal(step.arguments.sourceImageIndex, -1);
    await assert.rejects(
      backend.img2img({ prompt: 'x', image: png64(), mask: mask64(), denoise: 0.5, width: 512, height: 512, count: 1 }),
      /masked inpainting is not supported/
    );
  } finally {
    registerPlatformFetch(null);
  }
});

test('openai images img2img: multipart edit with size from the image; reference mode sends image[]', async () => {
  const captured: Captured[] = [];
  mock((url) => (url.includes('/images/edits') || url.includes('/images/generations') ? { data: [{ b64_json: PNG_B64 }] } : url.includes('/models') ? { data: [] } : {}), captured);
  try {
    // compatible provider (not official): field name 'image', response_format sent
    const backend = new OpenAIImagesBackend({ name: 'i2i-oai', baseUrl: 'https://llm.example.com/v1', apiKey: 'k', model: 'flux-pro' });
    await backend.img2img({ prompt: 'add a hat', image: png64(), denoise: 0.5, width: 999, height: 999, count: 1 });
    const req = captured.find((c) => c.url.includes('/images/edits'))!;
    assert.equal(req.url, 'https://llm.example.com/v1/images/edits');
    const form = req.body as FormData;
    assert.ok(form instanceof FormData);
    assert.equal(form.get('model'), 'flux-pro');
    assert.equal(form.get('prompt'), 'add a hat');
    assert.equal(form.get('size'), '64x64'); // from the image, not the requested 999
    assert.equal(form.get('response_format'), 'b64_json');
    assert.ok(form.get('image'));

    // official OpenAI, reference mode: image[] fields, requested size, no response_format
    captured.length = 0;
    const official = new OpenAIImagesBackend({ name: 'i2i-oai-off', baseUrl: 'https://api.openai.com/v1', apiKey: 'k' });
    await official.img2img({
      prompt: 'same person, laughing',
      image: png64(),
      references: [png64()],
      reference: true,
      denoise: 0.5,
      width: 1024,
      height: 1024,
      count: 1,
    });
    const req2 = captured.find((c) => c.url.includes('/images/edits'))!;
    const form2 = req2.body as FormData;
    assert.equal(form2.get('model'), 'gpt-image-1'); // official default
    assert.equal(form2.get('size'), '1024x1024'); // requested size wins in reference mode
    assert.equal(form2.get('response_format'), null); // not sent for official gpt-image
    assert.equal((form2.getAll('image[]') as unknown[]).length, 2);
  } finally {
    registerPlatformFetch(null);
  }
});

test('comfyui img2img: upload then the IMG2IMG workflow; mask switches to INPAINT', async () => {
  const captured: Captured[] = [];
  mock((url, init) => {
    if (url.includes('/upload/image')) return { name: 'src.png' };
    if (url.endsWith('/prompt')) return { prompt_id: 'p1' };
    if (url.includes('/history/p1')) {
      return { p1: { status: { completed: true, status_str: 'success' }, outputs: { save: { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } };
    }
    if (url.includes('/view?')) return imageResponse();
    return {};
  }, captured);
  try {
    const backend = new ComfyBackend({ name: 'i2i-comfy', baseUrl: 'http://127.0.0.1:8188', apiKey: '', model: 'v1-5.safetensors' });
    const out = await backend.img2img({ prompt: 'a castle', image: png64(), denoise: 0.35, width: 512, height: 512, count: 1 });
    assert.equal(out.length, 1);
    const promptReq = captured.find((c) => c.url.endsWith('/prompt'))!;
    const wf = promptReq.body.prompt;
    assert.equal(wf.load.class_type, 'LoadImage');
    assert.equal(wf.load.inputs.image, 'src.png');
    assert.equal(wf.sampler.inputs.denoise, 0.35);
    assert.equal(wf.latent.class_type, 'RepeatLatentBatch');
    assert.equal(wf.ckpt.inputs.ckpt_name, 'v1-5.safetensors');
    assert.equal(wf.pos.inputs.text, 'a castle');

    // with a mask: second upload + the INPAINT workflow nodes
    captured.length = 0;
    await backend.img2img({ prompt: 'fix the wall', image: png64(), mask: mask64(), denoise: 0.5, width: 512, height: 512, count: 1 });
    const uploads = captured.filter((c) => c.url.includes('/upload/image'));
    assert.equal(uploads.length, 2);
    const wf2 = captured.find((c) => c.url.endsWith('/prompt'))!.body.prompt;
    assert.equal(wf2.maskload.class_type, 'LoadImageMask');
    assert.equal(wf2.noisemask.class_type, 'SetLatentNoiseMask');
    assert.equal(wf2.grow.class_type, 'GrowMask');
  } finally {
    registerPlatformFetch(null);
  }
});
