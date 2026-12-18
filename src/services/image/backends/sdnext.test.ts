import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { SDNextImageBackend } from './sdnext';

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

test('sdnext txt2img: /sdapi/v1/txt2img with A1111 body fields, images answer', async () => {
  const captured: Captured[] = [];
  mockJson((url) => {
    if (url.includes('/sdapi/v1/txt2img')) {
      return { images: [PNG_B64], info: JSON.stringify({ all_seeds: [123] }) };
    }
    return {};
  }, captured);
  try {
    const backend = new SDNextImageBackend({ name: 'SD.Next', baseUrl: 'http://127.0.0.1:7860', apiKey: '' });
    const images = await backend.txt2img({
      prompt: 'a mountain, masterpiece',
      negative: 'blurry',
      width: 1000,
      height: 1000,
      steps: 30,
      model: 'bigModel.safetensors',
      count: 1,
    });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob instanceof Blob);
    assert.ok(images[0].blob.size > 0);
    assert.equal(images[0].seed, 123);

    const req = captured.find((c) => c.url.includes('/txt2img'))!;
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'http://127.0.0.1:7860/sdapi/v1/txt2img');
    assert.equal(req.headers.Authorization, undefined); // local server, no key
    const body = req.body;
    assert.equal(body.prompt, 'a mountain, masterpiece');
    assert.equal(body.negative_prompt, 'blurry');
    assert.equal(body.width, 1000); // rounded to a multiple of 8
    assert.equal(body.height, 1000);
    assert.equal(body.steps, 30);
    assert.deepEqual(body.override_settings, { sd_model_checkpoint: 'bigModel.safetensors' });
    assert.equal(body.batch_size, 1);
  } finally {
    registerPlatformFetch(null);
  }
});

test('sdnext txt2img: user:pass in the key field becomes Basic auth', async () => {
  const captured: Captured[] = [];
  mockJson(() => ({ images: [PNG_B64], info: '{}' }), captured);
  try {
    const backend = new SDNextImageBackend({ name: 'SD.Next', baseUrl: 'http://127.0.0.1:7860', apiKey: 'user:pass' });
    await backend.txt2img({ prompt: 'x', width: 512, height: 512, count: 1 });
    const req = captured.find((c) => c.url.includes('/txt2img'))!;
    assert.equal(req.headers.Authorization, `Basic ${btoa('user:pass')}`);
  } finally {
    registerPlatformFetch(null);
  }
});
