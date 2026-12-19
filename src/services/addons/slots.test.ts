import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatSession, StoryPlan, StoryThread, StoryTime } from '../../types';
import type { ImportedChat } from '../chatImport';
import type { AddonInfo, Manifest } from './types';
import {
  createSlotRunner,
  builtinSceneTrigger,
  getPipelineLog,
  lastPipelineError,
  onPipelineLog,
  recordPipelineRun,
  shouldAdvancePlanStep,
  shouldCheckStoryClock,
  validateSlotOutput,
  type PipelineEntry,
  type SlotRunnerDeps,
} from './slots';

function manifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    id: 'com.example.a',
    name: 'A',
    version: '1.0.0',
    apiVersion: 2,
    author: 'me',
    description: '',
    entry: 'index.html',
    permissions: [],
    network: [],
    contributes: { newCard: [], cardActions: [] },
    ...overrides,
  };
}

function addon(overrides: Partial<AddonInfo> = {}): AddonInfo {
  return {
    id: 'com.example.a',
    activeVersion: '1.0.0',
    previousVersion: null,
    source: { kind: 'file' },
    enabled: true,
    grantedPermissions: [],
    grantedNetwork: [],
    installedAt: 1000,
    updatedAt: 1000,
    autoUpdate: false,
    beta: false,
    pendingUpdate: null,
    manifest: manifest(),
    ...overrides,
  };
}

function providerAddon(overrides: Partial<AddonInfo> = {}): AddonInfo {
  return addon({
    id: 'com.example.provider',
    grantedPermissions: ['pipeline.provide', 'chat.read', 'memory.write'],
    manifest: manifest({
      id: 'com.example.provider',
      name: 'Provider',
      slots: ['summary'],
      settings: [
        {
          id: 'mode',
          label: 'Mode',
          type: 'select',
          scope: 'chat',
          options: [
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ],
        },
      ],
    }),
    ...overrides,
  });
}

function chat(overrides: Partial<ChatSession> = {}): ChatSession {
  return { id: 'chat-1', ...overrides } as ChatSession;
}

// ---------------------------------------------------------------------------
// Output validators
// ---------------------------------------------------------------------------

test('validateSlotOutput: summary', () => {
  assert.equal(validateSlotOutput('summary', { summary: '  Hello world  ' }), 'Hello world');
  assert.equal((validateSlotOutput('summary', { summary: 'x'.repeat(25000) }) as string).length, 20000);
  assert.throws(() => validateSlotOutput('summary', {}), /summary/);
  assert.throws(() => validateSlotOutput('summary', { summary: 5 }), /summary/);
  assert.throws(() => validateSlotOutput('summary', { summary: '   ' }), /empty/);
});

test('validateSlotOutput: memory.extract', () => {
  assert.deepEqual(
    validateSlotOutput('memory.extract', {
      memories: [{ content: '  first  ', keywords: [' k1 ', '', 'k2'] }, { content: 'second' }],
    }),
    [
      { content: 'first', keywords: ['k1', 'k2'] },
      { content: 'second', keywords: [] },
    ],
  );
  // Empty contents are dropped; at most 50 items; content cut at 4000.
  assert.deepEqual(validateSlotOutput('memory.extract', { memories: [{ content: '  ' }] }), []);
  const many = validateSlotOutput('memory.extract', {
    memories: Array.from({ length: 60 }, (_, i) => ({ content: `m${i}` })),
  }) as unknown[];
  assert.equal(many.length, 50);
  const long = validateSlotOutput('memory.extract', { memories: [{ content: 'x'.repeat(5000) }] }) as Array<{
    content: string;
  }>;
  assert.equal(long[0].content.length, 4000);
  // Keywords: trimmed, empties dropped, max 20, each cut at 60.
  const kw = validateSlotOutput('memory.extract', {
    memories: [
      {
        content: 'c',
        keywords: [...Array.from({ length: 25 }, (_, i) => `k${i}`), '   ', 'y'.repeat(70)],
      },
    ],
  }) as Array<{ keywords: string[] }>;
  assert.equal(kw[0].keywords.length, 20);
  assert.ok(kw[0].keywords.every((k) => k.length <= 60 && k.length > 0));
  assert.throws(() => validateSlotOutput('memory.extract', { memories: 'x' }), /memory.extract/);
  assert.throws(() => validateSlotOutput('memory.extract', { memories: [{ content: 5 }] }), /content/);
  assert.throws(
    () => validateSlotOutput('memory.extract', { memories: [{ content: 'c', keywords: 'x' }] }),
    /keywords/,
  );
});

test('validateSlotOutput: memory.recall', () => {
  assert.deepEqual(validateSlotOutput('memory.recall', { ids: ['a', 'b'], reasons: { a: 'why' } }), {
    ids: ['a', 'b'],
    reasons: { a: 'why' },
  });
  assert.deepEqual(validateSlotOutput('memory.recall', { ids: ['a'] }), { ids: ['a'], reasons: undefined });
  const many = validateSlotOutput('memory.recall', {
    ids: Array.from({ length: 600 }, (_, i) => `id${i}`),
  }) as { ids: string[] };
  assert.equal(many.ids.length, 500);
  assert.throws(() => validateSlotOutput('memory.recall', { ids: 'x' }), /memory.recall/);
  assert.throws(() => validateSlotOutput('memory.recall', { ids: [1] }), /strings/);
  assert.throws(() => validateSlotOutput('memory.recall', { ids: [], reasons: { a: 1 } }), /reasons/);
});

test('validateSlotOutput: memory.embed', () => {
  const scores = validateSlotOutput('memory.embed', { scores: { a: 0.5, b: 2, c: -1 } }) as Map<string, number>;
  assert.ok(scores instanceof Map);
  assert.deepEqual([...scores.entries()], [
    ['a', 0.5],
    ['b', 1],
    ['c', 0],
  ]);
  assert.throws(() => validateSlotOutput('memory.embed', { scores: 'x' }), /memory.embed/);
  assert.throws(() => validateSlotOutput('memory.embed', { scores: { a: 'x' } }), /finite/);
  assert.throws(() => validateSlotOutput('memory.embed', { scores: { a: NaN } }), /finite/);
});

test('validateSlotOutput: memory.keywords', () => {
  assert.deepEqual(validateSlotOutput('memory.keywords', { keywords: { m1: [' a ', '', 'b'] } }), {
    m1: ['a', 'b'],
  });
  assert.throws(() => validateSlotOutput('memory.keywords', { keywords: [] }), /memory.keywords/);
  assert.throws(() => validateSlotOutput('memory.keywords', { keywords: { m1: 'x' } }), /keywords/);
});

test('validateSlotOutput: relations', () => {
  assert.deepEqual(
    validateSlotOutput('relations', { relations: { npc1: ' likes you ', npc2: '   ' }, progress: 'p' }),
    { relations: { npc1: 'likes you' }, progress: 'p' },
  );
  assert.deepEqual(validateSlotOutput('relations', { relations: {} }), { relations: {}, progress: '' });
  const long = validateSlotOutput('relations', {
    relations: { npc1: 'n'.repeat(3000) },
    progress: 'p'.repeat(5000),
  }) as { relations: Record<string, string>; progress: string };
  assert.equal(long.relations.npc1.length, 2000);
  assert.equal(long.progress.length, 4000);
  assert.throws(() => validateSlotOutput('relations', { relations: 'x' }), /relations/);
  assert.throws(() => validateSlotOutput('relations', { relations: { npc1: 5 } }), /string/);
  assert.throws(() => validateSlotOutput('relations', { relations: {}, progress: 5 }), /progress/);
});

test('validateSlotOutput: scene.prompt', () => {
  assert.deepEqual(
    validateSlotOutput('scene.prompt', { prompt: ' a prompt ', negativePrompt: 'neg', keepArtStyle: true }),
    { prompt: 'a prompt', negativePrompt: 'neg', keepArtStyle: true },
  );
  assert.deepEqual(validateSlotOutput('scene.prompt', { prompt: 'p' }), {
    prompt: 'p',
    negativePrompt: '',
    keepArtStyle: false,
  });
  assert.equal(
    (validateSlotOutput('scene.prompt', { prompt: 'p', keepArtStyle: 'yes' }) as { keepArtStyle: boolean })
      .keepArtStyle,
    false,
  );
  const long = validateSlotOutput('scene.prompt', {
    prompt: 'p'.repeat(5000),
    negativePrompt: 'n'.repeat(3000),
  }) as { prompt: string; negativePrompt: string };
  assert.equal(long.prompt.length, 4000);
  assert.equal(long.negativePrompt.length, 2000);
  assert.throws(() => validateSlotOutput('scene.prompt', {}), /scene.prompt/);
  assert.throws(() => validateSlotOutput('scene.prompt', { prompt: '  ' }), /empty/);
  assert.throws(() => validateSlotOutput('scene.prompt', { prompt: 'p', negativePrompt: 5 }), /negativePrompt/);
});

test('validateSlotOutput: clock', () => {
  const time: StoryTime = {
    month: 'october',
    day: 13,
    weekday: 'friday',
    time: '07:20',
    label: 'ignored',
  };
  assert.deepEqual(validateSlotOutput('clock', { time }), {
    month: 'October',
    day: 13,
    weekday: 'Friday',
    time: '07:20',
    label: 'October - Day 13 - Friday - 07:20',
  });
  assert.equal(validateSlotOutput('clock', { time: null }), null);
  assert.throws(() => validateSlotOutput('clock', {}), /clock/);
  assert.throws(() => validateSlotOutput('clock', { time: { ...time, time: '25:00' } }), /valid StoryTime/);
  assert.throws(() => validateSlotOutput('clock', { time: { ...time, day: '13' } }), /StoryTime/);
});

test('validateSlotOutput: storyPlan.check', () => {
  assert.equal(validateSlotOutput('storyPlan.check', { done: true }), true);
  assert.equal(validateSlotOutput('storyPlan.check', { done: false }), false);
  assert.throws(() => validateSlotOutput('storyPlan.check', {}), /storyPlan.check/);
  assert.throws(() => validateSlotOutput('storyPlan.check', { done: 'yes' }), /boolean/);
});

test('validateSlotOutput: storyPlan.create uses the built-in plan parser', () => {
  let id = 0;
  const plan = validateSlotOutput(
    'storyPlan.create',
    {
      premise: 'A new arc',
      steps: [
        { title: 'First', detail: 'Begin', duration: 'about an hour', minutes: 60 },
        { title: 'Second', duration: 'about a day' },
      ],
    },
    { now: 100, makeId: () => `plan-${++id}` },
  ) as StoryPlan;
  assert.equal(plan.created_at, 100);
  assert.equal(plan.premise, 'A new arc');
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].duration_minutes, 60);
  assert.equal(plan.steps[1].duration_minutes, 1440);
  assert.equal(plan.steps[0].id, 'plan-1');
  assert.equal(plan.id, 'plan-3');
  assert.throws(
    () => validateSlotOutput('storyPlan.create', { steps: [{ title: 'Only one' }] }),
    /usable plan/,
  );
  assert.throws(() => validateSlotOutput('storyPlan.create', { steps: 'no' }), /usable plan/);
});

test('validateSlotOutput: threads keeps ids stable and enforces maxOpen', () => {
  const old: StoryThread = {
    id: 'thr-old',
    title: 'Old thread',
    status: 'open',
    touched_at_msg: 1,
    created_at: 5,
    updated_at: 5,
  };
  const threads = validateSlotOutput(
    'threads',
    {
      threads: [
        { id: 'thr-old', title: 'Old updated', status: 'open', touched_at_msg: 2, updated_at: 20 },
        { title: 'New thread', status: 'open' },
      ],
    },
    { threads: [old], now: 10, branchLength: 3, maxOpen: 1, makeId: () => 'thr-new' },
  ) as StoryThread[];
  assert.equal(threads.length, 2);
  assert.equal(threads[0].id, 'thr-old');
  assert.equal(threads[0].created_at, 5);
  assert.equal(threads[0].status, 'faded');
  assert.equal(threads[1].id, 'thr-new');
  assert.equal(threads[1].status, 'open');
  assert.equal(threads.filter((t) => t.status === 'open').length, 1);
  const custom = validateSlotOutput(
    'threads',
    { threads: [{ id: 'thr-custom', title: 'Custom', status: 'open' }] },
    { threads: [old] },
  ) as StoryThread[];
  assert.equal(custom[0].id, 'thr-custom');
  assert.throws(
    () =>
      validateSlotOutput('threads', {
        threads: [
          { id: 'thr-same', title: 'One', status: 'open' },
          { id: 'thr-same', title: 'Two', status: 'open' },
        ],
      }),
    /duplicate thread id/,
  );
  assert.throws(
    () => validateSlotOutput('threads', { threads: [{ title: 'X', status: 'invalid' }] }),
    /status/,
  );
  assert.throws(
    () => validateSlotOutput('threads', { threads: [{ id: 4, title: 'X', status: 'open' }] }),
    /id must be a string/,
  );
});

test('validateSlotOutput: presence', () => {
  assert.deepEqual(
    validateSlotOutput('presence', { changes: [{ id: 'a', active: true }, { id: 'a', active: false }, { id: 'b', active: false }] }),
    [{ id: 'a', active: true }, { id: 'b', active: false }],
  );
  assert.throws(() => validateSlotOutput('presence', { changes: 'x' }), /presence/);
  assert.throws(() => validateSlotOutput('presence', { changes: [{ id: 'a', active: 'yes' }] }), /boolean/);
});

test('validateSlotOutput: discovery reuses scan cleaning', () => {
  const found = validateSlotOutput(
    'discovery',
    {
      npcs: [
        { name: 'Lira', desc: ' A guide ', visual: ' red coat ' },
        { name: 'Invented', desc: 'not in the reply' },
      ],
      places: [{ name: 'Quay', desc: ' A harbour ' }],
    },
    { reply: 'Lira enters the Quay.', speakers: ['Tobin'] },
  ) as { npcs: Array<{ name: string; desc: string }>; places: Array<{ name: string }> };
  assert.deepEqual(found.npcs.map((n) => n.name), ['Lira', 'Tobin']);
  assert.equal(found.npcs[0].desc, 'A guide');
  assert.deepEqual(found.places, [{ name: 'Quay', desc: 'A harbour' }]);
  assert.throws(() => validateSlotOutput('discovery', { npcs: 'x', places: [] }), /discovery/);
});

test('validateSlotOutput: lorebook.match keeps candidate order and drops unknown or duplicate ids', () => {
  assert.deepEqual(
    validateSlotOutput('lorebook.match', { ids: ['b', 'unknown', 'a', 'b'] }, { lorebookIds: ['a', 'b'] }),
    { ids: ['b', 'a'] },
  );
  assert.deepEqual(validateSlotOutput('lorebook.match', { ids: ['a', 'a'] }), { ids: ['a'] });
  assert.throws(() => validateSlotOutput('lorebook.match', { ids: 'a' }), /lorebook.match/);
  assert.throws(() => validateSlotOutput('lorebook.match', { ids: [1] }), /strings/);
});

test('validateSlotOutput: prompt.block trims and caps text; empty means no block', () => {
  assert.deepEqual(validateSlotOutput('prompt.block', { text: '  hello  ' }), { text: 'hello' });
  assert.deepEqual(validateSlotOutput('prompt.block', { text: '   ' }), { text: '' });
  assert.equal(
    (validateSlotOutput('prompt.block', { text: 'x'.repeat(5000) }) as { text: string }).text.length,
    4000,
  );
  assert.throws(() => validateSlotOutput('prompt.block', {}), /prompt.block/);
  assert.throws(() => validateSlotOutput('prompt.block', { text: 4 }), /prompt.block/);
});

test('validateSlotOutput: speaker.pick matches cast names case-insensitively', () => {
  const cast = [
    { name: 'Kaelen Orlov', active: true },
    { name: 'Mira', active: false },
  ];
  assert.equal(
    validateSlotOutput('speaker.pick', { speaker: '  kaelen orlov  ' }, { cast }),
    'Kaelen Orlov',
  );
  assert.equal(validateSlotOutput('speaker.pick', { speaker: null }, { cast }), null);
  assert.throws(
    () => validateSlotOutput('speaker.pick', { speaker: 'Stranger' }, { cast }),
    /unknown cast name/,
  );
  assert.throws(() => validateSlotOutput('speaker.pick', { speaker: 4 }, { cast }), /speaker/);
  assert.throws(() => validateSlotOutput('speaker.pick', {}, { cast }), /speaker.pick/);
});

test('validateSlotOutput: impersonate trims, caps and rejects empty text', () => {
  assert.equal(validateSlotOutput('impersonate', { text: '  Hello there  ' }), 'Hello there');
  assert.equal(
    (validateSlotOutput('impersonate', { text: 'x'.repeat(5000) }) as string).length,
    4000,
  );
  assert.throws(() => validateSlotOutput('impersonate', { text: '   ' }), /empty/);
  assert.throws(() => validateSlotOutput('impersonate', {}), /impersonate/);
  assert.throws(() => validateSlotOutput('impersonate', { text: 4 }), /impersonate/);
});

test('validateSlotOutput: scene.trigger requires a boolean', () => {
  assert.equal(validateSlotOutput('scene.trigger', { illustrate: true }), true);
  assert.equal(validateSlotOutput('scene.trigger', { illustrate: false }), false);
  assert.throws(() => validateSlotOutput('scene.trigger', { illustrate: 'yes' }), /scene.trigger/);
  assert.throws(() => validateSlotOutput('scene.trigger', {}), /scene.trigger/);
});

test('validateSlotOutput: backdrop.prompt trims, caps and validates the negative prompt', () => {
  assert.deepEqual(
    validateSlotOutput('backdrop.prompt', { prompt: '  A castle  ', negativePrompt: 'people' }),
    { prompt: 'A castle', negativePrompt: 'people' },
  );
  assert.deepEqual(validateSlotOutput('backdrop.prompt', { prompt: ' A castle ' }), {
    prompt: 'A castle',
    negativePrompt: undefined,
  });
  assert.equal(
    (validateSlotOutput('backdrop.prompt', { prompt: 'x'.repeat(2500) }) as { prompt: string }).prompt.length,
    2000,
  );
  assert.throws(() => validateSlotOutput('backdrop.prompt', { prompt: '  ' }), /empty/);
  assert.throws(() => validateSlotOutput('backdrop.prompt', {}), /backdrop.prompt/);
  assert.throws(
    () => validateSlotOutput('backdrop.prompt', { prompt: 'x', negativePrompt: 4 }),
    /negativePrompt/,
  );
});

test('validateSlotOutput: reply.post trims and rejects a balloon', () => {
  assert.equal(
    validateSlotOutput('reply.post', { text: '  polished reply  ' }, { original: 'original' }),
    'polished reply',
  );
  const original = 'x'.repeat(1000);
  assert.equal(
    validateSlotOutput('reply.post', { text: 'y'.repeat(4000) }, { original }),
    'y'.repeat(4000),
  );
  assert.throws(
    () => validateSlotOutput('reply.post', { text: 'y'.repeat(4001) }, { original }),
    /too long/,
  );
  assert.throws(() => validateSlotOutput('reply.post', { text: '   ' }, { original }), /empty/);
  assert.throws(() => validateSlotOutput('reply.post', {}, { original }), /reply.post/);
});

test('validateSlotOutput: prompt.final checks roles, final role and size', () => {
  const original = [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'previous' },
  ];
  const valid = [
    { role: 'system', content: 'system' },
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'changed' },
  ];
  assert.deepEqual(
    validateSlotOutput('prompt.final', { messages: valid }, { original }),
    valid,
  );
  assert.throws(
    () =>
      validateSlotOutput(
        'prompt.final',
        { messages: [{ role: 'user', content: 'changed' }] },
        { original },
      ),
    /last message role/,
  );
  assert.throws(
    () =>
      validateSlotOutput(
        'prompt.final',
        { messages: [{ role: 'tool', content: 'bad' }] },
        { original },
      ),
    /invalid message role/,
  );
  assert.throws(() => validateSlotOutput('prompt.final', { messages: [] }, { original }), /non-empty/);
  const shortOriginal = [{ role: 'user', content: '1234567890' }];
  assert.throws(
    () =>
      validateSlotOutput(
        'prompt.final',
        { messages: [{ role: 'user', content: 'x'.repeat(20021) }] },
        { original: shortOriginal },
      ),
    /too large/,
  );
});

test('validateSlotOutput: card.assist trims, caps and rejects empty text', () => {
  assert.equal(validateSlotOutput('card.assist', { text: '  Helpful text  ' }), 'Helpful text');
  assert.equal((validateSlotOutput('card.assist', { text: 'x'.repeat(20001) }) as string).length, 20000);
  assert.throws(() => validateSlotOutput('card.assist', { text: '   ' }), /empty/);
  assert.throws(() => validateSlotOutput('card.assist', {}), /card.assist/);
});

test('validateSlotOutput: world.convert trims, excludes names and caps roster entries', () => {
  const result = validateSlotOutput(
    'world.convert',
    {
      name: '  New World  ',
      premise: '  A premise.  ',
      rules: '  Rules.  ',
      npcs: [
        { name: ' Card ', description: 'excluded' },
        { name: ' ', description: 'empty' },
        ...Array.from({ length: 45 }, (_, i) => ({ name: `NPC ${i}`, description: ` description ${i} ` })),
      ],
      locations: [{ name: ' PERSONA ', description: 'excluded' }, { name: ' Harbour ', description: ' A place. ' }],
    },
    { exclude: ['card', 'Persona'] },
  ) as { name: string; premise: string; rules: string; npcs: Array<{ name: string; description: string }>; locations: Array<{ name: string; description: string }> };
  assert.equal(result.name, 'New World');
  assert.equal(result.premise, 'A premise.');
  assert.equal(result.rules, 'Rules.');
  assert.equal(result.npcs.length, 40);
  assert.equal(result.npcs[0].name, 'NPC 0');
  assert.equal(result.npcs[0].description, 'description 0');
  assert.deepEqual(result.locations, [{ name: 'Harbour', description: 'A place.' }]);
  assert.throws(
    () => validateSlotOutput('world.convert', { premise: ' ', npcs: [], locations: [] }),
    /premise/,
  );
  assert.throws(
    () => validateSlotOutput('world.convert', { premise: 'ok', npcs: [{ name: 4 }], locations: [] }),
    /name/,
  );
});

test('validateSlotOutput: import.format applies defaults and validates messages', () => {
  const result = validateSlotOutput(
    'import.format',
    {
      chat: {
        title: '  ',
        messages: [
          { role: 'user', name: 'You', content: ' Hello ' },
          { role: 'assistant', name: 'Bot', content: 'Hi', created_at: 2000 },
        ],
      },
    },
    { now: 1000, fileName: 'my_file.json' },
  ) as ImportedChat;
  assert.equal(result.format, 'addon');
  assert.equal(result.title, 'my file');
  assert.equal(result.userName, 'You');
  assert.equal(result.characterName, '');
  assert.deepEqual(result.messages.map((message) => message.created_at), [1000, 2000]);
  assert.equal(result.messages[0].content, ' Hello ');
  assert.equal(validateSlotOutput('import.format', { chat: null }), null);
  assert.throws(() => validateSlotOutput('import.format', { chat: { messages: [] } }), /non-empty/);
  assert.throws(
    () => validateSlotOutput('import.format', { chat: { messages: [{ role: 'tool', name: 'x', content: 'x' }] } }),
    /role/,
  );
  assert.throws(
    () => validateSlotOutput('import.format', { chat: { messages: [{ role: 'user', name: 'x', content: 'x', created_at: 'bad' }] } }),
    /created_at/,
  );
  const many = validateSlotOutput('import.format', {
    chat: {
      messages: Array.from({ length: 20001 }, (_, i) => ({ role: 'user', name: 'You', content: `${i}` })),
    },
  }) as ImportedChat;
  assert.equal(many.messages.length, 20000);
});

test('validateSlotOutput: unknown slot throws', () => {
  assert.throws(() => validateSlotOutput('nope', {}), /Unknown slot/);
});

// ---------------------------------------------------------------------------
// Pipeline log
// ---------------------------------------------------------------------------

function entry(overrides: Partial<PipelineEntry> = {}): PipelineEntry {
  return {
    at: 1,
    slot: 'summary',
    addonId: 'com.example.a',
    addonName: 'A',
    ms: 5,
    ok: true,
    ...overrides,
  };
}

test('pipeline log: ring buffer of 200, listeners, lastPipelineError', () => {
  const before = getPipelineLog().length;
  for (let i = 0; i < 205; i++) recordPipelineRun(entry({ slot: 'test.ring', at: i }));
  const log = getPipelineLog();
  assert.equal(log.length, 200, 'the ring buffer keeps the last 200 entries');
  assert.equal(log[log.length - 1].at, 204);
  assert.ok(log.length >= before);

  const seen: number[] = [];
  const unsubscribe = onPipelineLog((entries) => seen.push(entries.length));
  recordPipelineRun(entry({ slot: 'test.ring' }));
  assert.equal(seen.length, 1, 'the listener is called on each record');
  unsubscribe();
  recordPipelineRun(entry({ slot: 'test.ring' }));
  assert.equal(seen.length, 1, 'unsubscribed listeners are not called');

  // lastPipelineError: most recent entry for the slot, unless a later one succeeded.
  recordPipelineRun(entry({ slot: 'test.err', ok: false, error: 'boom' }));
  assert.equal(lastPipelineError('test.err')?.error, 'boom');
  recordPipelineRun(entry({ slot: 'test.err', ok: true }));
  assert.equal(lastPipelineError('test.err'), undefined, 'a later ok entry supersedes the failure');
  recordPipelineRun(entry({ slot: 'test.err', ok: false, error: 'again' }));
  assert.equal(lastPipelineError('test.err')?.error, 'again');
  assert.equal(lastPipelineError('test.never'), undefined);
});

// ---------------------------------------------------------------------------
// runSlot
// ---------------------------------------------------------------------------

function setup(overrides: Partial<SlotRunnerDeps> = {}) {
  const notifications: Array<{ type: string; title: string; description?: string }> = [];
  const calls: Array<{ addon: AddonInfo; slot: string; input: unknown; timeoutMs: number }> = [];
  const callSlot =
    overrides.callSlot ?? (async () => ({ summary: 'from addon' }));
  const runner = createSlotRunner({
    ...overrides,
    callSlot: async (addon, slot, input, timeoutMs) => {
      calls.push({ addon, slot, input, timeoutMs });
      return callSlot(addon, slot, input, timeoutMs);
    },
    notify: overrides.notify ?? ((t) => notifications.push(t)),
    now: overrides.now ?? (() => 1000),
  });
  return { runner, notifications, calls };
}

const identity = (v: unknown) => v as string;

test('runSlot: no provider -> the builtin runs, no callSlot', async () => {
  const { runner, calls } = setup();
  const result = await runner.runSlot(
    'summary',
    { addons: [], settings: {}, chat: null },
    { chatText: 'hi' },
    async () => 'builtin',
    identity,
  );
  assert.equal(result.value, 'builtin');
  assert.equal(result.by, null);
  assert.equal(result.fallbackReason, undefined);
  assert.equal(calls.length, 0);
});

test('runSlot: provider ok -> value, by, addon input with settings and timeout', async () => {
  const { runner, calls } = setup();
  const provider = providerAddon();
  const result = await runner.runSlot(
    'summary',
    { addons: [provider], settings: {}, chat: null },
    { chatText: 'hi' },
    async () => 'builtin',
    identity,
  );
  assert.equal(result.value, 'from addon');
  assert.equal(result.by?.id, 'com.example.provider');
  assert.equal(result.fallbackReason, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].timeoutMs, 120000, 'summary timeout');
  const input = calls[0].input as Record<string, unknown>;
  assert.equal(input.chatText, 'hi', 'the caller input is passed through');
  assert.equal(input.chatId, null);
  assert.deepEqual(input.settings, { mode: 'a' }, 'settings default to the first option value');
});

test('runSlot: chat id and chat-scoped setting values reach the addon input', async () => {
  const { runner, calls } = setup();
  const provider = providerAddon();
  await runner.runSlot(
    'summary',
    {
      addons: [provider],
      settings: { addon_extensions: { values: { 'com.example.provider': { mode: 'a' } } } },
      chat: chat({ addon_overrides: { 'com.example.provider': { values: { mode: 'b' } } } }),
    },
    {},
    async () => 'builtin',
    identity,
  );
  const input = calls[0].input as Record<string, unknown>;
  assert.equal(input.chatId, 'chat-1');
  assert.deepEqual(input.settings, { mode: 'b' }, 'the chat-scoped value wins');
});

test('runSlot: provider throws -> builtin + fallbackReason + one notify', async () => {
  const { runner, notifications } = setup({
    callSlot: async () => {
      throw new Error('boom');
    },
  });
  const provider = providerAddon();
  const result = await runner.runSlot(
    'summary',
    { addons: [provider], settings: {}, chat: null },
    {},
    async () => 'builtin',
    identity,
  );
  assert.equal(result.value, 'builtin');
  assert.equal(result.by, null);
  assert.equal(result.fallbackReason, 'boom');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'warning');
  assert.equal(notifications[0].title, 'Provider failed: Story summary');
  assert.match(notifications[0].description ?? '', /Used Mezzanine's built-in step instead\. boom/);
});

test('runSlot: a second failure of the same addon+slot does not notify again', async () => {
  const { runner, notifications } = setup({
    callSlot: async () => {
      throw new Error('boom');
    },
  });
  const provider = providerAddon();
  const ctx = { addons: [provider], settings: {}, chat: null };
  await runner.runSlot('summary', ctx, {}, async () => 'builtin', identity);
  await runner.runSlot('summary', ctx, {}, async () => 'builtin', identity);
  assert.equal(notifications.length, 1);
});

test('runSlot: invalid output and a throwing adapt both fall back', async () => {
  const { runner, notifications } = setup({
    callSlot: async () => ({ summary: 42 }), // wrong shape
  });
  const provider = providerAddon();
  const ctx = { addons: [provider], settings: {}, chat: null };
  const invalid = await runner.runSlot('summary', ctx, {}, async () => 'builtin', identity);
  assert.equal(invalid.value, 'builtin');
  assert.equal(invalid.by, null);
  assert.match(invalid.fallbackReason ?? '', /summary/);

  const { runner: runner2 } = setup({
    callSlot: async () => ({ summary: 'ok' }),
  });
  const adapted = await runner2.runSlot(
    'summary',
    { addons: [provider], settings: {}, chat: null },
    {},
    async () => 'builtin',
    () => {
      throw new Error('adapt failed');
    },
  );
  assert.equal(adapted.value, 'builtin');
  assert.equal(adapted.fallbackReason, 'adapt failed');
  assert.equal(notifications.length >= 1, true);
});

test('runSlot: a failing builtin propagates its error', async () => {
  const { runner } = setup();
  await assert.rejects(
    runner.runSlot('summary', { addons: [], settings: {}, chat: null }, {}, async () => {
      throw new Error('builtin broke');
    }, identity),
    /builtin broke/,
  );
  // ...and when the provider failed first, the builtin error still propagates.
  const { runner: runner2 } = setup({
    callSlot: async () => {
      throw new Error('addon broke');
    },
  });
  await assert.rejects(
    runner2.runSlot(
      'summary',
      { addons: [providerAddon()], settings: {}, chat: null },
      {},
      async () => {
        throw new Error('builtin broke');
      },
      identity,
    ),
    /builtin broke/,
  );
});

test('runExtendSlot: all providers run in order and one failure is skipped with one warning', async () => {
  const blockProvider = (id: string, name: string, installedAt: number) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide', 'chat.read', 'prompt.write'],
      manifest: manifest({ id, name, slots: ['prompt.block'] }),
    });
  const a = blockProvider('com.example.a', 'A', 1000);
  const b = blockProvider('com.example.b', 'B', 2000);
  const { runner, notifications, calls } = setup({
    callSlot: async (addon) => {
      if (addon.id === a.id) throw new Error('timeout');
      return { text: '  from B  ' };
    },
  });
  const ctx = {
    addons: [a, b],
    settings: { addon_extensions: { slot_order: { 'prompt.block': [b.id, a.id] } } },
    chat: chat(),
  };
  const adapt = (value: unknown) => value as { text: string };
  const first = await runner.runExtendSlot('prompt.block', ctx, { recentText: 'story' }, adapt);
  assert.deepEqual(first, [{ addonId: b.id, name: 'B', value: { text: 'from B' } }]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.timeoutMs === 5000));
  assert.equal((calls[0].input as Record<string, unknown>).chatId, 'chat-1');
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /A failed: Prompt blocks/);

  await runner.runExtendSlot('prompt.block', ctx, {}, adapt);
  assert.equal(notifications.length, 1, 'the same provider failure does not warn twice');
});

test('runFirstSlot: slot_order is respected and the first claim stops later providers', async () => {
  const provider = (id: string, installedAt: number) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide'],
      manifest: manifest({ id, name: id, slots: ['import.format'] }),
    });
  const a = provider('com.example.a', 1000);
  const b = provider('com.example.b', 2000);
  const c = provider('com.example.c', 3000);
  const claim = (name: string) => ({
    chat: {
      format: 'addon',
      title: name,
      userName: 'You',
      characterName: 'Bot',
      messages: [{ role: 'user', name: 'You', content: 'Hi', created_at: 1 }],
    },
  });
  const { runner, calls } = setup({ callSlot: async (addon) => claim(addon.id) });
  const result = await runner.runFirstSlot<ImportedChat>(
    'import.format',
    {
      addons: [a, b, c],
      settings: { addon_extensions: { slot_order: { 'import.format': [b.id, a.id, c.id] } } },
      chat: null,
    },
    { fileName: 'x.custom', text: 'x' },
    (value) => value as ImportedChat,
  );
  assert.equal(result?.by, b.id);
  assert.equal(result?.value.title, b.id);
  assert.deepEqual(calls.map((call) => call.addon.id), [b.id]);
});

test('runFirstSlot: a null result moves to the next provider', async () => {
  const provider = (id: string, installedAt: number) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide'],
      manifest: manifest({ id, name: id, slots: ['import.format'] }),
    });
  const a = provider('com.example.a', 1000);
  const b = provider('com.example.b', 2000);
  const c = provider('com.example.c', 3000);
  const { runner, calls } = setup({
    callSlot: async (addon) =>
      addon.id === b.id
        ? { chat: null }
        : {
            chat: {
              title: addon.id,
              userName: 'You',
              characterName: 'Bot',
              messages: [{ role: 'user', name: 'You', content: 'Hi', created_at: 1 }],
            },
          },
  });
  const result = await runner.runFirstSlot<ImportedChat>(
    'import.format',
    {
      addons: [a, b, c],
      settings: { addon_extensions: { slot_order: { 'import.format': [b.id, a.id, c.id] } } },
      chat: null,
    },
    { fileName: 'x.custom', text: 'x' },
    (value) => value as ImportedChat,
  );
  assert.equal(result?.by, a.id);
  assert.deepEqual(calls.map((call) => call.addon.id), [b.id, a.id]);
});

test('runFirstSlot: failures are skipped and nobody claims returns null', async () => {
  const provider = (id: string) =>
    addon({
      id,
      grantedPermissions: ['pipeline.provide'],
      manifest: manifest({ id, name: id, slots: ['import.format'] }),
    });
  const a = provider('com.example.a');
  const b = provider('com.example.b');
  const { runner, notifications, calls } = setup({
    callSlot: async (addon) => {
      if (addon.id === a.id) throw new Error('bad format');
      return {
        chat: {
          title: addon.id,
          userName: 'You',
          characterName: 'Bot',
          messages: [{ role: 'user', name: 'You', content: 'Hi', created_at: 1 }],
        },
      };
    },
  });
  const result = await runner.runFirstSlot<ImportedChat>(
    'import.format',
    { addons: [a, b], settings: {}, chat: null },
    { fileName: 'x.custom', text: 'x' },
    (value) => value as ImportedChat,
  );
  assert.equal(result?.by, b.id);
  assert.deepEqual(calls.map((call) => call.addon.id), [a.id, b.id]);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /failed: Chat import formats/);

  const nobody = setup({ callSlot: async () => ({ chat: null }) });
  assert.equal(
    await nobody.runner.runFirstSlot<ImportedChat>(
      'import.format',
      { addons: [a, b], settings: {}, chat: null },
      { fileName: 'x.custom', text: 'x' },
      (value) => value as ImportedChat,
    ),
    null,
  );

  const empty = setup();
  assert.equal(
    await empty.runner.runFirstSlot<ImportedChat>(
      'import.format',
      { addons: [], settings: {}, chat: null },
      {},
      (value) => value as ImportedChat,
    ),
    null,
  );
});

test('runChainSlot: providers run sequentially in slot_order and receive the previous text', async () => {
  const provider = (id: string, installedAt: number) =>
    addon({
      id,
      installedAt,
      grantedPermissions: ['pipeline.provide', 'chat.read', 'prompt.write'],
      manifest: manifest({ id, name: id, slots: ['reply.post'] }),
    });
  const a = provider('com.example.a', 1000);
  const b = provider('com.example.b', 2000);
  const { runner, calls } = setup({
    callSlot: async (addon, _slot, input) => {
      const text = (input as Record<string, unknown>).text as string;
      return { text: `${text} ${addon.id === a.id ? 'A' : 'B'}` };
    },
  });
  const result = await runner.runChainSlot<string>(
    'reply.post',
    {
      addons: [a, b],
      settings: { addon_extensions: { slot_order: { 'reply.post': [b.id, a.id] } } },
      chat: chat(),
    },
    { text: 'start' },
    'text',
    identity,
  );
  assert.equal(result.value, 'start B A');
  assert.deepEqual(result.by, [b.id, a.id]);
  assert.deepEqual(
    calls.map((call) => (call.input as Record<string, unknown>).text),
    ['start', 'start B'],
  );
  assert.ok(calls.every((call) => call.timeoutMs === 30000));
});

test('runChainSlot: a failing provider is skipped and later providers still apply', async () => {
  const provider = (id: string) =>
    addon({
      id,
      grantedPermissions: ['pipeline.provide', 'chat.read', 'prompt.write'],
      manifest: manifest({ id, name: id, slots: ['reply.post'] }),
    });
  const a = provider('com.example.a');
  const b = provider('com.example.b');
  const c = provider('com.example.c');
  const { runner, notifications } = setup({
    callSlot: async (addon, _slot, input) => {
      if (addon.id === b.id) throw new Error('boom');
      const text = (input as Record<string, unknown>).text as string;
      return { text: `${text} ${addon.id === a.id ? 'A' : 'C'}` };
    },
  });
  const result = await runner.runChainSlot<string>(
    'reply.post',
    { addons: [a, b, c], settings: {}, chat: chat() },
    { text: 'start' },
    'text',
    identity,
  );
  assert.equal(result.value, 'start A C');
  assert.deepEqual(result.by, [a.id, c.id]);
  assert.equal(notifications.length, 1);
});

test('runChainSlot: no providers returns the input unchanged without calls', async () => {
  const { runner, calls } = setup();
  const result = await runner.runChainSlot<string>(
    'reply.post',
    { addons: [], settings: {}, chat: null },
    { text: 'unchanged' },
    'text',
    identity,
  );
  assert.deepEqual(result, { value: 'unchanged', by: [] });
  assert.equal(calls.length, 0);
});

test('story decisions: clock check and plan tag rules stay pure', () => {
  const previous: StoryTime = {
    month: 'October',
    day: 13,
    weekday: 'Friday',
    time: '07:00',
    label: 'October - Day 13 - Friday - 07:00',
  };
  assert.equal(shouldCheckStoryClock(previous, previous, 'They talk.'), false);
  assert.equal(shouldCheckStoryClock(previous, null, 'They talk.'), true);
  assert.equal(shouldAdvancePlanStep(false, true), false);
  assert.equal(shouldAdvancePlanStep(true, false), false);
  assert.equal(shouldAdvancePlanStep(true, true), true);
});

test('builtinSceneTrigger: cadence, AI gap and inactive cases', () => {
  const facts = {
    assistantCount: 4,
    everyN: 2,
    aiScenePrompt: 'A castle at dusk',
    aiEnabled: true,
    repliesSinceImage: 0,
    hasEarlierImage: true,
    minGap: 2,
  };
  assert.deepEqual(builtinSceneTrigger(facts), { illustrate: true, aiDirected: false });
  assert.deepEqual(
    builtinSceneTrigger({ ...facts, assistantCount: 3, repliesSinceImage: 2 }),
    { illustrate: true, aiDirected: true },
  );
  assert.deepEqual(
    builtinSceneTrigger({ ...facts, assistantCount: 3, hasEarlierImage: false }),
    { illustrate: true, aiDirected: true },
  );
  assert.deepEqual(
    builtinSceneTrigger({ ...facts, assistantCount: 3, repliesSinceImage: 1 }),
    { illustrate: false, aiDirected: false },
  );
  assert.deepEqual(
    builtinSceneTrigger({ ...facts, assistantCount: 3, aiEnabled: false }),
    { illustrate: false, aiDirected: false },
  );
  assert.deepEqual(
    builtinSceneTrigger({ ...facts, assistantCount: 0, aiScenePrompt: null, aiEnabled: false }),
    { illustrate: false, aiDirected: false },
  );
});

test('runSlot: clock uses a provider or the builtin without one', async () => {
  const time: StoryTime = {
    month: 'October',
    day: 13,
    weekday: 'Friday',
    time: '07:20',
    label: 'October - Day 13 - Friday - 07:20',
  };
  const provider = providerAddon({ manifest: manifest({ slots: ['clock'] }) });
  const withProvider = setup({ callSlot: async () => ({ time }) });
  const provided = await withProvider.runner.runSlot<StoryTime | null>(
    'clock',
    { addons: [provider], settings: {}, chat: null },
    {},
    async () => null,
    (v) => v as StoryTime | null,
  );
  assert.equal(provided.value?.time, '07:20');
  assert.equal(provided.by?.id, provider.id);
  assert.equal(withProvider.calls[0].timeoutMs, 30000);

  const withoutProvider = setup();
  const builtin = await withoutProvider.runner.runSlot<StoryTime | null>(
    'clock',
    { addons: [], settings: {}, chat: null },
    {},
    async () => time,
    (v) => v as StoryTime | null,
  );
  assert.equal(builtin.value, time);
  assert.equal(builtin.by, null);
  assert.equal(withoutProvider.calls.length, 0);
});

test('runSlot: storyPlan.check uses a provider or the builtin and rejects bad output', async () => {
  const provider = providerAddon({ manifest: manifest({ slots: ['storyPlan.check'] }) });
  const withProvider = setup({ callSlot: async () => ({ done: true }) });
  const provided = await withProvider.runner.runSlot<boolean>(
    'storyPlan.check',
    { addons: [provider], settings: {}, chat: null },
    {},
    async () => false,
    (v) => v as boolean,
  );
  assert.equal(provided.value, true);
  assert.equal(provided.by?.id, provider.id);
  assert.equal(withProvider.calls[0].timeoutMs, 30000);

  const withoutProvider = setup();
  const builtin = await withoutProvider.runner.runSlot<boolean>(
    'storyPlan.check',
    { addons: [], settings: {}, chat: null },
    {},
    async () => false,
    (v) => v as boolean,
  );
  assert.equal(builtin.value, false);
  assert.equal(builtin.by, null);

  const invalid = setup({ callSlot: async () => ({ done: 'yes' }) });
  const fallback = await invalid.runner.runSlot<boolean>(
    'storyPlan.check',
    { addons: [provider], settings: {}, chat: null },
    {},
    async () => false,
    (v) => v as boolean,
  );
  assert.equal(fallback.value, false);
  assert.equal(fallback.by, null);
  assert.match(fallback.fallbackReason ?? '', /boolean/);
});

test('runSlot: invalid phase-2 outputs fall back for every wired story slot', async () => {
  const cases: Array<{ slot: string; raw: unknown }> = [
    { slot: 'clock', raw: {} },
    { slot: 'storyPlan.check', raw: { done: 'yes' } },
    { slot: 'storyPlan.create', raw: { steps: [] } },
    { slot: 'threads', raw: { threads: 'no' } },
    { slot: 'presence', raw: { changes: 'no' } },
    { slot: 'discovery', raw: { npcs: 'no', places: [] } },
  ];
  for (const c of cases) {
    const provider = providerAddon({ manifest: manifest({ slots: [c.slot] }) });
    const { runner } = setup({ callSlot: async () => c.raw });
    const result = await runner.runSlot<string>(
      c.slot,
      { addons: [provider], settings: {}, chat: null },
      {},
      async () => 'builtin',
      (v) => v as string,
    );
    assert.equal(result.value, 'builtin', c.slot);
    assert.equal(result.by, null, c.slot);
  }
});

test('runSlot: log entries are recorded and lastPipelineError follows them', async () => {
  const { runner } = setup();
  const provider = providerAddon();
  const ctx = { addons: [provider], settings: {}, chat: null };

  await runner.runSlot('summary', ctx, {}, async () => 'builtin', identity);
  assert.equal(lastPipelineError('summary'), undefined, 'the ok run clears any previous error');
  let log = getPipelineLog();
  assert.equal(log[log.length - 1].ok, true);
  assert.equal(log[log.length - 1].addonId, 'com.example.provider');
  assert.equal(log[log.length - 1].addonName, 'Provider');

  const { runner: failing } = setup({
    callSlot: async () => {
      throw new Error('boom');
    },
  });
  await failing.runSlot('summary', ctx, {}, async () => 'builtin', identity);
  const err = lastPipelineError('summary');
  assert.equal(err?.ok, false);
  assert.equal(err?.error, 'boom');
  assert.equal(err?.slot, 'summary');

  await runner.runSlot('summary', ctx, {}, async () => 'builtin', identity);
  assert.equal(lastPipelineError('summary'), undefined, 'a later ok run clears the error again');
  log = getPipelineLog();
  assert.equal(log[log.length - 1].ok, true);
});
