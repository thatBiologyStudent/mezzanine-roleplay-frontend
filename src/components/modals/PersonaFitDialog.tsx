import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Loader2, Send, Sparkles, X } from 'lucide-react';
import { db } from '../../db';
import { resolveTaskTextModel } from '../../services/llm/presets';
import { personaFitTurn, type PersonaFitDraft, type PersonaFitTurn } from '../../services/llm/personaFit';
import type { AppSettings, UserPersona } from '../../types';
import { useToast } from '../ui/ToastProvider';

type ShownTurn = { role: 'user'; text: string } | { role: 'assistant'; draft: PersonaFitDraft };

/**
 * Writes a persona that fits a chosen character or world card, refined over a short chat.
 * Nothing changes until the player applies a draft.
 */
export function PersonaFitDialog({
  persona,
  settings,
  onApply,
  onClose,
}: {
  persona: UserPersona;
  settings: AppSettings;
  onApply: (patch: Pick<UserPersona, 'bio' | 'appearance'>) => void;
  onClose: () => void;
}) {
  const { notify } = useToast();
  const cards = useLiveQuery(() => db.cards.orderBy('updated_at').reverse().toArray(), []);
  const [cardId, setCardId] = useState('');
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState<PersonaFitTurn[]>([]);
  const [shown, setShown] = useState<ShownTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const card = cards?.find((c) => c.id === cardId) ?? cards?.find((c) => c.preferred_persona_id === persona.id) ?? cards?.[0];
  const latest = [...shown].reverse().find((t): t is Extract<ShownTurn, { role: 'assistant' }> => t.role === 'assistant')?.draft;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [shown, busy]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const send = async () => {
    if (!card || busy) return;
    const text = input.trim();
    if (turns.length > 0 && !text) return;
    const next: PersonaFitTurn[] = [...turns, { role: 'user', content: text }];
    setBusy(true);
    setInput('');
    setShown((s) => [...s, { role: 'user', text: text || 'Suggest a persona that fits this card.' }]);
    try {
      const provider = resolveTaskTextModel(settings, 'creation', false);
      const { draft, raw } = await personaFitTurn({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: provider.model,
        card,
        personaName: persona.name,
        currentBio: persona.bio ?? '',
        currentAppearance: persona.appearance ?? '',
        turns: next,
      });
      setTurns([...next, { role: 'assistant', content: raw }]);
      setShown((s) => [...s, { role: 'assistant', draft }]);
    } catch (err) {
      setShown((s) => s.slice(0, -1));
      setInput(text);
      notify({ type: 'error', title: 'Persona helper failed', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const changeCard = (id: string) => {
    setCardId(id);
    setTurns([]);
    setShown([]);
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="persona-fit-title"
      className="modal-safe fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-3 sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div className="flex max-h-[min(88vh,100%)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#23232B] px-5 py-4">
          <div>
            <h2 id="persona-fit-title" className="font-display text-base font-semibold text-[#ECEAE4]">
              Fit {persona.name} to a card
            </h2>
            <p className="text-xs text-[#9C988D]">
              Pick a character or world, say what you have in mind, and refine the draft. Nothing changes until you apply it.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="rounded p-1 text-[#9C988D] hover:text-[#ECEAE4]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-[#23232B] px-5 py-3">
          <label className="flex items-center gap-2 text-xs text-[#9C988D]">
            Card
            <select
              value={card?.id ?? ''}
              disabled={busy || !cards?.length}
              onChange={(e) => changeCard(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2 py-1.5 text-xs text-[#ECEAE4]"
            >
              {!cards?.length && <option value="">No cards in the library yet</option>}
              {cards?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.type === 'world' ? 'world' : 'character'})
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="min-h-[12rem] flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {shown.length === 0 && (
            <p className="text-xs leading-relaxed text-[#706D64]">
              Optional: describe the persona you want, e.g. “a disgraced knight who knows Mara from before” or “someone shy
              who is new in town”. Or just press Suggest and the helper builds on {persona.name}'s current bio.
            </p>
          )}
          {shown.map((t, i) =>
            t.role === 'user' ? (
              <div key={i} className="ml-auto max-w-[85%] rounded-lg bg-[#22222C] px-3 py-2 text-xs whitespace-pre-wrap text-[#ECEAE4]">
                {t.text}
              </div>
            ) : (
              <div key={i} className="space-y-2 rounded-lg border border-[#262630] bg-[#15151B] p-3 text-xs">
                {t.draft.reply && <p className="text-[#D99B3E]">{t.draft.reply}</p>}
                <p className="whitespace-pre-wrap text-[#CFCBC0]">{t.draft.bio}</p>
                {t.draft.appearance && (
                  <p className="text-[#9C988D]">
                    <span className="font-semibold text-[#ECEAE4]">Appearance: </span>
                    {t.draft.appearance}
                  </p>
                )}
              </div>
            )
          )}
          {busy && (
            <div className="flex items-center gap-2 text-xs text-[#9C988D]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Writing…
            </div>
          )}
          <div ref={endRef} />
        </div>

        <div className="space-y-2 border-t border-[#23232B] px-5 py-3">
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={input}
              disabled={busy || !card}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder={turns.length ? 'Ask for changes: older, more reckless, give them a secret…' : 'What should this persona be like? (optional)'}
              className="min-w-0 flex-1 rounded-md border border-[#2A2A34] bg-[#0E0E12] p-2 text-xs text-[#ECEAE4]"
            />
            <button
              type="button"
              onClick={() => void send()}
              disabled={busy || !card || (turns.length > 0 && !input.trim())}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B2B35] bg-[#17171D] px-3 py-2 text-xs font-medium text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
            >
              {turns.length ? <Send className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
              {turns.length ? 'Send' : 'Suggest'}
            </button>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy || !latest}
              onClick={() => {
                if (!latest) return;
                onApply({ bio: latest.bio, appearance: latest.appearance || persona.appearance || '' });
                notify({ type: 'success', title: `Updated ${persona.name}`, description: card ? `Fitted to ${card.name}.` : undefined });
                onClose();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#D99B3E] px-4 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              Apply latest draft to {persona.name}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
