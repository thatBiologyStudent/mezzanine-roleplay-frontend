import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../../db';
import type { AppSettings, TextConnection } from '../../types';
import { registerPlatformFetch } from '../platform/http';
import {
  chatWithTools,
  listTextConnectionsForAddons,
  resolveTextTarget,
  type LLMMessage,
  type ToolChatRequest,
} from './toolChat';

// ---- Mock helpers (client.test.ts style) ----

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: any;
}

function conn(overrides: Partial<TextConnection> = {}): TextConnection {
  return {
    id: 'c1',
    name: 'Test connection',
    preset: 'custom',
    base_url: 'https://llm.example.com/v1',
    api_key: 'sk-test',
    ...overrides,
  };
}

function req(overrides: Partial<ToolChatRequest> = {}): ToolChatRequest {
  return {
    connection: conn(),
    model: 'test-model',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    ...overrides,
  };
}

/** SSE response from raw `data:` payloads (objects are JSON-stringified). */
function sseResponse(payloads: (object | string)[], status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const p of payloads) {
        const data = typeof p === 'string' ? p : JSON.stringify(p);
        controller.enqueue(enc.encode(`data: ${data}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } });
}

function mockCapture(handler: (captured: Captured) => Response, captured: Captured[]) {
  registerPlatformFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
    const c: Captured = {
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    captured.push(c);
    return handler(c);
  }) as never);
}

const textChunk = (text: string) => ({ choices: [{ delta: { content: text } }] });

// ---- OpenAI-compatible path ----

test('request body carries tools, image parts and tool results (OpenAI wire)', async () => {
  const captured: Captured[] = [];
  mockCapture(() => sseResponse([textChunk('Sunny.'), { choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]']), captured);
  try {
    const messages: LLMMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look at this' },
          { type: 'image', dataUrl: 'data:image/png;base64,AAAA' },
        ],
      },
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'get_weather', args: { city: 'Paris' } }] },
      {
        role: 'tool',
        results: [{ callId: 'call_1', name: 'get_weather', content: 'sunny', images: ['data:image/png;base64,BBBB'] }],
      },
    ];
    const result = await chatWithTools(
      req({
        messages,
        system: 'You are helpful.',
        tools: [{ name: 'get_weather', description: 'Get weather', parameters: { type: 'object' } }],
        toolChoice: 'auto',
        temperature: 0.5,
        maxTokens: 100,
      })
    );
    assert.equal(result.text, 'Sunny.');
    assert.equal(captured.length, 1);
    const c = captured[0];
    assert.equal(c.url, 'https://llm.example.com/v1/chat/completions');
    assert.equal(c.headers.Authorization, 'Bearer sk-test');
    const b = c.body;
    assert.equal(b.model, 'test-model');
    assert.equal(b.stream, true);
    assert.equal(b.temperature, 0.5);
    assert.equal(b.max_tokens, 100);
    assert.equal(b.tool_choice, 'auto');
    assert.deepEqual(b.tools, [
      { type: 'function', function: { name: 'get_weather', description: 'Get weather', parameters: { type: 'object' } } },
    ]);
    // stream_options only for api.openai.com
    assert.equal(b.stream_options, undefined);
    const m = b.messages;
    assert.deepEqual(m[0], { role: 'system', content: 'You are helpful.' });
    assert.deepEqual(m[1], {
      role: 'user',
      content: [
        { type: 'text', text: 'Look at this' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ],
    });
    assert.equal(m[2].role, 'assistant');
    assert.equal(m[2].content, null);
    assert.deepEqual(m[2].tool_calls, [
      { id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } },
    ]);
    assert.deepEqual(m[3], { role: 'tool', tool_call_id: 'call_1', content: 'sunny' });
    // Tool-result images go back as a user turn (Chat Completions tool messages are text-only)
    assert.equal(m[4].role, 'user');
    assert.equal(m[4].content[0].type, 'text');
    assert.match(m[4].content[0].text, /images produced by your tool call/);
    assert.deepEqual(m[4].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } });
  } finally {
    registerPlatformFetch(null);
  }
});

test('streamed tool-call deltas split across chunks assemble, including two parallel calls', async () => {
  const captured: Captured[] = [];
  mockCapture(
    () =>
      sseResponse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'get_', arguments: '' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'weather', arguments: '{"ci' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_b', function: { name: 'get_time', arguments: '{"tz":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"Paris"}' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '"UTC"}' } }] } }] },
        // Malformed argument JSON must not throw (Alembic keeps the raw string)
        { choices: [{ delta: { tool_calls: [{ index: 2, id: 'call_c', function: { name: 'broken', arguments: 'not json' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]),
    captured
  );
  try {
    const result = await chatWithTools(req({ tools: [{ name: 'x', description: 'x', parameters: {} }] }));
    assert.equal(result.text, '');
    assert.equal(result.finishReason, 'tool_calls');
    assert.equal(result.toolCalls.length, 3);
    assert.deepEqual(result.toolCalls[0], { id: 'call_a', name: 'get_weather', args: { city: 'Paris' } });
    assert.deepEqual(result.toolCalls[1], { id: 'call_b', name: 'get_time', args: { tz: 'UTC' } });
    assert.deepEqual(result.toolCalls[2], { id: 'call_c', name: 'broken', args: { _raw: 'not json' } });
  } finally {
    registerPlatformFetch(null);
  }
});

test('plain text streams through onText; reasoning stays out of the answer; usage is read', async () => {
  const captured: Captured[] = [];
  mockCapture(
    () =>
      sseResponse([
        textChunk('<think>secret plan</think>'),
        { choices: [{ delta: { reasoning_content: 'hidden reasoning', content: 'Hel' } }] },
        textChunk('lo '),
        textChunk('world'),
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
        '[DONE]',
      ]),
    captured
  );
  try {
    const deltas: string[] = [];
    const result = await chatWithTools(
      req({ connection: conn({ base_url: 'https://api.openai.com/v1' }), onText: (d) => deltas.push(d) })
    );
    // onText sees the raw stream; the returned text has <think> blocks stripped and no reasoning_content
    assert.deepEqual(deltas, ['<think>secret plan</think>', 'Hel', 'lo ', 'world']);
    assert.equal(result.text, 'Hello world');
    assert.equal(result.finishReason, 'stop');
    assert.deepEqual(result.usage, { prompt_tokens: 10, completion_tokens: 5 });
    // OpenAI only reports usage in a stream when asked
    assert.deepEqual(captured[0].body.stream_options, { include_usage: true });
  } finally {
    registerPlatformFetch(null);
  }
});

test('abort reaches the request and the stream', async () => {
  const holder: { c: ReadableStreamDefaultController<Uint8Array> | null } = { c: null };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      holder.c = c;
    },
  });
  let sawSignal = false;
  registerPlatformFetch((async (_input: RequestInfo | URL, init?: RequestInit) => {
    sawSignal = Boolean(init?.signal);
    const onAbort = () => {
      holder.c?.error(new DOMException('The operation was aborted.', 'AbortError'));
    };
    if (init?.signal?.aborted) onAbort();
    else init?.signal?.addEventListener('abort', onAbort);
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  }) as never);
  try {
    const ac = new AbortController();
    const pending = chatWithTools(req({ signal: ac.signal }));
    // Let the request leave the per-host queue and the stream reader attach first.
    await new Promise((r) => setTimeout(r, 20));
    holder.c?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(textChunk('Hel'))}\n\n`));
    ac.abort();
    await assert.rejects(pending, (err: Error) => err.name === 'AbortError');
    assert.equal(sawSignal, true);
  } finally {
    registerPlatformFetch(null);
  }
});

test('a provider error surfaces readable', async () => {
  const captured: Captured[] = [];
  mockCapture(
    () =>
      new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    captured
  );
  try {
    await assert.rejects(chatWithTools(req()), /LLM request failed \(401\): Incorrect API key provided/);
  } finally {
    registerPlatformFetch(null);
  }
});

test('missing base URL or model fails with a clear error before any request', async () => {
  const captured: Captured[] = [];
  mockCapture(() => sseResponse(['[DONE]']), captured);
  try {
    await assert.rejects(chatWithTools(req({ connection: conn({ base_url: '' }) })), /No base URL/);
    await assert.rejects(chatWithTools(req({ model: ' ' })), /No model chosen/);
    assert.equal(captured.length, 0);
  } finally {
    registerPlatformFetch(null);
  }
});

// ---- Native Anthropic path ----

test('Anthropic connections use the native Messages API with x-api-key headers', async () => {
  const captured: Captured[] = [];
  mockCapture(
    () =>
      sseResponse([
        { type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'A cat.' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
      ]),
    captured
  );
  try {
    const messages: LLMMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is this?' },
          { type: 'image', dataUrl: 'data:image/png;base64,AAAA' },
        ],
      },
      // Consecutive user turns merge into one (Anthropic alternates roles)
      { role: 'user', content: [{ type: 'text', text: 'And this?' }] },
      { role: 'assistant', content: 'I see a cat.', toolCalls: [{ id: 'tu_1', name: 'describe', args: {} }] },
      {
        role: 'tool',
        results: [{ callId: 'tu_1', name: 'describe', content: 'a cat', images: ['data:image/jpeg;base64,BBBB'] }],
      },
    ];
    const result = await chatWithTools(
      req({
        connection: conn({ base_url: 'https://api.anthropic.com/v1', api_key: 'sk-ant' }),
        model: 'claude-sonnet-4-5',
        messages,
        system: 'Be terse.',
        tools: [{ name: 'describe', description: 'Describe', parameters: { type: 'object' } }],
        toolChoice: 'required',
      })
    );
    assert.equal(result.text, 'A cat.');
    assert.equal(result.finishReason, 'end_turn');
    assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 7 });

    const c = captured[0];
    // The preset's /v1 suffix is not doubled
    assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(c.headers['x-api-key'], 'sk-ant');
    assert.equal(c.headers['anthropic-version'], '2023-06-01');
    assert.equal(c.headers.Authorization, undefined);
    const b = c.body;
    assert.equal(b.model, 'claude-sonnet-4-5');
    assert.equal(b.max_tokens, 4096);
    assert.equal(b.system, 'Be terse.');
    assert.deepEqual(b.tool_choice, { type: 'any' });
    assert.deepEqual(b.tools, [{ name: 'describe', description: 'Describe', input_schema: { type: 'object' } }]);
    const m = b.messages;
    assert.equal(m.length, 3);
    // Merged user turn with an inline image block
    assert.equal(m[0].role, 'user');
    assert.deepEqual(m[0].content, [
      { type: 'text', text: 'What is this?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'text', text: 'And this?' },
    ]);
    assert.equal(m[1].role, 'assistant');
    assert.deepEqual(m[1].content, [
      { type: 'text', text: 'I see a cat.' },
      { type: 'tool_use', id: 'tu_1', name: 'describe', input: {} },
    ]);
    // Tool results carry their images inline in the tool_result block
    assert.equal(m[2].role, 'user');
    assert.deepEqual(m[2].content, [
      {
        type: 'tool_result',
        tool_use_id: 'tu_1',
        content: [
          { type: 'text', text: 'a cat' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
        ],
      },
    ]);
  } finally {
    registerPlatformFetch(null);
  }
});

test('Anthropic streaming assembles tool_use blocks from input_json_delta chunks', async () => {
  const captured: Captured[] = [];
  mockCapture(
    () =>
      sseResponse([
        { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 0 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: "I'll check." } },
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_9', name: 'get_weather' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"ci' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'ty":"Paris"}' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 42 } },
      ]),
    captured
  );
  try {
    const deltas: string[] = [];
    const result = await chatWithTools(
      req({
        connection: conn({ base_url: 'https://api.anthropic.com', api_key: 'sk-ant' }),
        onText: (d) => deltas.push(d),
      })
    );
    // No /v1 suffix in the base URL still lands on /v1/messages
    assert.equal(captured[0].url, 'https://api.anthropic.com/v1/messages');
    assert.deepEqual(deltas, ["I'll check."]);
    assert.equal(result.text, "I'll check.");
    assert.equal(result.finishReason, 'tool_use');
    assert.deepEqual(result.toolCalls, [{ id: 'tu_9', name: 'get_weather', args: { city: 'Paris' } }]);
    assert.deepEqual(result.usage, { prompt_tokens: 100, completion_tokens: 42 });
  } finally {
    registerPlatformFetch(null);
  }
});

// ---- Resolution helpers ----

function settingsWithModel(): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    text_connections: [
      { id: 'c1', name: 'Main', preset: 'openrouter', base_url: 'https://openrouter.ai/api/v1', api_key: 'KEY-1' },
      { id: 'c2', name: 'Second', preset: 'custom', base_url: 'https://llm.example.com/v1', api_key: 'KEY-2' },
    ],
    saved_text_models: [
      {
        id: 'm1',
        label: 'M1',
        connection_id: 'c1',
        preset: 'openrouter',
        base_url: '',
        api_key: '',
        model: 'model-x',
      },
    ],
    task_models: { creation: 'm1' },
  };
}

test('resolveTextTarget defaults to the task model, like the addon llm.chat handler', () => {
  const s = settingsWithModel();
  const t = resolveTextTarget(s, {});
  assert.equal(t.connection.id, 'c1');
  assert.equal(t.connection.api_key, 'KEY-1');
  assert.equal(t.model, 'model-x');
  // Explicit task picks that task's saved model
  const s2 = { ...s, task_models: { utility: 'm1' } };
  assert.equal(resolveTextTarget(s2, { task: 'utility' }).model, 'model-x');
});

test('resolveTextTarget with a connectionId uses it and its first saved model', () => {
  const s = settingsWithModel();
  const t = resolveTextTarget(s, { connectionId: 'c2', model: 'raw-model' });
  assert.equal(t.connection.id, 'c2');
  assert.equal(t.model, 'raw-model');
  // No model given: the connection's first saved model
  const t2 = resolveTextTarget(s, { connectionId: 'c1' });
  assert.equal(t2.model, 'model-x');
});

test('resolveTextTarget with a model alone finds the saved model by id or name', () => {
  const s = settingsWithModel();
  const byId = resolveTextTarget(s, { model: 'm1' });
  assert.equal(byId.connection.id, 'c1');
  assert.equal(byId.model, 'model-x');
  const byName = resolveTextTarget(s, { model: 'model-x' });
  assert.equal(byName.connection.id, 'c1');
});

test('resolveTextTarget errors are clear', () => {
  const s = settingsWithModel();
  assert.throws(() => resolveTextTarget(s, { connectionId: 'nope' }), /Unknown text connection "nope"/);
  assert.throws(() => resolveTextTarget(s, { connectionId: 'c2' }), /No model chosen for connection "Second"/);
  assert.throws(() => resolveTextTarget(s, { model: 'nope' }), /Unknown model "nope"/);
  const empty: AppSettings = {
    ...DEFAULT_SETTINGS,
    text_provider: { ...DEFAULT_SETTINGS.text_provider, base_url: '', api_key: '', model: '' },
    utility_model: { ...DEFAULT_SETTINGS.utility_model, enabled: false },
    saved_text_models: [],
    task_models: {},
    text_connections: [],
  };
  assert.throws(() => resolveTextTarget(empty, {}), /No text model is set up in Mezzanine yet/);
});

test('listTextConnectionsForAddons exposes no URL or key', () => {
  const s = settingsWithModel();
  const list = listTextConnectionsForAddons(s);
  assert.deepEqual(list, [
    { id: 'c1', name: 'Main', preset: 'openrouter' },
    { id: 'c2', name: 'Second', preset: 'custom' },
  ]);
  const json = JSON.stringify(list);
  assert.equal(json.includes('KEY-1'), false);
  assert.equal(json.includes('KEY-2'), false);
  assert.equal(json.includes('http'), false);
});
