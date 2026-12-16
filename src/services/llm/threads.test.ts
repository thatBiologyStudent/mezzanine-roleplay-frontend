import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyThreadTags,
  parseStructuredTags,
  promptThreads,
  threadLimits,
  tidyThreads,
  THREAD_FADE_AFTER,
} from './logic';
import type { StoryThread } from '../../types';

let n = 0;
const thread = (title: string, touched: number, over: Partial<StoryThread> = {}): StoryThread => ({
  id: `t${++n}`,
  title,
  status: 'open',
  touched_at_msg: touched,
  created_at: 0,
  updated_at: 0,
  ...over,
});

test('<thread_drop/> is read and stripped, and drops the open thread', () => {
  const parsed = parseStructuredTags('The trail goes cold.\n<thread_drop title="Find the courier" />');
  assert.deepEqual(parsed.threadsDropped, ['Find the courier']);
  assert.equal(parsed.cleanContent, 'The trail goes cold.');
  const after = applyThreadTags([thread('Find the courier', 1)], [], [], 2, 5, () => 'x', parsed.threadsDropped);
  assert.equal(after[0].status, 'dropped');
});

test('the prompt gets pinned threads plus the most recently active others', () => {
  const threads = [
    thread('Old', 1),
    thread('Newest', 9),
    thread('Pinned and old', 0, { pinned: true }),
    thread('Middle', 5),
    thread('Settled', 10, { status: 'resolved' }),
  ];
  assert.deepEqual(
    promptThreads(threads, 2).map((t) => t.title),
    ['Pinned and old', 'Newest', 'Middle']
  );
});

test('thread settings have defaults and bounds; shown never exceeds the maximum', () => {
  assert.deepEqual(threadLimits({}), { shown: 3, maxOpen: 5 });
  assert.deepEqual(threadLimits({ thread_prompt_count: 8, thread_max_open: 4 }), { shown: 4, maxOpen: 4 });
  assert.deepEqual(threadLimits({ thread_prompt_count: 0, thread_max_open: 99 }), { shown: 1, maxOpen: 15 });
});

test('long-untouched threads fade, and past the limit the least active one fades', () => {
  const stale = thread('Stale', 0);
  const pinned = thread('Pinned', 0, { pinned: true });
  const faded = tidyThreads([stale, pinned], THREAD_FADE_AFTER, 5, 1);
  assert.equal(faded[0].status, 'faded');
  assert.equal(faded[1].status, 'open');
  // Nothing to do: the same array comes back.
  const fine = [thread('Fresh', 10)];
  assert.equal(tidyThreads(fine, 12, 5, 1), fine);
  // A sixth thread opened with a limit of 5: the least recently touched unpinned one fades.
  const five = [1, 2, 3, 4, 5].map((i) => thread(`T${i}`, i));
  const six = applyThreadTags(five, ['Brand new'], [], 6, 1, () => 'new');
  assert.equal(six.filter((t) => t.status === 'open').length, 6);
  const capped = applyThreadTags(five, ['Brand new'], [], 6, 1, () => 'new', [], 5);
  assert.equal(capped.filter((t) => t.status === 'open').length, 5);
  assert.equal(capped.find((t) => t.title === 'T1')?.status, 'faded');
  assert.equal(capped.find((t) => t.title === 'Brand new')?.status, 'open');
});
