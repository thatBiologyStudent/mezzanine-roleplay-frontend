import test from 'node:test';
import assert from 'node:assert/strict';
import { registerPlatformFetch } from '../../platform/http';
import { ChatImageBackend } from './chatImage';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** Router mock: handler returns a Response for the URL. */
function mockRouter(handler: (url: string, init?: RequestInit) => Response, captured: Captured[]) {
  registerPlatformFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    captured.push({
      url,
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });
    return handler(url, init);
  }) as never);
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

test('chat_image txt2img: dedicated POST /images with b64_json answer', async () => {
  const captured: Captured[] = [];
  mockRouter(() => json({ data: [{ b64_json: PNG_B64, media_type: 'image/png' }] }), captured);
  try {
    const backend = new ChatImageBackend({ name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'or-key' });
    const images = await backend.txt2img({ prompt: 'a tavern', width: 1024, height: 1024, model: 'google/gemini-2.5-flash-image', count: 1 });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob instanceof Blob);
    assert.ok(images[0].blob.size > 0);

    const req = captured[0];
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'https://openrouter.ai/api/v1/images');
    assert.equal(req.headers.Authorization, 'Bearer or-key');
    const body = req.body;
    assert.equal(body.model, 'google/gemini-2.5-flash-image');
    assert.equal(body.prompt, 'a tavern');
    assert.equal(body.aspect_ratio, '1:1');
    assert.equal(body.n, 1);
  } finally {
    registerPlatformFetch(null);
  }
});

test('chat_image txt2img: 404 on /images falls back to chat completions with a data-URL image', async () => {
  const captured: Captured[] = [];
  mockRouter((url) => {
    if (url.endsWith('/images')) return json({ error: 'not found' }, 404);
    return json({
      choices: [
        {
          message: {
            role: 'assistant',
            content: '',
            images: [{ image_url: { url: `data:image/png;base64,${PNG_B64}` } }],
          },
        },
      ],
    });
  }, captured);
  try {
    const backend = new ChatImageBackend({ name: 'NanoGPT', baseUrl: 'https://nano-gpt.com/api/v1', apiKey: 'ng-key' });
    const images = await backend.txt2img({ prompt: 'a ship', width: 1024, height: 1024, model: 'some-image-model', count: 1 });
    assert.equal(images.length, 1);
    assert.ok(images[0].blob instanceof Blob);
    assert.equal(images[0].blob.type, 'image/png');
    assert.ok(images[0].blob.size > 0);

    assert.equal(captured.length, 2);
    const chat = captured[1];
    assert.equal(chat.url, 'https://nano-gpt.com/api/v1/chat/completions');
    assert.equal(chat.method, 'POST');
    const body = chat.body as { model: string; modalities: string[]; messages: unknown[] };
    assert.equal(body.model, 'some-image-model');
    assert.deepEqual(body.modalities, ['image', 'text']);
  } finally {
    registerPlatformFetch(null);
  }
});
