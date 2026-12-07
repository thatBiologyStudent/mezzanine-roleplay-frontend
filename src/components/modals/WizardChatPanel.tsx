import { useEffect, useRef, useState } from 'react';
import { Hammer, Loader2, Send, Sparkles, Square, Undo2 } from 'lucide-react';
import {
  generateCardStaged,
  generateCardWithAI,
  type StagedWizardProgress,
  type WizardCardDraft,
  type WizardCount,
} from '../../services/llm/client';
import {
  refineCardWithAI,
  wizardBrief,
  wizardInterviewTurn,
  type WizardChatMessage,
} from '../../services/llm/wizardChat';
import { resolveTaskTextModel } from '../../services/llm/presets';
import type { AppSettings, CardType } from '../../types';
import { isTouchPrimary } from '../../utils/device';
import { TaskModelSelect } from '../ui/TaskModelSelect';
import { useToast } from '../ui/ToastProvider';

interface WizardChatPanelProps {
  settings: AppSettings;
  effectiveSpicy: boolean;
  cardType: CardType;
  /** The card as it is in the editor right now. */
  card: WizardCardDraft;
  /** Whether the card already has content (then the chat starts in edit mode). */
  hasContent: boolean;
  modelId: string;
  onModelChange: (id: string) => void;
  /** Write generated or revised fields into the editor. */
  onApply: (draft: WizardCardDraft) => void;
  /** Save an undo point before a build or edit. */
  onSnapshot: () => void;
  onUndo: () => void;
  canUndo: boolean;
  onHide: () => void;
  /** Start a build from a prepared brief (e.g. converting a character into a world). Runs once per id. */
  autoBuild?: { id: number; brief: string; intro: string } | null;
}

function castCount(draft: WizardCardDraft): string {
  const n = draft.npcs?.length ?? 0;
  const l = draft.locations?.length ?? 0;
  return `${n} NPC${n === 1 ? '' : 's'}, ${l} location${l === 1 ? '' : 's'}`;
}

const COUNT_OPTIONS: WizardCount[] = ['auto', 2, 3, 4, 5, 6, 8, 10, 12];

export function WizardChatPanel({
  settings,
  effectiveSpicy,
  cardType,
  card,
  hasContent,
  modelId,
  onModelChange,
  onApply,
  onSnapshot,
  onUndo,
  canUndo,
  onHide,
  autoBuild,
}: WizardChatPanelProps) {
  const { notify } = useToast();
  const isWorld = cardType === 'world';
  const [phase, setPhase] = useState<'interview' | 'refine'>(hasContent ? 'refine' : 'interview');
  const [messages, setMessages] = useState<WizardChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<null | 'chat' | 'build' | 'refine'>(null);
  const [progress, setProgress] = useState<StagedWizardProgress | null>(null);
  const [ready, setReady] = useState(false);
  const [staged, setStaged] = useState(() => localStorage.getItem('foliorp.wizardStaged') !== '0');
  const [npcCount, setNpcCount] = useState<WizardCount>('auto');
  const [locationCount, setLocationCount] = useState<WizardCount>('auto');
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Source material behind this card (e.g. the character being converted), kept for rebuilds. */
  const baseBriefRef = useRef('');
  const autoBuildIdRef = useRef<number | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);

  const greeting =
    phase === 'refine'
      ? `Tell me what to change, e.g. “make ${isWorld ? 'the world darker and add a rival faction' : 'them older and more sarcastic'}”. I rewrite only what is affected.`
      : `What ${isWorld ? 'world' : 'character'} do you have in mind? A rough idea is enough. I'll ask a few questions, or press Build card whenever you like.`;

  const provider = () => resolveTaskTextModel(settings, 'creation', effectiveSpicy, null, modelId);

  const fail = (title: string, err: unknown, controller: AbortController) => {
    if (controller.signal.aborted) {
      notify({ type: 'info', title: 'Stopped', description: 'Anything already written was kept.' });
    } else {
      notify({ type: 'error', title, description: err instanceof Error ? err.message : String(err) });
    }
  };

  const send = async (textArg?: string) => {
    const text = (textArg ?? input).trim();
    if (!text || busy) return;
    setInput('');
    const history: WizardChatMessage[] = [...messages, { role: 'user', content: text }];
    setMessages(history);
    const controller = new AbortController();
    abortRef.current = controller;

    if (phase === 'refine') {
      setBusy('refine');
      try {
        const p = provider();
        const result = await refineCardWithAI({
          baseUrl: p.baseUrl,
          apiKey: p.apiKey,
          model: p.model,
          maxOutputTokens: p.maxOutputTokens,
          signal: controller.signal,
          cardType,
          card,
          instruction: text,
          history,
          onProgress: setProgress,
        });
        if (result.changed.length > 0) {
          onSnapshot();
          onApply(result.patch);
        }
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: result.changed.length > 0 ? `${result.summary}\nChanged: ${result.changed.join(', ')}.` : result.summary,
          },
        ]);
      } catch (err) {
        fail('Edit failed', err, controller);
      } finally {
        abortRef.current = null;
        setProgress(null);
        setBusy(null);
      }
      return;
    }

    setBusy('chat');
    try {
      const p = provider();
      const turn = await wizardInterviewTurn({
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: p.model,
        signal: controller.signal,
        cardType,
        history,
        spicy: effectiveSpicy,
      });
      setReady(turn.ready);
      setMessages((prev) => [...prev, { role: 'assistant', content: turn.reply, options: turn.options }]);
    } catch (err) {
      fail('Wizard chat failed', err, controller);
    } finally {
      abortRef.current = null;
      setBusy(null);
    }
  };

  const build = async (preset?: { brief: string; intro: string }) => {
    if (busy) return;
    if (preset) {
      baseBriefRef.current = preset.brief;
      setMessages((prev) => [...prev, { role: 'assistant', content: preset.intro, note: true }]);
    }
    let history = messages;
    // A typed but unsent idea counts as the first message.
    if (input.trim()) {
      history = [...messages, { role: 'user', content: input.trim() }];
      setMessages(history);
      setInput('');
    }
    if (!baseBriefRef.current && !history.some((m) => m.role === 'user' && !m.note)) {
      notify({ type: 'warning', title: 'Describe your idea first', description: 'Even one sentence is enough to build from.' });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy('build');
    if (!preset) onSnapshot();
    try {
      const p = provider();
      const common = {
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: p.model,
        maxOutputTokens: p.maxOutputTokens,
        cardType,
        brief: baseBriefRef.current
          ? history.some((m) => m.role === 'user' && !m.note)
            ? `${baseBriefRef.current}\n\n# The user's wishes\n${wizardBrief(history)}`
            : baseBriefRef.current
          : wizardBrief(history),
        npcCount,
        locationCount,
      };
      let note = '';
      if (staged) {
        const { draft, failed, castReason } = await generateCardStaged({
          ...common,
          signal: controller.signal,
          onProgress: setProgress,
          onPartial: onApply,
        });
        onApply(draft);
        note = [
          `Built “${draft.name}”.`,
          isWorld && `${castCount(draft)}${castReason ? ` (${castReason})` : ''}.`,
          failed.length > 0 && `These parts failed and were left empty: ${failed.join(', ')}. Ask me to write them, or use AI Assist on the field.`,
        ]
          .filter(Boolean)
          .join(' ');
      } else {
        const draft = await generateCardWithAI(common);
        onApply(draft);
        note = `Built “${draft.name}”.${isWorld ? ` ${castCount(draft)}.` : ''}`;
      }
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `${note}\nTell me anything you want changed.`, note: true },
      ]);
      setPhase('refine');
    } catch (err) {
      fail('Build failed', err, controller);
    } finally {
      abortRef.current = null;
      setProgress(null);
      setBusy(null);
    }
  };

  useEffect(() => {
    if (!autoBuild || autoBuildIdRef.current === autoBuild.id) return;
    autoBuildIdRef.current = autoBuild.id;
    void build({ brief: autoBuild.brief, intro: autoBuild.intro });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoBuild?.id]);

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const options = !busy && lastAssistant === messages[messages.length - 1] ? lastAssistant?.options ?? [] : [];
  const selectCls =
    'rounded-md border border-[#352C1F] bg-[#0E0D0B] px-1.5 py-1 text-[11px] text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none disabled:opacity-50';

  return (
    <div className="space-y-3 rounded-xl border border-[#3B3020] bg-[#171410] p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#F6E8CC]">
          <Sparkles className="h-3.5 w-3.5 text-[#D99B3E]" />
          AI Creation Wizard · {phase === 'refine' ? 'Editing' : 'Planning'} {isWorld ? 'a world' : 'a character'}
        </h3>
        <div className="flex items-center gap-3">
          {canUndo && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={onUndo}
              className="inline-flex items-center gap-1 text-xs text-[#CFC6B5] hover:text-[#ECEAE4] disabled:opacity-50"
            >
              <Undo2 className="h-3.5 w-3.5" /> Undo
            </button>
          )}
          <button type="button" onClick={onHide} className="text-xs text-[#9C988D] hover:text-[#ECEAE4]">
            Hide
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="max-h-72 min-h-24 space-y-2 overflow-y-auto rounded-lg border border-[#2A241B] bg-[#0E0D0B] p-2.5"
        aria-live="polite"
      >
        <ChatBubble role="assistant" text={greeting} />
        {messages.map((m, i) => (
          <ChatBubble key={i} role={m.role} text={m.content} note={m.note} />
        ))}
        {busy === 'chat' && (
          <div className="flex items-center gap-1.5 px-1 text-[11px] text-[#8F877A]">
            <Loader2 className="h-3 w-3 animate-spin" /> Thinking…
          </div>
        )}
        {progress && (
          <div className="space-y-1 px-1" role="status">
            <div className="flex justify-between text-[11px] text-[#CFC6B5]">
              <span>
                {busy === 'refine' ? 'Editing' : 'Writing'} {progress.label}…
              </span>
              <span>
                {progress.step}/{progress.total}
              </span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-[#2A241B]">
              <div
                className="h-full rounded-full bg-[#D99B3E] transition-all"
                style={{ width: `${((progress.step - 1) / progress.total) * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {options.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => void send(o)}
              className="rounded-full border border-[#4A3A22] bg-[#211B12] px-2.5 py-1 text-[11px] text-[#F6E8CC] hover:border-[#D99B3E]"
            >
              {o}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2">
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !isTouchPrimary()) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={
            phase === 'refine'
              ? 'What should change?'
              : messages.length === 0
                ? isWorld
                  ? 'e.g., Floating islands of clockwork lighthouses and rival sky-captains…'
                  : 'e.g., A retired clockmaker turned smuggler in a rainy port city…'
                : 'Your answer…'
          }
          aria-label="Message to the wizard"
          className="min-w-0 flex-1 resize-none rounded-lg border border-[#352C1F] bg-[#0E0D0B] p-2.5 text-xs text-[#ECEAE4] placeholder-[#7B7468] focus:border-[#D99B3E] focus:outline-none"
        />
        {busy ? (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            aria-label="Stop"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#5A3A2A] bg-[#2A1A14] px-3 text-xs font-semibold text-[#F0B9A0] hover:bg-[#3A2219]"
          >
            <Square className="h-3 w-3" /> Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void send()}
            disabled={!input.trim()}
            aria-label="Send"
            className="inline-flex h-9 items-center rounded-lg border border-[#4A3A22] bg-[#211B12] px-3 text-[#F6E8CC] hover:border-[#D99B3E] disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <TaskModelSelect
          settings={settings}
          task="creation"
          spicy={effectiveSpicy}
          value={modelId}
          onChange={onModelChange}
          className="min-w-[12rem] flex-1"
        />
        {isWorld && (
          <div className="flex items-center gap-2 text-[11px] text-[#9C988D]">
            <label className="flex items-center gap-1">
              NPCs
              <select
                value={String(npcCount)}
                disabled={busy !== null}
                onChange={(e) => setNpcCount(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
                className={selectCls}
              >
                {COUNT_OPTIONS.map((c) => (
                  <option key={c} value={String(c)}>
                    {c === 'auto' ? 'Auto' : c}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              Locations
              <select
                value={String(locationCount)}
                disabled={busy !== null}
                onChange={(e) => setLocationCount(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
                className={selectCls}
              >
                {COUNT_OPTIONS.map((c) => (
                  <option key={c} value={String(c)}>
                    {c === 'auto' ? 'Auto' : c}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-[11px] text-[#CFC6B5]">
          <button
            type="button"
            role="switch"
            aria-checked={staged}
            aria-label="Generate each field separately"
            disabled={busy !== null}
            onClick={() =>
              setStaged((v) => {
                localStorage.setItem('foliorp.wizardStaged', v ? '0' : '1');
                return !v;
              })
            }
            className={`relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              staged ? 'bg-[#D99B3E]' : 'bg-[#3A3A44]'
            }`}
          >
            <span
              className={`absolute top-0.5 h-3 w-3 rounded-full bg-[#0B0B0D] transition-all ${
                staged ? 'left-3.5' : 'left-0.5'
              }`}
            />
          </button>
          <span>
            <span className="font-semibold text-[#F6E8CC]">Generate each field separately</span>
            <span className="block text-[#8F877A]">
              {staged
                ? 'Richer and never breaks on long cards; slower and about 2-4× the tokens.'
                : 'One request for the whole card. Fast and cheap, but long cards can get cut short.'}
            </span>
          </span>
        </label>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void build()}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-50 ${
            phase === 'interview'
              ? `bg-[#D99B3E] text-[#0B0B0D] hover:bg-[#E5AB52] ${ready ? 'ring-2 ring-[#F6D9A8]/60' : ''}`
              : 'border border-[#4A3A22] bg-[#211B12] text-[#F6E8CC] hover:border-[#D99B3E]'
          }`}
        >
          {busy === 'build' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Hammer className="h-3.5 w-3.5" />}
          {phase === 'refine' ? 'Rebuild from chat' : 'Build card'}
        </button>
      </div>
    </div>
  );
}

function ChatBubble({ role, text, note }: { role: 'user' | 'assistant'; text: string; note?: boolean }) {
  const mine = role === 'user';
  return (
    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-2.5 py-1.5 text-xs leading-relaxed ${
          mine
            ? 'bg-[#2A2116] text-[#F6E8CC]'
            : note
              ? 'border border-[#3B3020] bg-[#15120D] text-[#D9CDB6]'
              : 'bg-[#1A1A20] text-[#ECEAE4]'
        }`}
      >
        {text}
      </div>
    </div>
  );
}
