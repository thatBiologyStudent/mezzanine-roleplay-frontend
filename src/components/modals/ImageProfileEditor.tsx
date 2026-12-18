import { useState } from 'react';
import { Loader2, RefreshCw, Upload } from 'lucide-react';
import type {
  ImageBackendType,
  ImageConnection,
  ImageProfileConfig,
  PortedImageBackend,
  PortedImageConfig,
} from '../../types';
import {
  defaultPortedConfig,
  IMAGE_BACKEND_LABELS,
  imageBackendUsesKey,
  isPortedImageBackend,
  PORTED_IMAGE_BACKENDS,
  withImageConnection,
} from '../../services/llm/presets';
import { fetchA1111Models, fetchImageModelsForProfile } from '../../services/image';
import { PORTED_CAPABILITIES } from '../../services/image/backends';
import { ModelCombobox } from '../ui/ModelCombobox';
import { FileDropTarget, isJsonFile } from '../ui/FileDropTarget';
import { pickFile } from '../../services/platform/files';
import { useToast } from '../ui/ToastProvider';

interface ImageProfileEditorProps {
  profile: ImageProfileConfig;
  onChange: (next: ImageProfileConfig) => void;
  accent?: 'amber' | 'crimson';
  idPrefix: string;
  /** Image connections to pick from (Settings → Image Generation → Image Connections). */
  connections?: ImageConnection[];
}

const BACKENDS: Array<{ id: ImageBackendType; label: string }> = [
  { id: 'openai', label: 'OpenAI-Compatible' },
  { id: 'a1111', label: 'Automatic1111 / Forge' },
  { id: 'comfyui', label: 'ComfyUI' },
  { id: 'sogni', label: 'Sogni' },
];

/** The ported backends, shown under a "More providers" sub-label. */
const PORTED_BACKENDS: Array<{ id: PortedImageBackend; label: string }> = PORTED_IMAGE_BACKENDS.map((id) => ({
  id,
  label: IMAGE_BACKEND_LABELS[id],
}));

/** One-line hint per ported backend (from Alembic's preset notes, rephrased and shortened). */
const PORTED_HINTS: Record<PortedImageBackend, { hint: string; keyUrl?: string }> = {
  cloudflare: {
    hint: 'Free plan: 10,000 neurons per day. Enter your Account ID below, or use the full …/client/v4/accounts/<id> URL as the base URL.',
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
  },
  nvidia: {
    hint: 'Free with an NVIDIA Developer account (trial terms): about 40 requests per minute across all models.',
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
  },
  civitai: {
    hint: 'Freemium: free-tier models cost no Buzz (daily quota, slower queue); others use Buzz. Models are AIR URNs — copy the AIR from the model page’s details box.',
    keyUrl: 'https://civitai.com/user/account',
  },
  gemini: {
    hint: 'Gemini image models and Imagen, through the native Google API.',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  chat_image: {
    hint: 'Image models reached through a chat-completions endpoint (e.g. OpenRouter): POST /images first, then chat completions.',
    keyUrl: 'https://openrouter.ai/keys',
  },
  sdnext: {
    hint: 'Local SD.Next server with the A1111-compatible API. No key needed; user:pass works for --api-auth.',
  },
};

export function ImageProfileEditor({
  profile,
  onChange,
  accent = 'amber',
  idPrefix,
  connections = [],
}: ImageProfileEditorProps) {
  const { notify } = useToast();
  const linked = connections.find((c) => c.id === profile.connection_id && c.backend === profile.backend);
  // What requests actually use: the connection's URL and key over the profile's own fields.
  const effective = withImageConnection(profile, profile.backend, linked);
  const [fetchingCheckpoints, setFetchingCheckpoints] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<Partial<Record<ImageBackendType, string[]>>>({});
  const [fetchingModels, setFetchingModels] = useState(false);

  const handleFetchModels = async () => {
    setFetchingModels(true);
    try {
      const models = await fetchImageModelsForProfile(effective);
      setFetchedModels((prev) => ({ ...prev, [profile.backend]: models }));
      notify({ type: 'success', title: `Fetched ${models.length} image models` });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not fetch image models',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const fetchButton = (
    <button
      type="button"
      disabled={fetchingModels}
      onClick={handleFetchModels}
      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222B] disabled:opacity-50 whitespace-nowrap"
    >
      {fetchingModels ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <RefreshCw className="h-3.5 w-3.5 text-[#D99B3E]" />
      )}
      Fetch Models
    </button>
  );

  const activeBtnClass =
    accent === 'crimson'
      ? 'bg-[#C83E4D] text-white'
      : 'bg-[#D99B3E] text-[#0B0B0D] font-semibold';

  const selectBackend = (id: ImageBackendType) => {
    const next: ImageProfileConfig = {
      ...profile,
      backend: id,
      connection_id: connections.find((c) => c.backend === id)?.id,
    };
    // Fill a ported backend's fields with the provider defaults on first switch.
    if (isPortedImageBackend(id) && !next.ported?.[id]) {
      next.ported = { ...next.ported, [id]: defaultPortedConfig(id) };
    }
    onChange(next);
  };

  const backendButton = (b: { id: ImageBackendType; label: string }) => (
    <button
      key={b.id}
      type="button"
      onClick={() => selectBackend(b.id)}
      className={`rounded-lg border px-2.5 py-2 text-xs transition-colors whitespace-nowrap ${
        profile.backend === b.id
          ? `border-transparent ${activeBtnClass}`
          : 'border-[#282832] bg-[#141419] text-[#CFCBC0] hover:bg-[#1C1C23]'
      }`}
    >
      {b.label}
    </button>
  );

  // The ported backend's settings: provider defaults under the stored values.
  const portedBackend = isPortedImageBackend(profile.backend) ? profile.backend : null;
  const portedCfg: PortedImageConfig | null = portedBackend
    ? { ...defaultPortedConfig(portedBackend), ...profile.ported?.[portedBackend] }
    : null;

  /** Merge a patch into profile.ported[backend] immutably. */
  const updatePorted = (patch: Partial<PortedImageConfig>) => {
    if (!portedBackend) return;
    onChange({
      ...profile,
      ported: {
        ...profile.ported,
        [portedBackend]: { ...defaultPortedConfig(portedBackend), ...profile.ported?.[portedBackend], ...patch },
      },
    });
  };

  const handleFetchA1111 = async () => {
    setFetchingCheckpoints(true);
    try {
      const models = await fetchA1111Models(effective.a1111.base_url);
      onChange({
        ...profile,
        a1111: {
          ...profile.a1111,
          available_checkpoints: models,
          checkpoint: profile.a1111.checkpoint || models[0] || '',
        },
      });
      notify({
        type: 'success',
        title: `Loaded ${models.length} checkpoints`,
        description: 'Checkpoints fetched from Automatic1111 / Forge.',
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to reach Automatic1111 / Forge',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingCheckpoints(false);
    }
  };

  const handleUploadComfyWorkflow = async (dropped?: File) => {
    const file = dropped ?? (await pickFile('.json,application/json'));
    if (!file) return;
    try {
      const text = await file.text();
      JSON.parse(text);
      onChange({
        ...profile,
        comfyui: { ...profile.comfyui, workflow_json: text },
      });
      notify({
        type: 'success',
        title: 'ComfyUI workflow loaded',
        description: `Imported ${file.name}. Verify node IDs below.`,
      });
    } catch {
      notify({
        type: 'error',
        title: 'Invalid workflow JSON',
        description: 'The selected file is not valid JSON. Export API Format from ComfyUI.',
      });
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <span className="mb-1.5 block text-xs font-medium text-[#CFCBC0]">Image Backend</span>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">{BACKENDS.map(backendButton)}</div>
        <div className="mt-2">
          <span className="mb-1.5 block text-[11px] text-[#706D64]">More providers</span>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">{PORTED_BACKENDS.map(backendButton)}</div>
        </div>
      </div>

      <label className="block">
        <span className="text-xs font-medium text-[#CFCBC0]">Connection</span>
        <select
          value={linked?.id ?? ''}
          onChange={(e) => onChange({ ...profile, connection_id: e.target.value || undefined })}
          className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
        >
          {connections
            .filter((c) => c.backend === profile.backend)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.base_url}
              </option>
            ))}
          <option value="">{imageBackendUsesKey(profile.backend) ? 'Enter URL and key here instead' : 'Enter the URL here instead'}</option>
        </select>
        <span className="mt-1 block text-[11px] text-[#706D64]">
          {linked
            ? 'URL and key come from this connection. Edit it under Image Connections.'
            : 'Saved as a connection when you save, so it shows up under Image Connections.'}
        </span>
      </label>

      {profile.backend === 'openai' && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!linked && (
            <label className="block sm:col-span-2">
              <span className="text-xs text-[#9C988D]">Base URL (POST /images/generations)</span>
              <input
                type="url"
                value={profile.openai.base_url}
                onChange={(e) =>
                  onChange({ ...profile, openai: { ...profile.openai, base_url: e.target.value } })
                }
                placeholder="https://nano-gpt.com/api/v1"
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
              />
            </label>
          )}
          {!linked && (
            <label className="block sm:col-span-2">
              <span className="text-xs text-[#9C988D]">API Key</span>
              <input
                type="password"
                value={profile.openai.api_key}
                onChange={(e) =>
                  onChange({ ...profile, openai: { ...profile.openai, api_key: e.target.value } })
                }
                placeholder="sk-..."
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
              />
            </label>
          )}
          <label className="block">
            <span className="flex items-center justify-between text-xs text-[#9C988D]">
              Model
              <button
                type="button"
                disabled={fetchingModels}
                onClick={handleFetchModels}
                className="inline-flex items-center gap-1 text-[11px] text-[#D99B3E] hover:underline disabled:opacity-50"
              >
                {fetchingModels ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                Fetch
              </button>
            </span>
            <ModelCombobox
                value={profile.openai.model}
                onChange={(v) => onChange({ ...profile, openai: { ...profile.openai, model: v } })}
                options={fetchedModels.openai ?? []}
                placeholder="flux-pro / gpt-image-1"
                ariaLabel="openai model"
              />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-xs text-[#9C988D]">Size</span>
              <select
                value={profile.openai.size}
                onChange={(e) =>
                  onChange({ ...profile, openai: { ...profile.openai, size: e.target.value } })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-2 font-mono text-xs text-[#ECEAE4]"
              >
                <option value="1024x1024">1024x1024</option>
                <option value="1024x1536">1024x1536</option>
                <option value="1536x1024">1536x1024</option>
                <option value="512x512">512x512</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Quality</span>
              <select
                value={profile.openai.quality}
                onChange={(e) =>
                  onChange({ ...profile, openai: { ...profile.openai, quality: e.target.value } })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-2 text-xs text-[#ECEAE4]"
              >
                <option value="standard">Standard</option>
                <option value="hd">HD</option>
              </select>
            </label>
          </div>
        </div>
      )}

      {profile.backend === 'a1111' && (
        <div className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            {!linked && (
              <label className="block flex-1">
                <span className="text-xs text-[#9C988D]">A1111 / Forge URL</span>
                <input
                  type="url"
                  value={profile.a1111.base_url}
                  onChange={(e) =>
                    onChange({ ...profile, a1111: { ...profile.a1111, base_url: e.target.value } })
                  }
                  placeholder="http://127.0.0.1:7860"
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                />
              </label>
            )}
            <button
              type="button"
              disabled={fetchingCheckpoints}
              onClick={handleFetchA1111}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222B] disabled:opacity-50 whitespace-nowrap"
            >
              {fetchingCheckpoints ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-[#D99B3E]" />
              )}
              Fetch Models
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="text-xs text-[#9C988D]">Checkpoint</span>
              {profile.a1111.available_checkpoints.length > 0 ? (
                <select
                  value={profile.a1111.checkpoint}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      a1111: { ...profile.a1111, checkpoint: e.target.value },
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-2 font-mono text-xs text-[#ECEAE4]"
                >
                  <option value="">(Use server active checkpoint)</option>
                  {profile.a1111.available_checkpoints.map((cp) => (
                    <option key={cp} value={cp}>
                      {cp}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={profile.a1111.checkpoint}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      a1111: { ...profile.a1111, checkpoint: e.target.value },
                    })
                  }
                  placeholder="Optional checkpoint title"
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4]"
                />
              )}
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Sampler</span>
              <input
                type="text"
                value={profile.a1111.sampler}
                onChange={(e) =>
                  onChange({ ...profile, a1111: { ...profile.a1111, sampler: e.target.value } })
                }
                placeholder="DPM++ 2M Karras"
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4]"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <label className="block opacity-50" title="Not supported by Sogni's workflow API">
              <span className="text-xs text-[#9C988D]">Steps (unused)</span>
              <input
                type="number"
                min={1}
                max={150}
                value={profile.a1111.steps}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    a1111: { ...profile.a1111, steps: Number(e.target.value) || 20 },
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">CFG Scale</span>
              <input
                type="number"
                step={0.5}
                min={1}
                max={30}
                value={profile.a1111.cfg_scale}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    a1111: { ...profile.a1111, cfg_scale: Number(e.target.value) || 7 },
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Width</span>
              <input
                type="number"
                step={64}
                min={256}
                max={2048}
                value={profile.a1111.width}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    a1111: { ...profile.a1111, width: Number(e.target.value) || 832 },
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Height</span>
              <input
                type="number"
                step={64}
                min={256}
                max={2048}
                value={profile.a1111.height}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    a1111: { ...profile.a1111, height: Number(e.target.value) || 1216 },
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-xs text-[#9C988D]">Negative Prompt</span>
            <textarea
              rows={2}
              value={profile.a1111.negative_prompt}
              onChange={(e) =>
                onChange({
                  ...profile,
                  a1111: { ...profile.a1111, negative_prompt: e.target.value },
                })
              }
              className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] p-2.5 font-mono text-xs text-[#ECEAE4]"
            />
          </label>
        </div>
      )}

      {profile.backend === 'comfyui' && (
        <div className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            {!linked && (
              <label className="block flex-1">
                <span className="text-xs text-[#9C988D]">ComfyUI Server URL</span>
                <input
                  type="url"
                  value={profile.comfyui.base_url}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      comfyui: { ...profile.comfyui, base_url: e.target.value },
                    })
                  }
                  placeholder="http://127.0.0.1:8188"
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4]"
                />
              </label>
            )}
            <FileDropTarget onFile={(f) => void handleUploadComfyWorkflow(f)} accept={isJsonFile}>
            <button
              type="button"
              onClick={() => void handleUploadComfyWorkflow()}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222B] whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5 text-[#D99B3E]" />
              Upload Workflow JSON
            </button>
            </FileDropTarget>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <label className="block flex-1">
              <span className="text-xs text-[#9C988D]">
                Checkpoint override (applied to every CheckpointLoaderSimple node; blank = workflow default)
              </span>
              <ModelCombobox
                value={profile.comfyui.checkpoint ?? ''}
                onChange={(v) => onChange({ ...profile, comfyui: { ...profile.comfyui, checkpoint: v } })}
                options={fetchedModels.comfyui ?? []}
                placeholder="sd_xl_base_1.0.safetensors"
                ariaLabel="comfyui model"
              />
            </label>
            {fetchButton}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="space-y-1.5 rounded-lg border border-[#24242E] bg-[#131318] p-2.5">
              <span className="block text-[11px] font-medium text-[#CFCBC0]">
                Positive Prompt Node
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  aria-label="Positive prompt node ID"
                  value={profile.comfyui.mapping.positive_node_id}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      comfyui: {
                        ...profile.comfyui,
                        mapping: { ...profile.comfyui.mapping, positive_node_id: e.target.value },
                      },
                    })
                  }
                  placeholder="Node ID (6)"
                  className="rounded border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 font-mono text-xs text-[#ECEAE4]"
                />
                <input
                  type="text"
                  aria-label="Positive prompt field name"
                  value={profile.comfyui.mapping.positive_field}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      comfyui: {
                        ...profile.comfyui,
                        mapping: { ...profile.comfyui.mapping, positive_field: e.target.value },
                      },
                    })
                  }
                  placeholder="text"
                  className="rounded border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 font-mono text-xs text-[#ECEAE4]"
                />
              </div>
            </div>

            <div className="space-y-1.5 rounded-lg border border-[#24242E] bg-[#131318] p-2.5">
              <span className="block text-[11px] font-medium text-[#CFCBC0]">
                Negative Prompt Node
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  aria-label="Negative prompt node ID"
                  value={profile.comfyui.mapping.negative_node_id}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      comfyui: {
                        ...profile.comfyui,
                        mapping: { ...profile.comfyui.mapping, negative_node_id: e.target.value },
                      },
                    })
                  }
                  placeholder="Node ID (7)"
                  className="rounded border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 font-mono text-xs text-[#ECEAE4]"
                />
                <input
                  type="text"
                  aria-label="Negative prompt field name"
                  value={profile.comfyui.mapping.negative_field}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      comfyui: {
                        ...profile.comfyui,
                        mapping: { ...profile.comfyui.mapping, negative_field: e.target.value },
                      },
                    })
                  }
                  placeholder="text"
                  className="rounded border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 font-mono text-xs text-[#ECEAE4]"
                />
              </div>
            </div>

            <div className="space-y-1.5 rounded-lg border border-[#24242E] bg-[#131318] p-2.5">
              <span className="block text-[11px] font-medium text-[#CFCBC0]">Seed Node</span>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  aria-label="Seed node ID"
                  value={profile.comfyui.mapping.seed_node_id}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      comfyui: {
                        ...profile.comfyui,
                        mapping: { ...profile.comfyui.mapping, seed_node_id: e.target.value },
                      },
                    })
                  }
                  placeholder="Node ID (3)"
                  className="rounded border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 font-mono text-xs text-[#ECEAE4]"
                />
                <input
                  type="text"
                  aria-label="Seed field name"
                  value={profile.comfyui.mapping.seed_field}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      comfyui: {
                        ...profile.comfyui,
                        mapping: { ...profile.comfyui.mapping, seed_field: e.target.value },
                      },
                    })
                  }
                  placeholder="seed"
                  className="rounded border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 font-mono text-xs text-[#ECEAE4]"
                />
              </div>
            </div>
          </div>

          <label className="block">
            <span className="text-xs text-[#9C988D]">Negative Prompt</span>
            <input
              type="text"
              value={profile.comfyui.negative_prompt}
              onChange={(e) =>
                onChange({
                  ...profile,
                  comfyui: { ...profile.comfyui, negative_prompt: e.target.value },
                })
              }
              className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 font-mono text-xs text-[#ECEAE4]"
            />
          </label>

          <label className="block">
            <span className="text-xs text-[#9C988D]">Workflow API JSON</span>
            <textarea
              id={`${idPrefix}-comfy-workflow`}
              rows={6}
              value={profile.comfyui.workflow_json}
              onChange={(e) =>
                onChange({
                  ...profile,
                  comfyui: { ...profile.comfyui, workflow_json: e.target.value },
                })
              }
              className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0D0D11] p-2.5 font-mono text-[11px] leading-relaxed text-[#CFCBC0]"
            />
          </label>
        </div>
      )}

      {profile.backend === 'sogni' && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!linked && (
              <label className="block">
                <span className="text-xs text-[#9C988D]">Sogni API Base URL</span>
                <input
                  type="url"
                  value={profile.sogni.base_url}
                  onChange={(e) =>
                    onChange({ ...profile, sogni: { ...profile.sogni, base_url: e.target.value } })
                  }
                  placeholder="https://api.sogni.ai/v1"
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4]"
                />
              </label>
            )}
            {!linked && (
              <label className="block">
                <span className="text-xs text-[#9C988D]">API Key</span>
                <input
                  type="password"
                  value={profile.sogni.bearer_token}
                  onChange={(e) =>
                    onChange({
                      ...profile,
                      sogni: { ...profile.sogni, bearer_token: e.target.value },
                    })
                  }
                  placeholder="sogni_..."
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4]"
                />
              </label>
            )}
            <label className="block">
              <span className="flex items-center justify-between text-xs text-[#9C988D]">
                Model
                <button
                  type="button"
                  disabled={fetchingModels}
                  onClick={handleFetchModels}
                  className="inline-flex items-center gap-1 text-[11px] text-[#D99B3E] hover:underline disabled:opacity-50"
                >
                  {fetchingModels ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Fetch
                </button>
              </span>
              <ModelCombobox
                value={profile.sogni.model}
                onChange={(v) => onChange({ ...profile, sogni: { ...profile.sogni, model: v } })}
                options={fetchedModels.sogni ?? []}
                placeholder="z-turbo"
                ariaLabel="sogni model"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Style (appended to prompt)</span>
              <input
                type="text"
                value={profile.sogni.style}
                onChange={(e) =>
                  onChange({ ...profile, sogni: { ...profile.sogni, style: e.target.value } })
                }
                placeholder="cinematic painterly"
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 text-xs text-[#ECEAE4]"
              />
            </label>
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#2A2A34] bg-[#121217] p-2.5">
            <input
              type="checkbox"
              checked={profile.sogni.allow_mature === true}
              onChange={(e) => onChange({ ...profile, sogni: { ...profile.sogni, allow_mature: e.target.checked } })}
              className="mt-0.5 h-4 w-4 accent-[#D99B3E]"
            />
            <span className="text-[11px] leading-relaxed text-[#9C988D]">
              <span className="block text-xs font-medium text-[#ECEAE4]">Allow mature content</span>
              Turns off Sogni&apos;s sensitive-content filter for these requests. Without it, mature
              prompts stop with &quot;waiting for user confirmation&quot;. Needs an eligible Sogni account
              (subscription, Premium Spark or paying with SOGNI); GPT Image models refuse regardless.
              The filter setting on sogni.ai does not apply to apps.
            </span>
          </label>

          <p className="text-[11px] leading-relaxed text-[#706D64]">
            Uses Sogni&apos;s Creative Workflows REST API (generate_image). Width, height and negative
            prompt are sent; steps are chosen by Sogni.
          </p>
          <div className="grid grid-cols-3 gap-2.5">
            <label className="block">
              <span className="text-xs text-[#9C988D]">Width</span>
              <input
                type="number"
                step={64}
                value={profile.sogni.width}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    sogni: { ...profile.sogni, width: Number(e.target.value) || 896 },
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Height</span>
              <input
                type="number"
                step={64}
                value={profile.sogni.height}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    sogni: { ...profile.sogni, height: Number(e.target.value) || 1152 },
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Steps</span>
              <input
                type="number"
                value={profile.sogni.steps}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    sogni: { ...profile.sogni, steps: Number(e.target.value) || 20 },
                  })
                }
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-xs text-[#9C988D]">Negative Prompt</span>
            <input
              type="text"
              value={profile.sogni.negative_prompt}
              onChange={(e) =>
                onChange({
                  ...profile,
                  sogni: { ...profile.sogni, negative_prompt: e.target.value },
                })
              }
              className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 font-mono text-xs text-[#ECEAE4]"
            />
          </label>
        </div>
      )}

      {portedBackend && portedCfg && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!linked && (
              <label className="block">
                <span className="text-xs text-[#9C988D]">Base URL</span>
                <input
                  type="url"
                  value={portedCfg.base_url}
                  onChange={(e) => updatePorted({ base_url: e.target.value })}
                  placeholder={defaultPortedConfig(portedBackend).base_url}
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                />
              </label>
            )}
            {!linked && (
              <label className="block">
                <span className="text-xs text-[#9C988D]">
                  {portedBackend === 'sdnext' ? 'Login (user:pass, optional)' : 'API Key'}
                </span>
                <input
                  type="password"
                  value={portedCfg.api_key}
                  onChange={(e) => updatePorted({ api_key: e.target.value })}
                  placeholder={portedBackend === 'sdnext' ? 'user:pass (optional)' : 'Paste API key…'}
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                />
              </label>
            )}
            {portedBackend === 'cloudflare' && !linked && (
              <label className="block sm:col-span-2">
                <span className="text-xs text-[#9C988D]">Account ID</span>
                <input
                  type="text"
                  value={portedCfg.account_id ?? ''}
                  onChange={(e) => updatePorted({ account_id: e.target.value })}
                  placeholder="32-character account ID"
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                />
                <span className="mt-1 block text-[11px] text-[#706D64]">
                  Or use the full https://api.cloudflare.com/client/v4/accounts/&lt;id&gt; URL as the base URL instead.
                </span>
              </label>
            )}
            <label className="block">
              <span className="flex items-center justify-between text-xs text-[#9C988D]">
                Model
                <button
                  type="button"
                  disabled={fetchingModels}
                  onClick={handleFetchModels}
                  className="inline-flex items-center gap-1 text-[11px] text-[#D99B3E] hover:underline disabled:opacity-50"
                >
                  {fetchingModels ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Fetch
                </button>
              </span>
              <ModelCombobox
                value={portedCfg.model}
                onChange={(v) => updatePorted({ model: v })}
                options={fetchedModels[portedBackend] ?? []}
                placeholder="Model name"
                ariaLabel={`${portedBackend} model`}
              />
            </label>
          </div>

          <div className={PORTED_CAPABILITIES[portedBackend].steps ? 'grid grid-cols-3 gap-2.5' : 'grid grid-cols-2 gap-2.5'}>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Width</span>
              <input
                type="number"
                step={64}
                value={portedCfg.width}
                onChange={(e) => updatePorted({ width: Number(e.target.value) || 1024 })}
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[#9C988D]">Height</span>
              <input
                type="number"
                step={64}
                value={portedCfg.height}
                onChange={(e) => updatePorted({ height: Number(e.target.value) || 1024 })}
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
              />
            </label>
            {PORTED_CAPABILITIES[portedBackend].steps && (
              <label className="block">
                <span className="text-xs text-[#9C988D]">Steps (empty = provider default)</span>
                <input
                  type="number"
                  min={1}
                  value={portedCfg.steps ?? ''}
                  placeholder="default"
                  onChange={(e) =>
                    updatePorted({ steps: e.target.value ? Math.max(1, Number(e.target.value) || 1) : undefined })
                  }
                  className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-xs text-[#ECEAE4] tabular-nums"
                />
              </label>
            )}
          </div>

          {PORTED_CAPABILITIES[portedBackend].negative && (
            <label className="block">
              <span className="text-xs text-[#9C988D]">Negative Prompt</span>
              <input
                type="text"
                value={portedCfg.negative_prompt}
                onChange={(e) => updatePorted({ negative_prompt: e.target.value })}
                className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 font-mono text-xs text-[#ECEAE4]"
              />
            </label>
          )}

          <p className="text-[11px] leading-relaxed text-[#706D64]">
            {PORTED_HINTS[portedBackend].hint}{' '}
            {PORTED_HINTS[portedBackend].keyUrl && (
              <a
                href={PORTED_HINTS[portedBackend].keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#D99B3E] hover:underline"
              >
                Get a key
              </a>
            )}
          </p>
        </div>
      )}

      <label className="block border-t border-[#23232B] pt-3">
        <span className="text-xs font-medium text-[#CFCBC0]">
          Scene Prompt Extractor Instructions
        </span>
        <textarea
          rows={3}
          value={profile.prompt_extractor_instructions}
          onChange={(e) =>
            onChange({ ...profile, prompt_extractor_instructions: e.target.value })
          }
          className="mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] p-2.5 text-xs leading-relaxed text-[#ECEAE4]"
        />
      </label>
    </div>
  );
}
