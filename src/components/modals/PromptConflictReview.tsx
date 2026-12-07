import { useState } from 'react';
import type { StoryCard } from '../../types';
import { conflictFieldLabel, type PromptConflict } from '../../services/llm/promptConflicts';

interface PromptConflictReviewProps {
  card: StoryCard;
  conflicts: PromptConflict[];
  /** Called with the conflicts the user chose to remove (may be empty = keep everything). */
  onDone: (remove: PromptConflict[]) => void;
}

/** Lists formatting instructions in a card that fight the app's rules; ticked ones get removed. */
export function PromptConflictReview({ card, conflicts, onDone }: PromptConflictReviewProps) {
  const [picked, setPicked] = useState<boolean[]>(() => conflicts.map(() => true));
  const count = picked.filter(Boolean).length;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="prompt-conflicts-title"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-[#2B2B35] bg-[#141419] shadow-2xl">
        <div className="border-b border-[#23232B] p-5">
          <h2 id="prompt-conflicts-title" className="font-display text-lg font-semibold text-[#ECEAE4]">
            Conflicting instructions in &ldquo;{card.name}&rdquo;
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#9C988D]">
            These parts of the card tell the model to format replies differently from your Formatting Rules.
            Models get torn between the two. Ticked ones are removed from the card; everything else stays.
          </p>
        </div>
        <ul className="flex-1 space-y-2.5 overflow-y-auto p-5">
          {conflicts.map((c, i) => (
            <li key={i} className="rounded-lg border border-[#24242E] bg-[#111116] p-3">
              <label className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={picked[i]}
                  onChange={(e) => setPicked((prev) => prev.map((v, j) => (j === i ? e.target.checked : v)))}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[11px] font-medium text-[#D99B3E]">{conflictFieldLabel(card, c.field)}</span>
                  <span className="mt-1 block max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded border border-[#202028] bg-[#0C0C0F] px-2 py-1.5 font-mono text-[11px] text-[#CFCBC0]">
                    {c.quote}
                  </span>
                  {c.reason && <span className="mt-1 block text-[11px] text-[#8F8C84]">{c.reason}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2 border-t border-[#23232B] p-4">
          <button
            type="button"
            onClick={() => onDone([])}
            className="rounded-lg border border-[#2B2B35] px-3.5 py-2 text-xs font-medium text-[#CFCBC0] hover:bg-white/5"
          >
            Keep all
          </button>
          <button
            type="button"
            disabled={count === 0}
            onClick={() => onDone(conflicts.filter((_, i) => picked[i]))}
            className="rounded-lg bg-[#D99B3E] px-3.5 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
          >
            Remove {count} selected
          </button>
        </div>
      </div>
    </div>
  );
}
