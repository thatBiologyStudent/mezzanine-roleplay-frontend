import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertSpeakerLines,
  groupByBudget,
  outputBudgetChars,
  needsFormattingFix,
  parseJsonlChat,
  parseSendDate,
  parseTextChat,
  replySpeakers,
  textSpeakers,
} from './chatImport';

const jsonl = [
  JSON.stringify({ user_name: 'acct', character_name: 'Rosanne Weeks', name: 'The Hush', chat_metadata: {} }),
  JSON.stringify({ name: 'Rosanne Weeks', is_user: false, send_date: 'December 04, 2026 10:08pm', mes: 'Hi.\n\nAron Rhodes: "Morning."', swipe_id: 0, swipes: ['Hi.\n\nAron Rhodes: "Morning."'] }),
  JSON.stringify({ name: 'Lukas', is_user: true, send_date: 'December 04, 2026 10:08pm', mes: '"Hey." *She came.*' }),
  JSON.stringify({ name: 'Rosanne Weeks', is_user: false, send_date: 'December 04, 2026 10:09pm', mes: 'first swipe', swipe_id: 1, swipes: ['first swipe', 'chosen swipe'] }),
  JSON.stringify({ name: 'System', is_system: true, mes: 'note' }),
].join('\n');

test('reads SillyTavern / Wyvern JSONL with the chosen swipe and ordered times', () => {
  const chat = parseJsonlChat(jsonl);
  assert.equal(chat.title, 'The Hush');
  assert.equal(chat.userName, 'Lukas', 'the per-message name, not the account name');
  assert.equal(chat.characterName, 'Rosanne Weeks');
  assert.deepEqual(chat.messages.map((m) => m.role), ['assistant', 'user', 'assistant']);
  assert.equal(chat.messages[2].content, 'chosen swipe');
  assert.ok(chat.messages[1].created_at > chat.messages[0].created_at, 'same minute still keeps the order');
  assert.equal(new Date(chat.messages[0].created_at).getHours(), 22);
});

test('parses SillyTavern dates', () => {
  const d = new Date(parseSendDate('December 04, 2026 12:05am')!);
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()], [2026, 11, 4, 0, 5]);
  assert.equal(parseSendDate(1700000000), 1700000000000);
  assert.equal(parseSendDate('nonsense'), null);
});

const txt = `Rosanne Weeks: Monday - Day 1

She knocks.

Rosanne Weeks: "Peace offering."

Aron Rhodes: "Aye."

Lukas: "Come in."

I grin.

Rosanne Weeks: Monday - Day 1 - noon

She sits.`;

test('text transcripts split only where the speaker switches between you and the others', () => {
  assert.deepEqual(textSpeakers(txt), ['Rosanne Weeks', 'Aron Rhodes', 'Lukas']);
  const chat = parseTextChat(txt, 'Lukas');
  assert.equal(chat.messages.length, 3);
  assert.equal(
    chat.messages[0].content,
    'Monday - Day 1\n\nShe knocks.\n\nRosanne Weeks: "Peace offering."\n\nAron Rhodes: "Aye."',
    'speaker lines inside a reply stay as written; only the export prefix goes'
  );
  assert.equal(chat.messages[1].content, '"Come in."\n\nI grin.');
  assert.equal(chat.messages[2].role, 'assistant');
});

test('speaker lines become the app sections on worlds, and lose the own-name prefix on characters', () => {
  const reply = 'Noon.\n\nRosanne Weeks: "Hi."\n\nShe sits.\n\nRosanne Weeks: "Coffee?"\n\nAron Rhodes: "Aye."\n\nNote: draft';
  const msgs = [
    { role: 'assistant' as const, name: 'R', content: reply, created_at: 1 },
    { role: 'assistant' as const, name: 'R', content: 'Aron Rhodes: "Again."\n\nClem Yardley: "Hm."\n\nClem Yardley: "Hm."', created_at: 2 },
    { role: 'user' as const, name: 'Lukas', content: 'Lukas: "Hey."\n\nLukas: "Hey."', created_at: 3 },
  ];
  const speakers = replySpeakers(msgs, ['Rosanne Weeks']);
  assert.deepEqual(speakers, ['Rosanne Weeks', 'Aron Rhodes', 'Clem Yardley'], 'Note: once and user lines do not count');

  const world = convertSpeakerLines(reply, speakers, 'world', 'Rosanne Weeks');
  assert.equal(
    world.text,
    'Noon.\n\n[Rosanne Weeks]\n"Hi."\n\nShe sits.\n\n"Coffee?"\n\n[Aron Rhodes]\n"Aye."\n\nNote: draft',
    'one marker per change of speaker'
  );
  const character = convertSpeakerLines(reply, speakers, 'character', 'Rosanne Weeks');
  assert.equal(character.text, 'Noon.\n\n"Hi."\n\nShe sits.\n\n"Coffee?"\n\nAron Rhodes: "Aye."\n\nNote: draft');
  assert.equal(convertSpeakerLines('Plain narration.', speakers, 'world', 'Rosanne Weeks').changed, false);
  assert.equal(convertSpeakerLines('Aron Rhodes: "Aye."', speakers, 'character', 'Rosanne Weeks').changed, false);
});

test('only asterisk markup is sent for formatting fixes', () => {
  assert.equal(needsFormattingFix('She walks. "Hi."'), false);
  assert.equal(needsFormattingFix('*She walks.* "Hi."'), true);
});

test('output budget: 90% of the output limit, at least 1,000 characters below it, rounded down', () => {
  assert.equal(outputBudgetChars(5000), 17100); // 4,500 tokens × 3.8
  assert.equal(outputBudgetChars(1000), 2800); // 3,800 − 1,000 beats 90%
  assert.equal(outputBudgetChars(0), 0);
});

test('messages are grouped within the budget, in order, never split', () => {
  const sizes = [400, 300, 500, 2000, 100, 100];
  const groups = groupByBudget(sizes, (n) => n, 1000);
  assert.deepEqual(groups, [[400, 300], [500], [2000], [100, 100]]);
  assert.deepEqual(groupByBudget([], (n: number) => n, 1000), []);
});
