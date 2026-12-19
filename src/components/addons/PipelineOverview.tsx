// The pipeline overview at the top of Settings → Addons → Extensions: one row per
// wired slot saying who handles it (Built-in or the resolved addon), an owner
// picker when several enabled extensions claim the slot, and the slot's last
// failure. Live updates through onPipelineLog. Pure presentation: writes go
// through the onSlotOwner callback.
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { AppSettings } from '../../types';
import { getPipelineLog, lastPipelineError, onPipelineLog } from '../../services/addons/slots';
import { extendSlotProviders, EXTEND_SLOTS, isExtension, resolveSlotProvider, SLOT_REQUIRED_PERMISSIONS } from '../../services/addons/extensions';
import { slotLabel } from '../../services/addons/labels';
import type { AddonInfo } from '../../services/addons/types';

const secondary =
  'inline-flex items-center gap-2 rounded-lg border border-[#2E2E38] bg-[#1C1C23] px-3 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#252530] disabled:opacity-50';
const selectInput =
  'rounded-lg border border-[#282832] bg-[#0E0E12] px-2 py-1 text-[11px] text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

/**
 * Slots grouped for display (the plan's grouping). Phase 2 story-state slots are
 * all replace slots for now, including the plan's R/E entries: one provider wins.
 * prompt.block and reply.post combine all active providers; lorebook.match is a replace slot.
 */
const PHASES: Array<{ heading: string; slots: string[] }> = [
  { heading: 'Memory', slots: ['summary', 'memory.extract', 'memory.recall', 'memory.embed', 'memory.keywords'] },
  {
    heading: 'Story state',
    slots: ['relations', 'threads', 'storyPlan.create', 'storyPlan.check', 'clock', 'discovery', 'presence'],
  },
  { heading: 'Images', slots: ['scene.trigger', 'scene.prompt', 'backdrop.prompt'] },
  { heading: 'Replies', slots: ['speaker.pick', 'impersonate', 'reply.post'] },
  { heading: 'Prompt', slots: ['prompt.block', 'lorebook.match', 'prompt.final'] },
  { heading: 'Editor & import', slots: ['card.assist', 'world.convert', 'import.format'] },
];

/** Enabled extensions that can actually provide `slot` (declare it + hold its permissions). */
function slotCandidates(slot: string, addons: AddonInfo[]): AddonInfo[] {
  const required = SLOT_REQUIRED_PERMISSIONS[slot] ?? [];
  return addons.filter(
    (a) =>
      a.enabled &&
      isExtension(a.manifest) &&
      a.manifest?.slots?.includes(slot) &&
      required.every((p) => a.grantedPermissions.includes(p)),
  );
}

export function PipelineOverview({
  addons,
  settings,
  onSlotOwner,
  onSlotOrder,
}: {
  addons: AddonInfo[];
  settings: Pick<AppSettings, 'addon_extensions'>;
  onSlotOwner: (slot: string, addonId: string) => void;
  onSlotOrder: (slot: string, addonIds: string[]) => void;
}) {
  const [open, setOpen] = useState(true);
  // Re-render when the pipeline log changes so errors appear/disappear live.
  const [, setLogTick] = useState(0);
  useEffect(() => onPipelineLog(() => setLogTick((t) => t + 1)), []);

  return (
    <div className="mt-2 rounded-lg border border-[#23232B] bg-[#0D0D11] p-2.5">
      <button type="button" className={secondary} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
        Pipeline
      </button>
      {open && (
        <div className="mt-2 space-y-3">
          {PHASES.map((phase) => (
            <div key={phase.heading}>
              <div className="text-[11px] font-semibold text-[#CFCBC0]">{phase.heading}</div>
              <ul className="mt-1 space-y-1">
                {phase.slots.map((slot) => {
                  const provider = resolveSlotProvider(slot, addons, settings, null);
                  const candidates = slotCandidates(slot, addons);
                  const isExtend = EXTEND_SLOTS.has(slot);
                  const orderedProviders = isExtend
                    ? extendSlotProviders(slot, addons, settings, null)
                    : [];
                  const moveProvider = (index: number, direction: -1 | 1) => {
                    const ids = orderedProviders.map((addon) => addon.id);
                    const target = index + direction;
                    if (target < 0 || target >= ids.length) return;
                    [ids[index], ids[target]] = [ids[target], ids[index]];
                    onSlotOrder(slot, ids);
                  };
                  // Newest failed run of this slot, when the latest one failed.
                  const error = lastPipelineError(slot);
                  return (
                    <li key={slot}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-[#CFCBC0]">{slotLabel(slot)}</span>
                        {isExtend ? (
                          orderedProviders.length === 0 ? (
                            <span className="text-[11px] text-[#9C988D]">
                              {slot === 'prompt.block' ? 'Built-in (no addon blocks)' : 'Built-in'}
                            </span>
                          ) : (
                            <span className="flex flex-wrap items-center gap-1">
                              {orderedProviders.map((addon, index) => (
                                <span key={addon.id} className="inline-flex items-center gap-1">
                                  <span className="text-[11px] text-[#9C988D]">
                                    {addon.manifest?.name ?? addon.id}
                                  </span>
                                  {orderedProviders.length > 1 && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={index === 0}
                                        onClick={() => moveProvider(index, -1)}
                                        aria-label={`Move ${addon.manifest?.name ?? addon.id} up`}
                                        className="rounded p-0.5 text-[#9C988D] hover:text-[#ECEAE4] disabled:opacity-30"
                                      >
                                        <ChevronUp className="h-3 w-3" />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={index === orderedProviders.length - 1}
                                        onClick={() => moveProvider(index, 1)}
                                        aria-label={`Move ${addon.manifest?.name ?? addon.id} down`}
                                        className="rounded p-0.5 text-[#9C988D] hover:text-[#ECEAE4] disabled:opacity-30"
                                      >
                                        <ChevronDown className="h-3 w-3" />
                                      </button>
                                    </>
                                  )}
                                </span>
                              ))}
                            </span>
                          )
                        ) : candidates.length > 1 ? (
                          <select
                            className={selectInput}
                            value={provider?.addon.id ?? ''}
                            onChange={(e) => onSlotOwner(slot, e.target.value)}
                            aria-label={`Owner of ${slotLabel(slot)}`}
                          >
                            {candidates.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.manifest?.name ?? c.id}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-[11px] text-[#9C988D]">
                            {provider ? (provider.addon.manifest?.name ?? provider.addon.id) : 'Built-in'}
                          </span>
                        )}
                      </div>
                      {error && (
                        <p className="mt-0.5 text-[11px] text-[#C83E4D]">
                          Last problem: {error.addonName}: {error.error}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {getPipelineLog().length === 0 && (
            <p className="text-[11px] text-[#706D64]">No pipeline runs yet.</p>
          )}
        </div>
      )}
    </div>
  );
}
