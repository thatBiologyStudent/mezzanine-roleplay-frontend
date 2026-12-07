import { Cpu } from 'lucide-react';
import { resolveTaskTextModel, savedModelLabel } from '../../services/llm/presets';
import type { AppSettings, ChatSession, TextTask } from '../../types';

interface TaskModelSelectProps {
  settings: AppSettings;
  task: Exclude<TextTask, 'chat' | 'chat_spicy'>;
  spicy: boolean;
  chat?: ChatSession | null;
  /** Saved-model id chosen here; '' = use the task default. */
  value: string;
  onChange: (id: string) => void;
  className?: string;
}

/** Compact "which model runs this" picker for AI helpers. Defaults to Settings â†’ Default Models. */
export function TaskModelSelect({ settings, task, spicy, chat, value, onChange, className }: TaskModelSelectProps) {
  const fallback = resolveTaskTextModel(settings, task, spicy, chat);
  return (
    <label className={`flex min-w-0 items-center gap-1.5 text-[11px] text-[#9C988D] ${className ?? ''}`}>
      <Cpu className="h-3.5 w-3.5 shrink-0 text-[#D99B3E]" aria-hidden="true" />
      <span className="shrink-0">Model</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Model for this task"
        className="min-w-0 flex-1 truncate rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 text-[11px] text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
      >
        <option value="">Default Â· {fallback.label}</option>
        {settings.saved_text_models.map((m) => (
          <option key={m.id} value={m.id}>
            {savedModelLabel(m, settings)}
          </option>
        ))}
      </select>
    </label>
  );
}
