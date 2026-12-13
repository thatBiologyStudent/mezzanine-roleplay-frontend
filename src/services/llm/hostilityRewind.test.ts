import test from 'node:test';
import assert from 'node:assert/strict';
import { collectDescendantIds, hostilityInstruction, HOSTILITY_NAMES, stateAt, withStateSnapshot, STATE_HISTORY_MAX } from './logic';
import type { ChatMessage } from '../../types';

const msg = (id: string, parent: string | null): ChatMessage => ({
  id,
  chat_id: 'c',
  parent_id: parent,
  role: 'assistant',
  content: id,
  created_at: 0,
  updated_at: 0,
});

test('collectDescendantIds gathers the whole subtree below the root, root excluded', () => {
  // root -> a -> b -> c, plus a sibling branch root -> s, plus an unrelated top-level message.
  const all = [
    msg('root', null),
    msg('a', 'root'),
    msg('b', 'a'),
    msg('c', 'b'),
    msg('s', 'root'),
    msg('other', null),
  ];
  const d = collectDescendantIds(all, 'root');
  assert.deepEqual([...d].sort(), ['a', 'b', 'c', 's']);
  assert.equal(d.has('root'), false);
  assert.equal(d.has('other'), false);
  // Rewinding from a mid-branch message keeps earlier links.
  assert.deepEqual([...collectDescendantIds(all, 'a')].sort(), ['b', 'c']);
  assert.equal(collectDescendantIds(all, 'c').size, 0);
});

test('hostilityInstruction: empty at undefined/0, level text otherwise, clamped to -2..2', () => {
  assert.equal(hostilityInstruction(undefined), '');
  assert.equal(hostilityInstruction(0), '');
  assert.match(hostilityInstruction(-2), /^World attitude \(-2\/2\): /);
  assert.match(hostilityInstruction(-2), /actively opposes/);
  assert.match(hostilityInstruction(-1), /push back/);
  assert.match(hostilityInstruction(1), /agree with/);
  assert.match(hostilityInstruction(2), /no resistance/i);
  assert.match(hostilityInstruction(99), /^World attitude \(\+2\/2\): /);
  assert.match(hostilityInstruction(-99), /^World attitude \(-2\/2\): /);
  assert.equal(HOSTILITY_NAMES.length, 5);
  assert.equal(HOSTILITY_NAMES[2], 'Neutral');
});

test('state snapshots: append, cap, merge-forward per field, legacy text entries count as summary', () => {
  let hist: ReturnType<typeof withStateSnapshot> | undefined;
  for (let i = 1; i <= STATE_HISTORY_MAX + 5; i++) {
    hist = withStateSnapshot(hist, i * 10, i, { summary: `summary@${i * 10}` });
  }
  assert.equal(hist!.length, STATE_HISTORY_MAX);
  assert.equal(hist![0].msg_count, 60); // oldest kept after the cap dropped the first five

  // Later snapshot carrying only progress must not clobber the summary.
  hist = withStateSnapshot(hist, 250, 99, { progress: 'met the duke' });
  const at137 = stateAt(hist, 137);
  assert.equal(at137.summary, 'summary@130');
  assert.equal(at137.summary_at, 130);
  assert.equal(at137.progress, undefined);
  const at250 = stateAt(hist, 250);
  assert.equal(at250.summary, 'summary@250');
  assert.equal(at250.progress, 'met the duke');
  assert.equal(stateAt(hist, 10).summary, undefined); // before the oldest kept snapshot
  assert.equal(stateAt(undefined, 50).summary, undefined);

  // Legacy summary_history entries ({ text }) still restore as the summary.
  const legacy = [{ msg_count: 40, text: 'old summary', at: 1 }];
  const st = stateAt(legacy, 50);
  assert.equal(st.summary, 'old summary');
  assert.equal(st.summary_at, 40);
});
