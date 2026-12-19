import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError, createBridge, MAX_PARAMS_BYTES, MAX_PARAMS_BYTES_LARGE, type BridgeOpts, type HandlerContext } from './bridge';
import { KNOWN_SLOTS } from './slots';

type Listener = (event: { data: unknown; source: unknown }) => unknown;

class FakeWin {
  listeners = new Set<Listener>();

  addEventListener(_type: 'message', listener: Listener): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'message', listener: Listener): void {
    this.listeners.delete(listener);
  }

  async dispatch(data: unknown, source: unknown): Promise<void> {
    await Promise.all([...this.listeners].map((l) => l({ data, source })));
  }
}

class FakeFrame {
  posted: unknown[] = [];

  postMessage(msg: unknown, _targetOrigin: string): void {
    this.posted.push(msg);
  }
}

function setup(overrides: Partial<BridgeOpts> = {}) {
  const win = new FakeWin();
  const frame = new FakeFrame();
  const bridge = createBridge({
    getFrameWindow: () => frame as unknown as Window,
    addon: { id: 'dev.test.addon', permissions: ['cards.read'], network: ['api.example.com'] },
    win: win as unknown as NonNullable<BridgeOpts['win']>,
    ...overrides,
  });
  return { win, frame, bridge };
}

function results(frame: FakeFrame): Array<Record<string, unknown>> {
  return frame.posted.filter(
    (m): m is Record<string, unknown> =>
      typeof m === 'object' && m !== null && (m as Record<string, unknown>).kind === 'result',
  );
}

test('messages from other sources are ignored', async () => {
  const { win, frame } = setup();
  await win.dispatch({ mz: 1, kind: 'hello', sdk: '1.0.0' }, { notTheFrame: true });
  assert.equal(frame.posted.length, 0);
});

test('hello gets a welcome with the granted permissions', async () => {
  const { win, frame } = setup({ context: { action: 'edit', cardId: 'c1' } });
  await win.dispatch({ mz: 1, kind: 'hello', sdk: '1.2.3' }, frame);
  assert.equal(frame.posted.length, 1);
  const welcome = frame.posted[0] as Record<string, unknown>;
  assert.equal(welcome.mz, 1);
  assert.equal(welcome.kind, 'welcome');
  assert.equal(welcome.apiVersion, 3);
  assert.equal(welcome.addonId, 'dev.test.addon');
  assert.deepEqual(welcome.permissions, ['cards.read']);
  assert.deepEqual(welcome.slots, [...KNOWN_SLOTS]);
  assert.deepEqual(welcome.network, ['api.example.com']);
  assert.deepEqual(welcome.context, { action: 'edit', cardId: 'c1' });
  assert.deepEqual(welcome.theme, { mode: 'dark', tokens: {} });
});

test('unknown method gets unknown_method', async () => {
  const { win, frame } = setup();
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'nope.nothing' }, frame);
  const [result] = results(frame);
  assert.equal(result.ok, false);
  assert.deepEqual(result.error, { code: 'unknown_method', message: 'Unknown method "nope.nothing".' });
});

test('a method whose permission was not granted gets permission_denied', async () => {
  const { win, frame } = setup();
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'cards.save' }, frame);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c2', method: 'personas.list' }, frame);
  const [a, b] = results(frame);
  assert.equal((a.error as { code: string }).code, 'permission_denied');
  assert.equal((b.error as { code: string }).code, 'permission_denied');
});

test('a granted call reaches its handler, even before any hello', async () => {
  const { win, frame } = setup({
    handlers: { 'cards.list': () => [{ id: 'c1', name: 'Aria' }] },
  });
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'cards.list' }, frame);
  const [result] = results(frame);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, [{ id: 'c1', name: 'Aria' }]);
});

test('a throwing handler becomes failed with the message only, no stack', async () => {
  const { win, frame } = setup({
    handlers: {
      'cards.list': () => {
        throw new Error('boom');
      },
    },
  });
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'cards.list' }, frame);
  const [result] = results(frame);
  assert.equal(result.ok, false);
  const error = result.error as { code: string; message: string };
  assert.equal(error.code, 'failed');
  assert.equal(error.message, 'boom');
  assert.ok(!error.message.includes('at '), 'no stack frames cross the bridge');
});

test('params over 10 MB get too_large', async () => {
  const { win, frame } = setup({ handlers: { 'storage.get': () => null } });
  const huge = 'x'.repeat(MAX_PARAMS_BYTES + 1);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'storage.get', params: huge }, frame);
  const [result] = results(frame);
  assert.equal(result.ok, false);
  assert.equal((result.error as { code: string }).code, 'too_large');
});

test('image-carrying methods get the 80 MB param budget, others keep 10 MB', async () => {
  const { win, frame } = setup({
    addon: { id: 'dev.test.addon', permissions: ['llm.chat', 'images.generate'], network: [] },
    handlers: { 'llm.chat': () => null, 'images.edit': () => null, 'storage.get': () => null },
  });
  // Over 10 MB but under 80 MB: allowed on the large-budget methods…
  const big = 'x'.repeat(MAX_PARAMS_BYTES + 1);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'llm.chat', params: big }, frame);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c2', method: 'images.edit', params: big }, frame);
  // …but still refused on a normal method.
  await win.dispatch({ mz: 1, kind: 'call', id: 'c3', method: 'storage.get', params: big }, frame);
  const [a, b, c] = results(frame);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(c.ok, false);
  assert.equal((c.error as { code: string }).code, 'too_large');

  // Over 80 MB is refused even on a large-budget method.
  const huge = 'x'.repeat(MAX_PARAMS_BYTES_LARGE + 1);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c4', method: 'llm.chat', params: huge }, frame);
  const d = results(frame).find((r) => r.id === 'c4');
  assert.equal(d?.ok, false);
  assert.equal((d?.error as { code: string; message: string }).code, 'too_large');
  assert.match((d?.error as { message: string }).message, /80 MB/);
});

test('a granted method without a handler gets failed "Not available yet"', async () => {
  const { win, frame } = setup();
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'cards.list' }, frame);
  const [result] = results(frame);
  assert.equal(result.ok, false);
  assert.deepEqual(result.error, { code: 'failed', message: 'Not available yet.' });
});

test('dispose removes the message listener', async () => {
  const { win, frame, bridge } = setup();
  assert.equal(win.listeners.size, 1);
  bridge.dispose();
  assert.equal(win.listeners.size, 0);
  await win.dispatch({ mz: 1, kind: 'hello', sdk: '1.0.0' }, frame);
  assert.equal(frame.posted.length, 0);
});

test('emit posts an event to the frame', () => {
  const { frame, bridge } = setup();
  bridge.emit('refresh', { a: 1 });
  assert.deepEqual(frame.posted[0], { mz: 1, kind: 'event', name: 'refresh', data: { a: 1 } });
});

test('callSlot: posts a slot message and resolves on the addon slotResult', async () => {
  const { win, frame, bridge } = setup();
  const pending = bridge.callSlot('summary', { chatText: 'hi' }, 1000);
  const slotMsg = frame.posted.find(
    (m) => (m as Record<string, unknown>).kind === 'slot',
  ) as Record<string, unknown>;
  assert.equal(slotMsg.id, 'slot-1');
  assert.equal(slotMsg.slot, 'summary');
  assert.deepEqual(slotMsg.input, { chatText: 'hi' });
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-1', ok: true, output: { summary: 'done' } }, frame);
  assert.deepEqual(await pending, { summary: 'done' });
});

test('callSlot: a missing output resolves with null; ids increment per bridge', async () => {
  const { win, frame, bridge } = setup();
  const a = bridge.callSlot('summary', null, 1000);
  const b = bridge.callSlot('summary', null, 1000);
  const ids = frame.posted
    .filter((m) => (m as Record<string, unknown>).kind === 'slot')
    .map((m) => (m as Record<string, unknown>).id);
  assert.deepEqual(ids, ['slot-1', 'slot-2']);
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-1', ok: true }, frame);
  assert.equal(await a, null, 'undefined output becomes null');
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-2', ok: true, output: 0 }, frame);
  assert.equal(await b, 0);
});

test('callSlot: an addon error rejects with BridgeError; unknown codes fall back to failed', async () => {
  const { win, frame, bridge } = setup();
  const a = bridge.callSlot('summary', null, 1000);
  const b = bridge.callSlot('summary', null, 1000);
  const pa = assert.rejects(a, (err) => err instanceof BridgeError && err.code === 'failed' && err.message === 'boom');
  const pb = assert.rejects(b, (err) => err instanceof BridgeError && err.code === 'failed' && err.message === 'weird');
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-1', ok: false, error: { code: 'failed', message: 'boom' } }, frame);
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-2', ok: false, error: { code: 'nonsense', message: 'weird' } }, frame);
  await pa;
  await pb;
});

test('callSlot: timeout rejects and a late answer is ignored', async () => {
  const { win, frame, bridge } = setup();
  const pending = bridge.callSlot('summary', null, 20);
  const assertion = assert.rejects(
    pending,
    (err) => err instanceof BridgeError && err.code === 'timeout' && err.message === 'The addon did not answer in time.',
  );
  await assertion;
  // A late answer for the dropped id is ignored silently (no crash, no reply).
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-1', ok: true, output: 'late' }, frame);
  assert.equal(frame.posted.filter((m) => (m as Record<string, unknown>).kind === 'result').length, 0);
});

test('callSlot: dispose rejects every pending call; later calls reject immediately', async () => {
  const { win, frame, bridge } = setup();
  const a = bridge.callSlot('summary', null, 10000);
  const b = bridge.callSlot('summary', null, 10000);
  const pa = assert.rejects(a, (err) => err instanceof BridgeError && err.code === 'cancelled');
  const pb = assert.rejects(b, (err) => err instanceof BridgeError && err.code === 'cancelled');
  bridge.dispose();
  await pa;
  await pb;
  await assert.rejects(bridge.callSlot('summary', null, 10), (err) => err instanceof BridgeError && err.code === 'cancelled');
  // Late answers are ignored.
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-1', ok: true }, frame);
});

test('callSlot: slotResult from another window is ignored', async () => {
  const { win, frame, bridge } = setup();
  const pending = bridge.callSlot('summary', null, 1000);
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-1', ok: true, output: 'fake' }, { notTheFrame: true });
  // Still pending: race against a short timer.
  const winner = await Promise.race([
    pending.then(() => 'settled'),
    new Promise((resolve) => setTimeout(() => resolve('pending'), 30)),
  ]);
  assert.equal(winner, 'pending', 'the fake answer from another window did not settle the call');
  await win.dispatch({ mz: 1, kind: 'slotResult', id: 'slot-1', ok: true, output: 'real' }, frame);
  assert.equal(await pending, 'real');
});

test('malformed messages are ignored silently', async () => {
  const { win, frame } = setup();
  for (const data of [
    null,
    42,
    'a string',
    {},
    { mz: 2, kind: 'hello', sdk: 'x' },
    { mz: 1, kind: 'call' },
    { mz: 1, kind: 'call', id: 5, method: 'cards.list' },
    { mz: 1, kind: 'slotResult', id: 5, ok: true },
    { mz: 1, kind: 'slotResult', id: 's1', ok: 'yes' },
    { mz: 1, kind: 'weird' },
  ]) {
    await win.dispatch(data, frame);
  }
  assert.equal(frame.posted.length, 0);
});

test('extraMethods extend the method table (dev hosts only)', async () => {
  const without = setup();
  await without.win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'dev.report' }, without.frame);
  assert.equal(
    (results(without.frame)[0].error as { code: string }).code,
    'unknown_method',
  );

  const withExtra = setup({
    extraMethods: { 'dev.report': null },
    handlers: { 'dev.report': (params) => ({ got: params }) },
  });
  await withExtra.win.dispatch(
    { mz: 1, kind: 'call', id: 'c1', method: 'dev.report', params: [1, 2] },
    withExtra.frame,
  );
  const [result] = results(withExtra.frame);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { got: [1, 2] });
});

test('a BridgeError answers with its own code; other throws stay failed', async () => {
  const { win, frame } = setup({
    handlers: {
      'cards.list': () => {
        throw new BridgeError('bad_request', 'bad params');
      },
      'storage.get': () => {
        throw new Error('plain failure');
      },
    },
  });
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'cards.list' }, frame);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c2', method: 'storage.get' }, frame);
  const [a, b] = results(frame);
  assert.deepEqual(a.error, { code: 'bad_request', message: 'bad params' });
  assert.deepEqual(b.error, { code: 'failed', message: 'plain failure' });
});

test('call.cancel aborts the in-flight call and answers it cancelled', async () => {
  const seenSignals: AbortSignal[] = [];
  const { win, frame } = setup({
    addon: { id: 'dev.test.addon', permissions: ['llm.chat'], network: ['api.example.com'] },
    handlers: {
      'llm.chat': (_params, ctx: HandlerContext) =>
        new Promise((resolve) => {
          seenSignals.push(ctx.signal);
          ctx.signal.addEventListener('abort', () => resolve('late answer'));
        }),
    },
  });
  // Start the long call without awaiting it, then cancel it.
  const pending = win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'llm.chat' }, frame);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c2', method: 'call.cancel', params: { id: 'c1' } }, frame);
  await pending;

  assert.ok(seenSignals[0]?.aborted, 'the handler signal was aborted');
  const cancelled = results(frame).find((r) => r.id === 'c1');
  assert.deepEqual(cancelled?.error, { code: 'cancelled', message: 'The call was cancelled.' });
  // The cancel call itself was answered, and the late handler result was NOT posted.
  const cancelResult = results(frame).find((r) => r.id === 'c2');
  assert.equal(cancelResult?.ok, true);
  assert.equal(results(frame).filter((r) => r.id === 'c1').length, 1);
});

test('call.cancel with a bad id is a bad_request; unknown ids are ignored', async () => {
  const { win, frame } = setup();
  await win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'call.cancel', params: { id: 5 } }, frame);
  await win.dispatch({ mz: 1, kind: 'call', id: 'c2', method: 'call.cancel', params: { id: 'no-such-call' } }, frame);
  const [a, b] = results(frame);
  assert.equal((a.error as { code: string }).code, 'bad_request');
  assert.equal(b.ok, true); // unknown target: nothing to cancel, still answered
});

test('dispose aborts in-flight calls and posts no result for them', async () => {
  const seenSignals: AbortSignal[] = [];
  const { win, frame, bridge } = setup({
    addon: { id: 'dev.test.addon', permissions: ['llm.chat'], network: ['api.example.com'] },
    handlers: {
      'llm.chat': (_params, ctx: HandlerContext) =>
        new Promise((resolve) => {
          seenSignals.push(ctx.signal);
          ctx.signal.addEventListener('abort', () => resolve('late answer'));
        }),
    },
  });
  const pending = win.dispatch({ mz: 1, kind: 'call', id: 'c1', method: 'llm.chat' }, frame);
  bridge.dispose();
  await pending;
  assert.ok(seenSignals[0]?.aborted, 'dispose aborted the handler signal');
  assert.equal(results(frame).length, 0, 'no result posted after dispose');
});

test('the handler context carries callId, signal and the granted network', async () => {
  const seenCtxs: HandlerContext[] = [];
  const { win, frame } = setup({
    handlers: {
      'cards.list': (_params, ctx: HandlerContext) => {
        seenCtxs.push(ctx);
        return [];
      },
    },
  });
  await win.dispatch({ mz: 1, kind: 'call', id: 'c9', method: 'cards.list' }, frame);
  assert.equal(seenCtxs[0]?.callId, 'c9');
  assert.ok(seenCtxs[0]?.signal instanceof AbortSignal);
  assert.deepEqual(seenCtxs[0]?.addon.network, ['api.example.com']);
});
