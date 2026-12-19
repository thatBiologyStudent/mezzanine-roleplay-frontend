import { Image as ImageIcon, MessageSquare, Wand2 } from 'lucide-react';
import {
  findSavedImageModel,
  getImageProfileModel,
  hostLabel,
  resolveActiveTextProvider,
  resolveTaskTextModel,
  savedModelLabel,
} from '../../services/llm/presets';
import type { AppSettings, ImageTask, TextTask } from '../../types';
import { HandledBy, type SlotOwnerInfo } from '../addons/HandledBy';

interface DefaultModelsPanelProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
  onOpenModels: () => void;
  /** Global pipeline-slot owners: a pill on the scene_prompt row (the picker stays usable). */
  slotOwners?: Partial<Record<string, SlotOwnerInfo>>;
}

const TEXT_ROWS: Array<{ task: TextTask; label: string; hint: string }> = [
  { task: 'chat', label: 'Chat (SFW)', hint: 'Story replies. A chat can still switch models under its input box.' },
  { task: 'chat_spicy', label: 'Chat (Spicy)', hint: 'Story replies while Spicy Mode is on.' },
  { task: 'utility', label: 'Memory & summaries', hint: 'Automatic memory scans and the rolling summary. Also the default for the helpers below.' },
  { task: 'creation', label: 'Creation wizard & field assist', hint: 'AI card creation and the expand / condense / rewrite buttons. Needs a model with a large output limit.' },
  { task: 'lorebook', label: 'Lorebook writer', hint: 'AI lorebook entries and per-entry assist.' },
  { task: 'scene_prompt', label: 'Scene image prompts', hint: 'Writes the image prompt from the scene, cast and persona.' },
];

const IMAGE_ROWS: Array<{ task: ImageTask; label: string }> = [
  { task: 'image', label: 'Images (SFW)' },
  { task: 'image_spicy', label: 'Images (Spicy)' },
];

const selectCls =
  'mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

export function DefaultModelsPanel({ draft, setDraft, onOpenModels, slotOwners }: DefaultModelsPanelProps) {
  const setTask = (task: TextTask | ImageTask, id: string) =>
    setDraft((prev) => ({ ...prev, task_models: { ...prev.task_models, [task]: id || undefined } }));

  const describeText = (task: TextTask): string => {
    if (task === 'chat' || task === 'chat_spicy') {
      const r = resolveActiveTextProvider(draft, task === 'chat_spicy');
      if (r.savedModel) return savedModelLabel(r.savedModel, draft);
      return r.provider.model
        ? `${r.provider.model} · ${hostLabel(r.provider.base_url)} (provider fields)`
        : 'Nothing set';
    }
    return resolveTaskTextModel(draft, task, false).label;
  };

  const fallbackText = (task: TextTask): string => {
    switch (task) {
      case 'chat':
        return 'Providers fields';
      case 'chat_spicy':
        return 'Spicy Mode fields (or Chat SFW if blank)';
      case 'utility':
        return 'Utility model, else the chat model';
      default:
        return 'Same as Memory & summaries';
    }
  };

  const describeImage = (task: ImageTask): string => {
    const picked = findSavedImageModel(draft, draft.task_models?.[task]);
    if (picked) return `${picked.label} (${picked.backend})`;
    const profile = task === 'image' ? draft.image_profile : draft.spicy_image_profile;
    return `${getImageProfileModel(profile) || 'backend default'} (${profile.backend}, from the image profile)`;
  };

  const noTextModels = draft.saved_text_models.length === 0;

  return (
    <div className="space-y-7">
      <p className="text-xs leading-relaxed text-[#9C988D]">
        Pick which saved model does each job. Unset jobs fall back as noted. Context and output
        limits come from each model&apos;s entry in{' '}
        <button type="button" onClick={onOpenModels} className="text-[#D99B3E] hover:underline">
          Models
        </button>
        . A saved model with a blank API key reuses the key of any other connection to the same
        provider URL.
      </p>

      {noTextModels && (
        <div className="rounded-lg border border-[#2E2A20] bg-[#15130F] p-3 text-xs text-[#F6E8CC]">
          No saved text models yet.{' '}
          <button type="button" onClick={onOpenModels} className="font-semibold text-[#D99B3E] hover:underline">
            Add some in Models
          </button>{' '}
          (fetch from your provider, then Save), and they will appear here.
        </div>
      )}

      <section className="space-y-3">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#ECEAE4]">
          <MessageSquare className="h-4 w-4 text-[#D99B3E]" /> Text
        </h3>
        <div className="space-y-3">
          {TEXT_ROWS.map((row) => (
            <label key={row.task} className="block rounded-lg border border-[#24242E] bg-[#141419] p-3">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                {row.task === 'creation' && <Wand2 className="h-3.5 w-3.5 text-[#D99B3E]" />}
                {row.label}
                {row.task === 'scene_prompt' && <HandledBy owner={slotOwners?.['scene.prompt']} />}
              </span>
              <span className="mt-0.5 block text-[11px] text-[#706D64]">{row.hint}</span>
              <select
                value={draft.task_models?.[row.task] ?? ''}
                onChange={(e) => setTask(row.task, e.target.value)}
                className={selectCls}
              >
                <option value="">Default: {fallbackText(row.task)}</option>
                {draft.saved_text_models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {savedModelLabel(m, draft)}
                  </option>
                ))}
              </select>
              <span className="mt-1 block truncate font-mono text-[10px] text-[#9C988D]">
                Uses: {describeText(row.task)}
              </span>
            </label>
          ))}
        </div>
      </section>

      <section className="space-y-3 border-t border-[#23232B] pt-5">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#ECEAE4]">
          <ImageIcon className="h-4 w-4 text-[#D99B3E]" /> Images
        </h3>
        <p className="text-[11px] text-[#706D64]">
          Connection details (URL, key, size) come from the Images / Spicy image profile for
          the model&apos;s backend.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {IMAGE_ROWS.map((row) => (
            <label key={row.task} className="block rounded-lg border border-[#24242E] bg-[#141419] p-3">
              <span className="text-xs font-semibold text-[#ECEAE4]">{row.label}</span>
              <select
                value={draft.task_models?.[row.task] ?? ''}
                onChange={(e) => setTask(row.task, e.target.value)}
                className={selectCls}
              >
                <option value="">Default: image profile model</option>
                {draft.saved_image_models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.backend})
                  </option>
                ))}
              </select>
              <span className="mt-1 block truncate font-mono text-[10px] text-[#9C988D]">
                Uses: {describeImage(row.task)}
              </span>
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}
