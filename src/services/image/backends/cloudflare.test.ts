import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { CloudflareImageBackend } from './cloudflare';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function mockRouter(handler: (url: string) => { status?: number; json?: unknown; image?: boolean }, captured: Captured[]) {
  registerPlatformFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let body: unknown = undefined;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    captured.push({ url, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body });
    const r = handler(url);
    if (r.image) {
      const bytes = Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0));
      return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as never);
}

test('cloudflare txt2img: account id builds the URL, Bearer auth, flux-1 body, JSON image answer', async () => {
  const captured: Captured[] = [];
  mockRouter(() => ({ json: { result: { image: PNG_B64 } } }), captured);
  try {
    const backend = new CloudflareImageBackend({
      name: 'Cloudflare Workers AI',
      baseUrl: '',
      apiKey: 'cf-token',
      accountId: 'abc123',
    });
    const images = await backend.txt2img({ prompt: 'a castle', width: 1024, height: 1024, model: '@cf/black-forest-labs/flux-1-schnell', count: 1 });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob instanceof Blob);
    assert.ok(images[0].blob.size > 0);

    const req = captured[0];
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'https://api.cloudflare.com/client/v4/accounts/abc123/ai/run/@cf/black-forest-labs/flux-1-schnell');
    assert.equal(req.headers.Authorization, 'Bearer cf-token');
    const body = req.body as Record<string, unknown>;
    assert.equal(body.prompt, 'a castle');
    assert.equal(body.steps, 4); // schnell is distilled for 4 steps
    assert.equal(typeof body.seed, 'number');
  } finally {
    registerPlatformFetch(null);
  }
});

test('cloudflare txt2img: a full .../accounts/<id> base_url works without accountId; sd family sends size and negative', async () => {
  const captured: Captured[] = [];
  mockRouter(() => ({ json: { result: { image: PNG_B64 } } }), captured);
  try {
    const backend = new CloudflareImageBackend({
      name: 'Cloudflare Workers AI',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/xyz789/ai/v1',
      apiKey: 'cf-token',
    });
    await backend.txt2img({
      prompt: 'a dragon',
      negative: 'blurry',
      width: 1000,
      height: 1000,
      steps: 10,
      model: '@cf/stabilityai/stable-diffusion-xl-base-1.0',
      count: 1,
    });
    const req = captured[0];
    assert.equal(req.url, 'https://api.cloudflare.com/client/v4/accounts/xyz789/ai/run/@cf/stabilityai/stable-diffusion-xl-base-1.0');
    const body = req.body as Record<string, unknown>;
    assert.equal(body.width, 1000); // rounded to a multiple of 8
    assert.equal(body.height, 1000);
    assert.equal(body.negative_prompt, 'blurry');
    assert.equal(body.num_steps, 10);
  } finally {
    registerPlatformFetch(null);
  }
});

test('cloudflare txt2img: a raw image answer becomes a Blob', async () => {
  const captured: Captured[] = [];
  mockRouter(() => ({ image: true }), captured);
  try {
    const backend = new CloudflareImageBackend({ name: 'CF', baseUrl: '', apiKey: 'k', accountId: 'a1' });
    const images = await backend.txt2img({ prompt: 'x', width: 512, height: 512, model: '@cf/leonardo/phoenix-1.0', count: 1 });
    assert.equal(images[0].blob.type, 'image/png');
    assert.ok(images[0].blob.size > 0);
  } finally {
    registerPlatformFetch(null);
  }
});
