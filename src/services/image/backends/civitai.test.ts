import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { CivitaiImageBackend } from './civitai';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function mockRouter(handler: (url: string) => Response, captured: Captured[]) {
  registerPlatformFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    captured.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });
    return handler(url);
  }) as never);
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

test('civitai txt2img: free-tier check, workflow POST with AIR input, image URL download', async () => {
  const captured: Captured[] = [];
  mockRouter((url) => {
    if (url.includes('/v2/consumer/free-tier')) return json({ enabled: true, models: [{ airs: ['urn:air:sdxl:checkpoint:civitai:101055@128078'], remaining: 10 }] });
    if (url.includes('/v2/consumer/workflows?wait=55')) {
      return json({
        id: 'wf-1',
        status: 'succeeded',
        steps: [{ status: 'succeeded', output: { images: [{ url: 'https://img.civitai.test/x.png' }] } }],
      });
    }
    if (url === 'https://img.civitai.test/x.png') {
      const bytes = Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0));
      return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return json({}, 404);
  }, captured);
  try {
    const backend = new CivitaiImageBackend({ name: 'Civitai', baseUrl: 'https://orchestration.civitai.com', apiKey: 'cv-key' });
    const images = await backend.txt2img({
      prompt: 'a castle, masterpiece',
      negative: 'blurry',
      width: 1024,
      height: 1024,
      steps: 25,
      model: 'urn:air:sdxl:checkpoint:civitai:101055@128078',
      count: 1,
    });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob instanceof Blob);
    assert.ok(images[0].blob.size > 0);

    const post = captured.find((c) => c.url.includes('/workflows?wait=55'))!;
    assert.equal(post.method, 'POST');
    assert.equal(post.headers.Authorization, 'Bearer cv-key');
    const body = post.body as { steps: { $type: string; input: Record<string, unknown> }[]; tier?: string };
    const input = body.steps[0].input;
    assert.equal(body.steps[0].$type, 'imageGen');
    assert.equal(input.engine, 'comfy');
    assert.equal(input.ecosystem, 'sdxl');
    assert.equal(input.operation, 'createImage');
    assert.equal(input.checkpointModel, 'urn:air:sdxl:checkpoint:civitai:101055@128078');
    assert.equal(input.prompt, 'a castle, masterpiece');
    assert.equal(input.negativePrompt, 'blurry');
    assert.equal(input.steps, 25);
    assert.equal(body.tier, 'free'); // the AIR is on the free tier

    // the finished image was downloaded from the returned URL
    assert.ok(captured.some((c) => c.url === 'https://img.civitai.test/x.png'));
  } finally {
    registerPlatformFetch(null);
  }
});

test('civitai txt2img: a non-AIR model name is rejected with a helpful error', async () => {
  const captured: Captured[] = [];
  mockRouter(() => json({}), captured);
  try {
    const backend = new CivitaiImageBackend({ name: 'Civitai', baseUrl: 'https://orchestration.civitai.com', apiKey: 'k' });
    await assert.rejects(
      backend.txt2img({ prompt: 'x', width: 512, height: 512, model: 'not-an-air', count: 1 }),
      /not a CivitAI AIR/
    );
  } finally {
    registerPlatformFetch(null);
  }
});
