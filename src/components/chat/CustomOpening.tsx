import { useState } from 'react';
import { PenLine } from 'lucide-react';

/**
 * "Write my own opening…" under the opening of a story that hasn't started yet: describe how the
 * story should begin and the AI writes that opening as another swipe next to the card's greetings.
 */
export function CustomOpening({ onWrite, disabled }: { onWrite: (description: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');

  if (!open) {
    return (
      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#262630] bg-[#15151B] px-3 py-1.5 text-xs text-[#CFCBC0] hover:border-[#D99B3E]/60 hover:text-[#ECEAE4] disabled:opacity-40"
        >
          <PenLine className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
          Write my own opening…
        </button>
      </div>
    );
  }

  const submit = () => {
    if (!draft.trim() || disabled) return;
    onWrite(draft.trim());
    setDraft('');
    setOpen(false);
  };

  return (
    <div className="rounded-xl border border-[#343442] bg-[#111116] p-3">
      <label htmlFor="custom-opening" className="text-xs font-semibold text-[#ECEAE4]">
        How should the story start?
      </label>
      <p className="mt-0.5 text-[11px] text-[#9C988D]">
        Where and when, who is there, what is happening. The AI writes the opening from this; it appears as
        another version next to the card&apos;s own openings.
      </p>
      <textarea
        id="custom-opening"
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
        }}
        rows={3}
        placeholder="e.g. I wake up chained in the hold of a smuggler ship during a storm; the captain is arguing with someone above."
        className="mt-2 w-full rounded-lg border border-[#343442] bg-[#0C0C0F] p-2.5 text-sm text-[#ECEAE4] placeholder:text-[#5E5B54] focus:border-[#D99B3E] focus:outline-none"
      />
      <div className="mt-2 flex justify-end gap-2">
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-md px-3 py-1.5 text-xs text-[#9C988D] hover:text-[#ECEAE4]"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={!draft.trim() || disabled}
          className="rounded-md bg-[#D99B3E] px-3 py-1.5 text-xs font-semibold text-[#17130C] hover:bg-[#E5AA50] disabled:opacity-40"
        >
          Write opening
        </button>
      </div>
    </div>
  );
}
