import { useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Database,
  Library,
  SlidersHorizontal,
  Download,
  Flame,
  Image as ImageIcon,
  Loader2,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
  ListChecks,
} from 'lucide-react';
import { db, DEFAULT_SETTINGS, ensureDatabaseSeeded, normalizeSettings } from '../../db';
import { isTauriRuntime } from '../../services/platform/http';
import { exportFullBackup, importFullBackup } from '../../services/backup';
import { mergeSaveSettings } from '../../services/saveSettings';
import { resetSyncCursors } from '../../services/sync/state';
import { fetchAvailableModels } from '../../services/llm/client';
import {
  getPresetMeta,
  TEXT_PROVIDER_PRESETS,
  findConnection,
  findKeyForBase,
  hostLabel,
  withConnection,
} from '../../services/llm/presets';
import { pickFile } from '../../services/platform/files';
import type {
  AppSettings,
  SamplingParams,
  TextProviderConfig,
  TextProviderPresetId,
} from '../../types';
import { FileDropTarget, isJsonFile } from '../ui/FileDropTarget';
import { useToast } from '../ui/ToastProvider';
import { AdvancedPromptPanel } from './AdvancedPromptPanel';
import type { SlotOwnerInfo } from '../addons/HandledBy';
import type { AddonInfo } from '../../services/addons/types';
import { ImageProfileEditor } from './ImageProfileEditor';
import { ImageConnectionsPanel } from './ImageConnectionsPanel';
import { ArtStylesPanel } from './ArtStylesPanel';
import { ModelCombobox } from '../ui/ModelCombobox';
import { ModelLibraryPanel } from './ModelLibraryPanel';
import { ConnectionsPanel } from './ConnectionsPanel';
import { DefaultModelsPanel } from './DefaultModelsPanel';
import { SyncPanel } from './SyncPanel';
import { StorageLocationPanel } from './StorageLocationPanel';
import { AddonsPanel } from './AddonsPanel';

export type SettingsTab =
  | 'text'
  | 'defaults'
  | 'models'
  | 'image'
  | 'addons'
  | 'advanced'
  | 'spicy'
  | 'sync'
  | 'backup';

interface SettingsModalProps {
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onClose: () => void;
  onDatabaseRestored: () => void;
  /** The tab to open on (default 'text'). 'addons' falls back to 'text' outside Tauri. */
  initialTab?: SettingsTab;
  /** Opens an addon's page view (used by the Addons panel's Open button). */
  onOpenAddon?: (id: string) => void;
  /** Global pipeline-slot owners (Settings has no active chat): pills on addon-run jobs. */
  slotOwners?: Partial<Record<string, SlotOwnerInfo>>;
  /** Installed addons for the Prompt Order addon-block row. */
  addons?: AddonInfo[];
}

export function SettingsModal({
  settings,
  onSaveSettings,
  onClose,
  onDatabaseRestored,
  initialTab,
  onOpenAddon,
  slotOwners,
  addons = [],
}: SettingsModalProps) {
  const { notify, confirm } = useToast();
  const hasAddons = isTauriRuntime();
  const [tab, setTab] = useState<SettingsTab>(
    initialTab === 'addons' && !hasAddons ? 'text' : (initialTab ?? 'text')
  );
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const [fetchingModelsTarget, setFetchingModelsTarget] = useState<
    null | 'main' | 'utility' | 'spicy'
  >(null);
  const [newProfileName, setNewProfileName] = useState('');

  const tabListRef = useRef<HTMLDivElement>(null);
  // Single-row (phone) tab strip: scroll the active tab into view when the tab
  // changes, including programmatic opens (initialTab, panel links). Skipped
  // when the row is not overflowing — from sm up the tabs wrap instead.
  useEffect(() => {
    const list = tabListRef.current;
    if (!list || list.scrollWidth <= list.clientWidth) return;
    list
      .querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [tab]);

  const activeSamplingProfile =
    draft.sampling_profiles.find((p) => p.id === draft.active_sampling_profile_id) ??
    draft.sampling_profiles[0];

  const updateProviderPreset = (
    target: 'main' | 'spicy',
    presetId: TextProviderPresetId
  ) => {
    const meta = getPresetMeta(presetId);
    if (target === 'main') {
      setDraft((prev) => ({
        ...prev,
        text_provider: {
          ...prev.text_provider,
          preset: presetId,
          base_url: meta.baseUrl,
        },
      }));
    } else {
      setDraft((prev) => ({
        ...prev,
        spicy_text_profile: {
          ...prev.spicy_text_profile,
          provider: {
            ...prev.spicy_text_profile.provider,
            preset: presetId,
            base_url: meta.baseUrl,
          },
        },
      }));
    }
  };

  const handleFetchModels = async (target: 'main' | 'utility' | 'spicy') => {
    setFetchingModelsTarget(target);
    try {
      const main = withConnection(draft, draft.text_provider);
      const spicy = withConnection(draft, draft.spicy_text_profile.provider);
      const cfg =
        target === 'main'
          ? { baseUrl: main.base_url, apiKey: main.api_key }
          : target === 'spicy'
            ? { baseUrl: spicy.base_url, apiKey: spicy.api_key }
            : draft.utility_model.use_main_provider
              ? { baseUrl: main.base_url, apiKey: main.api_key }
              : { baseUrl: draft.utility_model.base_url, apiKey: draft.utility_model.api_key };

      const models = await fetchAvailableModels(cfg.baseUrl, cfg.apiKey || findKeyForBase(draft, cfg.baseUrl));
      if (target === 'main') {
        setDraft((prev) => ({
          ...prev,
          text_provider: {
            ...prev.text_provider,
            available_models: models,
            model: models.includes(prev.text_provider.model)
              ? prev.text_provider.model
              : models[0] || prev.text_provider.model,
          },
        }));
      } else if (target === 'spicy') {
        setDraft((prev) => ({
          ...prev,
          spicy_text_profile: {
            ...prev.spicy_text_profile,
            provider: {
              ...prev.spicy_text_profile.provider,
              available_models: models,
              model: models.includes(prev.spicy_text_profile.provider.model)
                ? prev.spicy_text_profile.provider.model
                : models[0] || prev.spicy_text_profile.provider.model,
            },
          },
        }));
      } else {
        setDraft((prev) => ({
          ...prev,
          utility_model: {
            ...prev.utility_model,
            available_models: models,
            model: models[0] || prev.utility_model.model,
          },
        }));
      }

      notify({
        type: 'success',
        title: `Fetched ${models.length} models`,
        description: `Loaded model catalog from ${cfg.baseUrl}.`,
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not fetch models',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingModelsTarget(null);
    }
  };

  const updateActiveSamplingParam = (patch: Partial<SamplingParams>) => {
    setDraft((prev) => ({
      ...prev,
      sampling_profiles: prev.sampling_profiles.map((prof) =>
        prof.id === prev.active_sampling_profile_id
          ? { ...prof, params: { ...prof.params, ...patch } }
          : prof
      ),
    }));
  };

  const handleAddSamplingProfile = () => {
    const name = newProfileName.trim();
    if (!name) return;
    const id = `profile-${crypto.randomUUID().slice(0, 8)}`;
    setDraft((prev) => ({
      ...prev,
      active_sampling_profile_id: id,
      sampling_profiles: [
        ...prev.sampling_profiles,
        { id, name, params: { ...activeSamplingProfile.params } },
      ],
    }));
    setNewProfileName('');
  };

  const builtInSamplingProfile = DEFAULT_SETTINGS.sampling_profiles.find(
    (p) => p.id === activeSamplingProfile.id
  );
  const samplingProfileModified =
    !!builtInSamplingProfile &&
    (Object.keys(builtInSamplingProfile.params) as (keyof SamplingParams)[]).some(
      (k) => activeSamplingProfile.params[k] !== builtInSamplingProfile.params[k]
    );
  const handleResetSamplingProfile = () => {
    if (!builtInSamplingProfile) return;
    setDraft((prev) => ({
      ...prev,
      sampling_profiles: prev.sampling_profiles.map((prof) =>
        prof.id === builtInSamplingProfile.id
          ? { ...prof, params: { ...prof.params, ...builtInSamplingProfile.params } }
          : prof
      ),
    }));
  };

  const handleDeleteSamplingProfile = (id: string) => {
    if (draft.sampling_profiles.length <= 1) return;
    const remaining = draft.sampling_profiles.filter((p) => p.id !== id);
    setDraft((prev) => ({
      ...prev,
      sampling_profiles: remaining,
      active_sampling_profile_id:
        prev.active_sampling_profile_id === id
          ? remaining[0].id
          : prev.active_sampling_profile_id,
    }));
  };

  /** Save the draft, keeping addon_extensions from the stored record (AddonsPanel writes it directly while this dialog is open). */
  const saveDraft = async () => {
    const stored = await db.settings.get('app_settings');
    await onSaveSettings(normalizeSettings(mergeSaveSettings(draft, stored)));
  };

  const handleSaveAndClose = async () => {
    await saveDraft();
    notify({ type: 'success', title: 'Settings saved locally' });
    onClose();
  };

  const handleExportBackup = async () => {
    try {
      await saveDraft();
      const { skippedMedia } = await exportFullBackup();
      const description =
        skippedMedia > 0
          ? `All characters, worlds, chats, memories, media blobs, and settings saved. ${skippedMedia} image${skippedMedia === 1 ? '' : 's'} could not be read and ${skippedMedia === 1 ? 'is' : 'are'} missing.`
          : 'All characters, worlds, chats, memories, media blobs, and settings saved.';
      notify({
        type: 'success',
        title: 'Backup archive exported',
        description,
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Backup export failed',
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleImportBackup = async (dropped?: File) => {
    const file = dropped ?? (await pickFile('.json,application/json'));
    if (!file) return;
    const ok = await confirm({
      title: 'Restore from backup archive?',
      description:
        'This will replace your current local library, chats, memories, and settings with the contents of the backup file.',
      confirmLabel: 'Restore Backup',
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await importFullBackup(file);
      notify({
        type: 'success',
        title: 'Backup restored',
        description: `Loaded ${res.cardsCount} cards, ${res.chatsCount} chats, and ${res.memoriesCount} memories.`,
      });
      onDatabaseRestored();
      onClose();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Backup restore failed',
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleResetDatabase = async () => {
    const ok = await confirm({
      title: 'Reset all local data?',
      description:
        'This permanently deletes your local cards, chats, memories, images, and API keys and restores the starter examples.',
      confirmLabel: 'Reset Everything',
      destructive: true,
    });
    if (!ok) return;
    // Quiet: resetting this device must not delete the cards on paired devices.
    await db.quietly(
      [db.cards, db.chats, db.messages, db.memories, db.personas, db.mediaBlobs, db.settings],
      async () => {
        await Promise.all([
          db.cards.clear(),
          db.chats.clear(),
          db.messages.clear(),
          db.memories.clear(),
          db.personas.clear(),
          db.mediaBlobs.clear(),
          db.settings.put(DEFAULT_SETTINGS),
        ]);
      }
    );
    await ensureDatabaseSeeded();
    await resetSyncCursors();
    notify({ type: 'info', title: 'Local database reset to starter library' });
    onDatabaseRestored();
    onClose();
  };

  const renderProviderFields = (
    provider: TextProviderConfig,
    target: 'main' | 'spicy',
    onPatch: (patch: Partial<TextProviderConfig>) => void
  ) => {
    const linked = findConnection(draft, provider.connection_id);
    return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-xs font-medium text-[#CFCBC0]">Connection</span>
        <select
          value={linked?.id ?? ''}
          onChange={(e) => {
            const conn = findConnection(draft, e.target.value);
            onPatch(
              conn
                ? { connection_id: conn.id, preset: conn.preset, base_url: conn.base_url }
                : { connection_id: undefined }
            );
          }}
          className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
        >
          {(draft.text_connections ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {hostLabel(c.base_url)}
            </option>
          ))}
          <option value="">Enter URL and key here instead</option>
        </select>
      </label>
      {!linked && (
      <>
      <div>
        <span className="mb-1.5 block text-xs font-medium text-[#CFCBC0]">Provider Preset</span>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {TEXT_PROVIDER_PRESETS.map((preset) => {
            const active = provider.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => updateProviderPreset(target, preset.id)}
                className={`rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                  active
                    ? target === 'spicy'
                      ? 'border-[#C83E4D] bg-[#241518] text-[#F5D6DA]'
                      : 'border-[#D99B3E] bg-[#1F1A12] text-[#F6E8CC]'
                    : 'border-[#272731] bg-[#141419] text-[#CFCBC0] hover:bg-[#1B1B22]'
                }`}
              >
                <div className="font-medium whitespace-nowrap">{preset.label}</div>
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[11px] text-[#706D64]">
          {getPresetMeta(provider.preset).description}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-xs text-[#9C988D]">Base URL</span>
          <input
            type="url"
            value={provider.base_url}
            onChange={(e) => onPatch({ base_url: e.target.value })}
            placeholder="https://openrouter.ai/api/v1"
            className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
          />
        </label>
        <label className="block">
          <span className="text-xs text-[#9C988D]">API Key (stored locally in IndexedDB)</span>
          <input
            type="password"
            value={provider.api_key}
            onChange={(e) => onPatch({ api_key: e.target.value })}
            placeholder={
              target === 'spicy'
                ? 'Blank = reuse the key from Providers / saved models for this URL'
                : provider.preset === 'custom'
                  ? 'Optional for local servers'
                  : 'Paste API key…'
            }
            className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
          />
        </label>
      </div>
      </>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="block flex-1">
          <span className="text-xs text-[#9C988D]">Model ID</span>
          <ModelCombobox
            value={provider.model}
            onChange={(v) => onPatch({ model: v })}
            options={provider.available_models}
            placeholder="Select or enter a model ID"
            ariaLabel="Model ID"
          />
        </label>
        <button
          type="button"
          disabled={fetchingModelsTarget === target}
          onClick={() => handleFetchModels(target)}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3.5 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C] disabled:opacity-50 whitespace-nowrap"
        >
          {fetchingModelsTarget === target ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 text-[#D99B3E]" />
          )}
          Fetch Models
        </button>
        <button
          type="button"
          disabled={!provider.model.trim()}
          title="Save this provider + model to the model library (pickable per chat)"
          onClick={() => {
            const exists = draft.saved_text_models.some((m) =>
              provider.connection_id
                ? m.connection_id === provider.connection_id && m.model === provider.model
                : m.base_url === provider.base_url && m.model === provider.model
            );
            if (exists) {
              notify({ type: 'info', title: 'Already in the model library' });
              return;
            }
            setDraft((prev) => ({
              ...prev,
              saved_text_models: [
                ...prev.saved_text_models,
                {
                  id: `tm-${crypto.randomUUID().slice(0, 8)}`,
                  label: provider.model.split('/').pop() || provider.model,
                  connection_id: provider.connection_id,
                  preset: provider.preset,
                  base_url: provider.base_url,
                  api_key: provider.api_key,
                  model: provider.model,
                },
              ],
            }));
            notify({ type: 'success', title: `Saved ${provider.model} to the model library` });
          }}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3.5 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C] disabled:opacity-50 whitespace-nowrap"
        >
          <Plus className="h-3.5 w-3.5 text-[#D99B3E]" />
          Save to Library
        </button>
      </div>

    </div>
    );
  };

  const renderSamplingSliders = (
    params: SamplingParams,
    onChange: (patch: Partial<SamplingParams>) => void,
    isSpicy = false
  ) => (
    <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${isSpicy ? 'spicy-range' : ''}`}>
      {[
        { key: 'temperature', label: 'Temperature', min: 0, max: 2, step: 0.05 },
        { key: 'top_p', label: 'Top-P', min: 0.05, max: 1, step: 0.01 },
        { key: 'min_p', label: 'Min-P', min: 0, max: 0.5, step: 0.01 },
        { key: 'presence_penalty', label: 'Presence Penalty', min: -2, max: 2, step: 0.05 },
        { key: 'frequency_penalty', label: 'Frequency Penalty', min: -2, max: 2, step: 0.05 },
      ].map((item) => {
        const val = Number(params[item.key as keyof SamplingParams] ?? 0);
        return (
          <label key={item.key} className="block">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#CFCBC0]">{item.label}</span>
              <span className="font-mono text-[#ECEAE4] tabular-nums">{val.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={item.min}
              max={item.max}
              step={item.step}
              value={val}
              onChange={(e) => onChange({ [item.key]: Number(e.target.value) })}
              className="mt-1.5 w-full"
            />
          </label>
        );
      })}

      <div className="grid grid-cols-1 gap-2.5">
        <label className="block">
          <span className="text-xs text-[#CFCBC0]">Max Tokens (fallback)</span>
          <input
            type="number"
            min={64}
            max={16384}
            step={64}
            value={params.max_tokens}
            onChange={(e) => onChange({ max_tokens: Math.max(64, Number(e.target.value) || 512) })}
            className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
          />
        </label>
        <p className="text-[10px] text-[#706D64]">
          Context size is set per model in Settings → Models. A saved model&apos;s own Max output
          takes priority over this.
        </p>
      </div>
    </div>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="modal-safe fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-6 backdrop-blur-xs"
    >
      <div className="flex max-h-[min(90vh,100%)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#23232B] px-5 py-4">
          <div>
            <h2
              id="settings-modal-title"
              className="font-display text-lg font-semibold text-[#ECEAE4]"
            >
              Studio Settings
            </h2>
            <p className="text-xs text-[#9C988D]">
              All API keys, endpoints and media stay on this device.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-lg p-2 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div
          ref={tabListRef}
          role="tablist"
          aria-label="Settings categories"
          className="flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-[#23232B] bg-[#0F0F13] px-4 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:overflow-visible"
        >
          {[
            { id: 'text', label: 'Providers', icon: Cpu },
            { id: 'defaults', label: 'Default Models', icon: ListChecks },
            { id: 'models', label: 'Models', icon: Library },
            { id: 'image', label: 'Images', icon: ImageIcon },
            ...(hasAddons ? [{ id: 'addons', label: 'Addons', icon: Puzzle }] : []),
            { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal },
            { id: 'spicy', label: 'Spicy Mode', icon: Flame },
            { id: 'sync', label: 'Sync', icon: RefreshCw },
            { id: 'backup', label: 'Backup', icon: Database },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id as SettingsTab)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? item.id === 'spicy'
                      ? 'bg-[#28161A] text-[#F2B8C0]'
                      : 'bg-[#22222B] text-[#ECEAE4]'
                    : 'text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]'
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 ${
                    item.id === 'spicy' && active ? 'text-[#E36574]' : ''
                  }`}
                  aria-hidden="true"
                />
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          {tab === 'text' && (
            <div className="space-y-6">
              <ConnectionsPanel draft={draft} setDraft={setDraft} />
              <p className="rounded-lg border border-[#24242E] bg-[#141419] px-3 py-2.5 text-xs text-[#9C988D]">
                Models run on these connections. Add them in{' '}
                <button type="button" onClick={() => setTab('models')} className="font-medium text-[#D99B3E] hover:underline">
                  Model Library
                </button>{' '}
                and pick which one chats use in{' '}
                <button type="button" onClick={() => setTab('defaults')} className="font-medium text-[#D99B3E] hover:underline">
                  Default Models
                </button>
                .
              </p>

              <section className="space-y-4 border-t border-[#23232B] pt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#ECEAE4]">
                    Sampling Controls & Preset Profiles
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newProfileName}
                      onChange={(e) => setNewProfileName(e.target.value)}
                      placeholder="New profile name…"
                      className="rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1 text-xs text-[#ECEAE4]"
                    />
                    <button
                      type="button"
                      onClick={handleAddSamplingProfile}
                      className="inline-flex items-center gap-1 rounded-md border border-[#2C2C36] bg-[#18181F] px-2.5 py-1 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C]"
                    >
                      <Plus className="h-3.5 w-3.5 text-[#D99B3E]" />
                      Save Preset
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {draft.sampling_profiles.map((prof) => {
                    const isSelected = prof.id === draft.active_sampling_profile_id;
                    return (
                      <div
                        key={prof.id}
                        className={`inline-flex items-center rounded-lg border text-xs ${
                          isSelected
                            ? 'border-[#D99B3E] bg-[#1F1A12] text-[#F6E8CC]'
                            : 'border-[#272731] bg-[#15151B] text-[#CFCBC0]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({ ...prev, active_sampling_profile_id: prof.id }))
                          }
                          className="px-3 py-1.5 font-medium"
                        >
                          {prof.name}
                        </button>
                        {draft.sampling_profiles.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteSamplingProfile(prof.id)}
                            aria-label={`Delete sampling profile ${prof.name}`}
                            className="border-l border-white/10 px-2 py-1.5 text-[#9C988D] hover:text-[#E36574]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {builtInSamplingProfile && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9C988D]">
                    <span>
                      {samplingProfileModified
                        ? `“${builtInSamplingProfile.name}” differs from its shipped values (temperature ${builtInSamplingProfile.params.temperature}).`
                        : `“${builtInSamplingProfile.name}” is at its shipped values.`}
                    </span>
                    <button
                      type="button"
                      onClick={handleResetSamplingProfile}
                      disabled={!samplingProfileModified}
                      className="inline-flex items-center gap-1 rounded-md border border-[#2C2C36] bg-[#18181F] px-2.5 py-1 font-medium text-[#ECEAE4] hover:bg-[#22222C] disabled:opacity-40"
                    >
                      <RotateCcw className="h-3.5 w-3.5 text-[#D99B3E]" />
                      Reset to default
                    </button>
                  </div>
                )}

                {renderSamplingSliders(activeSamplingProfile.params, updateActiveSamplingParam)}
              </section>

              {/* Shown only while it is still in use: Default Models took over its job. */}
              {draft.utility_model.enabled && !draft.task_models?.utility && (
              <section className="space-y-3 border-t border-[#23232B] pt-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-[#ECEAE4]">
                      Background Utility Model (legacy)
                    </h3>
                    <p className="text-xs text-[#9C988D]">
                      Replaced by Default Models: pick a model for &ldquo;Memory &amp; summaries&rdquo;
                      there and this section goes away. Until then it stays in use.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-[#ECEAE4]">
                    <input
                      type="checkbox"
                      checked={draft.utility_model.enabled}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          utility_model: { ...prev.utility_model, enabled: e.target.checked },
                        }))
                      }
                      className="h-4 w-4 rounded border-[#343442] bg-[#0E0E12]"
                    />
                    Enable Utility Model
                  </label>
                </div>

                {draft.utility_model.enabled && (
                  <div className="space-y-3 rounded-lg border border-[#24242E] bg-[#141419] p-3.5">
                    <label className="flex items-center gap-2 text-xs text-[#CFCBC0]">
                      <input
                        type="checkbox"
                        checked={draft.utility_model.use_main_provider}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            utility_model: {
                              ...prev.utility_model,
                              use_main_provider: e.target.checked,
                            },
                          }))
                        }
                      />
                      Share Base URL & API key with Primary Provider
                    </label>

                    {!draft.utility_model.use_main_provider && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="block">
                          <span className="text-xs text-[#9C988D]">Utility Base URL</span>
                          <input
                            type="url"
                            value={draft.utility_model.base_url}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                utility_model: { ...prev.utility_model, base_url: e.target.value },
                              }))
                            }
                            className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 font-mono text-xs text-[#ECEAE4]"
                          />
                        </label>
                        <label className="block">
                          <span className="text-xs text-[#9C988D]">Utility API Key</span>
                          <input
                            type="password"
                            value={draft.utility_model.api_key}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                utility_model: { ...prev.utility_model, api_key: e.target.value },
                              }))
                            }
                            className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 font-mono text-xs text-[#ECEAE4]"
                          />
                        </label>
                      </div>
                    )}

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <label className="block flex-1">
                        <span className="text-xs text-[#9C988D]">Utility Model ID</span>
                        <ModelCombobox
                          value={draft.utility_model.model}
                          onChange={(v) =>
                            setDraft((prev) => ({
                              ...prev,
                              utility_model: { ...prev.utility_model, model: v },
                            }))
                          }
                          options={draft.utility_model.available_models}
                          ariaLabel="Utility model ID"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={fetchingModelsTarget === 'utility'}
                        onClick={() => handleFetchModels('utility')}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C]"
                      >
                        {fetchingModelsTarget === 'utility' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5 text-[#D99B3E]" />
                        )}
                        Fetch Models
                      </button>
                    </div>
                  </div>
                )}
              </section>
              )}
            </div>
          )}

          {tab === 'models' && <ModelLibraryPanel draft={draft} setDraft={setDraft} />}

          {tab === 'defaults' && (
            <DefaultModelsPanel draft={draft} setDraft={setDraft} onOpenModels={() => setTab('models')} slotOwners={slotOwners} />
          )}

          {tab === 'advanced' && (
            <AdvancedPromptPanel draft={draft} setDraft={setDraft} slotOwners={slotOwners} addons={addons} />
          )}

          {tab === 'image' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#24242E] bg-[#15151B] p-3.5">
                <div>
                  <p className="text-xs font-semibold text-[#ECEAE4]">
                    Auto-Generate Portraits for Spawned World NPCs
                  </p>
                  <p className="text-[11px] text-[#9C988D]">
                    When a World Card emits a &lt;new_npc /&gt; tag, automatically generate their
                    portrait using their visual tags.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-[#ECEAE4]">
                  <input
                    type="checkbox"
                    checked={draft.auto_portrait_on_npc_spawn}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        auto_portrait_on_npc_spawn: e.target.checked,
                      }))
                    }
                    className="h-4 w-4"
                  />
                  Auto-Portrait
                </label>
              </div>

              <ImageConnectionsPanel draft={draft} setDraft={setDraft} />
              <ArtStylesPanel draft={draft} setDraft={setDraft} />
              <ImageProfileEditor
                connections={draft.image_connections}
                idPrefix="sfw"
                profile={draft.image_profile}
                onChange={(next) => setDraft((prev) => ({ ...prev, image_profile: next }))}
              />
            </div>
          )}

          {tab === 'spicy' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex items-start justify-between gap-3 rounded-lg border border-[#3B2228] bg-[#1A1215] p-3.5">
                  <div>
                    <span className="block text-xs font-semibold text-[#F4D8DC]">
                      Global Spicy Mode
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[#B89A9F]">
                      Routes chats set to &ldquo;Inherit&rdquo; to your Spicy Text & Image
                      profiles without altering SFW defaults.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.global_spicy_mode}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, global_spicy_mode: e.target.checked }))
                    }
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 rounded-lg border border-[#282832] bg-[#141419] p-3.5">
                  <div>
                    <span className="block text-xs font-semibold text-[#ECEAE4]">
                      Privacy Blur Overlay on Spicy Images
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[#9C988D]">
                      Applies a spoiler blur with click-to-reveal on scene images generated while
                      Spicy Mode is active.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.spicy_blur_images}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, spicy_blur_images: e.target.checked }))
                    }
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                </label>
              </div>

              <section className="space-y-4 border-t border-[#23232B] pt-5">
                <h3 className="text-sm font-semibold text-[#F4D8DC]">Spicy Text Profile</h3>
                {renderProviderFields(draft.spicy_text_profile.provider, 'spicy', (patch) =>
                  setDraft((prev) => ({
                    ...prev,
                    spicy_text_profile: {
                      ...prev.spicy_text_profile,
                      provider: { ...prev.spicy_text_profile.provider, ...patch },
                    },
                  }))
                )}

                <label className="block">
                  <span className="text-xs font-medium text-[#CFCBC0]">
                    Explicit-Prose System Prompt Appendix
                  </span>
                  <textarea
                    rows={3}
                    value={draft.spicy_text_profile.system_appendix}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        spicy_text_profile: {
                          ...prev.spicy_text_profile,
                          system_appendix: e.target.value,
                        },
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-[#3B2228] bg-[#120E10] p-2.5 text-xs leading-relaxed text-[#ECEAE4]"
                  />
                </label>

                {renderSamplingSliders(
                  draft.spicy_text_profile.sampling,
                  (patch) =>
                    setDraft((prev) => ({
                      ...prev,
                      spicy_text_profile: {
                        ...prev.spicy_text_profile,
                        sampling: { ...prev.spicy_text_profile.sampling, ...patch },
                      },
                    })),
                  true
                )}
              </section>

              <section className="space-y-4 border-t border-[#23232B] pt-5">
                <h3 className="text-sm font-semibold text-[#F4D8DC]">Spicy Image Profile</h3>
                <ImageProfileEditor
                  connections={draft.image_connections}
                  idPrefix="spicy"
                  accent="crimson"
                  profile={draft.spicy_image_profile}
                  onChange={(next) =>
                    setDraft((prev) => ({ ...prev, spicy_image_profile: next }))
                  }
                />
              </section>
            </div>
          )}

          {tab === 'sync' && <SyncPanel />}
          {tab === 'addons' && hasAddons && <AddonsPanel onOpenAddon={onOpenAddon} />}

          {tab === 'backup' && (
            <div className="space-y-4">
              <StorageLocationPanel />
              <FileDropTarget
                onFile={(f) => void handleImportBackup(f)}
                accept={isJsonFile}
                className="border border-[#262630] bg-[#15151B] p-4"
              >
                <h3 className="text-sm font-semibold text-[#ECEAE4]">
                  Full Local Archive Export / Restore
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[#9C988D]">
                  Export a single portable JSON archive containing all characters, worlds, NPCs,
                  multi-branch chats, memories, avatars, generated scene images, and provider
                  settings. Ready for migration between web and Tauri v2 desktop/mobile builds.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleExportBackup}
                    className="inline-flex items-center gap-2 rounded-lg bg-[#D99B3E] px-4 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export Full Backup (.json)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportBackup()}
                    className="inline-flex items-center gap-2 rounded-lg border border-[#2E2E38] bg-[#1C1C23] px-4 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#252530]"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#D99B3E]" />
                    Restore Backup (.json)
                  </button>
                  <span className="text-[11px] text-[#706D64]">or drop a backup file here</span>
                </div>
              </FileDropTarget>

              <div className="rounded-lg border border-[#3B2228] bg-[#181113] p-4">
                <h3 className="text-sm font-semibold text-[#F4D8DC]">Reset Local Storage</h3>
                <p className="mt-1 text-xs text-[#B89A9F]">
                  Clears IndexedDB and restores the default starter character and world. Only
                  this device is reset: paired devices keep their data and send it back on the
                  next sync.
                </p>
                <button
                  type="button"
                  onClick={handleResetDatabase}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#C83E4D]/60 px-3.5 py-2 text-xs font-medium text-[#F4B8C0] hover:bg-[#C83E4D] hover:text-white"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Reset All Local Data
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-[#23232B] bg-[#0F0F13] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#2B2B35] bg-[#18181F] px-4 py-2 text-xs font-medium text-[#CFCBC0] hover:bg-[#22222C]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSaveAndClose}
            className="rounded-lg bg-[#D99B3E] px-5 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
          >
            Save Settings
          </button>
        </div>
      </div>
    </div>
  );
}

/** Per-device choice, saved immediately (not part of the synced settings draft). */
