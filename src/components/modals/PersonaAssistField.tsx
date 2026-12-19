import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2, Wand2 } from 'lucide-react';
import { assistCardFieldWithAI, type FieldAssistAction } from '../../services/llm/client';
import { resolveTaskTextModel } from '../../services/llm/presets';
import type { AppSettings, UserPersona } from '../../types';
import { useToast } from '../ui/ToastProvider';
import { PersonaFitDialog } from './PersonaFitDialog';
import type { AddonSlotHelper } from '../../services/addons/slots';

type Field = 'bio' | 'appearance';

const OPTIONS: Record<Field, Array<{ id: FieldAssistAction | 'fit_card'; label: string; from?: Field }>> = {
  bio: [
    { id: 'fit_card', label: 'Fit to a Card…' },
    { id: 'expand', label: 'Expand with Detail' },
    { id: 'condense', label: 'Condense for Tokens' },
    { id: 'rewrite_tone', label: 'Rewrite Literary Tone' },
  ],
  appearance: [
    { id: 'extract_visual', label: 'Extract from Bio', from: 'bio' },
    { id: 'expand', label: 'Expand with Detail' },
    { id: 'condense', label: 'Condense' },
  ],
};

const LABEL: Record<Field, string> = {
  bio: "User persona bio (the player's own character; no story events, written in third person)",
  appearance: 'User persona appearance (physical look only, for image prompts)',
};

/**
 * One persona text field with an AI Assist menu. Saves on blur and after an assist.
 */
export function PersonaAssistField({
  persona,
  field,
  settings,
  onSave,
  rows = 2,
  placeholder,
  addonHelper,
}: {
  persona: UserPersona;
  field: Field;
  settings: AppSettings;
  onSave: (patch: Partial<UserPersona>) => void;
  rows?: number;
  placeholder?: string;
  addonHelper?: AddonSlotHelper;
}) {
  const { notify } = useToast();
  const [value, setValue] = useState(persona[field] ?? '');
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fitting, setFitting] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Follow outside changes (sync, another field's assist) unless the user is mid-edit.
  useEffect(() => {
    if (document.activeElement?.closest('[data-persona-field]') !== wrapRef.current) setValue(persona[field] ?? '');
  }, [persona, field]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const run = async (action: FieldAssistAction | 'fit_card', from?: Field) => {
    setMenuOpen(false);
    if (action === 'fit_card') {
      setFitting(true);
      return;
    }
    const source = from ? (persona[from] ?? '') : value;
    if (!source.trim()) {
      notify({
        type: 'info',
        title: from ? 'Write a bio first' : 'Write a few words first',
        description: from ? 'The appearance is taken from the bio.' : 'AI Assist works from what is already in the field, even a rough idea.',
      });
      return;
    }
    setBusy(true);
    try {
      const provider = resolveTaskTextModel(settings, 'creation', false);
      const builtin = () =>
        assistCardFieldWithAI({
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
          model: provider.model,
          card: { name: persona.name, type: 'character', description: field === 'bio' ? '' : persona.bio },
          fieldName: LABEL[field],
          currentValue: source,
          action,
        });
      let outputBy: string | null = null;
      let output: string;
      if (addonHelper) {
        const result = await addonHelper.run<string>(
          'card.assist',
          null,
          {
            target: 'persona',
            card: { name: persona.name, description: persona.bio },
            fieldName: LABEL[field],
            currentValue: source,
            action,
            formattingRules: settings.advanced?.formatting_rules ?? null,
          },
          builtin,
          (value) => value as string,
          {},
          { requireExtra: ['personas.read'] },
        );
        output = result.value;
        outputBy = result.by;
      } else {
        output = await builtin();
      }
      if (!output.trim()) throw new Error('The model returned nothing. Your text was left unchanged.');
      setValue(output);
      onSave({ [field]: output });
      notify({
        type: 'success',
        title: `Updated ${persona.name}'s ${field}${outputBy && addonHelper ? ` (by ${addonHelper.name(outputBy)})` : ''}`,
      });
    } catch (err) {
      notify({ type: 'error', title: 'AI Assist failed', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={wrapRef} data-persona-field className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[#9C988D]">
          {field === 'bio' ? 'Bio' : 'Appearance (for scene images: hair, build, clothing, distinctive features)'}
        </span>
        <div className="relative">
          <button
            type="button"
            disabled={busy}
            onClick={() => setMenuOpen((o) => !o)}
            className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#17171D] px-2 py-0.5 text-[11px] font-medium text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" aria-hidden="true" />}
            AI Assist
            <ChevronDown className={`h-3 w-3 transition-transform ${menuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          {menuOpen && (
            <div className="absolute top-full right-0 z-20 mt-1 w-48 rounded-lg border border-[#2E2E38] bg-[#17171E] p-1 shadow-xl">
              {OPTIONS[field].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void run(opt.id, opt.from)}
                  className="block w-full rounded-md px-2.5 py-1.5 text-left text-xs text-[#ECEAE4] hover:bg-[#262632]"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <textarea
        rows={rows}
        value={value}
        disabled={busy}
        aria-label={`${persona.name} ${field}`}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          if (value !== (persona[field] ?? '')) onSave({ [field]: value });
        }}
        className="w-full rounded-md border border-[#262630] bg-[#0E0E12] p-2 text-xs text-[#CFCBC0] disabled:opacity-60"
      />
      {fitting && (
        <PersonaFitDialog
          persona={persona}
          settings={settings}
          onApply={(patch) => {
            setValue(patch[field] ?? '');
            onSave(patch);
          }}
          onClose={() => setFitting(false)}
        />
      )}
    </div>
  );
}
