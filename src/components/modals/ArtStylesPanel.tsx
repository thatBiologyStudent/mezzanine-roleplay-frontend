import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { AppSettings, ArtStyle } from '../../types';

interface ArtStylesPanelProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
}

/**
 * Global art-style list for image generation plus the default new chats use.
 * Presets are locked; custom styles can be added and removed here. Chats can
 * override the default individually in the inspector's Notes tab.
 */
export function ArtStylesPanel({ draft, setDraft }: ArtStylesPanelProps) {
  const [newLabel, setNewLabel] = useState('');
  const [newPrompt, setNewPrompt] = useState('');

  const styles = draft.art_styles ?? [];
  const defaultId = draft.advanced.default_art_style_id || 'none';

  const addStyle = () => {
    const label = newLabel.trim();
    const prompt = newPrompt.trim();
    if (!label || !prompt) return;
    const style: ArtStyle = {
      id: `style-${crypto.randomUUID().slice(0, 10)}`,
      label,
      prompt,
      preset: false,
    };
    setDraft((prev) => ({ ...prev, art_styles: [...(prev.art_styles ?? []), style] }));
    setNewLabel('');
    setNewPrompt('');
  };

  const removeStyle = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      art_styles: (prev.art_styles ?? []).filter((s) => s.id !== id),
      advanced: {
        ...prev.advanced,
        default_art_style_id: prev.advanced.default_art_style_id === id ? 'none' : prev.advanced.default_art_style_id,
      },
    }));
  };

  return (
    <section className="space-y-3 rounded-lg border border-[#24242E] bg-[#15151B] p-3.5">
      <div>
        <h3 className="text-xs font-semibold text-[#ECEAE4]">Art Styles</h3>
        <p className="mt-0.5 text-[11px] leading-relaxed text-[#9C988D]">
          The selected style is appended to every image prompt, on top of the scene prompt extractor
          instructions. Chats can pick a different style in the inspector&apos;s Notes tab.
        </p>
      </div>

      <label className="block">
        <span className="text-[11px] font-medium text-[#CFCBC0]">Default for new chats</span>
        <select
          value={defaultId}
          onChange={(e) =>
            setDraft((prev) => ({
              ...prev,
              advanced: { ...prev.advanced, default_art_style_id: e.target.value },
            }))
          }
          aria-label="Default art style for new chats"
          className="mt-1 w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
        >
          {styles.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>

      <ul className="space-y-1.5">
        {styles.map((s) => (
          <li
            key={s.id}
            className="flex items-start justify-between gap-2 rounded-md border border-[#23232B] bg-[#101015] px-2.5 py-2"
          >
            <div className="min-w-0">
              <span className="block text-xs font-medium text-[#ECEAE4]">
                {s.label}
                {s.preset && <span className="ml-1.5 text-[10px] uppercase tracking-wide text-[#706D64]">preset</span>}
              </span>
              {s.prompt && (
                <span className="mt-0.5 block truncate font-mono text-[10px] text-[#706D64]">{s.prompt}</span>
              )}
            </div>
            {!s.preset && (
              <button
                type="button"
                onClick={() => removeStyle(s.id)}
                aria-label={`Delete art style ${s.label}`}
                className="rounded p-1 text-[#706D64] hover:bg-white/5 hover:text-[#E36574]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>

      <div className="space-y-2 border-t border-[#23232B] pt-3">
        <span className="text-[11px] font-medium text-[#CFCBC0]">Add a custom style</span>
        <input
          type="text"
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          placeholder="Label, e.g. Retro JRPG"
          aria-label="New art style label"
          className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
        />
        <textarea
          rows={2}
          value={newPrompt}
          onChange={(e) => setNewPrompt(e.target.value)}
          placeholder="Style directive added to image prompts, e.g. pixel art, 16-bit, limited palette"
          aria-label="New art style prompt"
          className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] p-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
        />
        <div className="flex justify-end">
          <button
            type="button"
            onClick={addStyle}
            disabled={!newLabel.trim() || !newPrompt.trim()}
            className="inline-flex items-center gap-1 rounded-md bg-[#D99B3E] px-3 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Style
          </button>
        </div>
      </div>
    </section>
  );
}
