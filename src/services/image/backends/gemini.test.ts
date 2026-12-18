import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { GeminiImageBackend } from './gemini';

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

test('gemini txt2img: generateContent URL, x-goog-api-key header, inlineData answer', async () => {
  const captured: Captured[] = [];
  mockJson(() => ({
    candidates: [{ content: { parts: [{ inlineData: { data: PNG_B64, mimeType: 'image/png' } }] } }],
  }), captured);
  try {
    const backend = new GeminiImageBackend({ name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'g-key' });
    const images = await backend.txt2img({ prompt: 'a harbor', width: 1024, height: 1024, model: 'gemini-2.5-flash-image', count: 1 });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob instanceof Blob);
    assert.equal(images[0].blob.type, 'image/png');
    assert.ok(images[0].blob.size > 0);

    const req = captured[0];
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent');
    assert.equal(req.headers['x-goog-api-key'], 'g-key');
    const body = req.body as {
      contents: { role: string; parts: { text: string }[] }[];
      generationConfig: { responseModalities: string[]; imageConfig: { aspectRatio: string } };
    };
    assert.equal(body.contents[0].parts[0].text, 'a harbor');
    assert.deepEqual(body.generationConfig.responseModalities, ['TEXT', 'IMAGE']);
    assert.equal(body.generationConfig.imageConfig.aspectRatio, '1:1');
  } finally {
    registerPlatformFetch(null);
  }
});

test('gemini txt2img: imagen models go through :predict', async () => {
  const captured: Captured[] = [];
  mockJson(() => ({ predictions: [{ bytesBase64Encoded: PNG_B64, mimeType: 'image/png' }] }), captured);
  try {
    const backend = new GeminiImageBackend({ name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'g-key' });
    const images = await backend.txt2img({ prompt: 'a desert', width: 1024, height: 1024, model: 'imagen-4.0-generate-001', count: 1 });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob.size > 0);
    assert.equal(captured[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict');
    const body = captured[0].body as { instances: { prompt: string }[]; parameters: { sampleCount: number } };
    assert.equal(body.instances[0].prompt, 'a desert');
    assert.equal(body.parameters.sampleCount, 1);
  } finally {
    registerPlatformFetch(null);
  }
});
