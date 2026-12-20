import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError, type HandlerContext } from '../bridge';
import { METHOD_PERMISSIONS } from '../protocol';
import { createApiHandlers } from './index';
import type { AddonHostDeps } from './deps';

interface Call {
  method: string;
  args: unknown;
}

/** Fake deps with the v3 members; override individual methods per test. */
function fakeDepsV3(overrides: Partial<AddonHostDeps> = {}) {
  const calls: Call[] = [];
  const record = (method: string, args: unknown) => calls.push({ method, args });
  const deps: AddonHostDeps = {
    chat: async (args) => {
      record('chat', args);
      return { text: 'answer', finishReason: 'stop' };
    },
    generateImage: async () => new Blob(['x'], { type: 'image/png' }),
    listCards: async () => [],
    getCard: async () => null,
    saveCard: async () => ({ id: 'x', created: true }),
    listLorebooks: async () => [],
    getLorebook: async () => null,
    saveLorebook: async () => ({ id: 'x', created: true }),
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
    fetch: async () => ({ status: 200, headers: {}, blob: new Blob(['']) }),
    listMemories: async (chatId) => {
      record('listMemories', chatId);
      return [
        { id: 'm2', content: 'second', keywords: [], pinned: false, source: 'auto', createdAt: 2000, updatedAt: 2000 },
        { id: 'm1', content: 'first', keywords: ['a'], pinned: true, source: 'manual', addonId: 'dev.test.addon', createdAt: 1000, updatedAt: 1000 },
      ];
    },
    addMemory: async (args) => {
      record('addMemory', args);
      return { id: 'mem-new' };
    },
    updateMemory: async (args) => {
      record('updateMemory', args);
      return true;
    },
    removeMemory: async (args) => {
      record('removeMemory', args);
      return true;
    },
    getChat: async (args) => {
      record('getChat', args);
      return {
        chatId: args.chatId,
        cardId: 'card-1',
        cardName: 'Card',
        messages: [{ role: 'user', content: 'hi' }],
      };
    },
    getChatState: async (chatId) => {
      record('getChatState', chatId);
      return {
        summary: 'The story so far',
        summaryMaxWords: 800,
        messageCount: 12,
        relations: [{ key: 'npc:kaelen', note: 'trusts you', updatedAt: 1234 }],
      };
    },
    setChatSummary: async (args) => {
      record('setChatSummary', args);
      return true;
    },
    getAddonSettings: async (addonId, chatId) => {
      record('getAddonSettings', { addonId, chatId });
      return { mode: 'a' };
    },
    ...overrides,
  };
  return { deps, calls };
}

function makeCtx(permissions?: string[]): HandlerContext {
  return {
    addon: {
      id: 'dev.test.addon',
      permissions: permissions ?? ['memory.read', 'memory.write', 'chat.read', 'llm.chat'],
      network: [],
    },
    context: null,
    theme: { mode: 'dark', tokens: {} },
    emit: () => {},
    callId: 'call-1',
    signal: new AbortController().signal,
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

test('v3 methods map to their permissions', () => {
  assert.equal(METHOD_PERMISSIONS['memory.list'], 'memory.read');
  assert.equal(METHOD_PERMISSIONS['memory.add'], 'memory.write');
  assert.equal(METHOD_PERMISSIONS['memory.update'], 'memory.write');
  assert.equal(METHOD_PERMISSIONS['memory.remove'], 'memory.write');
  assert.equal(METHOD_PERMISSIONS['chat.state'], 'memory.read');
  assert.equal(METHOD_PERMISSIONS['chat.setState'], 'memory.write');
  assert.equal(METHOD_PERMISSIONS['chat.get'], 'chat.read');
  assert.equal(METHOD_PERMISSIONS['settings.get'], null);
});

test('memory.list: sorted by createdAt, capped at 2000; chat missing -> not_found', async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['memory.list']({ chatId: 'c1' }, makeCtx())) as Array<{ id: string }>;
  assert.deepEqual(result.map((m) => m.id), ['m1', 'm2'], 'oldest first');
  assert.deepEqual(calls[0], { method: 'listMemories', args: 'c1' });

  const many = Array.from({ length: 2500 }, (_, i) => ({
    id: `m${i}`,
    content: 'c',
    keywords: [],
    pinned: false,
    source: 'auto' as const,
    createdAt: i,
    updatedAt: i,
  }));
  const { deps: deps2 } = fakeDepsV3({ listMemories: async () => many });
  const capped = (await createApiHandlers(deps2)['memory.list']({ chatId: 'c1' }, makeCtx())) as unknown[];
  assert.equal(capped.length, 2000);

  const { deps: deps3 } = fakeDepsV3({ listMemories: async () => null });
  await expectBridgeError(createApiHandlers(deps3)['memory.list']({ chatId: 'nope' }, makeCtx()), 'not_found', 'Chat not found');
  await expectBridgeError(handlers['memory.list']({}, makeCtx()), 'bad_request');
});

test('memory.list: missing dep answers "Not available yet"', async () => {
  const { deps } = fakeDepsV3({ listMemories: undefined });
  await expectBridgeError(createApiHandlers(deps)['memory.list']({ chatId: 'c1' }, makeCtx()), 'failed', 'Not available yet');
});

test('memory.add: trims content, defaults keywords/pinned, tags the addon id', async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['memory.add'](
    { chatId: 'c1', content: '  a memory  ' },
    makeCtx(),
  )) as { id: string };
  assert.equal(result.id, 'mem-new');
  assert.deepEqual(calls[0], {
    method: 'addMemory',
    args: { chatId: 'c1', content: 'a memory', keywords: [], pinned: false, addonId: 'dev.test.addon' },
  });

  await handlers['memory.add'](
    { chatId: 'c1', content: 'x', keywords: ['k1', 'k2'], pinned: true },
    makeCtx(),
  );
  assert.deepEqual(calls[1].args, {
    chatId: 'c1',
    content: 'x',
    keywords: ['k1', 'k2'],
    pinned: true,
    addonId: 'dev.test.addon',
  });
});

test('memory.add: validation errors', async () => {
  const { deps } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const ctx = makeCtx();
  await expectBridgeError(handlers['memory.add']({ chatId: 'c1', content: '   ' }, ctx), 'bad_request', 'content');
  await expectBridgeError(handlers['memory.add']({ chatId: 'c1', content: 'x'.repeat(4001) }, ctx), 'bad_request', 'content');
  await expectBridgeError(handlers['memory.add']({ chatId: 'c1', content: 5 }, ctx), 'bad_request');
  await expectBridgeError(
    handlers['memory.add']({ chatId: 'c1', content: 'x', keywords: Array.from({ length: 21 }, () => 'k') }, ctx),
    'bad_request',
    'keywords',
  );
  await expectBridgeError(
    handlers['memory.add']({ chatId: 'c1', content: 'x', keywords: ['k'.repeat(61)] }, ctx),
    'bad_request',
  );
  await expectBridgeError(handlers['memory.add']({ chatId: 'c1', content: 'x', keywords: 'no' }, ctx), 'bad_request');
  await expectBridgeError(handlers['memory.add']({ chatId: 'c1', content: 'x', pinned: 'yes' }, ctx), 'bad_request');

  const { deps: deps2 } = fakeDepsV3({ addMemory: async () => null });
  await expectBridgeError(
    createApiHandlers(deps2)['memory.add']({ chatId: 'nope', content: 'x' }, ctx),
    'not_found',
    'Chat not found',
  );
});

test('memory.update: passes only the provided fields; ownership and chat checks', async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['memory.update']({ chatId: 'c1', id: 'm1', pinned: true }, makeCtx())) as {
    ok: boolean;
  };
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls[0], { method: 'updateMemory', args: { chatId: 'c1', id: 'm1', pinned: true } });

  await handlers['memory.update']({ chatId: 'c1', id: 'm1', content: ' new ', keywords: ['k'] }, makeCtx());
  assert.deepEqual(calls[1].args, { chatId: 'c1', id: 'm1', content: 'new', keywords: ['k'] });

  const { deps: notOwned } = fakeDepsV3({ updateMemory: async () => false });
  await expectBridgeError(
    createApiHandlers(notOwned)['memory.update']({ chatId: 'c1', id: 'm1' }, makeCtx()),
    'not_found',
    'Memory not found in this chat',
  );
  const { deps: noChat } = fakeDepsV3({ updateMemory: async () => null });
  await expectBridgeError(
    createApiHandlers(noChat)['memory.update']({ chatId: 'nope', id: 'm1' }, makeCtx()),
    'not_found',
    'Chat not found',
  );
  await expectBridgeError(handlers['memory.update']({ chatId: 'c1' }, makeCtx()), 'bad_request');
});

test('memory.remove: ownership and chat checks', async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['memory.remove']({ chatId: 'c1', id: 'm1' }, makeCtx())) as { ok: boolean };
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls[0], { method: 'removeMemory', args: { chatId: 'c1', id: 'm1' } });

  const { deps: notOwned } = fakeDepsV3({ removeMemory: async () => false });
  await expectBridgeError(
    createApiHandlers(notOwned)['memory.remove']({ chatId: 'c1', id: 'm1' }, makeCtx()),
    'not_found',
    'Memory not found in this chat',
  );
  const { deps: noChat } = fakeDepsV3({ removeMemory: async () => null });
  await expectBridgeError(
    createApiHandlers(noChat)['memory.remove']({ chatId: 'nope', id: 'm1' }, makeCtx()),
    'not_found',
    'Chat not found',
  );
});

test('chat.get: shape, default limit 200, limit validation, unknown chat', async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['chat.get']({ chatId: 'c1' }, makeCtx())) as Record<string, unknown>;
  assert.deepEqual(result, {
    chatId: 'c1',
    cardId: 'card-1',
    cardName: 'Card',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.deepEqual(calls[0], { method: 'getChat', args: { chatId: 'c1', limit: 200 } });

  await handlers['chat.get']({ chatId: 'c1', limit: 50 }, makeCtx());
  assert.deepEqual(calls[1].args, { chatId: 'c1', limit: 50 });
  await expectBridgeError(handlers['chat.get']({ chatId: 'c1', limit: 0 }, makeCtx()), 'bad_request');
  await expectBridgeError(handlers['chat.get']({ chatId: 'c1', limit: 201 }, makeCtx()), 'bad_request');
  await expectBridgeError(handlers['chat.get']({ chatId: 'c1', limit: 1.5 }, makeCtx()), 'bad_request');

  const { deps: noChat } = fakeDepsV3({ getChat: async () => null });
  await expectBridgeError(
    createApiHandlers(noChat)['chat.get']({ chatId: 'nope' }, makeCtx()),
    'not_found',
    'Chat not found',
  );
});

test('chat.state and chat.setState', async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const state = (await handlers['chat.state']({ chatId: 'c1' }, makeCtx())) as Record<string, unknown>;
  assert.deepEqual(state, {
    summary: 'The story so far',
    summaryMaxWords: 800,
    messageCount: 12,
    relations: [{ key: 'npc:kaelen', note: 'trusts you', updatedAt: 1234 }],
  });
  assert.deepEqual(calls[0], { method: 'getChatState', args: 'c1' });

  const ok = (await handlers['chat.setState']({ chatId: 'c1', summary: 'New summary' }, makeCtx())) as {
    ok: boolean;
  };
  assert.deepEqual(ok, { ok: true });
  assert.deepEqual(calls[1], { method: 'setChatSummary', args: { chatId: 'c1', summary: 'New summary' } });

  await expectBridgeError(handlers['chat.setState']({ chatId: 'c1', summary: 'x'.repeat(20001) }, makeCtx()), 'bad_request');
  await expectBridgeError(handlers['chat.setState']({ chatId: 'c1' }, makeCtx()), 'bad_request');

  const { deps: noChat } = fakeDepsV3({ getChatState: async () => null, setChatSummary: async () => null });
  const handlers2 = createApiHandlers(noChat);
  await expectBridgeError(handlers2['chat.state']({ chatId: 'nope' }, makeCtx()), 'not_found');
  await expectBridgeError(handlers2['chat.setState']({ chatId: 'nope', summary: 's' }, makeCtx()), 'not_found');
});

test('settings.get: passes the addon id and chatId (null when absent)', async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['settings.get']({}, makeCtx())) as Record<string, unknown>;
  assert.deepEqual(result, { mode: 'a' });
  assert.deepEqual(calls[0], { method: 'getAddonSettings', args: { addonId: 'dev.test.addon', chatId: null } });

  await handlers['settings.get']({ chatId: 'c1' }, makeCtx());
  assert.deepEqual(calls[1].args, { addonId: 'dev.test.addon', chatId: 'c1' });
  await expectBridgeError(handlers['settings.get']({ chatId: 5 }, makeCtx()), 'bad_request');
});

test("llm.chat: task 'scene_prompt' is accepted on both the v1 and v2 paths", async () => {
  const { deps, calls } = fakeDepsV3();
  const handlers = createApiHandlers(deps);
  const ctx = makeCtx(['llm.chat']);

  // v1 path: plain {role, content} messages.
  await handlers['llm.chat'](
    { messages: [{ role: 'user', content: 'draw the scene' }], task: 'scene_prompt' },
    ctx,
  );
  const v1 = calls.find((c) => c.method === 'chat');
  assert.equal((v1?.args as { task?: string }).task, 'scene_prompt');

  // v2 path: a v2 field routes to chatV2.
  const { deps: deps2, calls: calls2 } = fakeDepsV3({
    chatV2: async (args) => {
      calls2.push({ method: 'chatV2', args });
      return { text: 'v2', toolCalls: [] };
    },
  });
  const handlers2 = createApiHandlers(deps2);
  await handlers2['llm.chat'](
    { messages: [{ role: 'user', content: 'draw' }], task: 'scene_prompt', connectionId: 'c1' },
    ctx,
  );
  const v2 = calls2.find((c) => c.method === 'chatV2');
  assert.equal((v2?.args as { task?: string }).task, 'scene_prompt');

  await expectBridgeError(
    handlers['llm.chat']({ messages: [{ role: 'user', content: 'x' }], task: 'nonsense' }, ctx),
    'bad_request',
    'task',
  );
});
