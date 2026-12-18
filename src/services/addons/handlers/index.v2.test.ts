import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError, type HandlerContext } from '../bridge';
import { METHOD_PERMISSIONS } from '../protocol';
import { createApiHandlers, createProgressEmitter, withTimeout } from './index';
import type { AddonHostDeps } from './deps';
import type { ImageBackend } from '../../image/backends/types';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;
const PNG_SIZE = Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0)).length;
const GIF_DATA_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

function pngBlob(): Blob {
  return new Blob([Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0))], { type: 'image/png' });
}

interface Call {
  method: string;
  args: unknown;
}

const FULL_CAPABILITIES = {
  img2img: true,
  inpaint: true,
  upscale: true,
  interrogate: true,
  negative: true,
  steps: true,
  samplers: true,
  seed: true,
  denoise: true,
  promptStyle: 'natural' as const,
  pose: true,
};

function fakeEngine(overrides: Partial<ImageBackend> = {}): ImageBackend {
  return {
    capabilities: FULL_CAPABILITIES,
    txt2img: async () => [{ blob: pngBlob(), seed: 42 }],
    img2img: async () => [{ blob: pngBlob(), seed: 43 }],
    upscale: async () => ({ blob: pngBlob(), seed: 7 }),
    interrogate: async () => 'a cat sitting on a wall',
    listModels: async () => ['model-a', 'model-b'],
    listModelsDetailed: async () => [{ id: 'model-a', name: 'Model A' }],
    listSamplers: async () => ['euler', 'dpm'],
    listUpscalers: async () => ['4x-UltraSharp'],
    modelDefaults: async () => ({ steps: 30, cfg: 7 }),
    ...overrides,
  };
}

/** Fake deps with the v2 members; override individual methods per test. */
function fakeDepsV2(overrides: Partial<AddonHostDeps> = {}) {
  const calls: Call[] = [];
  const record = (method: string, args: unknown) => calls.push({ method, args });
  const engine = fakeEngine();
  const deps: AddonHostDeps = {
    chat: async (args) => {
      record('chat', args);
      return { text: 'v1 answer', finishReason: 'stop' };
    },
    generateImage: async (args) => {
      record('generateImage', args);
      return pngBlob();
    },
    listCards: async () => [],
    getCard: async () => null,
    saveCard: async () => ({ id: 'x', created: true }),
    setPortrait: async () => {},
    listPersonas: async () => [],
    currentChat: async () => null,
    storageGet: async () => null,
    storageSet: async () => {},
    storageRemove: async () => {},
    storageKeys: async () => [],
    setTitle: async () => {},
    pickFile: async () => null,
    saveFile: async () => true,
    fetch: async () => ({ status: 200, headers: {}, blob: new Blob(['x']) }),
    // v2
    listTextConnections: async () => {
      record('listTextConnections', null);
      return [
        { id: 'c1', name: 'Main', preset: 'openrouter', isDefault: true },
        { id: 'c2', name: 'Second', preset: 'custom', isDefault: false },
      ];
    },
    listTextModels: async (connectionId) => {
      record('listTextModels', connectionId);
      return [{ id: 'gpt-1', contextLength: 128000 }];
    },
    chatV2: async (args) => {
      record('chatV2', args);
      return {
        text: 'v2 answer',
        finishReason: 'tool_calls',
        toolCalls: [{ id: 'call_1', name: 'get_weather', args: { city: 'Paris' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      };
    },
    listImageConnections: async () => {
      record('listImageConnections', null);
      return [{ id: 'ic1', name: 'Local', backend: 'a1111', capabilities: FULL_CAPABILITIES, isDefault: true }];
    },
    imageEngine: async (args) => {
      record('imageEngine', args);
      return { connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine };
    },
    blobsPut: async (addonId, key, blob) => {
      record('blobsPut', { addonId, key, size: blob.size, type: blob.type });
      return { size: blob.size };
    },
    blobsGet: async (addonId, key) => {
      record('blobsGet', { addonId, key });
      return { blob: pngBlob(), mime: 'image/png', size: 68, updatedAt: 123 };
    },
    blobsRemove: async (addonId, key) => {
      record('blobsRemove', { addonId, key });
    },
    blobsList: async (addonId, prefix) => {
      record('blobsList', { addonId, prefix });
      return [{ key: 'a.png', size: 68, mime: 'image/png', updatedAt: 123 }];
    },
    blobsUsage: async (addonId) => {
      record('blobsUsage', addonId);
      return { used: 1024, quota: 2 * 1024 * 1024 * 1024 };
    },
    ...overrides,
  };
  return { deps, calls, engine };
}

function makeCtx(events: { name: string; data: unknown }[] = [], signal?: AbortSignal): HandlerContext {
  return {
    addon: {
      id: 'dev.test.addon',
      permissions: ['llm.chat', 'images.generate', 'cards.read', 'cards.write', 'personas.read', 'chat.read'],
      network: [],
    },
    context: null,
    theme: { mode: 'dark', tokens: {} },
    emit: (name, data) => events.push({ name, data }),
    callId: 'call-1',
    signal: signal ?? new AbortController().signal,
  };
}

async function expectBridgeError(promise: unknown, code: string, messagePart?: string) {
  await assert.rejects(Promise.resolve(promise), (err: unknown) => {
    assert.ok(err instanceof BridgeError, `expected BridgeError, got ${String(err)}`);
    assert.equal(err.code, code);
    if (messagePart) assert.ok(err.message.includes(messagePart), `message "${err.message}" should include "${messagePart}"`);
    return true;
  });
}

// ---- Permission mapping ----

test('v2 methods map to existing permissions; blobs need none', () => {
  assert.equal(METHOD_PERMISSIONS['llm.connections'], 'llm.chat');
  assert.equal(METHOD_PERMISSIONS['llm.models'], 'llm.chat');
  for (const m of [
    'images.connections',
    'images.models',
    'images.samplers',
    'images.upscalers',
    'images.modelDefaults',
    'images.edit',
    'images.upscale',
    'images.interrogate',
  ]) {
    assert.equal(METHOD_PERMISSIONS[m], 'images.generate', m);
  }
  for (const m of ['blobs.put', 'blobs.get', 'blobs.remove', 'blobs.list', 'blobs.usage']) {
    assert.equal(METHOD_PERMISSIONS[m], null, m);
  }
});

// ---- Text ----

test('llm.connections returns the dep list; non-object params are rejected', async () => {
  const { deps } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['llm.connections']({}, makeCtx())) as unknown[];
  assert.equal(result.length, 2);
  assert.equal((result[0] as { isDefault: boolean }).isDefault, true);
  await expectBridgeError(handlers['llm.connections']('nope', makeCtx()), 'bad_request');
});

test('llm.models passes the connectionId; a missing one is bad_request', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['llm.models']({ connectionId: 'c1' }, makeCtx())) as { id: string; contextLength?: number }[];
  assert.deepEqual(result, [{ id: 'gpt-1', contextLength: 128000 }]);
  assert.equal(calls[0].args, 'c1');
  await expectBridgeError(handlers['llm.models']({}, makeCtx()), 'bad_request');
});

test('llm.chat without v2 fields or shapes keeps the v1 path', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['llm.chat'](
    { messages: [{ role: 'user', content: 'hi' }], stream: true },
    makeCtx()
  )) as Record<string, unknown>;
  assert.deepEqual(result, { text: 'v1 answer', finishReason: 'stop' });
  assert.equal(calls[0].method, 'chat');
  assert.equal(calls.some((c) => c.method === 'chatV2'), false);
});

test('llm.chat with v2 fields routes to chatV2 with parsed tools', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['llm.chat'](
    {
      messages: [{ role: 'user', content: 'weather?' }],
      tools: [{ name: 'get_weather', description: 'Get weather', parameters: { type: 'object' } }],
      toolChoice: 'auto',
      connectionId: 'c1',
      model: 'gpt-1',
      system: 'Be terse.',
    },
    makeCtx()
  )) as Record<string, unknown>;
  assert.equal(result.text, 'v2 answer');
  assert.deepEqual(result.toolCalls, [{ id: 'call_1', name: 'get_weather', args: { city: 'Paris' } }]);
  assert.deepEqual(result.usage, { prompt_tokens: 10, completion_tokens: 5 });
  const args = calls[0].args as {
    connectionId: string;
    model: string;
    system: string;
    tools: unknown[];
    toolChoice: string;
    messages: unknown[];
  };
  assert.equal(calls[0].method, 'chatV2');
  assert.equal(args.connectionId, 'c1');
  assert.equal(args.model, 'gpt-1');
  assert.equal(args.system, 'Be terse.');
  assert.equal(args.toolChoice, 'auto');
  assert.deepEqual(args.tools, [{ name: 'get_weather', description: 'Get weather', parameters: { type: 'object' } }]);
});

test('llm.chat v2 shapes: user image parts, assistant toolCalls, tool results, folded system', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  await handlers['llm.chat'](
    {
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image', dataUrl: PNG_DATA_URL }] },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'describe', args: {} }] },
        { role: 'tool', results: [{ callId: 'c1', name: 'describe', content: 'a cat', images: [GIF_DATA_URL] }] },
      ],
      system: 'Be terse.',
    },
    makeCtx()
  );
  const args = calls[0].args as {
    system: string;
    messages: {
      role: string;
      content?: unknown;
      toolCalls?: unknown;
      results?: { images?: string[] }[];
    }[];
  };
  // Explicit system param first, then the folded system-role message.
  assert.equal(args.system, 'Be terse.\n\nYou are helpful.');
  assert.equal(args.messages.length, 3);
  assert.deepEqual(args.messages[0].content, [
    { type: 'text', text: 'Look' },
    { type: 'image', dataUrl: PNG_DATA_URL },
  ]);
  assert.deepEqual(args.messages[1].toolCalls, [{ id: 'c1', name: 'describe', args: {} }]);
  assert.deepEqual(args.messages[2].results?.[0].images, [GIF_DATA_URL]);
});

test('llm.chat v2 validation: tools, images and shapes', async () => {
  const { deps, calls } = fakeDepsV2();
  const h = createApiHandlers(deps)['llm.chat'];
  const ctx = makeCtx();
  const user = { role: 'user', content: 'hi' };
  await expectBridgeError(h({ messages: [user], tools: 'nope' }, ctx), 'bad_request');
  await expectBridgeError(
    h({ messages: [user], tools: Array.from({ length: 65 }, (_, i) => ({ name: `t${i}`, description: '', parameters: {} })) }, ctx),
    'bad_request',
    'up to 64'
  );
  await expectBridgeError(h({ messages: [user], tools: [{ name: 'bad name!', description: '', parameters: {} }] }, ctx), 'bad_request');
  await expectBridgeError(
    h(
      {
        messages: [user],
        tools: Array.from({ length: 20 }, (_, i) => ({ name: `t${i}`, description: 'x'.repeat(6000), parameters: {} })),
      },
      ctx
    ),
    'bad_request',
    'too large'
  );
  await expectBridgeError(h({ messages: [user], toolChoice: 'sometimes' }, ctx), 'bad_request');
  // Image parts: bad mime, and more than 20 images.
  await expectBridgeError(
    h({ messages: [{ role: 'user', content: [{ type: 'image', dataUrl: 'data:text/plain;base64,aGk=' }] }] }, ctx),
    'bad_request',
    'png, jpeg, webp or gif'
  );
  await expectBridgeError(
    h(
      {
        messages: [
          {
            role: 'user',
            content: Array.from({ length: 21 }, () => ({ type: 'image', dataUrl: PNG_DATA_URL })),
          },
        ],
      },
      ctx
    ),
    'bad_request',
    'max 20'
  );
  // A v2 field present + a v1-shaped tool message (content, not results) is rejected in v2.
  await expectBridgeError(
    h({ messages: [{ role: 'tool', content: 'x' }], tools: [] }, ctx),
    'bad_request',
    'results'
  );
  // Image data does not count toward the 400k text cap: a ~300 KB image part passes.
  const bigImage = `data:image/png;base64,${'A'.repeat(300_000)}`;
  await h({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image', dataUrl: bigImage }] }] }, ctx);
  assert.equal(calls.some((c) => c.method === 'chatV2'), true);
});

test('llm.chat v2 streams llm.delta and passes the cancel signal', async () => {
  const events: { name: string; data: unknown }[] = [];
  const controller = new AbortController();
  const { deps } = fakeDepsV2({
    chatV2: async ({ onDelta, signal }) => {
      onDelta?.('Hel');
      onDelta?.('lo');
      assert.equal(signal, controller.signal);
      return { text: 'Hello', toolCalls: [] };
    },
  });
  const handlers = createApiHandlers(deps);
  const result = (await handlers['llm.chat'](
    { messages: [{ role: 'user', content: 'hi' }], tools: [], stream: true },
    makeCtx(events, controller.signal)
  )) as { text: string; toolCalls: unknown[] };
  assert.equal(result.text, 'Hello');
  assert.deepEqual(result.toolCalls, []);
  assert.deepEqual(events, [
    { name: 'llm.delta', data: { callId: 'call-1', delta: 'Hel' } },
    { name: 'llm.delta', data: { callId: 'call-1', delta: 'lo' } },
  ]);
});

// ---- Images ----

test('images.connections returns the dep list', async () => {
  const { deps } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['images.connections']({}, makeCtx())) as { id: string; isDefault: boolean }[];
  assert.equal(result[0].id, 'ic1');
  assert.equal(result[0].isDefault, true);
  await expectBridgeError(handlers['images.connections'](42, makeCtx()), 'bad_request');
});

test('images.models: plain ids, detailed, and the {id} fallback', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  assert.deepEqual(await handlers['images.models']({}, makeCtx()), ['model-a', 'model-b']);
  assert.deepEqual(await handlers['images.models']({ detailed: true }, makeCtx()), [{ id: 'model-a', name: 'Model A' }]);
  assert.deepEqual((calls[0].args as { connectionId?: string }).connectionId, undefined);

  // Engine without listModelsDetailed: detailed falls back to {id} objects.
  const plain = fakeEngine();
  delete (plain as Partial<ImageBackend>).listModelsDetailed;
  const { deps: deps2 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: plain }),
  });
  const handlers2 = createApiHandlers(deps2);
  assert.deepEqual(await handlers2['images.models']({ detailed: true }, makeCtx()), [{ id: 'model-a' }, { id: 'model-b' }]);
  await expectBridgeError(handlers['images.models']({ detailed: 'yes' }, makeCtx()), 'bad_request');
});

test('images.samplers and images.upscalers return [] when unsupported', async () => {
  const { deps } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  assert.deepEqual(await handlers['images.samplers']({}, makeCtx()), ['euler', 'dpm']);
  assert.deepEqual(await handlers['images.upscalers']({}, makeCtx()), ['4x-UltraSharp']);

  const bare = fakeEngine();
  delete (bare as Partial<ImageBackend>).listSamplers;
  delete (bare as Partial<ImageBackend>).listUpscalers;
  const { deps: deps2 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: bare }),
  });
  const handlers2 = createApiHandlers(deps2);
  assert.deepEqual(await handlers2['images.samplers']({}, makeCtx()), []);
  assert.deepEqual(await handlers2['images.upscalers']({}, makeCtx()), []);
});

test('images.modelDefaults returns the object or null', async () => {
  const { deps } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  assert.deepEqual(await handlers['images.modelDefaults']({ model: 'model-a' }, makeCtx()), { steps: 30, cfg: 7 });
  await expectBridgeError(handlers['images.modelDefaults']({}, makeCtx()), 'bad_request');

  const bare = fakeEngine();
  delete (bare as Partial<ImageBackend>).modelDefaults;
  const { deps: deps2 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: bare }),
  });
  assert.equal(await createApiHandlers(deps2)['images.modelDefaults']({ model: 'm' }, makeCtx()), null);
});

test('images.generate without v2 fields keeps the v1 path and gains an images array', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['images.generate']({ prompt: 'a castle', width: 512, height: 512 }, makeCtx())) as {
    dataUrl: string;
    mime: string;
    images: { dataUrl: string; mime: string }[];
  };
  assert.ok(result.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(result.mime, 'image/png');
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].dataUrl, result.dataUrl);
  assert.equal(calls[0].method, 'generateImage');
  assert.equal(calls.some((c) => c.method === 'imageEngine'), false);
});

test('images.generate v2 uses the engine, returns images with seeds and emits progress', async () => {
  const events: { name: string; data: unknown }[] = [];
  let seenParams: unknown;
  const engine = fakeEngine({
    txt2img: async (p, ctx) => {
      seenParams = p;
      ctx?.onProgress?.(0.5, PNG_DATA_URL);
      ctx?.onProgress?.(1);
      return [
        { blob: pngBlob(), seed: 42 },
        { blob: pngBlob(), seed: 43 },
      ];
    },
  });
  const { deps, calls } = fakeDepsV2({
    imageEngine: async (args) => {
      calls.push({ method: 'imageEngine', args });
      return { connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine };
    },
  });
  const handlers = createApiHandlers(deps);
  const result = (await handlers['images.generate'](
    { prompt: 'a castle', steps: 30, cfg: 7, sampler: 'euler', seed: 42, count: 2, connectionId: 'ic1', model: 'm1' },
    makeCtx(events)
  )) as { images: { dataUrl: string; mime: string; seed?: number }[]; dataUrl: string; mime: string };
  assert.equal(result.images.length, 2);
  assert.equal(result.images[0].seed, 42);
  assert.equal(result.images[1].seed, 43);
  assert.equal(result.dataUrl, result.images[0].dataUrl);
  const params = seenParams as Record<string, unknown>;
  assert.equal(params.steps, 30);
  assert.equal(params.cfg, 7);
  assert.equal(params.sampler, 'euler');
  assert.equal(params.seed, 42);
  assert.equal(params.count, 2);
  assert.deepEqual(calls[0].args, { connectionId: 'ic1', model: 'm1' });
  // Progress events carry the callId; the final update always gets through.
  const progress = events.filter((e) => e.name === 'images.progress');
  assert.ok(progress.length >= 1);
  assert.deepEqual(progress[0].data, { callId: 'call-1', fraction: 0.5, preview: PNG_DATA_URL });
  assert.deepEqual(progress[progress.length - 1].data, { callId: 'call-1', fraction: 1 });
});

test('images.generate v2 validates params and the pose capability', async () => {
  const { deps } = fakeDepsV2();
  const h = createApiHandlers(deps)['images.generate'];
  const ctx = makeCtx();
  await expectBridgeError(h({ prompt: 'x', count: 9 }, ctx), 'bad_request');
  await expectBridgeError(h({ prompt: 'x', steps: 0 }, ctx), 'bad_request');
  await expectBridgeError(h({ prompt: 'x', seed: -2 }, ctx), 'bad_request');
  await expectBridgeError(h({ prompt: 'x', pose: 'data:text/plain;base64,aGk=' }, ctx), 'bad_request');

  const noPose = fakeEngine({ capabilities: { ...FULL_CAPABILITIES, pose: false } });
  const { deps: deps2 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: noPose }),
  });
  await expectBridgeError(
    createApiHandlers(deps2)['images.generate']({ prompt: 'x', pose: PNG_DATA_URL }, ctx),
    'failed',
    'pose'
  );
});

test('images.edit runs img2img with mask and references; capability errors are clear', async () => {
  let seenParams: unknown;
  const engine = fakeEngine({
    img2img: async (p) => {
      seenParams = p;
      return [{ blob: pngBlob(), seed: 43 }];
    },
  });
  const { deps } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine }),
  });
  const handlers = createApiHandlers(deps);
  const result = (await handlers['images.edit'](
    {
      prompt: 'make it night',
      image: PNG_DATA_URL,
      denoise: 0.6,
      mask: PNG_DATA_URL,
      reference: true,
      references: [PNG_DATA_URL, GIF_DATA_URL.replace('image/gif', 'image/png')],
      width: 512,
      height: 512,
    },
    makeCtx()
  )) as { images: { seed?: number }[] };
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].seed, 43);
  const params = seenParams as {
    image: Blob;
    denoise: number;
    mask?: Blob;
    reference: boolean;
    references?: Blob[];
    width: number;
  };
  assert.ok(params.image instanceof Blob);
  assert.equal(params.denoise, 0.6);
  assert.ok(params.mask instanceof Blob);
  assert.equal(params.reference, true);
  assert.equal(params.references?.length, 2);
  assert.equal(params.width, 512);

  const h = handlers['images.edit'];
  const ctx = makeCtx();
  await expectBridgeError(h({ prompt: 'x', image: PNG_DATA_URL }, ctx), 'bad_request', 'denoise');
  await expectBridgeError(h({ prompt: 'x', image: PNG_DATA_URL, denoise: 2 }, ctx), 'bad_request');
  await expectBridgeError(h({ prompt: 'x', image: 'not-a-data-url', denoise: 0.5 }, ctx), 'bad_request');
  await expectBridgeError(
    h({ prompt: 'x', image: PNG_DATA_URL, denoise: 0.5, references: Array.from({ length: 9 }, () => PNG_DATA_URL) }, ctx),
    'bad_request',
    'up to 8'
  );

  // Capability errors.
  const noImg2img = fakeEngine({ capabilities: { ...FULL_CAPABILITIES, img2img: false } });
  const { deps: deps2 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: noImg2img }),
  });
  await expectBridgeError(
    createApiHandlers(deps2)['images.edit']({ prompt: 'x', image: PNG_DATA_URL, denoise: 0.5 }, ctx),
    'failed',
    'img2img'
  );
  const noInpaint = fakeEngine({ capabilities: { ...FULL_CAPABILITIES, inpaint: false } });
  const { deps: deps3 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: noInpaint }),
  });
  await expectBridgeError(
    createApiHandlers(deps3)['images.edit']({ prompt: 'x', image: PNG_DATA_URL, denoise: 0.5, mask: PNG_DATA_URL }, ctx),
    'failed',
    'inpaint'
  );
});

test('images.upscale and images.interrogate: happy paths, validation, capability errors', async () => {
  const { deps } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const upscaled = (await handlers['images.upscale']({ image: PNG_DATA_URL, scale: 2 }, makeCtx())) as {
    dataUrl: string;
    mime: string;
    seed?: number;
  };
  assert.ok(upscaled.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(upscaled.seed, 7);
  const interrogated = (await handlers['images.interrogate']({ image: PNG_DATA_URL }, makeCtx())) as { text: string };
  assert.equal(interrogated.text, 'a cat sitting on a wall');

  const ctx = makeCtx();
  await expectBridgeError(handlers['images.upscale']({ image: PNG_DATA_URL }, ctx), 'bad_request', 'scale');
  await expectBridgeError(handlers['images.upscale']({ image: PNG_DATA_URL, scale: 9 }, ctx), 'bad_request');
  await expectBridgeError(handlers['images.interrogate']({ image: 'bad' }, ctx), 'bad_request');

  const noUpscale = fakeEngine({ capabilities: { ...FULL_CAPABILITIES, upscale: false } });
  delete (noUpscale as Partial<ImageBackend>).upscale;
  const { deps: deps2 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: noUpscale }),
  });
  await expectBridgeError(
    createApiHandlers(deps2)['images.upscale']({ image: PNG_DATA_URL, scale: 2 }, ctx),
    'failed',
    'upscale'
  );
  const noInterrogate = fakeEngine({ capabilities: { ...FULL_CAPABILITIES, interrogate: false } });
  delete (noInterrogate as Partial<ImageBackend>).interrogate;
  const { deps: deps3 } = fakeDepsV2({
    imageEngine: async () => ({ connection: { id: 'ic1', name: 'Local', backend: 'a1111' }, engine: noInterrogate }),
  });
  await expectBridgeError(
    createApiHandlers(deps3)['images.interrogate']({ image: PNG_DATA_URL }, ctx),
    'failed',
    'interrogate'
  );
});

// ---- Blobs ----

test('blobs.put/get/remove/list/usage round trip through the deps', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const ctx = makeCtx();
  assert.deepEqual(await handlers['blobs.put']({ key: 'img/a.png', dataUrl: PNG_DATA_URL }, ctx), { size: PNG_SIZE });
  assert.deepEqual(calls[0].args, { addonId: 'dev.test.addon', key: 'img/a.png', size: PNG_SIZE, type: 'image/png' });

  const got = (await handlers['blobs.get']({ key: 'img/a.png' }, ctx)) as {
    dataUrl: string;
    mime: string;
    size: number;
    updatedAt: number;
  };
  assert.ok(got.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(got.mime, 'image/png');
  assert.equal(got.size, 68);
  assert.equal(got.updatedAt, 123);

  const missing = createApiHandlers(fakeDepsV2({ blobsGet: async () => null }).deps);
  assert.equal(await missing['blobs.get']({ key: 'nope' }, ctx), null);

  assert.equal(await handlers['blobs.remove']({ key: 'img/a.png' }, ctx), null);
  assert.deepEqual(await handlers['blobs.list']({ prefix: 'img/' }, ctx), [
    { key: 'a.png', size: 68, mime: 'image/png', updatedAt: 123 },
  ]);
  assert.deepEqual((calls[calls.length - 1].args as { prefix: string }).prefix, 'img/');
  assert.deepEqual(await handlers['blobs.usage']({}, ctx), { used: 1024, quota: 2 * 1024 * 1024 * 1024 });
});

test('blobs validate keys and sizes', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const ctx = makeCtx();
  for (const bad of ['', '../evil', '/abs', 'a b', 'a\\b', 'x'.repeat(201)]) {
    await expectBridgeError(handlers['blobs.put']({ key: bad, dataUrl: PNG_DATA_URL }, ctx), 'bad_request');
    await expectBridgeError(handlers['blobs.get']({ key: bad }, ctx), 'bad_request');
  }
  await expectBridgeError(handlers['blobs.put']({ key: 'k', dataUrl: 'not-a-data-url' }, ctx), 'bad_request');
  // Over 50 MB decoded (base64: 4 chars → 3 bytes, so 70M chars ≈ 52.5 MB).
  const big = `data:application/octet-stream;base64,${'A'.repeat(70 * 1024 * 1024)}`;
  await expectBridgeError(handlers['blobs.put']({ key: 'k', dataUrl: big }, ctx), 'bad_request', '50 MB');
  await expectBridgeError(handlers['blobs.list']({ prefix: '../' }, ctx), 'bad_request');
  assert.equal(calls.length, 0, 'no dep call ran for invalid params');
});

// ---- Progress throttling and the call timeout ----

test('createProgressEmitter throttles to 4/s but always passes the first and final update', () => {
  let now = 1000;
  const emitted: { fraction: number; preview?: string }[] = [];
  const emit = createProgressEmitter((d) => emitted.push(d), () => now);
  emit(0.1);
  emit(0.2); // within 250 ms: throttled
  emit(0.3); // throttled
  now += 300;
  emit(0.4); // passed
  emit(0.99); // throttled
  emit(1); // final: always passed
  assert.deepEqual(
    emitted.map((e) => e.fraction),
    [0.1, 0.4, 1]
  );
});

test('withTimeout aborts after the deadline and reports timedOut; external abort propagates', async () => {
  const external = new AbortController();
  const scope = withTimeout(external.signal, 20);
  assert.equal(scope.signal.aborted, false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(scope.signal.aborted, true);
  assert.equal(scope.timedOut(), true);
  scope.cancel();

  const external2 = new AbortController();
  const scope2 = withTimeout(external2.signal, 60_000);
  external2.abort();
  assert.equal(scope2.signal.aborted, true);
  assert.equal(scope2.timedOut(), false);
  scope2.cancel();
});
