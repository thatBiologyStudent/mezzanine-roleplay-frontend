import { useState } from 'react';
import { Eye, EyeOff, Flag, Loader2, Map as MapIcon, SkipForward, Sparkles, Trash2 } from 'lucide-react';
import type { StoryPlan } from '../../types';
import { formatMinutes, PLAN_OVERDUE_FACTOR, PLAN_OVERDUE_REPLIES, type PlanProgress } from '../../services/llm/storyPlan';
import { HandledBy, addonName, type SlotOwnerInfo } from '../addons/HandledBy';

export interface StoryPlanView {
  plan: StoryPlan;
  progress: PlanProgress;
  /** In-story minutes on the current step; null when the clock is off or can't tell. */
  minutesSpent: number | null;
  clockOn: boolean;
  /** "Bring this step to its end" is waiting for the next reply. */
  pushed: boolean;
}

interface Props {
  view: StoryPlanView | null;
  canSkip: boolean;
  onAskQuestions: () => Promise<string[]>;
  onCreate: (questions: string[], answers: string | null) => Promise<void>;
  onSkip: () => void;
  /** Tell the next reply to conclude the current step. */
  onPush: () => void;
  onDrop: () => void;
  /** Who provides the storyPlan.create slot for this chat (undefined = built-in). */
  owner?: SlotOwnerInfo | null;
  /** The addon that wrote the current plan, for the "by X" badge. */
  planByAddon?: string;
  /** Addon id -> display name, for the badge. */
  addonNames?: Record<string, string>;
}

type Stage =
  | { kind: 'idle' }
  | { kind: 'busy'; what: string }
  | { kind: 'questions'; questions: string[] };

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Story tab → Plan a story arc. Setting it up is a short exchange (the AI asks what kind of arc,
 * or YOLO); afterwards only finished steps and the current step's title show, the rest stays hidden.
 */
export function StoryPlanPanel({ view, canSkip, onAskQuestions, onCreate, onSkip, onPush, onDrop, owner, planByAddon, addonNames }: Props) {
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [answers, setAnswers] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [planning, setPlanning] = useState(false);

  const run = async (what: string, work: () => Promise<void>, back: Stage) => {
    setError(null);
    setStage({ kind: 'busy', what });
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
      setStage(back);
    }
  };

  const ask = () =>
    run(
      'Reading the story so far…',
      async () => {
        const questions = await onAskQuestions();
        setAnswers('');
        setStage({ kind: 'questions', questions });
      },
      { kind: 'idle' }
    );

  const create = (questions: string[], reply: string | null) =>
    run(
      'Planning the arc…',
      async () => {
        await onCreate(questions, reply);
        setStage({ kind: 'idle' });
        setPlanning(false);
        setRevealed(new Set());
      },
      questions.length > 0 ? { kind: 'questions', questions } : { kind: 'idle' }
    );

  const toggleReveal = (id: string) =>
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const header = (
    <div className="flex items-center gap-2">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
        <MapIcon className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
        Story Plan
      </h3>
      {planByAddon && (
        <span className="text-[10px] text-[#706D64]">by {addonName(addonNames, planByAddon)}</span>
      )}
    </div>
  );

  const setup = (
    <div className="space-y-2.5">
      {stage.kind === 'busy' && (
        <p className="flex items-center gap-2 text-xs text-[#CFCBC0]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D99B3E]" aria-hidden="true" />
          {stage.what}
        </p>
      )}
      {stage.kind === 'idle' && (
        <>
          <p className="text-[11px] leading-relaxed text-[#9C988D]">
            Plan where the story goes next: a few steps, each with a rough length in story time. The AI asks what
            kind of arc you have in mind, then steers the story there. You only see each step once it begins.
          </p>
          <div className="flex flex-wrap gap-2">
            <HandledBy owner={owner} />
            <button
              type="button"
              onClick={() => void ask()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#D99B3E] px-3 py-1.5 text-xs font-semibold text-[#17130C] hover:bg-[#E5AA50]"
            >
              <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
              Plan a story arc
            </button>
            <button
              type="button"
              onClick={() => void create([], null)}
              title="Let the AI decide everything"
              className="inline-flex items-center gap-1.5 rounded-md border border-[#343442] px-3 py-1.5 text-xs text-[#CFCBC0] hover:border-[#D99B3E]/60 hover:text-[#ECEAE4]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
              YOLO
            </button>
            {view && (
              <button
                type="button"
                onClick={() => setPlanning(false)}
                className="rounded-md px-2 py-1.5 text-xs text-[#9C988D] hover:text-[#ECEAE4]"
              >
                Cancel
              </button>
            )}
          </div>
        </>
      )}
      {stage.kind === 'questions' && (
        <div className="space-y-2">
          <ul className="space-y-1.5">
            {stage.questions.map((q, i) => (
              <li key={i} className="rounded-md border border-[#262630] bg-[#15151B] px-2.5 py-2 text-xs leading-relaxed text-[#ECEAE4]">
                {q}
              </li>
            ))}
          </ul>
          <label htmlFor="plan-answers" className="sr-only">
            Your answers
          </label>
          <textarea
            id="plan-answers"
            autoFocus
            value={answers}
            onChange={(e) => setAnswers(e.target.value)}
            rows={4}
            placeholder="Answer in your own words…"
            className="w-full rounded-lg border border-[#343442] bg-[#0C0C0F] p-2.5 text-xs text-[#ECEAE4] placeholder:text-[#5E5B54] focus:border-[#D99B3E] focus:outline-none"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!answers.trim()}
              onClick={() => void create(stage.questions, answers)}
              className="rounded-md bg-[#D99B3E] px-3 py-1.5 text-xs font-semibold text-[#17130C] hover:bg-[#E5AA50] disabled:opacity-40"
            >
              Plan it
            </button>
            <button
              type="button"
              onClick={() => void create(stage.questions, null)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#343442] px-3 py-1.5 text-xs text-[#CFCBC0] hover:text-[#ECEAE4]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
              YOLO instead
            </button>
            <button
              type="button"
              onClick={() => setStage({ kind: 'idle' })}
              className="rounded-md px-2 py-1.5 text-xs text-[#9C988D] hover:text-[#ECEAE4]"
            >
              Back
            </button>
          </div>
        </div>
      )}
      {error && <p className="text-[11px] text-[#E36574]">{error}</p>}
    </div>
  );

  if (!view || planning) {
    return (
      <div className="space-y-3">
        {header}
        {setup}
      </div>
    );
  }

  const { plan, progress, minutesSpent, clockOn, pushed } = view;
  const current = plan.steps[progress.current];
  const overdue =
    Boolean(current) &&
    ((minutesSpent !== null && minutesSpent > current.duration_minutes * PLAN_OVERDUE_FACTOR) ||
      progress.repliesOnStep >= PLAN_OVERDUE_REPLIES);

  return (
    <div className="space-y-3">
      {header}
      <p className="text-[11px] leading-relaxed text-[#CFCBC0]">{plan.premise}</p>
      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#262630]">
          <div
            className="h-full rounded-full bg-[#D99B3E]"
            style={{ width: `${Math.round((progress.current / plan.steps.length) * 100)}%` }}
          />
        </div>
        <span className="text-[10px] tabular-nums text-[#9C988D]">
          {progress.done ? 'Complete' : `Step ${progress.current + 1} of ${plan.steps.length}`}
        </span>
      </div>
      <ol className="space-y-1.5">
        {plan.steps.map((step, i) => {
          const state = i < progress.current ? 'done' : i === progress.current ? 'active' : 'hidden';
          const open = revealed.has(step.id);
          const showTitle = state !== 'hidden' || open;
          return (
            <li
              key={step.id}
              className={`rounded-md border px-2.5 py-2 text-xs ${
                state === 'active' ? 'border-[#D99B3E]/50 bg-[#1F1A12]' : 'border-[#262630] bg-[#15151B]'
              }`}
            >
              <div className="flex items-start gap-2">
                <span className={`mt-px text-[10px] tabular-nums ${state === 'done' ? 'text-[#8FB59A]' : 'text-[#9C988D]'}`}>
                  {state === 'done' ? '✓' : `${i + 1}.`}
                </span>
                <div className="min-w-0 flex-1">
                  <p className={state === 'hidden' && !open ? 'italic text-[#706D64]' : state === 'done' ? 'text-[#9C988D]' : 'text-[#ECEAE4]'}>
                    {showTitle ? step.title : 'Not yet revealed'}
                  </p>
                  <p className="mt-0.5 text-[10px] text-[#706D64]">
                    ~{step.duration}
                    {state === 'active' && (minutesSpent !== null || overdue) && (
                      <span className={overdue ? 'text-[#E5AA50]' : ''}>
                        {minutesSpent !== null ? ` · ${formatMinutes(minutesSpent)} so far` : ''}
                        {overdue ? ' (overdue)' : ''}
                      </span>
                    )}
                  </p>
                  {open && step.detail && <p className="mt-1 leading-relaxed text-[#CFCBC0]">{step.detail}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => toggleReveal(step.id)}
                  aria-label={open ? `Hide step ${i + 1}` : `Reveal step ${i + 1} (spoiler)`}
                  title={open ? 'Hide' : 'Reveal (spoiler)'}
                  className="text-[#706D64] hover:text-[#ECEAE4]"
                >
                  {open ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      {!clockOn && (
        <p className="text-[10px] text-[#9C988D]">
          The story clock is off, so step lengths aren&apos;t tracked. Steps move on when the story reaches them, or with
          Skip step.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!progress.done && (
          <button
            type="button"
            disabled={pushed}
            onClick={onPush}
            title="The next reply brings the current step to its conclusion (the story still plays it out)"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#343442] px-2.5 py-1 text-[11px] text-[#CFCBC0] hover:text-[#ECEAE4] disabled:border-[#D99B3E]/50 disabled:text-[#E8C27E]"
          >
            <Flag className="h-3 w-3" aria-hidden="true" />
            {pushed ? 'Next reply ends this step' : 'Bring this step to its end'}
          </button>
        )}
        {!progress.done && (
          <button
            type="button"
            disabled={!canSkip}
            onClick={onSkip}
            title="Count the current step as done and start the next"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#343442] px-2.5 py-1 text-[11px] text-[#CFCBC0] hover:text-[#ECEAE4] disabled:opacity-40"
          >
            <SkipForward className="h-3 w-3" aria-hidden="true" />
            Skip step
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setStage({ kind: 'idle' });
            setPlanning(true);
          }}
          className="rounded-md border border-[#343442] px-2.5 py-1 text-[11px] text-[#CFCBC0] hover:text-[#ECEAE4]"
        >
          {progress.done ? 'Plan the next arc' : 'Replan'}
        </button>
        <button
          type="button"
          onClick={onDrop}
          className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#706D64] hover:text-[#E36574]"
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          Drop plan
        </button>
      </div>
    </div>
  );
}
