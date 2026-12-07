import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGreetingMessages,
  cleanImpersonation,
  computeScenePresence,
  getSiblingsForMessage,
  joinContinuation,
  npcMentioned,
  openingScenePresence,
  type RosterEntry,
} from './logic';
import type { WorldNpc } from '../../types';

const npc = (id: string, name: string): WorldNpc => ({
  id,
  name,
  short_description: '',
  visual_tags: '',
  active_in_scene: true,
  created_at: 1,
});
const kaelen = npc('k', 'Captain Kaelen Orlov');
const mira = npc('m', 'Mira Voss');
const roster = (activeK: boolean, activeM: boolean): RosterEntry[] => [
  { npc: kaelen, source: 'card', active: activeK },
  { npc: mira, source: 'chat', active: activeM },
];
const a = (content: string) => ({ role: 'assistant' as const, content });
const u = (content: string) => ({ role: 'user' as const, content });

test('npcMentioned matches full names and distinctive parts, not titles', () => {
  assert.ok(npcMentioned('Captain Kaelen Orlov', 'Orlov nods.'));
  assert.ok(npcMentioned('Captain Kaelen Orlov', 'kaelen, are you there?'));
  assert.ok(!npcMentioned('Captain Kaelen Orlov', 'The captain nods.'));
  assert.ok(!npcMentioned('Mira Voss', 'A mirage shimmers.'));
});

test('an offstage NPC with a speaker section joins the scene', () => {
  const changes = computeScenePresence(roster(false, false), [a('[Mira Voss]\n"Room for one more?"')]);
  assert.deepEqual(changes, [{ id: 'm', source: 'chat', active: true }]);
});

test('a merely mentioned offstage NPC stays offstage', () => {
  assert.deepEqual(computeScenePresence(roster(false, false), [a('[Narrator]\nSomeone says Kaelen left town.')]), []);
});

test('an NPC unnamed for three replies leaves; a recent mention keeps them', () => {
  const branch = [a('[Captain Kaelen Orlov]\n"Slack tide."'), u('I wait.'), a('Rain.'), u('I walk.'), a('Fog.'), u('I sit.'), a('Quiet.')];
  assert.deepEqual(computeScenePresence(roster(true, false), branch), [{ id: 'k', source: 'card', active: false }]);
  const recent = [...branch.slice(0, -1), u('I ask Kaelen about the chart.'), a('Quiet.')];
  assert.deepEqual(computeScenePresence(roster(true, false), recent), []);
});

test('the opening scene holds only the NPCs the greeting brings in', () => {
  assert.deepEqual(openingScenePresence([kaelen, mira], '[Narrator]\nFog.\n[Kaelen Orlov]\n"You made it."'), {
    k: true,
    m: false,
  });
});

test('greeting and alternate greetings become swipeable root siblings in card order', () => {
  let n = 0;
  const msgs = buildGreetingMessages(
    { name: 'Aria', first_message: 'Hello {{user}}.', alternate_greetings: ['Second.', '  ', 'Third.'] },
    'chat-1',
    'Rowan',
    1000,
    () => `id-${n++}`
  );
  assert.deepEqual(msgs.map((m) => m.content), ['Hello Rowan.', 'Second.', 'Third.']);
  assert.ok(msgs.every((m) => m.parent_id === null && m.role === 'assistant'));
  const { siblings, index } = getSiblingsForMessage(msgs, msgs[2]);
  assert.equal(siblings.length, 3);
  assert.equal(index, 2);
});

test('joinContinuation only adds a space where words would run together', () => {
  assert.equal(joinContinuation('She turns', ' away.'), 'She turns away.');
  assert.equal(joinContinuation('She turns.', 'Then she leaves.'), 'She turns. Then she leaves.');
  assert.equal(joinContinuation('beauti', 'ful'), 'beautiful');
  assert.equal(joinContinuation('Done. ', 'Next.'), 'Done. Next.');
});

test('cleanImpersonation strips speaker tags and a name prefix', () => {
  assert.equal(cleanImpersonation('[Rowan]\nI step closer.', 'Rowan'), 'I step closer.');
  assert.equal(cleanImpersonation('Rowan: I step closer.', 'Rowan'), 'I step closer.');
  assert.equal(cleanImpersonation('**Rowan**: "Wait."', 'Rowan'), '"Wait."');
});
