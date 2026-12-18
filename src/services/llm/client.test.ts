import test from 'node:test';
import assert from 'node:assert/strict';
import { completeTextWithReason, fetchModelCatalog, keepsWording, unwrapMessages } from './client';
import { registerPlatformFetch } from '../platform/http';

test('keepsWording accepts markup changes and rejects rewrites or empty answers', () => {
  const original = '*She walks in.* "Hello," she says. *I hope he notices.*';
  assert.equal(keepsWording(original, 'She walks in. "Hello," she says. *I hope he notices.*'), true);
  assert.equal(keepsWording(original, ''), false);
  assert.equal(keepsWording(original, 'A woman enters and greets him warmly, hoping to be seen.'), false);
  assert.equal(keepsWording(original, 'She walks in.'), false);
});

test('batched answers are matched to their messages by id', () => {
  const raw = '<think>plan</think>\n<message id="2">\nSecond.\n</message>\n<message id="1">First.</message>\n<message id="9">Stray.</message>';
  assert.deepEqual(unwrapMessages(raw, 3), ['First.', 'Second.', null]);
});

// ---- Provider-specific model-list behaviour (Phase 1b) ----

interface Captured {
  url: string;
  headers: Record<string, string>;
}

function mockFetch(handler: (url: string) => unknown, captured: Captured[]) {
  registerPlatformFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    captured.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify(handler(url)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as never);
}

test('Anthropic /models sends x-api-key and anthropic-version alongside Bearer', async () => {
  const captured: Captured[] = [];
  mockFetch(
    () => ({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }] }),
    captured
  );
  try {
    const models = await fetchModelCatalog('https://api.anthropic.com/v1', 'sk-ant-1');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, 'https://api.anthropic.com/v1/models');
    const h = captured[0].headers;
    assert.equal(h.Authorization, 'Bearer sk-ant-1');
    assert.equal(h['x-api-key'], 'sk-ant-1');
    assert.equal(h['anthropic-version'], '2023-06-01');
    // Anthropic's list shape {data:[{id, display_name}]} parses through the shared parser.
    assert.deepEqual(
      models.map((m) => m.id),
      ['claude-sonnet-4-5']
    );
  } finally {
    registerPlatformFetch(null);
  }
});

test('other providers get no Anthropic headers on /models', async () => {
  const captured: Captured[] = [];
  mockFetch(() => ({ data: [{ id: 'gpt-5' }] }), captured);
  try {
    await fetchModelCatalog('https://api.openai.com/v1', 'sk-1');
    const h = captured[0].headers;
    assert.equal(h.Authorization, 'Bearer sk-1');
    assert.equal(h['x-api-key'], undefined);
    assert.equal(h['anthropic-version'], undefined);
  } finally {
    registerPlatformFetch(null);
  }
});

test('Gemini model ids lose their models/ prefix; other hosts keep theirs', async () => {
  const captured: Captured[] = [];
  mockFetch(
    () => ({ data: [{ id: 'models/gemini-2.5-pro' }, { id: 'models/gemini-2.5-flash' }] }),
    captured
  );
  try {
    const models = await fetchModelCatalog('https://generativelanguage.googleapis.com/v1beta/openai', 'k');
    assert.deepEqual(
      models.map((m) => m.id),
      ['gemini-2.5-flash', 'gemini-2.5-pro']
    );
  } finally {
    registerPlatformFetch(null);
  }

  const captured2: Captured[] = [];
  mockFetch(() => ({ data: [{ id: 'models/keep-me' }] }), captured2);
  try {
    const models = await fetchModelCatalog('https://openrouter.ai/api/v1', 'k');
    assert.deepEqual(
      models.map((m) => m.id),
      ['models/keep-me']
    );
  } finally {
    registerPlatformFetch(null);
  }
});

test('an empty key sends no Authorization header (local servers)', async () => {
  const captured: Captured[] = [];
  mockFetch(() => ({ data: [{ id: 'llama3.2' }] }), captured);
  try {
    await fetchModelCatalog('http://localhost:11434/v1', '');
    assert.equal(captured[0].headers.Authorization, undefined);
    assert.ok(!('Authorization' in captured[0].headers), 'no empty Bearer header');
  } finally {
    registerPlatformFetch(null);
  }

  const captured2: Captured[] = [];
  mockFetch(() => ({ choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }] }), captured2);
  try {
    const { text } = await completeTextWithReason({
      baseUrl: 'http://localhost:1234/v1',
      apiKey: '   ',
      model: 'local-model',
      messages: [{ role: 'user', content: 'hello' }],
    });
    assert.equal(text, 'hi');
    assert.equal(captured2[0].headers.Authorization, undefined);
  } finally {
    registerPlatformFetch(null);
  }
});
