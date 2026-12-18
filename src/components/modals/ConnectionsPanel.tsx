import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  getPresetMeta,
  hostLabel,
  TEXT_PRESET_GROUP_ORDER,
  TEXT_PROVIDER_PRESETS,
} from '../../services/llm/presets';
import { DEFAULT_MAX_PARALLEL } from '../../services/platform/http';
import type { AppSettings, TextConnection, TextProviderPresetId } from '../../types';
import { useToast } from '../ui/ToastProvider';

interface ConnectionsPanelProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
}

const inputCls =
  'mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

/** The preset options, grouped under <optgroup> headings. */
function PresetOptions() {
  return (
    <>
      {TEXT_PRESET_GROUP_ORDER.map((group) => {
        const presets = TEXT_PROVIDER_PRESETS.filter((p) => (p.group ?? 'Other') === group);
        if (presets.length === 0) return null;
        return (
          <optgroup key={group} label={group}>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}

/** What uses a connection, by name (the hidden legacy chat provider does not count). */
function usersOf(draft: AppSettings, id: string): string[] {
  return [
    ...draft.saved_text_models.filter((m) => m.connection_id === id).map((m) => m.label || m.model),
    ...(draft.spicy_text_profile.provider.connection_id === id ? ['Spicy Text Profile'] : []),
  ];
}

/** Provider accounts. Several of the same provider are fine (e.g. two LiteRouter keys). */
export function ConnectionsPanel({ draft, setDraft }: ConnectionsPanelProps) {
  const { confirm } = useToast();
  const [newPreset, setNewPreset] = useState<TextProviderPresetId>('openrouter');
  const connections = draft.text_connections ?? [];

  const patch = (id: string, change: Partial<TextConnection>) =>
    setDraft((prev) => ({
      ...prev,
      text_connections: prev.text_connections.map((c) => (c.id === id ? { ...c, ...change } : c)),
    }));

  const add = () => {
    const meta = getPresetMeta(newPreset);
    const same = connections.filter((c) => c.preset === newPreset).length;
    const conn: TextConnection = {
      id: `conn-${crypto.randomUUID().slice(0, 8)}`,
      name: same > 0 ? `${meta.label} ${same + 1}` : meta.label,
      preset: newPreset,
      base_url: meta.baseUrl,
      api_key: '',
    };
    setDraft((prev) => ({ ...prev, text_connections: [...prev.text_connections, conn] }));
  };

  const remove = async (conn: TextConnection) => {
    const users = usersOf(draft, conn.id);
    if (users.length > 0) {
      await confirm({
        title: `${conn.name} is still in use`,
        description: `Used by: ${users.join(', ')}.

Switch them to another connection (Model Library, Spicy Text Profile) or delete those models first, then remove this connection.`,
        confirmLabel: 'OK',
        cancelLabel: 'Close',
      });
      return;
    }
    const ok = await confirm({
      title: `Remove ${conn.name}?`,
      description: 'Its URL and API key are deleted from this device.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setDraft((prev) => ({
      ...prev,
      text_connections: prev.text_connections.filter((c) => c.id !== conn.id),
      // The old primary provider is only a fallback now; let go of it entirely.
      text_provider:
        prev.text_provider.connection_id === conn.id
          ? { ...prev.text_provider, connection_id: undefined, base_url: '', api_key: '' }
          : prev.text_provider,
    }));
  };

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-[#ECEAE4]">Connections</h3>
        <p className="mt-0.5 text-xs text-[#9C988D]">
          Your provider accounts. Add the same provider more than once for separate keys (for example
          one LiteRouter key for normal chats and one for spicy chats). Each saved model runs on one
          connection; a URL and key typed in directly anywhere is added here when you save.
        </p>
      </div>

      {connections.length === 0 && <p className="text-[11px] text-[#706D64]">No connections yet.</p>}
      <ul className="space-y-2">
        {connections.map((c) => (
          <li key={c.id} className="rounded-lg border border-[#24242E] bg-[#141419] p-3">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1fr_auto]">
              <label className="block">
                <span className="text-[11px] text-[#9C988D]">Name</span>
                <input
                  type="text"
                  value={c.name}
                  onChange={(e) => patch(c.id, { name: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="text-[11px] text-[#9C988D]">Provider</span>
                <select
                  value={c.preset}
                  onChange={(e) => {
                    const preset = e.target.value as TextProviderPresetId;
                    patch(c.id, { preset, base_url: getPresetMeta(preset).baseUrl });
                  }}
                  className={inputCls}
                >
                  <PresetOptions />
                </select>
              </label>
              <button
                type="button"
                onClick={() => void remove(c)}
                aria-label={`Remove connection ${c.name}`}
                className="self-end rounded-lg p-2 text-[#706D64] hover:bg-white/5 hover:text-[#E36574]"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <label className="block">
                <span className="text-[11px] text-[#9C988D]">Base URL</span>
                <input
                  type="url"
                  value={c.base_url}
                  onChange={(e) => patch(c.id, { base_url: e.target.value })}
                  className={`${inputCls} font-mono`}
                />
              </label>
              <label className="block sm:col-span-2">
                <span className="text-[11px] text-[#9C988D]">API Key (stored on this device)</span>
                <input
                  type="password"
                  value={c.api_key}
                  onChange={(e) => patch(c.id, { api_key: e.target.value })}
                  placeholder={getPresetMeta(c.preset).requiresKey ? 'Paste API key…' : 'Optional for local servers'}
                  className={`${inputCls} font-mono`}
                />
              </label>
              <label className="block">
                <span className="text-[11px] text-[#9C988D]">Max parallel requests</span>
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={c.max_parallel ?? ''}
                  placeholder={String(DEFAULT_MAX_PARALLEL)}
                  onChange={(e) =>
                    patch(c.id, {
                      max_parallel: e.target.value
                        ? Math.max(1, Math.min(16, Number(e.target.value) || 1))
                        : undefined,
                    })
                  }
                  title="Simultaneous requests to this host. All models on the same provider share this limit; extra requests wait in a queue."
                  className={`${inputCls} font-mono tabular-nums`}
                />
              </label>
            </div>
            <p className="mt-1.5 text-[10px] text-[#706D64]">
              {hostLabel(c.base_url)} ·{' '}
              {(() => {
                const users = usersOf(draft, c.id);
                return users.length > 0 ? `used by ${users.join(', ')}` : 'not used by any model yet';
              })()}
            </p>
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={newPreset}
          onChange={(e) => setNewPreset(e.target.value as TextProviderPresetId)}
          aria-label="Provider for the new connection"
          className="rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4]"
        >
          <PresetOptions />
        </select>
        <button
          type="button"
          onClick={add}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C]"
        >
          <Plus className="h-3.5 w-3.5 text-[#D99B3E]" /> Add connection
        </button>
      </div>
      {(() => {
        const meta = getPresetMeta(newPreset);
        if (!meta.note && !meta.keyUrl) return null;
        return (
          <p className="-mt-1 text-[11px] leading-relaxed text-[#706D64]">
            {meta.note}
            {meta.note && meta.keyUrl ? ' ' : ''}
            {meta.keyUrl && (
              <a
                href={meta.keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#D99B3E] hover:underline"
              >
                Get a key
              </a>
            )}
          </p>
        );
      })()}
    </section>
  );
}
