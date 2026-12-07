import { useState } from 'react';
import { Download, Eye, EyeOff, Pencil, RefreshCw, Trash2, Check, X } from 'lucide-react';
import { useBlobUrl } from '../../hooks/useBlobUrl';
import type { SceneImageAttachment } from '../../types';

interface SceneImageCardProps {
  attachment: SceneImageAttachment;
  blurEnabled: boolean;
  isGenerating: boolean;
  onRegenerate: (customPrompt?: string) => void;
  onSave: () => void;
  onRemove: () => void;
}

export function SceneImageCard({
  attachment,
  blurEnabled,
  isGenerating,
  onRegenerate,
  onSave,
  onRemove,
}: SceneImageCardProps) {
  const imageUrl = useBlobUrl(attachment.blob_id);
  const [revealed, setRevealed] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [promptDraft, setPromptDraft] = useState(attachment.prompt);

  const shouldBlur = blurEnabled && attachment.is_spicy && !revealed;

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-[#26262E] bg-[#121216]">
      <div className="relative overflow-hidden bg-[#0D0D11]">
        {imageUrl ? (
          <img
            src={imageUrl}
            alt="Generated scene visualization"
            referrerPolicy="no-referrer"
            className={`max-h-[440px] w-full object-contain transition-[filter] duration-200 ${
              shouldBlur ? 'scale-105 blur-2xl brightness-75' : ''
            }`}
          />
        ) : (
          <div className="flex h-48 items-center justify-center text-xs text-[#9C988D]">
            Scene artwork stored locally
          </div>
        )}

        {shouldBlur && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/50 p-4 text-center">
            <p className="text-sm font-medium text-[#ECEAE4]">Spicy Scene Hidden</p>
            <p className="text-xs text-[#CFCBC0]">
              Privacy blur is enabled for images generated in Spicy Mode.
            </p>
            <button
              type="button"
              onClick={() => setRevealed(true)}
              className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-[#C83E4D] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#DC4F5F]"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              Click to Reveal
            </button>
          </div>
        )}
      </div>

      <div className="border-t border-[#23232B] px-3.5 py-2.5">
        {editingPrompt ? (
          <div className="space-y-2">
            <label className="block text-[11px] font-medium text-[#9C988D]">
              Scene Image Prompt
            </label>
            <textarea
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              rows={3}
              className="w-full rounded-lg border border-[#2E2E38] bg-[#0D0D11] p-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPromptDraft(attachment.prompt);
                  setEditingPrompt(false);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#2A2A34] px-2.5 py-1 text-xs text-[#CFCBC0] hover:bg-white/5"
              >
                <X className="h-3 w-3" />
                Cancel
              </button>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => {
                  setEditingPrompt(false);
                  onRegenerate(promptDraft.trim());
                }}
                className="inline-flex items-center gap-1 rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-medium text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-50"
              >
                <Check className="h-3 w-3" />
                Apply & Regenerate
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#9C988D]">
              {attachment.prompt}
            </p>
            <div className="flex items-center gap-1">
              {blurEnabled && attachment.is_spicy && revealed && (
                <button
                  type="button"
                  onClick={() => setRevealed(false)}
                  aria-label="Re-blur spicy scene image"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
                >
                  <EyeOff className="h-3 w-3" />
                  Hide
                </button>
              )}
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => onRegenerate()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#CFCBC0] hover:bg-white/5 hover:text-[#ECEAE4] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${isGenerating ? 'animate-spin' : ''}`} />
                Regenerate
              </button>
              <button
                type="button"
                onClick={() => {
                  setPromptDraft(attachment.prompt);
                  setEditingPrompt(true);
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#CFCBC0] hover:bg-white/5 hover:text-[#ECEAE4]"
              >
                <Pencil className="h-3 w-3" />
                Edit Prompt
              </button>
              <button
                type="button"
                onClick={onSave}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#CFCBC0] hover:bg-white/5 hover:text-[#ECEAE4]"
              >
                <Download className="h-3 w-3" />
                Save
              </button>
              <button
                type="button"
                onClick={onRemove}
                aria-label="Remove scene image"
                className="rounded-md p-1 text-[#706D64] hover:bg-white/5 hover:text-[#E36574]"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
