import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Globe2, Loader2, Sparkles, X } from 'lucide-react';
import { db } from '../../db';
import { resolveTaskTextModel } from '../../services/llm/presets';
import { draftWorldFromChat, worldDraftSources, type WorldDraft, type WorldDraftEntry } from '../../services/convertToWorld';
import type { AddonSlotHelper } from '../../services/addons/slots';
import type { AppSettings, ChatSession, StoryCard } from '../../types';
import { useToast } from '../ui/ToastProvider';

type RosterPick = WorldDraftEntry & { keep: boolean };

/**
 * Drafts a world from a character chat (one model call over summary, memories and threads),
 * lets the player edit it and untick roster entries, then hands the result back to create.
 * Nothing is written until "Create world chat".
 */
export function ConvertToWorldDialog({
  card,
  chat,
  personaName,
  settings,
  spicy,
  addonHelper,
  onCreate,
  onClose,
}: {
  card: StoryCard;
  chat: ChatSession;
  personaName: string;
  settings: AppSettings;
  spicy: boolean;
  addonHelper?: AddonSlotHelper;
  onCreate: (draft: WorldDraft) => Promise<void>;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const [busy, setBusy] = useState<'draft' | 'create' | null>(null);
  const [name, setName] = useState('');
  const [premise, setPremise] = useState('');
  const [rules, setRules] = useState('');
  const [npcs, setNpcs] = useState<RosterPick[]>([]);
  const [places, setPlaces] = useState<RosterPick[]>([]);
  const [drafted, setDrafted] = useState(false);
  const [draftedBy, setDraftedBy] = useState<string | null>(null);
  const characterName = card.nickname?.trim() || card.name;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const draft = async () => {
    setBusy('draft');
    setDraftedBy(null);
    try {
      const provider = resolveTaskTextModel(settings, 'creation', spicy, chat);
      const memories = await db.memories.where('chat_id').equals(chat.id).toArray();
      const builtin = () =>
        draftWorldFromChat({
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
          model: provider.model,
          card,
          chat,
          memories,
          personaName,
        });
      let result: WorldDraft;
      let draftedBy: string | null = null;
      if (addonHelper) {
        const sources = worldDraftSources({ card, chat, memories });
        const slotResult = await addonHelper.run<WorldDraft>(
          'world.convert',
          chat,
          {
            card: {
              name: card.name,
              nickname: card.nickname,
              description: card.description,
              personality: card.personality,
              scenario: card.scenario,
            },
            characterName,
            personaName,
            sources,
          },
          builtin,
          (value) => value as WorldDraft,
          { exclude: [card.name, card.nickname ?? '', characterName, personaName] },
        );
        result = slotResult.value;
        draftedBy = slotResult.by;
      } else {
        result = await builtin();
      }
      setName(result.name || `${card.name}'s World`);
      setPremise(result.premise);
      setRules(result.rules);
      setNpcs(result.npcs.map((n) => ({ ...n, keep: true })));
      setPlaces(result.locations.map((l) => ({ ...l, keep: true })));
      setDraftedBy(draftedBy && addonHelper ? addonHelper.name(draftedBy) : null);
      setDrafted(true);
    } catch (err) {
      notify({ type: 'error', title: 'Could not draft the world', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!premise.trim()) return;
    setBusy('create');
    try {
      await onCreate({
        name: name.trim(),
        premise: premise.trim(),
        rules: rules.trim(),
        npcs: npcs.filter((n) => n.keep).map(({ name: n, description }) => ({ name: n, description })),
        locations: places.filter((p) => p.keep).map(({ name: n, description }) => ({ name: n, description })),
      });
      onClose();
    } catch (err) {
      notify({ type: 'error', title: 'Could not create the world', description: err instanceof Error ? err.message : String(err) });
      setBusy(null);
    }
  };

  const checklist = (title: string, items: RosterPick[], set: (next: RosterPick[]) => void) => (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-xs font-semibold text-[#ECEAE4]">
          {title} ({items.filter((i) => i.keep).length} of {items.length})
        </h3>
        {items.length > 1 && (
          <button
            type="button"
            onClick={() => set(items.map((i) => ({ ...i, keep: !items.every((x) => x.keep) })))}
            className="text-[11px] text-[#9C988D] hover:text-[#ECEAE4]"
          >
            {items.every((x) => x.keep) ? 'Untick all' : 'Tick all'}
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="text-[11px] text-[#706D64]">None found. You can add them later in the World tab.</p>
      ) : (
        <ul className="space-y-1">
          {items.map((item, i) => (
            <li key={`${item.name}-${i}`}>
              <label className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 hover:bg-[#18181F]">
                <input
                  type="checkbox"
                  checked={item.keep}
                  disabled={busy !== null}
                  onChange={(e) => set(items.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)))}
                  className="mt-0.5 accent-[#D99B3E]"
                />
                <span className="min-w-0 text-xs">
                  <span className="font-medium text-[#ECEAE4]">{item.name}</span>
                  {item.description && <span className="text-[#9C988D]"> · {item.description}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const field = 'w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] p-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="convert-world-title"
      className="modal-safe fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-3 sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div className="flex max-h-[min(88vh,100%)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#23232B] px-5 py-4">
          <div>
            <h2 id="convert-world-title" className="font-display text-base font-semibold text-[#ECEAE4]">
              Turn “{chat.title}” into a world
            </h2>
            {draftedBy && <p className="mt-1 text-[11px] text-[#706D64]">Drafted by {draftedBy}</p>}
            <p className="text-xs leading-relaxed text-[#9C988D]">
              Makes a new world card with {characterName} as its first NPC, and a copy of this chat on it: every message,
              swipe, memory, thread and the story plan. This chat and the {card.name} card stay as they are.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy !== null} aria-label="Close" className="rounded p-1 text-[#9C988D] hover:text-[#ECEAE4]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-[10rem] flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!drafted ? (
            <div className="space-y-3 text-xs leading-relaxed text-[#9C988D]">
              <p>
                The card-creation model reads the story summary, the saved memories and the open threads (not the whole
                chat) and drafts the world premise plus the people and places it finds. You can edit the draft and untick
                anyone before anything is made.
              </p>
              {!chat.rolling_summary.trim() && (
                <p className="text-[#E5AB52]">
                  This chat has no story summary yet, so the draft only has the memories and threads to go on.
                </p>
              )}
              {busy === 'draft' && (
                <p className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Drafting the world…
                </p>
              )}
            </div>
          ) : (
            <>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#ECEAE4]">World name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} disabled={busy !== null} className={field} />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#ECEAE4]">World premise</span>
                <textarea rows={6} value={premise} onChange={(e) => setPremise(e.target.value)} disabled={busy !== null} className={field} />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#ECEAE4]">World rules & lore (optional)</span>
                <textarea rows={3} value={rules} onChange={(e) => setRules(e.target.value)} disabled={busy !== null} className={field} />
              </label>
              <p className="text-[11px] text-[#706D64]">
                {characterName} joins as a prewritten NPC with their description, personality, portrait and image tags.
              </p>
              {checklist('People', npcs, setNpcs)}
              {checklist('Places', places, setPlaces)}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[#23232B] px-5 py-3">
          <button
            type="button"
            onClick={() => void draft()}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B2B35] bg-[#17171D] px-3 py-2 text-xs font-medium text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {drafted ? 'Draft again' : 'Draft the world'}
          </button>
          {drafted && (
            <button
              type="button"
              onClick={() => void create()}
              disabled={busy !== null || !premise.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D99B3E] px-4 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
            >
              {busy === 'create' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe2 className="h-3.5 w-3.5" />}
              Create world chat
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
