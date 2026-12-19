// Renders an extension's declared settings (manifest.settings) as Mezzanine-owned
// controls. Reused by Settings → Addons for global values and by the chat panel
// (4b) for per-chat overrides. Pure presentation: every change is coerced through
// coerceSettingValue before it reaches onChange, so nothing invalid is ever stored.
import { useMemo, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, normalizeSettings } from '../../db';
import { coerceSettingValue } from '../../services/addons/extensions';
import type { SettingDecl } from '../../services/addons/types';

const fieldLabel = 'block text-[11px] text-[#9C988D]';
const sectionHeading = 'mt-3 text-[11px] font-semibold text-[#CFCBC0] first:mt-0';
const textInput =
  'mt-1 w-full rounded-lg border border-[#282832] bg-[#0E0E12] px-2.5 py-2 text-xs text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none';
const helpText = 'mt-1 text-[11px] leading-relaxed text-[#706D64]';

export interface AddonSettingsFormProps {
  decls: SettingDecl[];
  /** Stored values only; a missing key means "use the default". */
  values: Record<string, unknown>;
  /** What an unset field shows: the decl default for global, the effective global value per chat. */
  defaults: Record<string, unknown>;
  /** undefined clears the stored value back to the default. */
  onChange: (id: string, value: unknown | undefined) => void;
  /** When set, only fields of this scope render (per-chat forms show 'chat' only). */
  scopeFilter?: 'global' | 'chat';
}

export function AddonSettingsForm({ decls, values, defaults, onChange, scopeFilter }: AddonSettingsFormProps) {
  // Connection pickers list the user's own connections from the app settings.
  const settingsRec = useLiveQuery(() => db.settings.get('app_settings'), []);
  const settings = useMemo(() => normalizeSettings(settingsRec), [settingsRec]);

  const visible = scopeFilter
    ? decls.filter((d) => (d.scope ?? 'global') === scopeFilter)
    : decls;

  /** Coerce before storing; undefined clears back to the default. */
  const emit = (decl: SettingDecl, raw: unknown) => {
    onChange(decl.id, raw === undefined ? undefined : coerceSettingValue(decl, raw));
  };

  const shown = (decl: SettingDecl): unknown => {
    const stored = coerceSettingValue(decl, values[decl.id]);
    return stored !== undefined ? stored : defaults[decl.id];
  };

  const renderField = (decl: SettingDecl) => {
    const current = shown(decl);
    const hasStored = values[decl.id] !== undefined;
    let control = null;
    switch (decl.type) {
      case 'boolean':
        control = (
          <label className="mt-1 flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CFCBC0]">
            <input
              type="checkbox"
              checked={current === true}
              onChange={(e) => emit(decl, e.target.checked)}
              className="h-3.5 w-3.5 accent-[#D99B3E]"
            />
            {decl.label}
          </label>
        );
        break;
      case 'number': {
        const num = typeof current === 'number' ? current : (decl.min ?? 0);
        if (decl.min !== undefined && decl.max !== undefined) {
          control = (
            <div className="mt-1 flex items-center gap-2">
              <input
                type="range"
                min={decl.min}
                max={decl.max}
                step={decl.step}
                value={num}
                onChange={(e) => emit(decl, Number(e.target.value))}
                className="flex-1 accent-[#D99B3E]"
              />
              <span className="w-12 text-right font-mono text-xs text-[#ECEAE4] tabular-nums">{num}</span>
            </div>
          );
        } else {
          control = (
            <input
              type="number"
              className={textInput}
              min={decl.min}
              max={decl.max}
              step={decl.step}
              value={typeof current === 'number' ? String(current) : ''}
              onChange={(e) => emit(decl, e.target.value === '' ? undefined : Number(e.target.value))}
            />
          );
        }
        break;
      }
      case 'select':
        control = (
          <select
            className={textInput}
            value={typeof current === 'string' ? current : ''}
            onChange={(e) => emit(decl, e.target.value)}
          >
            {(decl.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        );
        break;
      case 'text':
        control = (
          <input
            type="text"
            className={textInput}
            maxLength={decl.maxLength}
            value={typeof current === 'string' ? current : ''}
            onChange={(e) => emit(decl, e.target.value)}
          />
        );
        break;
      case 'textarea':
        control = (
          <textarea
            className={textInput}
            rows={3}
            maxLength={decl.maxLength}
            value={typeof current === 'string' ? current : ''}
            onChange={(e) => emit(decl, e.target.value)}
          />
        );
        break;
      case 'connection': {
        const connections = decl.connection === 'image' ? settings.image_connections : settings.text_connections;
        control = (
          <select
            className={textInput}
            value={typeof current === 'string' && current !== '' ? current : ''}
            onChange={(e) =>
              onChange(decl.id, e.target.value === '' ? undefined : coerceSettingValue(decl, e.target.value))
            }
          >
            <option value="">Use my default model</option>
            {connections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        );
        break;
      }
      default:
        control = <p className={helpText}>Unsupported setting type “{decl.type}”.</p>;
    }
    return (
      <div key={decl.id}>
        {decl.type !== 'boolean' && <span className={fieldLabel}>{decl.label}</span>}
        {control}
        {decl.help && <p className={helpText}>{decl.help}</p>}
        <div className="mt-1 flex items-center gap-2">
          {scopeFilter === undefined && decl.scope === 'chat' && (
            <span className="text-[11px] text-[#706D64]">Can be changed per chat.</span>
          )}
          {hasStored && (
            <button
              type="button"
              className="text-[11px] text-[#9C988D] hover:text-[#ECEAE4] hover:underline"
              onClick={() => onChange(decl.id, undefined)}
            >
              Reset
            </button>
          )}
        </div>
      </div>
    );
  };

  // Group by section under small headings, keeping declaration order. Fields
  // without a section render under no heading and end the current group.
  const rendered: Array<ReactNode> = [];
  let currentSection: string | undefined;
  for (const decl of visible) {
    if (decl.section !== undefined && decl.section !== currentSection) {
      currentSection = decl.section;
      rendered.push(
        <div key={`section-${currentSection}`} className={sectionHeading}>
          {currentSection}
        </div>
      );
    } else if (decl.section === undefined) {
      currentSection = undefined;
    }
    rendered.push(renderField(decl));
  }

  return <div className="space-y-2.5">{rendered}</div>;
}
