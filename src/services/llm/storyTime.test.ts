import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assemblePromptMessages,
  compareStoryTime,
  parseStructuredTags,
  pacingInstruction,
  storyTimeDiffMinutes,
  storyTimeJumpTooLarge,
  storyTimeVerdict,
  advanceStoryTime,
  storyTimeFromCheck,
  storyTimeConsistent,
  storyClockPrompt,
  STORY_TIME_INSTRUCTION,
  QUIET_CAST_RULE,
  DEFAULT_STORY_TIME,
} from './logic';
import type { ChatMessage, ChatSession, StoryCard, StoryTime, UserPersona } from '../../types';

test('a <story_time/> tag is read into a StoryTime and stripped from the reply', () => {
  const raw = 'She nods slowly.\n\n<story_time month="March" day="14" weekday="Tuesday" time="19:45" />';
  const parsed = parseStructuredTags(raw);
  assert.equal(parsed.cleanContent, 'She nods slowly.');
  assert.ok(parsed.storyTime);
  assert.equal(parsed.storyTime!.month, 'March');
  assert.equal(parsed.storyTime!.day, 14);
  assert.equal(parsed.storyTime!.weekday, 'Tuesday');
  assert.equal(parsed.storyTime!.time, '19:45');
  assert.equal(parsed.storyTime!.label, 'March - Day 14 - Tuesday - 19:45');
});

test('a missing, malformed or backwards story time parses to null', () => {
  assert.equal(parseStructuredTags('Just talk.').storyTime, null);
  assert.equal(
    parseStructuredTags('<story_time month="March" day="fourteenth" weekday="Tuesday" time="19:45" />').storyTime,
    null
  );
  assert.equal(
    parseStructuredTags('<story_time month="March" day="14" weekday="Tuesday" time="25:99" />').storyTime,
    null
  );
});

test('compareStoryTime orders by month, then day, then clock time', () => {
  const t = (month: string, day: number, time: string) => ({
    month,
    day,
    weekday: 'Tuesday',
    time,
    label: `${month} - Day ${day}`,
  });
  assert.ok(compareStoryTime(t('March', 3, '10:00'), t('April', 1, '09:00')) < 0);
  assert.ok(compareStoryTime(t('March', 3, '10:00'), t('March', 4, '09:00')) < 0);
  assert.ok(compareStoryTime(t('March', 3, '10:00'), t('March', 3, '11:30')) < 0);
  assert.equal(compareStoryTime(t('March', 3, '10:00'), t('March', 3, '10:00')), 0);
  assert.ok(compareStoryTime(t('March', 3, '10:00'), t('February', 28, '23:00')) > 0);
});

test('the story time rule is in the prompt only while tracking is on', () => {
  const card: StoryCard = {
    id: 'a', type: 'character', name: 'Aria', description: 'x', personality: '', scenario: '', first_message: '',
    mes_example: '', system_prompt: '', visual_tags: '', lorebook: [], npcs: [], tags: [], created_at: 0, updated_at: 0,
  };
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  const chat = (over: Partial<ChatSession>) =>
    ({
      id: 'c', card_id: 'a', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
      authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
      last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
      spicy_override: 'inherit', created_at: 0, updated_at: 0,
      ...over,
    }) as ChatSession;
  const m = (id: string, role: 'user' | 'assistant'): ChatMessage => ({
    id, chat_id: 'c', parent_id: null, role, content: 'hello', created_at: 0, updated_at: 0,
  });
  const prompt = (over: Partial<ChatSession>) =>
    assemblePromptMessages({
      card, chat: chat(over), branchMessages: [m('1', 'user')], memories: [], persona,
      contextBudget: 8000, maxTokens: 400,
    }).messages;
  assert.ok(prompt({}).some((msg) => msg.content.includes('story_time')));
  assert.ok(!prompt({ story_time_enabled: false }).some((msg) => msg.content.includes('story_time')));
  assert.ok(prompt({ pacing: 2 }).some((msg) => msg.content.includes('Pacing (2/5)')));
  assert.ok(!prompt({}).some((msg) => msg.content.includes('Pacing (')));
});

test('pacingInstruction clamps and skips unset values', () => {
  assert.equal(pacingInstruction(undefined), '');
  assert.ok(pacingInstruction(1).includes('Pacing (1/5)'));
  assert.ok(pacingInstruction(99).includes('Pacing (5/5)'));
});

test('the default story start is January - Day 1 - Monday - 12:00', () => {
  assert.equal(DEFAULT_STORY_TIME.label, 'January - Day 1 - Monday - 12:00');
});

test('storyTimeDiffMinutes measures jumps across time, day and month', () => {
  const t = (day: number, time: string, month = 'March'): StoryTime => ({
    month, day, weekday: 'Tuesday', time, label: `${month} - Day ${day} - Tuesday - ${time}`,
  });
  assert.equal(storyTimeDiffMinutes(t(14, '20:12'), t(14, '21:18')), 66);
  assert.equal(storyTimeDiffMinutes(t(14, '23:30'), t(15, '00:30')), 60);
  assert.equal(storyTimeDiffMinutes(t(30, '12:00', 'March'), t(1, '12:00', 'April')), 2 * 24 * 60); // March has 31 days
});

test('a large jump is rejected unless the reply itself skips time', () => {
  const prev: StoryTime = { month: 'March', day: 14, weekday: 'Tuesday', time: '20:12', label: '' };
  const later: StoryTime = { month: 'March', day: 14, weekday: 'Tuesday', time: '21:18', label: '' };
  // 66 minutes in one exchange is fine
  assert.equal(storyTimeJumpTooLarge(prev, later, 'She pours the tea.'), false);
  const far: StoryTime = { month: 'March', day: 15, weekday: 'Wednesday', time: '08:00', label: '' };
  assert.equal(storyTimeJumpTooLarge(prev, far, 'They talk for a while.'), true);
  assert.equal(storyTimeJumpTooLarge(prev, far, 'You fall asleep and wake at dawn.'), false);
  assert.equal(storyTimeJumpTooLarge(prev, far, 'Days later, the letter arrives.'), false);
  // backwards always rejected
  assert.equal(storyTimeJumpTooLarge(later, prev, '…'), true);
});

const at = (month: string, day: number, weekday: string, time: string): StoryTime => ({
  month,
  day,
  weekday,
  time,
  label: `${month} - Day ${day} - ${weekday} - ${time}`,
});

test('a readable, plausible tag is kept; missing, backwards or unexplained big jumps get a clock check', () => {
  const prev = at('October', 13, 'Friday', '06:14');
  assert.equal(storyTimeVerdict(prev, at('October', 13, 'Friday', '07:20'), 'They ride for an hour.'), 'ok');
  assert.equal(storyTimeVerdict(prev, null, 'Talk.'), 'check');
  assert.equal(storyTimeVerdict(prev, at('October', 13, 'Friday', '05:00'), 'Talk.'), 'check');
  assert.equal(storyTimeVerdict(prev, at('October', 14, 'Saturday', '06:14'), 'They talk.'), 'check');
  assert.equal(storyTimeVerdict(null, at('October', 13, 'Friday', '06:14'), 'Talk.'), 'ok');
});

test('advanceStoryTime rolls over midnight, weekdays and month ends', () => {
  assert.equal(advanceStoryTime(at('October', 13, 'Friday', '06:14'), 65).label, 'October - Day 13 - Friday - 07:19');
  assert.equal(advanceStoryTime(at('October', 31, 'Sunday', '23:50'), 20).label, 'November - Day 1 - Monday - 00:10');
  assert.equal(advanceStoryTime(at('December', 31, 'Friday', '12:00'), 24 * 60).label, 'January - Day 1 - Saturday - 12:00');
  // A made-up calendar keeps its names and just counts days.
  assert.equal(advanceStoryTime(at('Frostmoon', 3, 'Starday', '22:00'), 180).label, 'Frostmoon - Day 4 - Starday - 01:00');
});

test('the clock check takes a forward answer and falls back to a few minutes otherwise', () => {
  const prev = at('October', 13, 'Friday', '06:14');
  const good = storyTimeFromCheck(prev, '<story_time month="October" day="13" weekday="Friday" time="07:30" />');
  assert.equal(good.label, 'October - Day 13 - Friday - 07:30');
  assert.equal(storyTimeFromCheck(prev, 'no idea').label, 'October - Day 13 - Friday - 06:19');
  assert.equal(
    storyTimeFromCheck(prev, '<story_time month="October" day="12" weekday="Thursday" time="09:00" />').label,
    'October - Day 13 - Friday - 06:19'
  );
  const prompt = storyClockPrompt(prev, null, 'They ride north.');
  assert.match(prompt[1].content, /October - Day 13 - Friday - 06:14/);
  assert.match(prompt[1].content, /They ride north\./);
});

test('world and group prompts say that present characters need not act every reply', () => {
  assert.match(QUIET_CAST_RULE, /only when they have something new/);
});

test('a new day the reply never mentions is caught, even when the clock looks close', () => {
  const prev = at('March', 6, 'Monday', '12:30');
  // Day 6 12:30 → Day 7 12:40: ten minutes on the clock, but a whole day later.
  assert.equal(storyTimeVerdict(prev, at('March', 7, 'Tuesday', '12:40'), 'She looks out at the night sky and keeps talking.'), 'check');
  assert.equal(storyTimeVerdict(prev, at('March', 7, 'Tuesday', '07:00'), 'They slept. The next morning, the rain had stopped.'), 'ok');
  assert.equal(storyTimeVerdict(at('January', 31, 'Monday', '23:50'), at('February', 1, 'Tuesday', '07:10'), 'You fall asleep by the fire.'), 'ok');
});

test('the weekday has to move with the day', () => {
  const prev = at('March', 6, 'Monday', '12:30');
  assert.equal(storyTimeConsistent(prev, at('March', 7, 'Monday', '12:40')), false);
  assert.equal(storyTimeConsistent(prev, at('March', 6, 'Tuesday', '12:40')), false);
  assert.equal(storyTimeConsistent(prev, at('March', 7, 'Tuesday', '08:00')), true);
  assert.equal(storyTimeConsistent(at('December', 31, 'Friday', '23:00'), at('January', 1, 'Saturday', '01:00')), true);
  // Made-up names aren't checked.
  assert.equal(storyTimeConsistent(at('Frostmoon', 3, 'Starday', '22:00'), at('Frostmoon', 4, 'Starday', '01:00')), true);
  assert.equal(storyTimeVerdict(prev, at('March', 7, 'Monday', '07:00'), 'The next morning they ride out.'), 'check');
  assert.equal(storyTimeVerdict(prev, at('March', 6, 'Tuesday', '12:40'), 'Talk.'), 'check');
});

test('the clock check repairs an unexplained new day and a wrong weekday', () => {
  const prev = at('March', 6, 'Monday', '12:30');
  const talk = 'They keep arguing over the map.';
  assert.equal(
    storyTimeFromCheck(prev, '<story_time month="March" day="7" weekday="Tuesday" time="12:40" />', talk).label,
    'March - Day 6 - Monday - 12:40'
  );
  assert.equal(
    storyTimeFromCheck(prev, '<story_time month="March" day="7" weekday="Monday" time="08:00" />', 'They slept until the next morning.').label,
    'March - Day 7 - Tuesday - 08:00'
  );
  assert.equal(
    storyTimeFromCheck(prev, '<story_time month="March" day="6" weekday="Wednesday" time="13:00" />', talk).label,
    'March - Day 6 - Monday - 13:00'
  );
});

test('a new day at almost the same clock time needs an explicit skip', () => {
  const prev = at('March', 1, 'Monday', '12:00');
  const next = at('March', 2, 'Tuesday', '12:15');
  // Evening words and dialogue about tomorrow no longer count.
  assert.equal(storyTimeVerdict(prev, next, 'She promises to meet you tonight by the docks, at sunset.'), 'check');
  assert.equal(storyTimeVerdict(prev, next, '"We\'ll go the next day," he says, and pours more tea.'), 'check');
  // Sleep words can't explain landing on the same clock time.
  assert.equal(storyTimeVerdict(prev, next, 'You slept badly and the talk goes on.'), 'check');
  // An explicit skip in the narration does.
  assert.equal(storyTimeVerdict(prev, next, 'The next day, around noon, the courier arrives.'), 'ok');
  assert.equal(storyTimeVerdict(prev, next, 'A day later the courier arrives.'), 'ok');
  // Repaired: same day, the clock moves on by the same 15 minutes.
  assert.equal(
    storyTimeFromCheck(prev, '<story_time month="March" day="2" weekday="Tuesday" time="12:15" />', 'Talk about tonight.').label,
    'March - Day 1 - Monday - 12:15'
  );
});

test('sleep has to end in the morning, and short skips past midnight need no cue', () => {
  const late = at('March', 1, 'Monday', '22:00');
  assert.equal(storyTimeVerdict(late, at('March', 2, 'Tuesday', '07:30'), 'You fall asleep to the sound of rain.'), 'ok');
  assert.equal(storyTimeVerdict(late, at('March', 2, 'Tuesday', '17:00'), 'You fall asleep to the sound of rain.'), 'check');
  // A quiet hour and a half that rolls past midnight.
  assert.equal(storyTimeVerdict(at('March', 1, 'Monday', '23:00'), at('March', 2, 'Tuesday', '00:30'), 'Nothing much happens.'), 'ok');
  // Same-day skips are untouched: 90 quiet minutes in the afternoon.
  assert.equal(storyTimeVerdict(at('March', 1, 'Monday', '14:00'), at('March', 1, 'Monday', '15:30'), 'You wait.'), 'ok');
  // "Hours later" can't make a whole day.
  assert.equal(storyTimeVerdict(at('March', 1, 'Monday', '09:00'), at('March', 2, 'Tuesday', '07:00'), 'Hours later, the storm breaks.'), 'check');
  assert.equal(storyTimeVerdict(at('March', 1, 'Monday', '15:00'), at('March', 2, 'Tuesday', '04:00'), 'Hours later, the storm breaks.'), 'ok');
});

test('a sleep cue cannot add a whole extra day after midnight', () => {
  const prev = at('March', 7, 'Monday', '00:30');
  const next = at('March', 8, 'Tuesday', '08:00');
  const reply = 'She fell asleep.';
  assert.equal(storyTimeVerdict(prev, next, reply), 'check');
  const repaired = storyTimeFromCheck(
    prev,
    '<story_time month="March" day="8" weekday="Tuesday" time="08:00" />',
    reply,
  );
  assert.equal(repaired.label, 'March - Day 7 - Monday - 08:00');
});

test('a same-date morning after sleep is accepted', () => {
  const prev = at('March', 7, 'Monday', '00:30');
  assert.equal(storyTimeVerdict(prev, at('March', 7, 'Monday', '08:00'), 'she slept'), 'ok');
});

test('an overnight sleep into the next morning remains accepted', () => {
  const prev = at('March', 7, 'Monday', '22:00');
  assert.equal(storyTimeVerdict(prev, at('March', 8, 'Tuesday', '07:00'), 'slept'), 'ok');
});

test('month boundaries use real month lengths', () => {
  const janPrev = at('January', 31, 'Sunday', '23:30');
  const janNext = at('February', 1, 'Monday', '00:15');
  assert.equal(storyTimeDiffMinutes(janPrev, janNext), 45);
  assert.equal(storyTimeVerdict(janPrev, janNext, 'Nothing much happens.'), 'ok');

  const febPrev = at('February', 28, 'Sunday', '23:50');
  const febNext = at('March', 1, 'Monday', '00:10');
  assert.equal(storyTimeDiffMinutes(febPrev, febNext), 20);
  assert.equal(storyTimeVerdict(febPrev, febNext, 'Nothing much happens.'), 'ok');
});

test('different unknown months use a forward month transition', () => {
  const prev = at('Frostmoon', 30, 'Starday', '23:40');
  const next = at('Thawmoon', 1, 'Starday', '00:10');
  assert.equal(storyTimeDiffMinutes(prev, next), 30);
  assert.ok(compareStoryTime(prev, next) < 0);
  assert.equal(storyTimeVerdict(prev, next, 'Nothing much happens.'), 'ok');
});

test('a loose night cue explains one midnight crossing', () => {
  const prev = at('March', 1, 'Monday', '19:00');
  const next = at('March', 2, 'Tuesday', '02:00');
  assert.equal(storyTimeVerdict(prev, next, 'They talked late into the night.'), 'ok');
  assert.equal(storyTimeVerdict(prev, next, 'They kept talking.'), 'check');
});

test('story time prompts include the midnight rule', () => {
  const sentence = 'A day starts at midnight: once the clock is past 00:00, a night\'s sleep ends on that same date, not the one after.';
  assert.ok(STORY_TIME_INSTRUCTION.includes(sentence));
  const prompt = storyClockPrompt(at('March', 1, 'Monday', '12:00'), null, 'Talk.');
  assert.ok(prompt[0].content.includes(sentence));
});
