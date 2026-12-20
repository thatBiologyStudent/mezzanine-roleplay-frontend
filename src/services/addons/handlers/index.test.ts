import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError, type HandlerContext } from '../bridge';
import { METHOD_PERMISSIONS } from '../protocol';
import { createApiHandlers } from './index';
import type { AddonHostDeps } from './deps';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;

interface Call {
  method: string;
  args: unknown;
}

/** Fake deps recording every call; override individual methods per test. */
function fakeDeps(overrides: Partial<AddonHostDeps> = {}) {
  const calls: Call[] = [];
  const record = (method: string, args: unknown) => calls.push({ method, args });
  const deps: AddonHostDeps = {
    chat: async (args) => {
      record('chat', args);
      return { text: 'hello', finishReason: 'stop' };
    },
    generateImage: async (args) => {
      record('generateImage', args);
      return new Blob([Uint8Array.from(atob(PNG_B64), (c) => c.charCodeAt(0))], { type: 'image/png' });
    },
    listCards: async (args) => {
      record('listCards', args);
      return [{ id: 'c1', name: 'Aria', kind: 'character', tags: ['fantasy'], updatedAt: 1, hasPortrait: true }];
    },
    getCard: async (id) => {
      record('getCard', id);
      return { kind: 'character', card: { spec: 'v3', data: { name: 'Aria' } }, portrait: new Blob(['x'], { type: 'image/png' }) };
    },
    saveCard: async (args) => {
      record('saveCard', args);
      return { id: 'new-id', created: true };
    },
    listLorebooks: async () => {
      record('listLorebooks', null);
      return [{ id: 'l1', name: 'World', description: 'places', entryCount: 2, updatedAt: 1 }];
    },
    getLorebook: async (id) => {
      record('getLorebook', id);
      return {
        id,
        book: {
          name: 'World',
          description: 'places',
          entries: [
            { id: 'e1', name: 'Kael', keys: ['kael'], content: 'The elven king.', enabled: true, priority: 10, constant: false },
          ],
        },
      };
    },
    saveLorebook: async (args) => {
      record('saveLorebook', args);
      return { id: 'new-id', created: true };
    },
    setPortrait: async (id, image) => {
      record('setPortrait', { id, size: image.size });
    },
    listPersonas: async () => {
      record('listPersonas', null);
      return [{ id: 'p1', name: 'Me', description: 'the user' }];
    },
    currentChat: async () => {
      record('currentChat', null);
      return {
        chatId: 'ch1',
        cardId: 'c1',
        cardName: 'Aria',
        messages: Array.from({ length: 250 }, (_, i) => ({ role: 'user' as const, content: `m${i}` })),
      };
    },
    storageGet: async (addonId, key) => {
      record('storageGet', { addonId, key });
      return { stored: true };
    },
    storageSet: async (addonId, key, value) => {
      record('storageSet', { addonId, key, value });
    },
    storageRemove: async (addonId, key) => {
      record('storageRemove', { addonId, key });
    },
    storageKeys: async (addonId) => {
      record('storageKeys', addonId);
      return ['a', 'b'];
    },
    setTitle: async (addonId, title) => {
      record('setTitle', { addonId, title });
    },
    pickFile: async (args) => {
      record('pickFile', args);
      return { name: 'card.json', blob: new Blob(['{"name":"Aria"}'], { type: 'application/json' }) };
    },
    saveFile: async (args) => {
      record('saveFile', { name: args.name, size: args.blob.size });
      return true;
    },
    fetch: async (args) => {
      record('fetch', args);
      return {
        status: 200,
        headers: { 'content-type': 'text/plain' },
        blob: new Blob(['response body'], { type: 'text/plain' }),
      };
    },
    ...overrides,
  };
  return { deps, calls };
}

function makeCtx(events: { name: string; data: unknown }[] = [], signal?: AbortSignal): HandlerContext {
  return {
    addon: {
      id: 'dev.test.addon',
      permissions: ['llm.chat', 'images.generate', 'cards.read', 'cards.write', 'personas.read', 'chat.read'],
      network: ['api.example.com', '*.cdn.example.com', 'localhost'],
    },
    context: null,
    theme: { mode: 'dark', tokens: {} },
    emit: (name, data) => events.push({ name, data }),
    callId: 'call-1',
    signal: signal ?? new AbortController().signal,
  };
}

/** Asserts a BridgeError with the given code (and optional message part). */
async function expectBridgeError(promise: unknown, code: string, messagePart?: string) {
  await assert.rejects(Promise.resolve(promise), (err: unknown) => {
    assert.ok(err instanceof BridgeError, `expected BridgeError, got ${String(err)}`);
    assert.equal(err.code, code);
    if (messagePart) assert.ok(err.message.includes(messagePart), `message "${err.message}" should include "${messagePart}"`);
    return true;
  });
}

test('llm.chat happy path passes messages and sampling to deps.chat', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = await handlers['llm.chat'](
    { messages: [{ role: 'user', content: 'hi' }], maxTokens: 100, temperature: 0.5, task: 'utility' },
    makeCtx()
  );
  assert.deepEqual(result, { text: 'hello', finishReason: 'stop' });
  const args = calls[0].args as { messages: unknown[]; maxTokens: number; task: string };
  assert.equal(args.messages.length, 1);
  assert.equal(args.maxTokens, 100);
  assert.equal(args.task, 'utility');
});

test('llm.chat bad_request cases', async () => {
  const { deps } = fakeDeps();
  const h = createApiHandlers(deps)['llm.chat'];
  const ctx = makeCtx();
  await expectBridgeError(h({ messages: [] }, ctx), 'bad_request');
  await expectBridgeError(h({ messages: [{ role: 'tool', content: 'x' }] }, ctx), 'bad_request', 'role');
  await expectBridgeError(h({ messages: [{ role: 'user', content: 'x' }], maxTokens: 0 }, ctx), 'bad_request');
  await expectBridgeError(h({ messages: [{ role: 'user', content: 'x' }], temperature: 3 }, ctx), 'bad_request');
  await expectBridgeError(
    h({ messages: [{ role: 'user', content: 'a'.repeat(300_000) }, { role: 'user', content: 'b'.repeat(300_000) }] }, ctx),
    'bad_request',
    'too long'
  );
});

test('llm.chat with stream emits llm.delta events and returns the full text', async () => {
  const events: { name: string; data: unknown }[] = [];
  const { deps } = fakeDeps({
    chat: async ({ onDelta }) => {
      onDelta?.('Hel');
      onDelta?.('lo');
      return { text: 'Hello' };
    },
  });
  const handlers = createApiHandlers(deps);
  const result = await handlers['llm.chat'](
    { messages: [{ role: 'user', content: 'hi' }], stream: true },
    makeCtx(events)
  );
  assert.deepEqual(result, { text: 'Hello' });
  assert.deepEqual(events, [
    { name: 'llm.delta', data: { callId: 'call-1', delta: 'Hel' } },
    { name: 'llm.delta', data: { callId: 'call-1', delta: 'lo' } },
  ]);
});

test('the abort signal reaches deps.chat', async () => {
  const controller = new AbortController();
  const { deps } = fakeDeps({
    chat: async ({ signal }) => {
      await new Promise((r) => setTimeout(r, 20));
      return { text: signal.aborted ? 'aborted' : 'done' };
    },
  });
  const handlers = createApiHandlers(deps);
  const promise = handlers['llm.chat']({ messages: [{ role: 'user', content: 'hi' }] }, makeCtx([], controller.signal));
  controller.abort();
  const result = (await promise) as { text: string };
  assert.equal(result.text, 'aborted');
});

test('images.generate returns a data URL; bad params are rejected', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['images.generate']({ prompt: 'a castle', width: 512, height: 512 }, makeCtx())) as {
    dataUrl: string;
    mime: string;
  };
  assert.ok(result.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(result.mime, 'image/png');
  assert.equal((calls[0].args as { width: number }).width, 512);

  const h = handlers['images.generate'];
  const ctx = makeCtx();
  await expectBridgeError(h({ prompt: '' }, ctx), 'bad_request');
  await expectBridgeError(h({ prompt: 'x', width: 100 }, ctx), 'bad_request');
  await expectBridgeError(h({ prompt: 'x', negativePrompt: 'n'.repeat(3000) }, ctx), 'bad_request');
});

test('cards.list passes the kind filter; bad kind is rejected', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['cards.list']({ kind: 'world' }, makeCtx())) as unknown[];
  assert.equal(result.length, 1);
  assert.deepEqual(calls[0].args, { kind: 'world' });
  await expectBridgeError(handlers['cards.list']({ kind: 'planet' }, makeCtx()), 'bad_request');
});

test('cards.get returns the card and portrait data URL; unknown id fails', async () => {
  const { deps } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['cards.get']({ id: 'c1' }, makeCtx())) as { id: string; portrait?: string };
  assert.equal(result.id, 'c1');
  assert.ok(result.portrait?.startsWith('data:image/png;base64,'));
  await expectBridgeError(handlers['cards.get']({ id: '' }, makeCtx()), 'bad_request');

  const missing = createApiHandlers(fakeDeps({ getCard: async () => null }).deps);
  await expectBridgeError(missing['cards.get']({ id: 'nope' }, makeCtx()), 'failed', 'not found');
});

test('cards.save creates and updates; rejects bad cards and portraits', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const created = (await handlers['cards.save']({ card: { spec: 'v2', data: { name: 'Aria' } } }, makeCtx())) as {
    id: string;
    created: boolean;
  };
  assert.deepEqual(created, { id: 'new-id', created: true });

  await handlers['cards.save']({ card: { spec: 'v3' }, id: 'c1', portrait: PNG_DATA_URL }, makeCtx());
  const update = calls[calls.length - 1].args as { id: string; portrait: Blob | null };
  assert.equal(update.id, 'c1');
  assert.ok(update.portrait instanceof Blob);

  const h = handlers['cards.save'];
  const ctx = makeCtx();
  await expectBridgeError(h({ card: 'not-an-object' }, ctx), 'bad_request');
  await expectBridgeError(h({ card: { data: 'x'.repeat(6 * 1024 * 1024) } }, ctx), 'bad_request', 'too large');
  await expectBridgeError(h({ card: {}, portrait: 'data:text/plain;base64,aGk=' }, ctx), 'bad_request', 'portrait');
  await expectBridgeError(h({ card: {}, portrait: 'not-a-data-url' }, ctx), 'bad_request');
});

test('cards.setPortrait validates the image and calls deps', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = await handlers['cards.setPortrait']({ id: 'c1', image: PNG_DATA_URL }, makeCtx());
  assert.deepEqual(result, { ok: true });
  assert.equal(calls[0].method, 'setPortrait');
  await expectBridgeError(handlers['cards.setPortrait']({ id: 'c1', image: 'data:image/gif;base64,R0lGOD==' }, makeCtx()), 'bad_request');
  await expectBridgeError(handlers['cards.setPortrait']({ id: '', image: PNG_DATA_URL }, makeCtx()), 'bad_request');
});

test('lorebooks methods map to their permissions', () => {
  assert.equal(METHOD_PERMISSIONS['lorebooks.list'], 'lorebooks.read');
  assert.equal(METHOD_PERMISSIONS['lorebooks.get'], 'lorebooks.read');
  assert.equal(METHOD_PERMISSIONS['lorebooks.save'], 'lorebooks.write');
});

test('lorebooks.list returns the summaries; non-object params are rejected', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['lorebooks.list']({}, makeCtx())) as unknown[];
  assert.equal(result.length, 1);
  assert.equal(calls[0].method, 'listLorebooks');
  await expectBridgeError(handlers['lorebooks.list']('nope', makeCtx()), 'bad_request');
});

test('lorebooks.get returns the book; unknown id fails', async () => {
  const { deps } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['lorebooks.get']({ id: 'l1' }, makeCtx())) as { id: string; book: { name: string } };
  assert.equal(result.id, 'l1');
  assert.equal(result.book.name, 'World');
  await expectBridgeError(handlers['lorebooks.get']({ id: '' }, makeCtx()), 'bad_request');

  const missing = createApiHandlers(fakeDeps({ getLorebook: async () => null }).deps);
  await expectBridgeError(missing['lorebooks.get']({ id: 'nope' }, makeCtx()), 'failed', 'Lorebook not found.');
});

test('lorebooks.save creates and updates; whitelists entries and validates the book', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const created = (await handlers['lorebooks.save'](
    {
      book: {
        name: 'World',
        description: 'places',
        entries: [{ name: 'Kael', keys: ['kael'], content: 'The elven king.', extra: 'dropped' }],
      },
    },
    makeCtx()
  )) as { id: string; created: boolean };
  assert.deepEqual(created, { id: 'new-id', created: true });

  const args = calls[calls.length - 1].args as {
    id?: string;
    book: { name: string; entries: Array<Record<string, unknown>> };
  };
  assert.equal(args.id, undefined);
  assert.equal(args.book.name, 'World');
  const entry = args.book.entries[0];
  assert.deepEqual(Object.keys(entry).sort(), ['constant', 'content', 'enabled', 'id', 'keys', 'name', 'priority']);
  assert.ok(typeof entry.id === 'string' && entry.id.length > 0, 'a missing entry id becomes a uuid');
  assert.equal(entry.enabled, true);
  assert.equal(entry.priority, 10);
  assert.equal(entry.constant, false);

  // Update passes the id through and keeps a provided entry id.
  await handlers['lorebooks.save'](
    { id: 'l1', book: { name: 'World 2', entries: [{ id: 'e1', name: 'Kael', content: 'x' }] } },
    makeCtx()
  );
  const update = calls[calls.length - 1].args as { id: string; book: { entries: Array<{ id: string }> } };
  assert.equal(update.id, 'l1');
  assert.equal(update.book.entries[0].id, 'e1');

  const h = handlers['lorebooks.save'];
  const ctx = makeCtx();
  await expectBridgeError(h({ book: 'not-an-object' }, ctx), 'bad_request');
  await expectBridgeError(h({ book: { name: 'x'.repeat(6 * 1024 * 1024) } }, ctx), 'bad_request', 'too large');
  await expectBridgeError(h({ book: {} }, ctx), 'bad_request', 'book.name');
  await expectBridgeError(h({ book: { name: '' } }, ctx), 'bad_request');
  await expectBridgeError(h({ book: { name: 'ok', entries: 'nope' } }, ctx), 'bad_request', 'entries');
  await expectBridgeError(h({ book: { name: 'ok', entries: [42] } }, ctx), 'bad_request');
});

test('personas.list returns the personas; non-object params are rejected', async () => {
  const { deps } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['personas.list']({}, makeCtx())) as unknown[];
  assert.equal(result.length, 1);
  await expectBridgeError(handlers['personas.list']('nope', makeCtx()), 'bad_request');
});

test('chat.current returns the last 200 messages, or null', async () => {
  const { deps } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['chat.current']({}, makeCtx())) as { messages: unknown[] };
  assert.equal(result.messages.length, 200);
  const empty = createApiHandlers(fakeDeps({ currentChat: async () => null }).deps);
  assert.equal(await empty['chat.current']({}, makeCtx()), null);
  await expectBridgeError(handlers['chat.current'](42, makeCtx()), 'bad_request');
});

test('storage methods are per-addon and validate keys and values', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const ctx = makeCtx();
  assert.deepEqual(await handlers['storage.get']({ key: 'a' }, ctx), { stored: true });
  assert.equal((calls[0].args as { addonId: string }).addonId, 'dev.test.addon');
  assert.equal(await handlers['storage.set']({ key: 'a', value: { n: 1 } }, ctx), null);
  assert.equal(await handlers['storage.remove']({ key: 'a' }, ctx), null);
  assert.deepEqual(await handlers['storage.keys']({}, ctx), ['a', 'b']);

  await expectBridgeError(handlers['storage.get']({ key: '' }, ctx), 'bad_request');
  await expectBridgeError(handlers['storage.set']({ key: 'a' }, ctx), 'bad_request', 'value');
  await expectBridgeError(handlers['storage.set']({ key: 'a', value: 'x'.repeat(6 * 1024 * 1024) }, ctx), 'bad_request', 'too large');
  await expectBridgeError(handlers['storage.keys']('nope', ctx), 'bad_request');
});

test('ui.setTitle passes the addon id and title; long titles are rejected', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  assert.equal(await handlers['ui.setTitle']({ title: 'My addon' }, makeCtx()), null);
  assert.deepEqual(calls[0].args, { addonId: 'dev.test.addon', title: 'My addon' });
  await expectBridgeError(handlers['ui.setTitle']({ title: 'x'.repeat(81) }, makeCtx()), 'bad_request');
});

test('files.open returns text or a data URL, null when cancelled', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const text = (await handlers['files.open']({ accept: ['.json'] }, makeCtx())) as { name: string; text: string };
  assert.equal(text.name, 'card.json');
  assert.equal(text.text, '{"name":"Aria"}');
  assert.deepEqual((calls[0].args as { accept: string[] }).accept, ['.json']);

  const dataUrl = (await handlers['files.open']({ as: 'dataUrl' }, makeCtx())) as { dataUrl: string };
  assert.ok(dataUrl.dataUrl.startsWith('data:application/json;base64,'));

  const cancelled = createApiHandlers(fakeDeps({ pickFile: async () => null }).deps);
  assert.equal(await cancelled['files.open']({}, makeCtx()), null);

  const h = handlers['files.open'];
  const ctx = makeCtx();
  await expectBridgeError(h({ accept: ['json'] }, ctx), 'bad_request', 'extension');
  await expectBridgeError(h({ as: 'binary' }, ctx), 'bad_request');
});

test('files.open refuses files over 20 MB', async () => {
  const { deps } = fakeDeps({
    pickFile: async () => ({ name: 'big.bin', blob: new Blob([new Uint8Array(21 * 1024 * 1024)]) }),
  });
  const handlers = createApiHandlers(deps);
  await expectBridgeError(handlers['files.open']({}, makeCtx()), 'failed', 'too large');
});

test('files.save takes exactly one of text/dataUrl and a safe filename', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  assert.deepEqual(await handlers['files.save']({ name: 'out.json', text: '{}' }, makeCtx()), { saved: true });
  assert.equal((calls[0].args as { name: string }).name, 'out.json');
  assert.deepEqual(await handlers['files.save']({ name: 'img.png', dataUrl: PNG_DATA_URL }, makeCtx()), { saved: true });

  const h = handlers['files.save'];
  const ctx = makeCtx();
  await expectBridgeError(h({ name: 'x', text: 'a', dataUrl: PNG_DATA_URL }, ctx), 'bad_request', 'exactly one');
  await expectBridgeError(h({ name: 'x' }, ctx), 'bad_request');
  await expectBridgeError(h({ name: '../evil.json', text: '{}' }, ctx), 'bad_request');
  await expectBridgeError(h({ name: 'a/b.json', text: '{}' }, ctx), 'bad_request');
});

test('net.fetch allows declared hosts, filters headers and returns the body', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['net.fetch'](
    {
      url: 'https://api.example.com/zen',
      method: 'POST',
      headers: { authorization: 'Bearer addon-key', cookie: 'secret', origin: 'null', 'x-custom': 'yes' },
      body: '{"a":1}',
    },
    makeCtx()
  )) as { status: number; body: string };
  assert.equal(result.status, 200);
  assert.equal(result.body, 'response body');
  const args = calls[0].args as { headers: Record<string, string>; method: string };
  assert.equal(args.method, 'POST');
  assert.deepEqual(args.headers, { authorization: 'Bearer addon-key', 'x-custom': 'yes' });
});

test('net.fetch base64 mode encodes the response', async () => {
  const { deps } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const result = (await handlers['net.fetch']({ url: 'https://api.example.com/x', as: 'base64' }, makeCtx())) as { body: string };
  assert.equal(result.body, btoa('response body'));
});

test('net.fetch refuses undeclared hosts, http and IP literals', async () => {
  const { deps, calls } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const h = handlers['net.fetch'];
  const ctx = makeCtx();
  await expectBridgeError(h({ url: 'https://evil.example.org/' }, ctx), 'permission_denied');
  await expectBridgeError(h({ url: 'http://api.example.com/' }, ctx), 'permission_denied');
  await expectBridgeError(h({ url: 'https://192.168.1.1/' }, ctx), 'permission_denied');
  await expectBridgeError(h({ url: 'https://example.com/' }, ctx), 'permission_denied'); // bare domain vs *.cdn.example.com
  await expectBridgeError(h({ url: 'not a url' }, ctx), 'permission_denied');
  assert.equal(calls.length, 0, 'deps.fetch never ran');

  // wildcard subdomains and localhost (http too) are allowed
  await h({ url: 'https://a.b.cdn.example.com/x' }, ctx);
  await h({ url: 'http://localhost:5173/x' }, ctx);
  assert.equal(calls.length, 2);
});

test('net.fetch validates method, body and response size', async () => {
  const { deps } = fakeDeps();
  const handlers = createApiHandlers(deps);
  const h = handlers['net.fetch'];
  const ctx = makeCtx();
  await expectBridgeError(h({ url: 'https://api.example.com/', method: 'FOO' }, ctx), 'bad_request');
  await expectBridgeError(h({ url: 'https://api.example.com/', body: 'x' }, ctx), 'bad_request', 'GET');
  await expectBridgeError(h({ url: 'https://api.example.com/', as: 'hex' }, ctx), 'bad_request');

  const big = createApiHandlers(
    fakeDeps({ fetch: async () => ({ status: 200, headers: {}, blob: new Blob([new Uint8Array(21 * 1024 * 1024)]) }) }).deps
  );
  await expectBridgeError(big['net.fetch']({ url: 'https://api.example.com/' }, ctx), 'failed', 'too large');
});
