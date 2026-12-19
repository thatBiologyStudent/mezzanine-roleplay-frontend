import { useState } from 'react';
import { ArrowDown, ArrowUp, Lock, RotateCcw } from 'lucide-react';
import {
  canToggleFullscreen,
  getAndroidFullscreen,
  getEnterToSend,
  setAndroidFullscreen,
  setEnterToSend,
} from '../../utils/device';
import { DEFAULT_ADVANCED_SETTINGS, PROMPT_BLOCK_META } from '../../services/llm/promptDefaults';
import type { AdvancedPromptSettings, AppSettings, FinalInstructionsPlacement } from '../../types';
import { useEmbedderState } from '../../services/memory/recall';
import { EMBEDDING_MODEL_LABEL, loadEmbedder } from '../../services/memory/semantic';
import { HandledBy, type SlotOwnerInfo } from '../addons/HandledBy';
import { extendSlotProviders } from '../../services/addons/extensions';
import type { AddonInfo } from '../../services/addons/types';

interface AdvancedPromptPanelProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
  /** Global pipeline-slot owners (no active chat in Settings): pills on addon-run jobs. */
  slotOwners?: Partial<Record<string, SlotOwnerInfo>>;
  /** Installed addons, used to show the addon-block row and its providers. */
  addons?: AddonInfo[];
}

type TextKey = {
  // `-?` strips optionality so an optional field (boolean | undefined) can never leak
  // `undefined` into this key union and break `adv[key]` below.
  [K in keyof AdvancedPromptSettings]-?: AdvancedPromptSettings[K] extends string ? K : never;
}[keyof AdvancedPromptSettings];

const textareaCls =
  'mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] p-2.5 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none';

export function AdvancedPromptPanel({ draft, setDraft, slotOwners, addons = [] }: AdvancedPromptPanelProps) {
  const adv = draft.advanced;
  const promptBlockProviders = extendSlotProviders('prompt.block', addons, draft, null);
  const hasPromptBlockExtension = addons.some((addon) => addon.manifest?.slots?.includes('prompt.block'));
  const embedder = useEmbedderState();
  const patch = (p: Partial<AdvancedPromptSettings>) =>
    setDraft((prev) => ({ ...prev, advanced: { ...prev.advanced, ...p } }));

  const moveBlock = (idx: number, dir: -1 | 1) => {
    const next = [...adv.block_order];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    patch({ block_order: next });
  };

  const field = (key: TextKey, label: string, hint: string, rows = 3) => (
    <label className="block">
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[#CFCBC0]">{label}</span>
        {adv[key] !== DEFAULT_ADVANCED_SETTINGS[key] && (
          <button
            type="button"
            onClick={() =>
              patch({
                [key]: DEFAULT_ADVANCED_SETTINGS[key],
              } as Partial<AdvancedPromptSettings>)
            }
            className="inline-flex items-center gap-1 text-[11px] text-[#9C988D] hover:text-[#D99B3E]"
          >
            <RotateCcw className="h-3 w-3" /> Reset
          </button>
        )}
      </span>
      <span className="block text-[11px] text-[#706D64]">{hint}</span>
      <textarea
        rows={rows}
        value={adv[key]}
        onChange={(e) => patch({ [key]: e.target.value } as Partial<AdvancedPromptSettings>)}
        className={textareaCls}
      />
    </label>
  );

  const toggle = (
    title: string,
    hint: string,
    checked: boolean,
    onChange: (v: boolean) => void,
    extra?: React.ReactNode,
    /** An addon owns this job: pill on the title, the switch greyed out, a muted note. */
    opts?: { owner?: SlotOwnerInfo; note?: string },
  ) => (
    <div className="rounded-lg border border-[#24242E] bg-[#15151B] p-3.5">
      <label className="flex cursor-pointer items-start justify-between gap-3">
        <span>
          <span className="flex items-center gap-2">
            <span className="block text-xs font-semibold text-[#ECEAE4]">{title}</span>
            {opts?.owner && <HandledBy owner={opts.owner} />}
          </span>
          <span className="mt-0.5 block text-[11px] leading-relaxed text-[#9C988D]">{hint}</span>
        </span>
        <input
          type="checkbox"
          checked={checked}
          disabled={opts?.owner !== undefined}
          aria-disabled={opts?.owner !== undefined || undefined}
          onChange={(e) => onChange(e.target.checked)}
          className={`mt-0.5 h-4 w-4 shrink-0 accent-[#D99B3E] ${opts?.owner ? 'opacity-50 pointer-events-none' : ''}`}
        />
      </label>
      {opts?.owner && opts.note && <p className="mt-1 text-[11px] text-[#706D64]">{opts.note}</p>}
      {extra}
    </div>
  );

  return (
    <div className="space-y-7">
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-[#ECEAE4]">General</h3>
        <label className="flex items-start justify-between gap-3 rounded-lg border border-[#24242E] bg-[#15151B] p-3.5">
          <span>
            <span className="block text-xs font-semibold text-[#ECEAE4]">Messages sent per request</span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-[#9C988D]">
              How many of the latest chat messages go with each request. 0 = as many as fit the context size. Older
              messages still reach the model through the story summary and memories.
            </span>
          </span>
          <input
            type="number"
            min={0}
            max={1000}
            value={adv.max_history_messages ?? 0}
            onChange={(e) =>
              patch({
                max_history_messages: Math.max(0, Math.floor(Number(e.target.value) || 0)),
              })
            }
            aria-label="Messages sent per request"
            className="w-20 shrink-0 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 text-right font-mono text-xs text-[#ECEAE4]"
          />
        </label>

        <EnterToSendToggle />
        {canToggleFullscreen() && <FullscreenToggle />}
        {toggle(
          'Combine background scans',
          'One request for the automatic scans (memories, how people see you, your progress, story summary) instead of two or three. Turn off if your memory model struggles with the combined output.',
          adv.consolidate_maintenance !== false,
          (v) => patch({ consolidate_maintenance: v }),
        )}
        {toggle(
          'Recall memories by meaning (experimental)',
          '"He dozed off" finds a memory about sleep, not just matching words. Runs a small model that ships with the app, fully on this device and offline. Loading takes a few seconds the first time per session; until then, recall uses words only.',
          adv.semantic_memory === true,
          (v) => patch({ semantic_memory: v }),
          <>
            {adv.semantic_memory === true && (
              <span className="mt-1 block text-[11px] text-[#706D64]">
                {embedder.status === 'ready' && 'Model ready.'}
                {embedder.status === 'loading' && 'Loading model…'}
                {embedder.status === 'idle' && 'Model loads when needed.'}
                {embedder.status === 'failed' && (
                  <>
                    Model could not load ({embedder.error}). Recall uses words only.{' '}
                    <button
                      type="button"
                      onClick={() => void loadEmbedder()}
                      className="text-[#D99B3E] hover:underline"
                    >
                      Retry
                    </button>
                  </>
                )}
              </span>
            )}
            <span className="mt-1 block text-[10px] text-[#5C5A53]">
              Model: {EMBEDDING_MODEL_LABEL}. Runtime: transformers.js by Hugging Face (Apache-2.0).
            </span>
          </>,
          // An addon owning memory.embed scores memories by meaning: the toggle is
          // greyed out (the addon's call falls back to this setting when it fails).
          { owner: slotOwners?.['memory.embed'], note: 'An addon scores memories by meaning.' },
        )}
        {toggle(
          'AI scene visualization',
          'The AI decides when a moment is worth illustrating and requests an image itself. Uses your image backend (costs per image). Off by default.',
          adv.ai_scene_visualization,
          (v) => patch({ ai_scene_visualization: v }),
          adv.ai_scene_visualization ? (
            <span className="mt-2 flex items-center justify-between gap-3">
              <span className="text-[11px] text-[#CFCBC0]">Minimum replies between AI-requested images</span>
              <input
                type="number"
                min={0}
                max={50}
                value={adv.ai_scene_min_gap}
                onChange={(e) =>
                  patch({
                    ai_scene_min_gap: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                aria-label="Minimum replies between AI-requested images"
                className="w-16 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 text-right font-mono text-xs text-[#ECEAE4]"
              />
            </span>
          ) : null,
        )}
        {toggle(
          'Scene backdrops',
          'World chats: the current location is shown behind the messages. Make or redo a backdrop under World → Locations in the inspector.',
          adv.show_backdrops !== false,
          (v) => patch({ show_backdrops: v }),
          adv.show_backdrops !== false ? (
            <label className="mt-2 flex items-center justify-between gap-3">
              <span className="text-[11px] text-[#CFCBC0]">
                Generate one when the scene enters a place without one (uses your image model)
              </span>
              <input
                type="checkbox"
                checked={adv.auto_backdrops === true}
                onChange={(e) => patch({ auto_backdrops: e.target.checked })}
                aria-label="Generate a backdrop when entering a place without one"
              />
            </label>
          ) : null,
        )}
        {toggle(
          'Reply length',
          'Asks for replies within a word range, sent with the final instructions.',
          adv.response_length_enabled !== false,
          (v) => patch({ response_length_enabled: v }),
          adv.response_length_enabled !== false ? (
            <span className="mt-2 block space-y-2">
              {(
                [
                  ['response_words_min', 'At least'],
                  ['response_words_max', 'At most'],
                ] as const
              ).map(([key, label]) => (
                <span key={key} className="flex items-center gap-3 text-xs text-[#CFCBC0]">
                  <span className="w-16 shrink-0">{label}</span>
                  <input
                    type="range"
                    min={50}
                    max={1500}
                    step={25}
                    aria-label={`Reply length: ${label.toLowerCase()}`}
                    value={adv[key] ?? (key === 'response_words_min' ? 250 : 450)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      const lo = key === 'response_words_min' ? v : Math.min(adv.response_words_min ?? 250, v);
                      const hi = key === 'response_words_max' ? v : Math.max(adv.response_words_max ?? 450, v);
                      patch({ response_words_min: lo, response_words_max: hi });
                    }}
                    className="flex-1 accent-[#D99B3E]"
                  />
                  <span className="w-20 shrink-0 text-right font-mono text-[#ECEAE4]">
                    {adv[key] ?? (key === 'response_words_min' ? 250 : 450)} words
                  </span>
                </span>
              ))}
              <span className="block text-[11px] text-[#706D64]">
                Sent as &ldquo;write about {adv.response_words_min ?? 250}
                &ndash;{adv.response_words_max ?? 450} words&rdquo;. Keep Max Tokens above roughly 1.5&times; the upper
                number, or replies get cut off.
              </span>
            </span>
          ) : null,
        )}
      </section>

      <section className="space-y-3 border-t border-[#23232B] pt-5">
        <div>
          <h3 className="text-sm font-semibold text-[#ECEAE4]">Prompt Assembly Order</h3>
          <p className="text-[11px] leading-relaxed text-[#706D64]">
            The system prompt is built from these blocks, top to bottom. Disable a block to leave it out. The story
            summary is always included. Author&apos;s Note is placed by depth in the chat, and Post-History Instructions
            go after the last message.
          </p>
        </div>
        <ol className="space-y-1">
          {adv.block_order.map((block, idx) => {
            const meta = PROMPT_BLOCK_META[block.id];
            if (block.id === 'addons' && !hasPromptBlockExtension) return null;
            return (
              <li
                key={block.id}
                className={`flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5 ${
                  block.enabled ? 'border-[#26262F] bg-[#141419]' : 'border-[#1E1E25] bg-[#101013] opacity-60'
                }`}
              >
                <span className="w-5 text-right font-mono text-[11px] text-[#706D64] tabular-nums">{idx + 1}</span>
                {meta.locked ? (
                  <Lock className="h-3.5 w-3.5 text-[#D99B3E]" aria-label="Always included" />
                ) : (
                  <input
                    type="checkbox"
                    checked={block.enabled}
                    aria-label={`Include ${meta.label}`}
                    onChange={(e) =>
                      patch({
                        block_order: adv.block_order.map((b) =>
                          b.id === block.id ? { ...b, enabled: e.target.checked } : b,
                        ),
                      })
                    }
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="text-xs font-medium text-[#ECEAE4]">{meta.label}</span>
                  {meta.worldOnly && <span className="ml-1.5 text-[10px] text-[#706D64]">world cards</span>}
                  <span className="block text-[11px] text-[#706D64]">
                    {block.id === 'addons'
                      ? promptBlockProviders.length > 0
                        ? `Filled by ${promptBlockProviders.map((addon) => addon.manifest?.name ?? addon.id).join(', ')}`
                        : 'No active addon providers.'
                      : meta.description}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => moveBlock(idx, -1)}
                  aria-label={`Move ${meta.label} up`}
                  className="rounded p-1 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4] disabled:opacity-30"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === adv.block_order.length - 1}
                  onClick={() => moveBlock(idx, 1)}
                  aria-label={`Move ${meta.label} down`}
                  className="rounded p-1 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4] disabled:opacity-30"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </li>
            );
          })}
        </ol>
        <button
          type="button"
          onClick={() => patch({ block_order: DEFAULT_ADVANCED_SETTINGS.block_order })}
          className="inline-flex items-center gap-1 text-[11px] text-[#9C988D] hover:text-[#D99B3E]"
        >
          <RotateCcw className="h-3 w-3" /> Reset order
        </button>
      </section>

      <section className="space-y-4 border-t border-[#23232B] pt-5">
        <h3 className="text-sm font-semibold text-[#ECEAE4]">Prompt Templates &amp; Rules</h3>
        <p className="text-[11px] text-[#706D64]">
          Macros: <code className="font-mono text-[#CFCBC0]">{'{{char}}'}</code> card name,{' '}
          <code className="font-mono text-[#CFCBC0]">{'{{user}}'}</code> persona name. A card&apos;s own system prompt
          replaces the main template.
        </p>
        {field(
          'character_main_prompt',
          'Main Prompt: Character Cards',
          'Used when a character card has no system prompt.',
        )}
        {field('world_main_prompt', 'Main Prompt: World Cards', 'Used when a world card has no system prompt.')}
        {field(
          'group_main_prompt',
          'Main Prompt: Group Chats',
          'Used for group chats of several characters without a world. {{char}} = all character names.',
        )}
        {field(
          'regeneration_instruction',
          'Regenerate-with-Feedback Instruction',
          'Sent after the history when you regenerate with feedback. {{reason}} = your feedback.',
          3,
        )}
        {field(
          'formatting_rules',
          'Formatting Rules',
          'How replies mark actions, thoughts, and speech. The chat colours speech orange and thoughts grey.',
          5,
        )}
        {field('prose_rules', 'Prose Rules', 'Writing style, pacing, things to avoid.', 4)}
        {field(
          'custom_instructions',
          'Custom Instructions',
          'Anything else, inserted at the Custom Instructions block.',
          3,
        )}
        {field(
          'post_history_instructions',
          'Post-History Instructions',
          "Sent after the chat history, together with the card's final instructions, the formatting reminder and banned words (strongest influence).",
          3,
        )}
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-[#ECEAE4]">Where final instructions go</span>
          <select
            value={adv.final_instructions_placement ?? 'system_end'}
            onChange={(e) =>
              patch({
                final_instructions_placement: e.target.value as FinalInstructionsPlacement,
              })
            }
            className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4]"
          >
            <option value="system_end">System message after the history (default)</option>
            <option value="user_note">Note attached to your last message</option>
            <option value="system_prompt">End of the main system prompt</option>
          </select>
          <span className="block text-[11px] text-[#706D64]">
            Some models treat a system message after your turn as an override and invent rules around it. If a model
            follows formatting rules that aren&apos;t in your prompt, try another placement.
          </span>
        </label>
      </section>

      <section className="space-y-3 border-t border-[#23232B] pt-5">
        <h3 className="text-sm font-semibold text-[#ECEAE4]">Banned Words &amp; Phrases</h3>
        <p className="text-[11px] text-[#706D64]">
          One per line. Add a reason or replacement after a dash:{' '}
          <code className="font-mono text-[#CFCBC0]">arithmetic — only for actual maths</code>. A{' '}
          <code className="font-mono text-[#CFCBC0]">*</code> matches any word ending (
          <code className="font-mono text-[#CFCBC0]">shiver* down * spine</code>
          ). Lines starting with # are ignored. The list goes near the end of the prompt, and every reply is checked
          afterwards.
        </p>
        <textarea
          rows={6}
          value={adv.banned_phrases ?? ''}
          onChange={(e) => patch({ banned_phrases: e.target.value })}
          placeholder={'arithmetic — only for actual maths\nministrations\na mix of * and *\nshiver* down * spine'}
          aria-label="Banned words and phrases"
          className={`${textareaCls} font-mono`}
        />
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-medium text-[#CFCBC0]">When a reply still uses one</legend>
          {(
            [
              ['fix', 'Fix automatically', 'Rewrites only the sentences that use one, with the utility model.'],
              ['mark', 'Only mark them', 'Leaves the reply as it is and lists the phrases under it.'],
            ] as const
          ).map(([value, label, hint]) => (
            <label key={value} className="flex items-start gap-2 text-xs text-[#CFCBC0]">
              <input
                type="radio"
                name="banned-mode"
                className="mt-0.5 accent-[#D99B3E]"
                checked={(adv.banned_mode ?? 'fix') === value}
                onChange={() => patch({ banned_mode: value })}
              />
              <span>
                {label}
                <span className="block text-[11px] text-[#706D64]">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </section>

      <section className="space-y-4 border-t border-[#23232B] pt-5">
        <h3 className="text-sm font-semibold text-[#ECEAE4]">Structured Tag Instructions</h3>
        <p className="text-[11px] text-[#706D64]">
          The app parses these tags out of replies. Edit the wording, but keep the tag formats.
        </p>
        {field(
          'world_speaker_instruction',
          'Speaker Sections (worlds & group chats)',
          'Lets the chat show a name + portrait header whenever a character speaks.',
          5,
        )}
        {field('world_npc_instruction', 'World: New NPC Tag', 'New NPCs join the chat (not the card).', 4)}
        {field(
          'world_location_instruction',
          'World: New Location Tag',
          'New locations are added to the chat and become the current location.',
          4,
        )}
        {field(
          'scene_image_instruction',
          'AI Scene Image Tag',
          'Only used when AI scene visualization is on (top of this tab).',
          4,
        )}
      </section>

      <section className="space-y-4 border-t border-[#23232B] pt-5">
        <h3 className="text-sm font-semibold text-[#ECEAE4]">Automation</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-[#CFCBC0]">Default memory scan every X messages</span>
            <input
              type="number"
              min={0}
              max={50}
              value={adv.default_memory_interval}
              onChange={(e) =>
                patch({
                  default_memory_interval: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4]"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#CFCBC0]">Default summary every Y messages</span>
            <input
              type="number"
              min={0}
              max={60}
              value={adv.default_summary_interval}
              onChange={(e) =>
                patch({
                  default_summary_interval: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4]"
            />
          </label>
        </div>
        <p className="text-[11px] text-[#706D64]">
          Applies to new chats. Change an existing chat&apos;s intervals in the inspector&apos;s Memory tab (0 = off).
        </p>
      </section>
    </div>
  );
}

function EnterToSendToggle() {
  const [on, setOn] = useState(getEnterToSend);
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-[#24242E] bg-[#15151B] p-3.5">
      <span>
        <span className="block text-xs font-semibold text-[#ECEAE4]">Enter sends the message</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-[#9C988D]">
          Off: Enter makes a new line and you send with the Send button. This device only; off by default on phones.
        </span>
      </span>
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setEnterToSend(e.target.checked);
          setOn(e.target.checked);
        }}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[#D99B3E]"
      />
    </label>
  );
}

function FullscreenToggle() {
  const [on, setOn] = useState(getAndroidFullscreen);
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-[#24242E] bg-[#15151B] p-3.5">
      <span>
        <span className="block text-xs font-semibold text-[#ECEAE4]">Fullscreen</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-[#9C988D]">
          Hides the status and navigation bars. Swipe in from an edge to show them for a moment (the back gesture
          then takes a second swipe). This device only; on by default.
        </span>
      </span>
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setAndroidFullscreen(e.target.checked);
          setOn(e.target.checked);
        }}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[#D99B3E]"
      />
    </label>
  );
}
