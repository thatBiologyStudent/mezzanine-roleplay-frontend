import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMinutes,
  minutesFromWords,
  minutesOnStep,
  parsePlan,
  parsePlanQuestions,
  planProgress,
  storyPlanSection,
  storySoFar,
  acceptStepDone,
  PLAN_OVERDUE_REPLIES,
} from './storyPlan';
import { assemblePromptMessages, customOpeningInstruction, parseStructuredTags } from './logic';
import type { ChatMessage, ChatSession, StoryCard, StoryPlan, StoryTime, UserPersona } from '../../types';

const at = (day: number, time: string, weekday = 'Monday'): StoryTime => ({
  month: 'March', day, weekday, time, label: `March - Day ${day} - ${weekday} - ${time}`,
});

let n = 0;
const id = () => `id-${++n}`;

const plan = (): StoryPlan =>
  parsePlan(
    {
      premise: 'A smuggling run goes wrong.',
      steps: [
        { title: 'The offer', detail: 'A stranger offers a job.', duration: 'about half a day', minutes: 720 },
        { title: 'The run', detail: 'Night crossing.', duration: 'about a day', minutes: 1440 },
        { title: 'The betrayal', detail: 'Someone talks.', duration: 'two days' },
      ],
    },
    id,
    0,
    at(6, '12:00')
  );

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: id(), chat_id: 'c', parent_id: null, role: 'assistant', content: 'x', created_at: 0, updated_at: 0, ...over,
});

test('parsePlan reads steps, fills missing minutes from the words, and rejects unusable answers', () => {
  const p = plan();
  assert.equal(p.steps.length, 3);
  assert.equal(p.steps[2].duration_minutes, 2 * 24 * 60);
  assert.equal(p.started_at?.time, '12:00');
  assert.throws(() => parsePlan({ steps: [{ title: 'Only one' }] }, id, 0));
  assert.throws(() => parsePlan('nonsense', id, 0));
});

test('minutesFromWords and formatMinutes', () => {
  assert.equal(minutesFromWords('about half a day'), 720);
  assert.equal(minutesFromWords('3 hours'), 180);
  assert.equal(minutesFromWords('a few days'), 3 * 1440);
  assert.equal(minutesFromWords('one evening'), 360);
  assert.equal(formatMinutes(45), '45 min');
  assert.equal(formatMinutes(90), '1.5 h');
  assert.equal(formatMinutes(2880), '2 days');
});

test('planProgress follows the branch: advances, skips, and other plans', () => {
  const p = plan();
  assert.deepEqual(planProgress(p, []), { current: 0, done: false, startedAt: p.started_at, repliesOnStep: 0 });
  const branch = [
    msg({ story_time: at(6, '13:00') }),
    msg({ story_time: at(6, '20:00'), plan_advance: { plan_id: p.id, steps: 1 } }),
    msg({ story_time: at(6, '21:00'), plan_advance: { plan_id: 'old-plan', steps: 1 } }),
  ];
  const prog = planProgress(p, branch);
  assert.equal(prog.current, 1);
  assert.equal(prog.startedAt?.time, '20:00');
  assert.equal(minutesOnStep(prog, at(7, '08:00', 'Tuesday')), 12 * 60);
  // Skip twice on the last message, then past the end: capped and done.
  branch.push(msg({ plan_advance: { plan_id: p.id, steps: 5 } }));
  assert.deepEqual(planProgress(p, branch).done, true);
  assert.equal(planProgress(p, branch).current, 3);
});

test('the prompt section shows the current step, flags it when overdue, and disappears when done', () => {
  const p = plan();
  const fresh = storyPlanSection(p, [], at(6, '14:00'), true);
  assert.match(fresh, /Current step \(1 of 3\): The offer/);
  // Two hours into a half-day step: too early to finish, and the next step isn't named yet.
  assert.match(fresh, /Too early to finish it/);
  assert.doesNotMatch(fresh, /After it/);
  assert.match(storyPlanSection(p, [], at(6, '21:30'), true), /After it: The run/);
  assert.match(fresh, /plan_step_done/);
  assert.doesNotMatch(fresh, /overdue/);
  assert.doesNotMatch(fresh, /The betrayal/);
  assert.match(storyPlanSection(p, [], at(7, '08:00', 'Tuesday'), true), /overdue/);
  // Clock off: no time spent, no overdue.
  assert.doesNotMatch(storyPlanSection(p, [], at(9, '08:00'), false), /overdue|so far/);
  assert.equal(storyPlanSection(p, [msg({ plan_advance: { plan_id: p.id, steps: 3 } })], null, true), '');
});

test('<plan_step_done/> is read and stripped from the reply', () => {
  const parsed = parseStructuredTags('They shake on it.\n<plan_step_done />\n<story_time month="March" day="6" weekday="Monday" time="13:00" />');
  assert.equal(parsed.planStepDone, true);
  assert.equal(parsed.cleanContent, 'They shake on it.');
  assert.equal(parseStructuredTags('Nothing yet.').planStepDone, false);
});

const card: StoryCard = {
  id: 'w', type: 'world', name: 'Harbour', description: 'A foggy harbour town.', personality: '', scenario: 'Night market.',
  first_message: 'Fog rolls over the quay. [Mara]\n"You lost?"', mes_example: '', system_prompt: '', visual_tags: '',
  lorebook: [], npcs: [], tags: [], created_at: 0, updated_at: 0,
};
const persona: UserPersona = { id: 'p', name: 'Rowan', bio: 'A courier.', created_at: 0 };
const chat = (over: Partial<ChatSession> = {}) =>
  ({
    id: 'c', card_id: 'w', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: 'Rowan met Mara at the docks.', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0, ...over,
  }) as ChatSession;

test('storySoFar gives the planner the summary, threads, cast and latest messages', () => {
  const text = storySoFar({
    card, persona, chat: chat({ threads: [{ id: 't', title: 'Find the ledger', status: 'open', touched_at_msg: 0, created_at: 0, updated_at: 0 }] }),
    branch: [msg({ role: 'user', content: 'I follow her.' }), msg({ content: '[Mara]\n"This way."' })],
    cast: ['Mara'], places: ['The Quay'],
  });
  assert.match(text, /Rowan met Mara at the docks/);
  assert.match(text, /Find the ledger/);
  assert.match(text, /Characters met\nMara/);
  assert.match(text, /Rowan: I follow her\./);
  assert.match(text, /Harbour: Mara: "This way\."/);
  assert.deepEqual(parsePlanQuestions({ questions: ['Tone?', '', 7, 'Length?'] }), ['Tone?', 'Length?']);
});

test('the story plan reaches the system prompt; the custom opening instruction is added once', () => {
  const p = plan();
  const prompt = assemblePromptMessages({
    card, chat: chat({ story_plan: p, current_story_time: at(6, '13:00') }), branchMessages: [msg({ role: 'user', content: 'hi' })],
    memories: [], persona, contextBudget: 8000, maxTokens: 400,
  }).messages;
  assert.ok(prompt.some((m) => m.content.includes('Current step (1 of 3): The offer')));

  const opening = assemblePromptMessages({
    card, chat: chat(), branchMessages: [], memories: [], persona, contextBudget: 8000, maxTokens: 400,
    opening: 'I wake up in the hold of a ship.',
  }).messages;
  const hits = opening.filter((m) => m.content.includes('Write the opening scene'));
  assert.equal(hits.length, 1);
  assert.match(hits[0].content, /I wake up in the hold of a ship\./);
  assert.match(hits[0].content, /Fog rolls over the quay/);
  assert.match(customOpeningInstruction('Start at dawn.', { first_message: '', type: 'character' }, 'Rowan'), /Rowan's description of the start: Start at dawn\./);
});

test('a step can only finish once half its time has passed, unless pushed or long overdue in replies', () => {
  const p = plan();
  const start = planProgress(p, []);
  // Half a day planned: after 2 hours the done-tag is ignored, after 7 hours it counts.
  assert.equal(acceptStepDone(p, start, at(6, '14:00'), true, false), false);
  assert.equal(acceptStepDone(p, start, at(6, '19:00'), true, false), true);
  // "Bring this step to its end" and a clock that's off both accept it right away.
  assert.equal(acceptStepDone(p, start, at(6, '14:00'), true, true), true);
  assert.equal(acceptStepDone(p, start, at(6, '14:00'), false, false), true);
  // Many replies on the step: accepted however little story time passed.
  const chatty = Array.from({ length: PLAN_OVERDUE_REPLIES }, () => msg({ created_at: 1 }));
  assert.equal(acceptStepDone(p, planProgress(p, chatty), at(6, '14:00'), true, false), true);
});

test('many replies on one step make it overdue, and a push asks for the end in this reply', () => {
  const p = plan();
  const chatty = Array.from({ length: PLAN_OVERDUE_REPLIES }, () => msg({ created_at: 1 }));
  assert.equal(planProgress(p, chatty).repliesOnStep, PLAN_OVERDUE_REPLIES);
  // Replies from before the plan existed don't count.
  assert.equal(planProgress(p, [msg({ created_at: 0 })]).repliesOnStep, 0);
  const section = storyPlanSection(p, chatty, at(6, '13:00'), true);
  assert.match(section, /overdue/);
  assert.doesNotMatch(section, /Too early/);
  const pushed = storyPlanSection(p, [], at(6, '13:00'), true, true);
  assert.match(pushed, /bring it to its conclusion in this reply/);
  assert.match(pushed, /After it: The run/);
  // The twist rule is always there.
  assert.match(pushed, /at most one unplanned complication/);
  // An advance resets the count.
  const advanced = [...chatty, msg({ created_at: 1, plan_advance: { plan_id: p.id, steps: 1 } }), msg({ created_at: 1 })];
  assert.equal(planProgress(p, advanced).repliesOnStep, 1);
});
