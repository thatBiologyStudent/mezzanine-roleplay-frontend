import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBridge, MAX_PARAMS_BYTES, type BridgeOpts } from './bridge';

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
    addon: { id: 'dev.test.addon', permissions: ['cards.read'] },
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
  assert.equal(welcome.apiVersion, 1);
  assert.equal(welcome.addonId, 'dev.test.addon');
  assert.deepEqual(welcome.permissions, ['cards.read']);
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
