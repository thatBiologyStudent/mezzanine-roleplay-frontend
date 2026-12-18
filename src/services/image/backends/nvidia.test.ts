import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { NvidiaImageBackend } from './nvidia';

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

test('nvidia txt2img: genai URL, Bearer auth, schnell body with snapped size, artifacts answer', async () => {
  const captured: Captured[] = [];
  mockJson(() => ({ artifacts: [{ base64: PNG_B64, finishReason: 'success', seed: 42 }] }), captured);
  try {
    const backend = new NvidiaImageBackend({ name: 'NVIDIA', baseUrl: 'https://ai.api.nvidia.com/v1', apiKey: 'nv-key' });
    const images = await backend.txt2img({
      prompt: 'a forest',
      width: 1000,
      height: 1000,
      model: 'black-forest-labs/flux.1-schnell',
      count: 1,
    });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob instanceof Blob);
    assert.ok(images[0].blob.size > 0);

    const req = captured[0];
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell');
    assert.equal(req.headers.Authorization, 'Bearer nv-key');
    const body = req.body;
    assert.equal(body.prompt, 'a forest');
    assert.equal(body.steps, 4); // schnell is distilled for 1-4 steps
    // 1000x1000 snaps to the closest FLUX size (1024x1024)
    assert.deepEqual([body.width, body.height], [1024, 1024]);
    assert.equal(typeof body.seed, 'number');
  } finally {
    registerPlatformFetch(null);
  }
});

test('nvidia txt2img: a non-success finishReason is an error', async () => {
  const captured: Captured[] = [];
  mockJson(() => ({ artifacts: [{ finishReason: 'content_filter' }] }), captured);
  try {
    const backend = new NvidiaImageBackend({ name: 'NVIDIA', baseUrl: 'https://ai.api.nvidia.com/v1', apiKey: 'k' });
    await assert.rejects(
      backend.txt2img({ prompt: 'x', width: 1024, height: 1024, model: 'black-forest-labs/flux.1-dev', count: 1 }),
      /safety filter/
    );
  } finally {
    registerPlatformFetch(null);
  }
});
