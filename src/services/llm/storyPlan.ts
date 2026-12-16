/**
 * Story planner (Story tab → Plan a story arc): a short talk about what kind of story the user wants
 * (or YOLO), then a plan of 3–7 steps, each with a rough in-story duration. The narrator is steered
 * toward the current step; a reply that finishes it ends with <plan_step_done/>.
 *
 * Progress is not stored on the plan: replies that finish a step carry `plan_advance`, so swipes,
 * regenerates and Rewind always show the progress of the branch on screen.
 */
import type { ChatMessage, ChatSession, StoryCard, StoryPlan, StoryPlanStep, StoryTime, UserPersona } from '../../types';
import { flattenSpeakerMarkers, storyTimeDiffMinutes, type OpenAIMessage } from './logic';

/** Steps a plan may have. */
export const PLAN_MIN_STEPS = 3;
export const PLAN_MAX_STEPS = 7;
/** A step counts as overdue once the story spent this many times its estimate on it. */
export const PLAN_OVERDUE_FACTOR = 1.5;
/** Before this share of its estimate has passed, a step can't be finished yet (the tag is ignored). */
export const PLAN_EARLY_FACTOR = 0.5;
/** From this share of its estimate on, the next step is named in the prompt as the direction. */
export const PLAN_DUE_FACTOR = 0.75;
/** A step also counts as overdue after this many replies, however little story time passed. */
export const PLAN_OVERDUE_REPLIES = 15;
/** About 6k tokens of the latest replies go into the planner's view of the story. */
const RECENT_CHARS = 24000;

export const PLAN_STEP_DONE_INSTRUCTION =
  'When the events of the current plan step have clearly happened in your reply, append on a new line at the very end:\n<plan_step_done />\nOnly then; never for the next step, and at most once per reply.';

export interface PlanProgress {
  /** Index of the current step; equals steps.length when the plan is finished. */
  current: number;
  done: boolean;
  /** Story clock when the current step began (the reply that finished the step before it). */
  startedAt: StoryTime | null;
  /** Replies written since the current step began. */
  repliesOnStep: number;
}

type PlanBranchMessage = Pick<ChatMessage, 'plan_advance' | 'story_time'> &
  Partial<Pick<ChatMessage, 'role' | 'created_at'>>;

/** Where the branch on screen stands in the plan. */
export function planProgress(plan: StoryPlan, branch: PlanBranchMessage[]): PlanProgress {
  let current = 0;
  let startedAt: StoryTime | null = plan.started_at ?? null;
  let clock: StoryTime | null = null;
  let repliesOnStep = 0;
  for (const m of branch) {
    if (m.story_time) clock = m.story_time;
    // Replies written since the plan exists (older history isn't time spent on step 1).
    if (m.role === 'assistant' && (m.created_at ?? 0) > plan.created_at) repliesOnStep += 1;
    const adv = m.plan_advance;
    if (adv && adv.plan_id === plan.id && adv.steps > 0) {
      current += adv.steps;
      startedAt = clock ?? startedAt;
      repliesOnStep = 0;
    }
  }
  current = Math.min(current, plan.steps.length);
  return { current, done: current >= plan.steps.length, startedAt, repliesOnStep };
}

/**
 * Whether a reply's <plan_step_done/> is taken. Too early (less than half the step's estimate of story
 * time) it is ignored, unless the player asked for the step to end or it already ran many replies.
 * `now` is the story time at the end of that reply.
 */
export function acceptStepDone(
  plan: StoryPlan,
  progress: PlanProgress,
  now: StoryTime | null,
  clockOn: boolean,
  pushed: boolean
): boolean {
  if (progress.done) return false;
  if (pushed || !clockOn) return true;
  const step = plan.steps[progress.current];
  const spent = minutesOnStep(progress, now);
  if (spent === null || step.duration_minutes <= 0) return true;
  if (progress.repliesOnStep + 1 >= PLAN_OVERDUE_REPLIES) return true;
  return spent >= step.duration_minutes * PLAN_EARLY_FACTOR;
}

/** In-story minutes spent on the current step so far; null when the clock can't tell. */
export function minutesOnStep(progress: PlanProgress, now: StoryTime | null): number | null {
  if (!progress.startedAt || !now) return null;
  return Math.max(0, storyTimeDiffMinutes(progress.startedAt, now));
}

/** "3 h", "2 days", "45 min": a compact duration for the Story tab and the prompt. */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes < 24 * 60) {
    const h = Math.round(minutes / 6) / 10;
    return `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
  }
  const d = Math.round(minutes / (24 * 6)) / 10;
  return `${Number.isInteger(d) ? d : d.toFixed(1)} day${d === 1 ? '' : 's'}`;
}

/**
 * The `## Story Plan` section of the system prompt: premise, the current step with its intended
 * length and how long it has taken so far, and where the story goes next. Empty when the plan is done.
 */
export function storyPlanSection(
  plan: StoryPlan,
  branch: PlanBranchMessage[],
  now: StoryTime | null,
  clockOn: boolean,
  /** The player pressed "Bring this step to its end". */
  pushed = false
): string {
  const progress = planProgress(plan, branch);
  if (progress.done) return '';
  const step = plan.steps[progress.current];
  const next = plan.steps[progress.current + 1];
  const spent = clockOn ? minutesOnStep(progress, now) : null;
  const timed = spent !== null && step.duration_minutes > 0;
  const overdue =
    (timed && spent! > step.duration_minutes * PLAN_OVERDUE_FACTOR) || progress.repliesOnStep >= PLAN_OVERDUE_REPLIES;
  const early = timed && !pushed && !overdue && spent! < step.duration_minutes * PLAN_EARLY_FACTOR;
  const due = !timed || overdue || pushed || spent! >= step.duration_minutes * PLAN_DUE_FACTOR;
  const lines = [
    `## Story Plan (secret: never mention it)`,
    `The story is heading somewhere: ${plan.premise}`,
    `Current step (${progress.current + 1} of ${plan.steps.length}): ${step.title}. ${step.detail}`,
    `Intended length: ${step.duration}${spent !== null ? `; ${formatMinutes(spent)} of story time spent on it so far` : ''}.` +
      (early ? ' Too early to finish it: keep developing this step.' : ''),
  ];
  if (!next) lines.push('This is the last step: bring the arc to a satisfying end.');
  else if (due) lines.push(`After it: ${next.title}.`);
  lines.push(
    'Steer toward this step through the world and its characters, at the chat\'s pacing, and react to what {{user}} does ' +
      'even when it leads elsewhere for a while. Twists belong to the plan: add at most one unplanned complication of your ' +
      'own per step, and never take back or postpone the step\'s payoff (an answer given stays given).'
  );
  if (pushed) lines.push('The player wants this step finished: bring it to its conclusion in this reply.');
  else if (overdue) lines.push('This step is overdue: bring it to its conclusion within the next few replies.');
  lines.push(PLAN_STEP_DONE_INSTRUCTION);
  return lines.join('\n');
}

// ---------- Making a plan ----------

/** Everything the planner should know about the story so far, as one block of text. */
export function storySoFar(params: {
  card: Pick<StoryCard, 'name' | 'type' | 'description' | 'scenario'>;
  persona: Pick<UserPersona, 'name' | 'bio'>;
  chat: Pick<ChatSession, 'rolling_summary' | 'threads' | 'chat_npcs' | 'chat_locations' | 'current_story_time'>;
  branch: Pick<ChatMessage, 'role' | 'content'>[];
  cast: string[];
  places: string[];
}): string {
  const { card, persona, chat, branch } = params;
  const recent: string[] = [];
  let used = 0;
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const m = branch[i];
    const who = m.role === 'user' ? persona.name : m.role === 'assistant' ? card.name : 'Note';
    const text = `${who}: ${flattenSpeakerMarkers(m.content).trim()}`;
    if (used + text.length > RECENT_CHARS && recent.length > 0) break;
    recent.unshift(text.slice(-RECENT_CHARS));
    used += text.length;
  }
  const open = (chat.threads ?? []).filter((t) => t.status === 'open').map((t) => `- ${t.title}`);
  return [
    `# ${card.type === 'world' ? 'World' : 'Character'}: ${card.name}`,
    card.description.trim(),
    card.scenario.trim() ? `Scenario: ${card.scenario.trim()}` : '',
    `# The player: ${persona.name}${persona.bio.trim() ? `\n${persona.bio.trim()}` : ''}`,
    params.cast.length > 0 ? `# Characters met\n${params.cast.join(', ')}` : '',
    params.places.length > 0 ? `# Places\n${params.places.join(', ')}` : '',
    chat.current_story_time ? `# Story time now\n${chat.current_story_time.label}` : '',
    chat.rolling_summary.trim() ? `# Story so far\n${chat.rolling_summary.trim()}` : '',
    open.length > 0 ? `# Open story threads\n${open.join('\n')}` : '',
    recent.length > 0 ? `# Latest messages\n${recent.join('\n\n')}` : '# Latest messages\n(The story has not started yet.)',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Ask the user one to three short questions about the arc they have in mind. */
export function planQuestionsPrompt(story: string): OpenAIMessage[] {
  return [
    {
      role: 'system',
      content:
        'You help plan the next story arc of an ongoing roleplay. Read the story so far, then ask the player one to three ' +
        'short questions about the kind of story thread they want next (for example: tone, stakes, which character it ' +
        'centres on, how long it should run). Make the questions specific to this story, and offer two or three concrete ' +
        'ideas in each so they are quick to answer. Answer with JSON only: {"questions":["…"]}',
    },
    { role: 'user', content: story },
  ];
}

export function parsePlanQuestions(parsed: unknown): string[] {
  const list = (parsed as { questions?: unknown })?.questions;
  if (!Array.isArray(list)) return [];
  return list.filter((q): q is string => typeof q === 'string' && q.trim().length > 0).map((q) => q.trim()).slice(0, 3);
}

/**
 * Write the plan. `answers` is the player's reply to the questions; null is YOLO (the planner
 * picks the arc itself from what fits the story).
 */
export function planPrompt(story: string, questions: string[], answers: string | null): OpenAIMessage[] {
  const wish =
    answers === null
      ? 'The player said: surprise me. Choose the arc yourself: what would make the best next chapter of this story?'
      : `You asked the player:\n${questions.map((q) => `- ${q}`).join('\n')}\n\nThe player answered:\n${answers.trim()}`;
  return [
    {
      role: 'system',
      content:
        `You plan the next story arc of an ongoing roleplay. It picks up from where the story is now: the first step starts ` +
        `with the current situation and builds on what has happened, the characters met and the open threads. ` +
        `Write ${PLAN_MIN_STEPS} to ${PLAN_MAX_STEPS} steps that build to a climax and an ending. Each step is a stage of the ` +
        `arc, not a single scene, and leaves room for the player's own choices. Build at least one twist or reversal into ` +
        `the steps (the player doesn't see the details), so the arc surprises without the narrator improvising new ones. ` +
        `For each step give a short title, ` +
        `two or three sentences on what should happen, and a rough length in in-story time (in words, e.g. "about half a ` +
        `day", and in minutes). Answer with JSON only:\n` +
        `{"premise":"one or two sentences on what this arc is about","steps":[{"title":"…","detail":"…","duration":"about …","minutes":720}]}`,
    },
    { role: 'user', content: `${story}\n\n# What the player wants\n${wish}` },
  ];
}

/** Read the planner's JSON into a plan; throws with a readable message when it is unusable. */
export function parsePlan(parsed: unknown, makeId: () => string, now: number, startedAt?: StoryTime): StoryPlan {
  const raw = parsed as { premise?: unknown; steps?: unknown };
  const steps: StoryPlanStep[] = (Array.isArray(raw?.steps) ? raw.steps : [])
    .map((s) => s as { title?: unknown; detail?: unknown; duration?: unknown; minutes?: unknown })
    .filter((s) => typeof s?.title === 'string' && s.title.trim())
    .slice(0, PLAN_MAX_STEPS)
    .map((s) => {
      const duration = typeof s.duration === 'string' && s.duration.trim() ? s.duration.trim() : '';
      const minutes = Number(s.minutes);
      const duration_minutes = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : minutesFromWords(duration);
      return {
        id: makeId(),
        title: String(s.title).trim(),
        detail: typeof s.detail === 'string' ? s.detail.trim() : '',
        duration: duration || `about ${formatMinutes(duration_minutes)}`,
        duration_minutes,
      };
    });
  if (steps.length < 2) throw new Error('The model did not return a usable plan. Try again, or try another model.');
  return {
    id: makeId(),
    premise: typeof raw.premise === 'string' && raw.premise.trim() ? raw.premise.trim() : steps[0].title,
    steps,
    created_at: now,
    ...(startedAt ? { started_at: startedAt } : {}),
  };
}

/** "about half a day" → 720. Falls back to one day when nothing is readable. */
export function minutesFromWords(text: string): number {
  const t = text.toLowerCase();
  const num = (() => {
    if (/\bhalf an?\b/.test(t)) return 0.5;
    const m = /(\d+(?:\.\d+)?)/.exec(t);
    if (m) return Number(m[1]);
    const words: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, few: 3, several: 4, couple: 2 };
    // "a few days": the vaguer word wins over the article in front of it.
    const vague = /\b(few|several|couple)\b/.exec(t);
    if (vague) return words[vague[1]];
    const w = /\b(an?|one|two|three|four|five|six|seven)\b/.exec(t);
    return w ? words[w[1]] : 1;
  })();
  if (/minute/.test(t)) return Math.round(num);
  if (/hour/.test(t)) return Math.round(num * 60);
  if (/week/.test(t)) return Math.round(num * 7 * 24 * 60);
  if (/month/.test(t)) return Math.round(num * 30 * 24 * 60);
  if (/(evening|afternoon|morning|night)/.test(t)) return 6 * 60;
  return Math.round(num * 24 * 60);
}
