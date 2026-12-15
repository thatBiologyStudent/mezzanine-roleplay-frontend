import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Sparkles, X } from 'lucide-react';
import type { WhatsNewEntry } from '../../whatsNew';

interface Props {
  /** Newest first. The first entry starts expanded. */
  entries: WhatsNewEntry[];
  /** True after an update; false when opened from the sidebar. */
  afterUpdate: boolean;
  currentVersion: string;
  onClose: () => void;
}

/** Release notes, with where to find each new feature. */
export function WhatsNewModal({ entries, afterUpdate, currentVersion, onClose }: Props) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(entries.slice(0, afterUpdate ? entries.length : 1).map((e) => e.version)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggle = (version: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(version)) next.delete(version);
      else next.add(version);
      return next;
    });

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="whats-new-title"
      className="modal-safe fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-3 sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="flex max-h-[min(88vh,100%)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#23232B] px-5 py-4">
          <div>
            <h2 id="whats-new-title" className="flex items-center gap-2 font-display text-base font-semibold text-[#ECEAE4]">
              <Sparkles className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
              {afterUpdate ? `Updated to ${currentVersion}` : "What's new"}
            </h2>
            <p className="text-xs text-[#9C988D]">
              {afterUpdate
                ? 'Here is what changed, and where to find it.'
                : `You are on version ${currentVersion}. Reopen this any time from the bottom of the left sidebar.`}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-[#9C988D] hover:text-[#ECEAE4]">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {entries.length === 0 && <p className="text-xs text-[#9C988D]">No release notes yet.</p>}
          {entries.map((entry) => {
            const expanded = open.has(entry.version);
            return (
              <section key={entry.version} className="rounded-lg border border-[#23232B] bg-[#15151B]">
                <button
                  type="button"
                  onClick={() => toggle(entry.version)}
                  aria-expanded={expanded}
                  className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left"
                >
                  {expanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-[#9C988D]" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-[#9C988D]" aria-hidden="true" />
                  )}
                  <span className="rounded bg-[#D99B3E]/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#E5AA50]">
                    {entry.version}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[#ECEAE4]">{entry.title}</span>
                </button>
                {expanded && (
                  <ul className="space-y-2.5 px-3.5 pb-3.5 pl-9">
                    {entry.items.map((item, i) => (
                      <li key={i} className="list-disc text-xs leading-relaxed text-[#CFCBC0] marker:text-[#D99B3E]">
                        {item.text}
                        {item.where && <span className="mt-0.5 block text-[11px] italic text-[#9C988D]">Where: {item.where}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
        <div className="flex justify-end border-t border-[#23232B] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#D99B3E] px-4 py-1.5 text-xs font-semibold text-[#17130C] hover:bg-[#E5AA50]"
          >
            Got it
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
