import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError, type HandlerContext } from '../bridge';
import { METHOD_PERMISSIONS } from '../protocol';
import { createApiHandlers, createProgressEmitter, withTimeout } from './index';
import type { AddonHostDeps, CardImageEntry } from './deps';
import type { ImageBackend } from '../../image/backends/types';
import { normalizeSettings } from '../../../db';
import type { AppSettings, ImageConnection, SavedImageModel, SavedTextModel, TextConnection } from '../../../types';
import {
  imageConnectionModels,
  savedImageModelConnection,
  savedTextModelConnection,
  textConnectionModels,
} from '../hostDeps';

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
    listLorebooks: async () => [],
    getLorebook: async () => null,
    saveLorebook: async () => ({ id: 'x', created: true }),
    setPortrait: async (id, image) => {
      record('setPortrait', { id, size: image.size });
    },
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
        {
          id: 'c1',
          name: 'Main',
          preset: 'openrouter',
          isDefault: true,
          models: [{ id: 'gpt-1', label: 'GPT 1' }],
          defaultModel: 'gpt-1',
        },
        { id: 'c2', name: 'Second', preset: 'custom', isDefault: false, models: [] },
      ];
    },
    listTextTaskDefaults: async () => {
      record('listTextTaskDefaults', null);
      return {
        chat: { connectionId: 'c1', model: 'gpt-1' },
        chat_spicy: null,
        utility: { connectionId: 'c1', model: 'gpt-1' },
        creation: { connectionId: 'c2', model: 'raw-model' },
        lorebook: null,
        scene_prompt: { connectionId: 'c2', model: 'raw-model' },
      };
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
      return [
        {
          id: 'ic1',
          name: 'Local',
          backend: 'a1111',
          capabilities: FULL_CAPABILITIES,
          isDefault: true,
          models: [{ id: 'sdxl', label: 'SDXL' }],
          defaultModel: 'sdxl',
        },
      ];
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
    cardImages: async (args) => {
      record('cardImages', args);
      const cardNpc: CardImageEntry = {
        id: 'n1',
        name: 'Kaelen',
        description: 'Cartographer',
        visualTags: 'tall, grey cloak',
        image: pngBlob(),
        source: 'card',
      };
      const entries: CardImageEntry[] = [cardNpc];
      if (args.includeChat) {
        entries.push({
          id: 'n2',
          name: 'Maren',
          description: 'Lantern-keeper',
          source: 'chat',
          chatId: 'ch1',
          chatTitle: 'The Long Night',
        });
      }
      return {
        portrait: pngBlob(),
        npcs: entries,
        locations: [{ id: 'loc1', name: 'Lantern Steps', description: 'Stairs.', source: 'card' }],
      };
    },
    setCardImage: async (args) => {
      record('setCardImage', { ...args, image: `<blob ${args.image.size}B>` });
    },
    ...overrides,
  };
  return { deps, calls, engine };
}

function makeCtx(
  events: { name: string; data: unknown }[] = [],
  signal?: AbortSignal,
  permissions?: string[]
): HandlerContext {
  return {
    addon: {
      id: 'dev.test.addon',
      permissions: permissions ?? ['llm.chat', 'images.generate', 'cards.read', 'cards.write', 'personas.read', 'chat.read'],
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
  assert.equal(METHOD_PERMISSIONS['llm.taskDefaults'], 'llm.chat');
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
  assert.equal(METHOD_PERMISSIONS['cards.images'], 'cards.read');
  assert.equal(METHOD_PERMISSIONS['cards.setImage'], 'cards.write');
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

test('llm.taskDefaults returns the dep map; non-object params are rejected', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['llm.taskDefaults']({}, makeCtx())) as Record<string, unknown>;
  assert.equal(result.chat && (result.chat as { connectionId: string }).connectionId, 'c1');
  assert.equal(result.chat_spicy, null);
  assert.deepEqual(calls[0], { method: 'listTextTaskDefaults', args: null });
  await expectBridgeError(handlers['llm.taskDefaults']('nope', makeCtx()), 'bad_request');

  const { deps: missing } = fakeDepsV2({ listTextTaskDefaults: undefined });
  await expectBridgeError(
    createApiHandlers(missing)['llm.taskDefaults']({}, makeCtx()),
    'failed',
    'Not available yet'
  );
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

// ---- Saved models on the connection lists ----

function textConn(id: string, baseUrl: string, apiKey = ''): TextConnection {
  return { id, name: id, preset: 'custom', base_url: baseUrl, api_key: apiKey };
}

function savedText(overrides: Partial<SavedTextModel> & { id: string; model: string }): SavedTextModel {
  return { label: '', preset: 'custom', base_url: '', api_key: '', ...overrides };
}

function imageConn(id: string, backend: ImageConnection['backend'], baseUrl: string): ImageConnection {
  return { id, name: id, backend, base_url: baseUrl, api_key: '' };
}

function savedImage(
  overrides: Partial<SavedImageModel> & { id: string; model: string; backend: SavedImageModel['backend'] }
): SavedImageModel {
  return { label: '', ...overrides };
}

/**
 * Settings with fields overridden after normalizeSettings, so legacy entries
 * (no connection_id) stay legacy — settings derivation would link them to a
 * connection and hide the legacy code paths these tests exercise.
 */
function settingsWith(overrides: Partial<AppSettings>): AppSettings {
  return { ...normalizeSettings({}), ...overrides };
}

test('connection lists carry the saved models and the task default', async () => {
  const { deps } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const text = (await handlers['llm.connections']({}, makeCtx())) as {
    id: string;
    models: unknown[];
    defaultModel?: string;
  }[];
  assert.deepEqual(text[0].models, [{ id: 'gpt-1', label: 'GPT 1' }]);
  assert.equal(text[0].defaultModel, 'gpt-1');
  assert.deepEqual(text[1].models, []);
  assert.equal(text[1].defaultModel, undefined);
  const images = (await handlers['images.connections']({}, makeCtx())) as {
    id: string;
    models: unknown[];
    defaultModel?: string;
  }[];
  assert.deepEqual(images[0].models, [{ id: 'sdxl', label: 'SDXL' }]);
  assert.equal(images[0].defaultModel, 'sdxl');
});

test('saved text models attach per connection; legacy entries resolve by URL + key', () => {
  const settings = settingsWith({
    text_connections: [textConn('c1', 'https://api.openai.com/v1', 'k1'), textConn('c2', 'https://openrouter.ai/api/v1')],
    saved_text_models: [
      savedText({ id: 'm1', connection_id: 'c1', model: 'gpt-4o', label: 'GPT 4o' }),
      // The connection was removed: nothing to attach to.
      savedText({ id: 'm2', connection_id: 'gone', model: 'gpt-3.5', label: 'Old' }),
      // Legacy (no connection_id): trailing slash normalized, empty key matches c2.
      savedText({ id: 'm3', base_url: 'https://openrouter.ai/api/v1/', model: 'mixtral', label: '' }),
      // Legacy with a key: matches the connection with the same key.
      savedText({ id: 'm4', base_url: 'https://api.openai.com/v1', api_key: 'k1', model: 'gpt-4o-mini', label: 'Mini' }),
      // Legacy that matches no listed connection: left out.
      savedText({ id: 'm5', base_url: 'https://elsewhere.example.com/v1', api_key: 'k9', model: 'local-1', label: 'Local' }),
    ],
    task_models: { chat: 'm1' },
  });
  const models = textConnectionModels(settings);
  assert.deepEqual(models.c1.models, [
    { id: 'gpt-4o', label: 'GPT 4o' },
    { id: 'gpt-4o-mini', label: 'Mini' },
  ]);
  assert.equal(models.c1.defaultModel, 'gpt-4o', 'the chat task default, on this connection');
  assert.deepEqual(models.c2.models, [{ id: 'mixtral', label: 'mixtral' }], 'empty label falls back to the model');
  assert.equal(models.c2.defaultModel, undefined);
  assert.deepEqual(Object.keys(models).sort(), ['c1', 'c2'], 'm2 and m5 are left out');
});

test('savedTextModelConnection: a legacy key matches only the same or an empty key', () => {
  const settings = settingsWith({
    text_connections: [textConn('c1', 'https://a.example.com', 'k1'), textConn('c2', 'https://a.example.com')],
  });
  assert.equal(
    savedTextModelConnection(settings, savedText({ id: 'x', base_url: 'https://a.example.com', api_key: 'k1', model: 'm' })),
    'c1'
  );
  assert.equal(
    savedTextModelConnection(settings, savedText({ id: 'x', base_url: 'https://a.example.com', api_key: 'nope', model: 'm' })),
    'c2',
    'c1 keeps its own key; c2 has none and is matched'
  );
  assert.equal(
    savedTextModelConnection(settings, savedText({ id: 'x', base_url: 'https://b.example.com', model: 'm' })),
    undefined
  );
});

test('saved image models attach per connection; legacy ones follow the default connection', () => {
  const base = normalizeSettings({});
  const settings = settingsWith({
    image_connections: [imageConn('ic1', 'a1111', 'http://127.0.0.1:7860'), imageConn('ic2', 'sogni', 'https://api.sogni.ai/v1')],
    image_profile: { ...base.image_profile, backend: 'a1111', connection_id: 'ic1' },
    saved_image_models: [
      savedImage({ id: 's1', connection_id: 'ic2', backend: 'sogni', model: 'sogni-xl', label: 'Sogni XL' }),
      // The connection was removed: left out.
      savedImage({ id: 's2', connection_id: 'gone', backend: 'a1111', model: 'old', label: 'Old' }),
      // Legacy: belongs to the default image connection when the backend matches.
      savedImage({ id: 's3', backend: 'a1111', model: 'sdxl', label: 'SDXL' }),
      // Legacy with a backend the default connection does not have: left out.
      savedImage({ id: 's4', backend: 'comfyui', model: 'wf', label: '' }),
    ],
    // The image task default is the legacy a1111 model, so the default image
    // connection stays ic1 and defaultModel lands there.
    task_models: { image: 's3' },
  });
  const models = imageConnectionModels(settings);
  assert.deepEqual(models.ic1.models, [{ id: 'sdxl', label: 'SDXL' }]);
  assert.equal(models.ic1.defaultModel, 'sdxl', 'the image task default, on this connection');
  assert.deepEqual(models.ic2.models, [{ id: 'sogni-xl', label: 'Sogni XL' }]);
  assert.equal(models.ic2.defaultModel, undefined);
  assert.deepEqual(Object.keys(models).sort(), ['ic1', 'ic2'], 's2 and s4 are left out');
});

test('the image task default moves defaultModel to the connection it resolves to', () => {
  const base = normalizeSettings({});
  const settings = settingsWith({
    image_connections: [imageConn('ic1', 'a1111', 'http://127.0.0.1:7860'), imageConn('ic2', 'sogni', 'https://api.sogni.ai/v1')],
    image_profile: { ...base.image_profile, backend: 'a1111', connection_id: 'ic1' },
    saved_image_models: [
      savedImage({ id: 's1', connection_id: 'ic2', backend: 'sogni', model: 'sogni-xl', label: 'Sogni XL' }),
      savedImage({ id: 's3', backend: 'a1111', model: 'sdxl', label: 'SDXL' }),
    ],
    // The image task default is on ic2: resolveActiveImageProfile follows it, so
    // the default image connection becomes ic2 and the legacy a1111 model no
    // longer matches it.
    task_models: { image: 's1' },
  });
  const models = imageConnectionModels(settings);
  assert.deepEqual(models.ic2.models, [{ id: 'sogni-xl', label: 'Sogni XL' }]);
  assert.equal(models.ic2.defaultModel, 'sogni-xl');
  assert.equal(models.ic1, undefined, 'the default connection moved to ic2 (sogni)');
});

test('savedImageModelConnection: the synthesized default (id "") is not a listed connection', () => {
  const base = normalizeSettings({});
  // No image connections and no linked profile connection: defaultImageConnection
  // synthesizes one with id '', which no list entry carries and no connectionId
  // can address — legacy models are left out (they still work via model alone).
  const settings = settingsWith({
    image_connections: [],
    image_profile: {
      ...base.image_profile,
      backend: 'a1111',
      connection_id: undefined,
      a1111: { ...base.image_profile.a1111, base_url: 'http://127.0.0.1:7860' },
    },
    saved_image_models: [savedImage({ id: 's3', backend: 'a1111', model: 'sdxl', label: 'SDXL' })],
  });
  assert.equal(savedImageModelConnection(settings, settings.saved_image_models[0]), undefined);
  assert.deepEqual(imageConnectionModels(settings), {});
});

test('v2 calls accept saved model ids together with their connectionId', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const ctx = makeCtx();
  await handlers['llm.chat'](
    { messages: [{ role: 'user', content: 'hi' }], connectionId: 'c1', model: 'gpt-1' },
    ctx
  );
  const chatArgs = calls.find((c) => c.method === 'chatV2')?.args as { connectionId?: string; model?: string };
  assert.equal(chatArgs.connectionId, 'c1');
  assert.equal(chatArgs.model, 'gpt-1');

  await handlers['images.generate']({ prompt: 'x', connectionId: 'ic1', model: 'sdxl' }, ctx);
  await handlers['images.edit']({ prompt: 'x', image: PNG_DATA_URL, denoise: 0.5, connectionId: 'ic1', model: 'sdxl' }, ctx);
  const engineArgs = calls.filter((c) => c.method === 'imageEngine').map((c) => c.args);
  assert.deepEqual(engineArgs, [
    { connectionId: 'ic1', model: 'sdxl' },
    { connectionId: 'ic1', model: 'sdxl' },
  ]);
});

// ---- World images: cards.images and cards.setImage ----

test('cards.images: card entries always, chat entries only with chat.read', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const withChat = (await handlers['cards.images']({ id: 'w1' }, makeCtx())) as {
    portrait?: string;
    npcs: Record<string, unknown>[];
    locations: Record<string, unknown>[];
  };
  assert.deepEqual(calls[0].args, { id: 'w1', includeChat: true });
  assert.ok(withChat.portrait?.startsWith('data:image/png;base64,'));
  assert.equal(withChat.npcs.length, 2);
  assert.equal(withChat.npcs[0].source, 'card');
  assert.equal(withChat.npcs[0].description, 'Cartographer');
  assert.equal(withChat.npcs[0].visualTags, 'tall, grey cloak');
  assert.ok((withChat.npcs[0].image as string).startsWith('data:image/png;base64,'));
  assert.deepEqual(
    { source: withChat.npcs[1].source, chatId: withChat.npcs[1].chatId, chatTitle: withChat.npcs[1].chatTitle },
    { source: 'chat', chatId: 'ch1', chatTitle: 'The Long Night' }
  );
  assert.equal(withChat.npcs[1].image, undefined, 'no image stored: omitted, entry kept');
  assert.equal(withChat.locations[0].source, 'card');
  assert.equal(withChat.locations[0].image, undefined);

  // Without chat.read the chat entries are omitted silently.
  const noChat = (await handlers['cards.images']({ id: 'w1' }, makeCtx([], undefined, ['cards.read']))) as {
    npcs: Record<string, unknown>[];
  };
  assert.deepEqual(calls[1].args, { id: 'w1', includeChat: false });
  assert.equal(noChat.npcs.length, 1);
  assert.equal(noChat.npcs[0].source, 'card');
});

test('cards.images: unknown card fails; params are validated', async () => {
  const { deps } = fakeDepsV2({ cardImages: async () => null });
  const handlers = createApiHandlers(deps);
  await expectBridgeError(handlers['cards.images']({ id: 'nope' }, makeCtx()), 'failed', 'Card not found');
  await expectBridgeError(handlers['cards.images']({}, makeCtx()), 'bad_request');
  await expectBridgeError(handlers['cards.images']({ id: '' }, makeCtx()), 'bad_request');
});

test('cards.setImage: portrait reuses setPortrait; npc/location go to setCardImage', async () => {
  const { deps, calls } = fakeDepsV2();
  const handlers = createApiHandlers(deps);
  const ctx = makeCtx();
  assert.deepEqual(await handlers['cards.setImage']({ id: 'w1', target: 'portrait', image: PNG_DATA_URL }, ctx), {
    ok: true,
  });
  assert.equal(calls[0].method, 'setPortrait');
  assert.deepEqual(calls[0].args, { id: 'w1', size: PNG_SIZE });

  assert.deepEqual(
    await handlers['cards.setImage']({ id: 'w1', target: 'npc', targetId: 'n1', image: PNG_DATA_URL }, ctx),
    { ok: true }
  );
  assert.deepEqual(calls[1].args, { id: 'w1', target: 'npc', targetId: 'n1', image: `<blob ${PNG_SIZE}B>` });

  assert.deepEqual(
    await handlers['cards.setImage']({ id: 'w1', target: 'location', targetId: 'loc1', image: PNG_DATA_URL }, ctx),
    { ok: true }
  );
  assert.deepEqual(calls[2].args, { id: 'w1', target: 'location', targetId: 'loc1', image: `<blob ${PNG_SIZE}B>` });

  // A chat target passes chatId through (this ctx holds chat.read).
  await handlers['cards.setImage']({ id: 'w1', target: 'npc', targetId: 'n2', chatId: 'ch1', image: PNG_DATA_URL }, ctx);
  assert.deepEqual(calls[3].args, {
    id: 'w1',
    target: 'npc',
    targetId: 'n2',
    chatId: 'ch1',
    image: `<blob ${PNG_SIZE}B>`,
  });
});

test('cards.setImage: validation and the chat.read rule', async () => {
  const { deps, calls } = fakeDepsV2();
  const h = createApiHandlers(deps)['cards.setImage'];
  const ctx = makeCtx();
  await expectBridgeError(h({ id: 'w1', target: 'banner', image: PNG_DATA_URL }, ctx), 'bad_request', 'target');
  await expectBridgeError(h({ id: 'w1', target: 'npc', image: PNG_DATA_URL }, ctx), 'bad_request', 'targetId');
  await expectBridgeError(h({ id: 'w1', target: 'npc', targetId: 'n1', image: 'nope' }, ctx), 'bad_request', 'png, jpeg or webp');
  await expectBridgeError(h({ id: 'w1', target: 'location', targetId: 'l1', image: GIF_DATA_URL }, ctx), 'bad_request');
  // A chat target needs chat.read on top of cards.write.
  await expectBridgeError(
    h(
      { id: 'w1', target: 'npc', targetId: 'n1', chatId: 'ch1', image: PNG_DATA_URL },
      makeCtx([], undefined, ['cards.write'])
    ),
    'permission_denied',
    'chat.read'
  );
  assert.equal(calls.length, 0, 'no dep call ran for invalid params');
});

test('cards.setImage: dep errors (unknown card, chat or target, wrong chat) propagate', async () => {
  const { deps } = fakeDepsV2({
    setCardImage: async () => {
      throw new Error('Chat "Other" does not belong to card "World".');
    },
  });
  const h = createApiHandlers(deps)['cards.setImage'];
  await assert.rejects(
    Promise.resolve(h({ id: 'w1', target: 'npc', targetId: 'n1', chatId: 'ch9', image: PNG_DATA_URL }, makeCtx())),
    /does not belong to card/
  );
});
