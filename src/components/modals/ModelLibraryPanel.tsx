import { useMemo, useState } from 'react';
import { Cpu, Image as ImageIcon, Loader2, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { fetchModelCatalog, type ModelCatalogEntry } from '../../services/llm/client';
import {
  findConnection,
  findImageConnection,
  findKeyForBase,
  IMAGE_BACKEND_LABELS,
  imageConnectionLabel,
  withImageConnection,
  getPresetMeta,
  TEXT_PROVIDER_PRESETS,
  withConnection,
} from '../../services/llm/presets';
import { fetchImageModelsForProfile } from '../../services/image';
import type {
  AppSettings,
  ImageBackendType,
  SavedImageModel,
  SavedTextModel,
  TextProviderPresetId,
} from '../../types';
import { useToast } from '../ui/ToastProvider';

interface ModelLibraryPanelProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
}

/** A connection id, or 'utility' / 'custom'. */
type TextSource = string;

/** All image backends, derived from the shared labels so new backends appear here too. */
const IMAGE_BACKENDS: Array<{ id: ImageBackendType; label: string }> = (
  Object.keys(IMAGE_BACKEND_LABELS) as ImageBackendType[]
).map((id) => ({ id, label: IMAGE_BACKEND_LABELS[id] }));

const inputCls =
  'mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function FetchedList({
  models,
  savedIds,
  onAdd,
}: {
  models: string[];
  savedIds: Set<string>;
  onAdd: (model: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (q ? models.filter((m) => m.toLowerCase().includes(q)) : models).slice(0, 300);
  }, [models, filter]);
  if (models.length === 0) return null;
  return (
    <div className="rounded-lg border border-[#24242E] bg-[#111115]">
      <div className="relative border-b border-[#24242E] p-2">
        <Search className="pointer-events-none absolute top-1/2 left-4 h-3 w-3 -translate-y-1/2 text-[#706D64]" />
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={`Filter ${models.length} fetched models…`}
          aria-label="Filter fetched models"
          className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] py-1 pr-2 pl-7 text-xs text-[#ECEAE4]"
        />
      </div>
      <ul className="max-h-56 overflow-y-auto">
        {visible.map((m) => {
          const saved = savedIds.has(m);
          return (
            <li key={m} className="flex items-center gap-2 border-b border-[#1C1C22] px-3 py-1.5 last:border-b-0">
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#CFCBC0]">{m}</span>
              <button
                type="button"
                disabled={saved}
                onClick={() => onAdd(m)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[#D99B3E] hover:bg-[#1F1A12] disabled:text-[#706D64] disabled:hover:bg-transparent"
              >
                {saved ? 'Saved' : (<><Plus className="h-3 w-3" />Save</>)}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ModelLibraryPanel({ draft, setDraft }: ModelLibraryPanelProps) {
  const { notify } = useToast();

  // ---- Text ----
  const [textSource, setTextSource] = useState<TextSource>(
    draft.text_provider.connection_id ?? draft.text_connections?.[0]?.id ?? 'custom'
  );
  const [custom, setCustom] = useState({
    preset: 'openrouter' as TextProviderPresetId,
    base_url: getPresetMeta('openrouter').baseUrl,
    api_key: '',
  });
  const [fetchedText, setFetchedText] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<Map<string, ModelCatalogEntry>>(new Map());
  const [fetchingText, setFetchingText] = useState(false);
  const [manualText, setManualText] = useState('');

  const textConn = useMemo((): {
    connection_id?: string;
    preset: TextProviderPresetId;
    base_url: string;
    api_key: string;
  } => {
    const conn = findConnection(draft, textSource);
    if (conn) return { connection_id: conn.id, preset: conn.preset, base_url: conn.base_url, api_key: conn.api_key };
    if (textSource === 'utility') {
      const main = withConnection(draft, draft.text_provider);
      return draft.utility_model.use_main_provider
        ? main
        : { preset: 'custom', base_url: draft.utility_model.base_url, api_key: draft.utility_model.api_key };
    }
    return custom;
  }, [textSource, draft, custom]);

  const savedTextKeys = new Set(
    draft.saved_text_models
      .filter((m) =>
        textConn.connection_id ? m.connection_id === textConn.connection_id : m.base_url === textConn.base_url
      )
      .map((m) => m.model)
  );

  const addTextModel = (model: string) => {
    const meta = catalog.get(model);
    const entry: SavedTextModel = {
      id: `tm-${crypto.randomUUID().slice(0, 8)}`,
      label: model.split('/').pop() || model,
      connection_id: textConn.connection_id,
      preset: textConn.preset,
      base_url: textConn.base_url,
      // A linked model reads the key from its connection; only unlinked ones keep a copy.
      api_key: textConn.connection_id ? '' : textConn.api_key || findKeyForBase(draft, textConn.base_url),
      model,
      ...(meta?.context_length ? { context_length: meta.context_length } : {}),
      ...(meta?.max_output_tokens ? { max_output_tokens: meta.max_output_tokens } : {}),
      ...(meta?.supports_reasoning !== undefined ? { supports_reasoning: meta.supports_reasoning } : {}),
    };
    setDraft((prev) => ({ ...prev, saved_text_models: [...prev.saved_text_models, entry] }));
  };

  const handleFetchText = async () => {
    setFetchingText(true);
    try {
      const entries = await fetchModelCatalog(
        textConn.base_url,
        textConn.api_key || findKeyForBase(draft, textConn.base_url)
      );
      const models = entries.map((e) => e.id);
      setCatalog(new Map(entries.map((e) => [e.id, e])));
      setFetchedText(models);
      notify({ type: 'success', title: `Fetched ${models.length} text models`, description: hostOf(textConn.base_url) });
    } catch (err) {
      notify({ type: 'error', title: 'Could not fetch models', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setFetchingText(false);
    }
  };

  // ---- Image ----
  const imageConns = draft.image_connections ?? [];
  // A connection id, or 'sfw' / 'spicy' to use whatever that profile has typed in directly.
  const [imageSource, setImageSource] = useState<string>(
    () => draft.image_profile.connection_id || imageConns[0]?.id || 'sfw'
  );
  const sourceConn = findImageConnection(draft, imageSource);
  const [pickedBackend, setPickedBackend] = useState<ImageBackendType>(draft.image_profile.backend);
  const imageBackend: ImageBackendType = sourceConn?.backend ?? pickedBackend;
  const imageProfileKey: 'sfw' | 'spicy' = imageSource === 'spicy' ? 'spicy' : 'sfw';
  const [fetchedImage, setFetchedImage] = useState<string[]>([]);
  const [fetchingImage, setFetchingImage] = useState(false);
  const [manualImage, setManualImage] = useState('');
  const imageProfile = imageProfileKey === 'sfw' ? draft.image_profile : draft.spicy_image_profile;

  const savedImageKeys = new Set(
    draft.saved_image_models.filter((m) => m.backend === imageBackend).map((m) => m.model)
  );

  const addImageModel = (model: string) => {
    const entry: SavedImageModel = {
      id: `im-${crypto.randomUUID().slice(0, 8)}`,
      label: `${model.split('/').pop() || model}`,
      backend: imageBackend,
      model,
      ...(sourceConn ? { connection_id: sourceConn.id } : {}),
    };
    setDraft((prev) => ({ ...prev, saved_image_models: [...prev.saved_image_models, entry] }));
  };

  const handleFetchImage = async () => {
    setFetchingImage(true);
    try {
      const models = await fetchImageModelsForProfile(
        withImageConnection(imageProfile, imageBackend, sourceConn),
        imageBackend
      );
      setFetchedImage(models);
      notify({ type: 'success', title: `Fetched ${models.length} image models` });
    } catch (err) {
      notify({ type: 'error', title: 'Could not fetch image models', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setFetchingImage(false);
    }
  };

  const backendLabel = (b: ImageBackendType) => IMAGE_BACKENDS.find((x) => x.id === b)?.label ?? b;

  return (
    <div className="space-y-7">
      <p className="text-xs leading-relaxed text-[#9C988D]">
        Fetch model lists from your providers and save the ones you use. Saved models can be
        assigned to each job in Default Models and picked per chat under the chat input. Context
        and Max output are filled from the provider when it reports them; blank uses the
        sampling profile.
      </p>

      {/* TEXT */}
      <section className="space-y-3">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#ECEAE4]">
          <Cpu className="h-4 w-4 text-[#D99B3E]" /> Text Models
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="text-xs text-[#9C988D]">Fetch from</span>
            <select
              value={textSource}
              onChange={(e) => {
                setTextSource(e.target.value as TextSource);
                setFetchedText([]);
              }}
              className={inputCls}
            >
              {(draft.text_connections ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({hostOf(c.base_url)})
                </option>
              ))}
              <option value="utility">Utility model connection</option>
              <option value="custom">Another provider (one-off)…</option>
            </select>
          </label>
          {textSource === 'custom' && (
            <>
              <label className="block">
                <span className="text-xs text-[#9C988D]">Provider</span>
                <select
                  value={custom.preset}
                  onChange={(e) => {
                    const id = e.target.value as TextProviderPresetId;
                    setCustom((prev) => ({ ...prev, preset: id, base_url: getPresetMeta(id).baseUrl }));
                  }}
                  className={inputCls}
                >
                  {TEXT_PROVIDER_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-xs text-[#9C988D]">API Key</span>
                <input
                  type="password"
                  value={custom.api_key}
                  onChange={(e) => setCustom((prev) => ({ ...prev, api_key: e.target.value }))}
                  className={inputCls}
                />
              </label>
              <label className="block sm:col-span-3">
                <span className="text-xs text-[#9C988D]">Base URL</span>
                <input
                  type="url"
                  value={custom.base_url}
                  onChange={(e) => setCustom((prev) => ({ ...prev, base_url: e.target.value }))}
                  className={inputCls}
                />
              </label>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <button
            type="button"
            disabled={fetchingText}
            onClick={handleFetchText}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3.5 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C] disabled:opacity-50"
          >
            {fetchingText ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 text-[#D99B3E]" />}
            Fetch Models
          </button>
          <label className="block min-w-[200px] flex-1">
            <span className="text-xs text-[#9C988D]">Or add a model ID manually</span>
            <input
              type="text"
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && manualText.trim()) {
                  e.preventDefault();
                  addTextModel(manualText.trim());
                  setManualText('');
                }
              }}
              placeholder="e.g. deepseek/deepseek-chat"
              className={inputCls}
            />
          </label>
          <button
            type="button"
            disabled={!manualText.trim()}
            onClick={() => {
              addTextModel(manualText.trim());
              setManualText('');
            }}
            className="rounded-lg bg-[#D99B3E] px-3 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
          >
            Add
          </button>
        </div>
        <FetchedList models={fetchedText} savedIds={savedTextKeys} onAdd={addTextModel} />

        <div>
          <span className="text-xs font-medium text-[#CFCBC0]">Saved text models ({draft.saved_text_models.length})</span>
          {draft.saved_text_models.length === 0 ? (
            <p className="mt-1 text-[11px] text-[#706D64]">None saved yet.</p>
          ) : (
            <ul className="mt-1.5 space-y-1.5">
              {draft.saved_text_models.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[#24242E] bg-[#141419] px-2.5 py-1.5">
                  <input
                    type="text"
                    value={m.label}
                    aria-label="Display name"
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        saved_text_models: prev.saved_text_models.map((x) => (x.id === m.id ? { ...x, label: e.target.value } : x)),
                      }))
                    }
                    className="w-40 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-xs font-medium text-[#ECEAE4] hover:border-[#2A2A34] focus:border-[#D99B3E] focus:outline-none"
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#9C988D]">{m.model}</span>
                  <select
                    value={findConnection(draft, m.connection_id) ? m.connection_id : ''}
                    aria-label={`Connection for ${m.label}`}
                    onChange={(e) => {
                      const conn = findConnection(draft, e.target.value);
                      setDraft((prev) => ({
                        ...prev,
                        saved_text_models: prev.saved_text_models.map((x) =>
                          x.id !== m.id
                            ? x
                            : conn
                              ? { ...x, connection_id: conn.id, preset: conn.preset, base_url: conn.base_url, api_key: '' }
                              : { ...x, connection_id: undefined }
                        ),
                      }));
                    }}
                    className="max-w-[11rem] rounded-md border border-[#2A2A34] bg-[#0E0E12] px-1.5 py-0.5 text-[11px] text-[#CFCBC0]"
                  >
                    {(draft.text_connections ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                    <option value="">{hostOf(m.base_url)} (own key)</option>
                  </select>
                  <label className="flex items-center gap-1 text-[10px] text-[#706D64]" title="Context window (tokens) for this model. Filled from the provider when it reports it.">
                    Context
                    <input
                      type="number"
                      min={0}
                      step={1024}
                      value={m.context_length ?? ''}
                      placeholder="profile"
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setDraft((prev) => ({
                          ...prev,
                          saved_text_models: prev.saved_text_models.map((x) =>
                            x.id === m.id ? { ...x, context_length: n > 0 ? n : undefined } : x
                          ),
                        }));
                      }}
                      className="w-20 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-1.5 py-0.5 font-mono text-[11px] text-[#ECEAE4]"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[10px] text-[#706D64]" title="Max tokens per reply. Blank = sampling profile's Max Tokens.">
                    Max output
                    <input
                      type="number"
                      min={0}
                      step={64}
                      value={m.max_output_tokens ?? ''}
                      placeholder="profile"
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setDraft((prev) => ({
                          ...prev,
                          saved_text_models: prev.saved_text_models.map((x) =>
                            x.id === m.id ? { ...x, max_output_tokens: n > 0 ? n : undefined } : x
                          ),
                        }));
                      }}
                      className="w-20 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-1.5 py-0.5 font-mono text-[11px] text-[#ECEAE4]"
                    />
                  </label>
                  {m.supports_reasoning !== false && (
                    <label
                      className="flex items-center gap-1 text-[10px] text-[#706D64]"
                      title="How long a reasoning model thinks before it answers. Default = the provider's own setting. Models without reasoning ignore it."
                    >
                      Reasoning
                      <select
                        aria-label={`Reasoning effort for ${m.label}`}
                        value={m.reasoning_effort ?? ''}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            saved_text_models: prev.saved_text_models.map((x) =>
                              x.id === m.id
                                ? { ...x, reasoning_effort: (e.target.value || undefined) as SavedTextModel['reasoning_effort'] }
                                : x
                            ),
                          }))
                        }
                        className="rounded-md border border-[#2A2A34] bg-[#0E0E12] px-1.5 py-0.5 text-[11px] text-[#CFCBC0]"
                      >
                        <option value="">Default</option>
                        <option value="none">Off</option>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                    </label>
                  )}
                  <label
                    className="flex items-center gap-1 text-[10px] text-[#706D64]"
                    title="This model rejects sampling controls (temperature, top_p, penalties): send none of them and skip the sampling profile for it."
                  >
                    <input
                      type="checkbox"
                      checked={m.omit_sampling_params === true}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          saved_text_models: prev.saved_text_models.map((x) =>
                            x.id === m.id ? { ...x, omit_sampling_params: e.target.checked } : x
                          ),
                        }))
                      }
                      className="h-3 w-3 accent-[#D99B3E]"
                    />
                    No sampling
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({ ...prev, saved_text_models: prev.saved_text_models.filter((x) => x.id !== m.id) }))
                    }
                    aria-label={`Remove ${m.label}`}
                    className="rounded p-1 text-[#706D64] hover:text-[#E36574]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* IMAGE */}
      <section className="space-y-3 border-t border-[#23232B] pt-5">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#ECEAE4]">
          <ImageIcon className="h-4 w-4 text-[#D99B3E]" /> Image Models
        </h3>
        <p className="text-[11px] leading-relaxed text-[#706D64]">
          Pick one of your image connections (Settings → Image) to fetch from. Each saved model remembers
          its connection, so picking it in a chat uses that URL and key.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-[#9C988D]">Connection</span>
            <select
              id="image-library-source"
              value={imageSource}
              onChange={(e) => {
                setImageSource(e.target.value);
                setFetchedImage([]);
              }}
              className={inputCls}
            >
              {imageConns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name === IMAGE_BACKEND_LABELS[c.backend] ? c.name : `${c.name} (${IMAGE_BACKEND_LABELS[c.backend]})`}
                </option>
              ))}
              {imageConns.length === 0 && (
                <>
                  <option value="sfw">Typed into Images profile</option>
                  <option value="spicy">Typed into Spicy Image profile</option>
                </>
              )}
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-[#9C988D]">Backend</span>
            <select
              value={imageBackend}
              disabled={!!sourceConn}
              onChange={(e) => {
                setPickedBackend(e.target.value as ImageBackendType);
                setFetchedImage([]);
              }}
              className={`${inputCls} disabled:opacity-60`}
            >
              {IMAGE_BACKENDS.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <button
            type="button"
            disabled={fetchingImage}
            onClick={handleFetchImage}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3.5 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C] disabled:opacity-50"
          >
            {fetchingImage ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5 text-[#D99B3E]" />}
            Fetch Models
          </button>
          <label className="block min-w-[200px] flex-1">
            <span className="text-xs text-[#9C988D]">Or add a model / checkpoint manually</span>
            <input
              type="text"
              value={manualImage}
              onChange={(e) => setManualImage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && manualImage.trim()) {
                  e.preventDefault();
                  addImageModel(manualImage.trim());
                  setManualImage('');
                }
              }}
              placeholder="e.g. flux-pro"
              className={inputCls}
            />
          </label>
          <button
            type="button"
            disabled={!manualImage.trim()}
            onClick={() => {
              addImageModel(manualImage.trim());
              setManualImage('');
            }}
            className="rounded-lg bg-[#D99B3E] px-3 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
          >
            Add
          </button>
        </div>
        <FetchedList models={fetchedImage} savedIds={savedImageKeys} onAdd={addImageModel} />

        <div>
          <span className="text-xs font-medium text-[#CFCBC0]">Saved image models ({draft.saved_image_models.length})</span>
          {draft.saved_image_models.length === 0 ? (
            <p className="mt-1 text-[11px] text-[#706D64]">None saved yet.</p>
          ) : (
            <ul className="mt-1.5 space-y-1.5">
              {draft.saved_image_models.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-[#24242E] bg-[#141419] px-2.5 py-1.5">
                  <input
                    type="text"
                    value={m.label}
                    aria-label="Display name"
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        saved_image_models: prev.saved_image_models.map((x) => (x.id === m.id ? { ...x, label: e.target.value } : x)),
                      }))
                    }
                    className="w-40 rounded-md border border-transparent bg-transparent px-1 py-0.5 text-xs font-medium text-[#ECEAE4] hover:border-[#2A2A34] focus:border-[#D99B3E] focus:outline-none"
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#9C988D]" title={imageConnectionLabel(draft, m)}>
                    {backendLabel(m.backend)} · {m.model}
                  </span>
                  <select
                    aria-label={`Connection for ${m.label}`}
                    value={m.connection_id ?? ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        saved_image_models: prev.saved_image_models.map((x) =>
                          x.id === m.id ? { ...x, connection_id: e.target.value || undefined } : x
                        ),
                      }))
                    }
                    className="max-w-[10rem] rounded-md border border-[#2A2A34] bg-[#0E0E12] px-1.5 py-0.5 text-[11px] text-[#CFCBC0] focus:border-[#D99B3E] focus:outline-none"
                  >
                    <option value="">Profile's own</option>
                    {imageConns
                      .filter((c) => c.backend === m.backend)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({ ...prev, saved_image_models: prev.saved_image_models.filter((x) => x.id !== m.id) }))
                    }
                    aria-label={`Remove ${m.label}`}
                    className="rounded p-1 text-[#706D64] hover:text-[#E36574]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
