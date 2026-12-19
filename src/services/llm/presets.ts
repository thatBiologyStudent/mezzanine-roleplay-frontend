import type {
  AppSettings,
  ArtStyle,
  ChatSession,
  ImageBackendType,
  ImageConnection,
  ImageProfileConfig,
  PortedImageBackend,
  PortedImageConfig,
  SavedImageModel,
  SavedTextModel,
  SamplingParams,
  StoryCard,
  TextConnection,
  TextProviderConfig,
  TextProviderPresetId,
  TextTask,
} from '../../types';

export type TextProviderPresetGroup =
  | 'Cloud'
  | 'Aggregators & subscriptions'
  | 'Free'
  | 'Local'
  | 'Other';

/** Display order for grouped pickers. */
export const TEXT_PRESET_GROUP_ORDER: TextProviderPresetGroup[] = [
  'Cloud',
  'Aggregators & subscriptions',
  'Free',
  'Local',
  'Other',
];

export interface TextProviderPresetMeta {
  id: TextProviderPresetId;
  label: string;
  baseUrl: string;
  description: string;
  requiresKey: boolean;
  group?: TextProviderPresetGroup;
  /** Where to create an API key. */
  keyUrl?: string;
  /** Extra provider-specific hint shown under the picker. */
  note?: string;
}

/**
 * Presets only pre-fill the form: everything stays editable. The first six are
 * Mezzanine's original presets (ids, labels, URLs and descriptions unchanged, so saved
 * connections keep working); the rest come from Alembic's preset list (chat providers
 * with an OpenAI-compatible or Anthropic endpoint). Cloudflare Workers AI is left out:
 * its URL embeds the account ID and needs a dedicated field Mezzanine does not have.
 */
export const TEXT_PROVIDER_PRESETS: TextProviderPresetMeta[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    description: 'Unified routing across Claude, DeepSeek, Llama, Mistral, and more.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'nanogpt',
    label: 'NanoGPT',
    baseUrl: 'https://nano-gpt.com/api/v1',
    description: 'Pay-per-prompt access to frontier and roleplay-tuned models.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://nano-gpt.com/api',
  },
  {
    id: 'literouter',
    label: 'Literouter',
    baseUrl: 'https://api.literouter.com/v1',
    description: 'Lightweight OpenAI-compatible multi-model inference router.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://literouter.com',
  },
  {
    id: 'featherless',
    label: 'Featherless',
    baseUrl: 'https://api.featherless.ai/v1',
    description: 'Serverless hosting for thousands of open-weight & uncensored RP models.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://featherless.ai/account/api-keys',
    note: 'Very large open-model catalogue (text only). Use the search box in the model picker.',
  },
  {
    id: 'arliai',
    label: 'ArliAI',
    baseUrl: 'https://api.arliai.com/v1',
    description: 'Dedicated creative writing and roleplay model inference.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://www.arliai.com/account',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    description: 'Ollama, LM Studio, KoboldCpp, TabbyAPI, or any self-hosted endpoint.',
    requiresKey: false,
    group: 'Other',
  },
  // ---- Cloud ----
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    description: 'Frontier GPT models with the broadest model catalogue.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    baseUrl: 'https://api.anthropic.com/v1',
    description: 'Claude models; strong prose and long context for storytelling.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    note: 'Chat goes through the OpenAI-compatible endpoint; the model list uses Anthropic’s own headers.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    description: 'Google Gemini models through the OpenAI-compatible endpoint.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    description: 'Grok models from xAI.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://console.x.ai',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    description: 'Mistral models, including large open-weight releases.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://console.mistral.ai/api-keys',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    description: 'DeepSeek models; strong value for long-form writing.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    description: 'Very fast inference for open models on dedicated hardware.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'together',
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    description: 'Hosted open models with per-model pricing.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://api.together.ai/settings/api-keys',
  },
  {
    id: 'deepinfra',
    label: 'DeepInfra',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    description: 'Low-cost hosted open models, OpenAI-compatible.',
    requiresKey: true,
    group: 'Cloud',
    keyUrl: 'https://deepinfra.com/dash/api_keys',
  },
  // ---- Aggregators & subscriptions ----
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    description: 'OpenCode’s curated model subscription (Zen Go).',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://opencode.ai/auth',
  },
  {
    id: 'commandcode',
    label: 'Command Code',
    baseUrl: 'https://api.commandcode.ai/provider/v1',
    description: 'Command Code’s provider-plan models.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://commandcode.ai',
    note: 'Requires the Provider plan.',
  },
  {
    id: 'chutes',
    label: 'Chutes',
    baseUrl: 'https://llm.chutes.ai/v1',
    description: 'Community GPU cloud with many open models.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://chutes.ai/app/api',
  },
  {
    id: 'requesty',
    label: 'Requesty',
    baseUrl: 'https://router.requesty.ai/v1',
    description: 'Router across many providers with one key.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://app.requesty.ai/api-keys',
  },
  {
    id: 'sogni',
    label: 'Sogni AI',
    baseUrl: 'https://api.sogni.ai',
    description: 'Decentralised GPU network paid with Spark tokens or a subscription.',
    requiresKey: true,
    group: 'Aggregators & subscriptions',
    keyUrl: 'https://dashboard.sogni.ai/api-keys',
    note: 'Text models are included in Unlimited plans; create a developer key (sogni_dev_…) with a spending limit.',
  },
  // ---- Free ----
  {
    id: 'nvidia',
    label: 'NVIDIA NIM (build.nvidia.com)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    description: 'Large open models (Llama, Qwen, DeepSeek, Mistral, …) with a free tier.',
    requiresKey: true,
    group: 'Free',
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
    note: 'Free with an NVIDIA Developer account (trial terms): about 40 requests per minute across all models.',
  },
  // ---- Local ----
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    description: 'Runs models on this computer; no API key needed.',
    requiresKey: false,
    group: 'Local',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    description: 'Local model server with a built-in UI; no API key needed.',
    requiresKey: false,
    group: 'Local',
  },
];

export function getPresetMeta(id: TextProviderPresetId): TextProviderPresetMeta {
  return TEXT_PROVIDER_PRESETS.find((p) => p.id === id) ?? TEXT_PROVIDER_PRESETS[0];
}

export function isEffectiveSpicyMode(
  settings: Partial<Pick<AppSettings, 'global_spicy_mode'>>,
  chat?: Partial<Pick<ChatSession, 'spicy_override'>> | null
): boolean {
  const override = chat?.spicy_override ?? 'inherit';
  if (!chat || override === 'inherit') {
    return settings.global_spicy_mode ?? false;
  }
  return override === 'on';
}

export function resolveActiveSampling(
  settings: AppSettings,
  spicyActive: boolean
): SamplingParams {
  if (spicyActive) {
    return settings.spicy_text_profile.sampling;
  }
  const active = settings.sampling_profiles.find(
    (p) => p.id === settings.active_sampling_profile_id
  );
  return active?.params ?? settings.sampling_profiles[0].params;
}

type ChatModelPick = Pick<ChatSession, 'text_model_id' | 'image_model_id'> | null | undefined;

export function findSavedTextModel(settings: AppSettings, id?: string): SavedTextModel | undefined {
  return id ? settings.saved_text_models?.find((m) => m.id === id) : undefined;
}

export function findSavedImageModel(settings: AppSettings, id?: string): SavedImageModel | undefined {
  return id ? settings.saved_image_models?.find((m) => m.id === id) : undefined;
}

export function normalizeBase(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

export function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * An empty API key borrows the key of any other configured connection to the same
 * provider URL (main, spicy, utility, or a saved model). Keys never cross providers.
 */
export function findKeyForBase(settings: AppSettings, baseUrl: string): string {
  const target = normalizeBase(baseUrl);
  if (!target) return '';
  const candidates: Array<{ base_url: string; api_key: string }> = [
    ...(settings.text_connections ?? []),
    settings.text_provider,
    settings.spicy_text_profile.provider,
    ...(settings.utility_model.use_main_provider ? [] : [settings.utility_model]),
    ...(settings.saved_text_models ?? []),
  ];
  return candidates.find((c) => c.api_key.trim() && normalizeBase(c.base_url) === target)?.api_key ?? '';
}

function withInheritedKey<T extends { base_url: string; api_key: string }>(settings: AppSettings, conn: T): T {
  return conn.api_key.trim() ? conn : { ...conn, api_key: findKeyForBase(settings, conn.base_url) };
}

type Linkable = { connection_id?: string; preset: TextProviderPresetId; base_url: string; api_key: string };

/**
 * For settings saved before connections existed: one connection per distinct URL + key among
 * the primary and spicy providers and the saved models, each linked to its connection. Ids
 * are derived from the URL, so two devices doing this on their own end up with the same ids.
 */
export function deriveTextConnections<
  S extends { text_provider: Linkable; spicy_text_profile: { provider: Linkable }; saved_text_models: Linkable[] },
>(settings: S, existing: TextConnection[] = []): S & { text_connections: TextConnection[] } {
  // Anything with its own URL and key (typed in directly) joins a matching connection or gets a
  // new one, so every account shows up under Connections where it can be edited or removed.
  const conns: TextConnection[] = existing.map((c) => ({ ...c }));
  const link = <T extends Linkable>(item: T): T => {
    const base = item.base_url?.trim();
    if (!base || item.connection_id) return item;
    const norm = normalizeBase(base);
    const key = item.api_key?.trim() ?? '';
    const sameUrl = conns.filter((c) => normalizeBase(c.base_url) === norm);
    let conn = sameUrl.find((c) => !key || !c.api_key || c.api_key === key);
    if (conn && key && !conn.api_key) conn.api_key = key;
    if (!conn) {
      let n = sameUrl.length;
      const host = hostLabel(base).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
      const name = item.preset === 'custom' ? hostLabel(base) : getPresetMeta(item.preset).label;
      while (conns.some((c) => c.id === `conn-${host}${n > 0 ? `-${n + 1}` : ''}`)) n++;
      conn = {
        id: `conn-${host}${n > 0 ? `-${n + 1}` : ''}`,
        name: n > 0 ? `${name} ${n + 1}` : name,
        preset: item.preset,
        base_url: base,
        api_key: key,
      };
      conns.push(conn);
    }
    return { ...item, connection_id: conn.id };
  };
  const text_provider = link(settings.text_provider);
  const spicyProvider = link(settings.spicy_text_profile.provider);
  const saved_text_models = settings.saved_text_models.map(link);
  return {
    ...settings,
    text_provider,
    spicy_text_profile: { ...settings.spicy_text_profile, provider: spicyProvider },
    saved_text_models,
    text_connections: conns,
  };
}

/**
 * The old "Primary Narrative Provider" becomes a saved model set as the Chat default, so the
 * Default Models page is the one place the chat model is chosen.
 */
export function adoptPrimaryProvider(settings: AppSettings): AppSettings {
  const p = settings.text_provider;
  if (settings.task_models?.chat || !p.model.trim()) return settings;
  const match = settings.saved_text_models.find(
    (m) => m.model === p.model && (p.connection_id ? m.connection_id === p.connection_id : normalizeBase(m.base_url) === normalizeBase(p.base_url))
  );
  if (match) return { ...settings, task_models: { ...settings.task_models, chat: match.id } };
  const slug = `${p.connection_id || hostLabel(p.base_url)}-${p.model}`.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const saved: SavedTextModel = {
    id: `model-${slug}`.slice(0, 80),
    label: p.model,
    connection_id: p.connection_id,
    preset: p.preset,
    base_url: p.base_url,
    api_key: p.connection_id ? '' : p.api_key,
    model: p.model,
  };
  return {
    ...settings,
    saved_text_models: [...settings.saved_text_models, saved],
    task_models: { ...settings.task_models, chat: saved.id },
  };
}

export function findConnection(settings: AppSettings, id?: string): TextConnection | undefined {
  return id ? settings.text_connections?.find((c) => c.id === id) : undefined;
}

/** URL, key and preset from the linked connection when there is one, else the item's own copies. */
export function withConnection<T extends { connection_id?: string; preset: TextProviderPresetId; base_url: string; api_key: string }>(
  settings: AppSettings,
  item: T
): T {
  const conn = findConnection(settings, item.connection_id);
  const merged = conn ? { ...item, preset: conn.preset, base_url: conn.base_url, api_key: conn.api_key } : item;
  return withInheritedKey(settings, merged);
}

function savedToProvider(settings: AppSettings, saved: SavedTextModel): TextProviderConfig {
  return withConnection(settings, {
    connection_id: saved.connection_id,
    preset: saved.preset,
    base_url: saved.base_url,
    api_key: saved.api_key,
    model: saved.model,
    available_models: [],
  });
}

export function connectionLabel(settings: AppSettings, item: { connection_id?: string; base_url: string }): string {
  return findConnection(settings, item.connection_id)?.name || hostLabel(item.base_url);
}

export function savedModelLabel(m: SavedTextModel, settings?: AppSettings): string {
  return `${m.label} · ${settings ? connectionLabel(settings, m) : hostLabel(m.base_url)}`;
}

/** Which saved model (if any) drives the chat, and the provider config it resolves to. */
function resolveChatModel(
  settings: AppSettings,
  spicyActive: boolean,
  chat?: ChatModelPick
): { provider: TextProviderConfig; saved?: SavedTextModel } {
  const picked =
    findSavedTextModel(settings, chat?.text_model_id) ??
    findSavedTextModel(settings, settings.task_models?.[spicyActive ? 'chat_spicy' : 'chat']);
  if (picked) return { provider: savedToProvider(settings, picked), saved: picked };
  if (spicyActive) {
    const spicy = withConnection(settings, settings.spicy_text_profile.provider);
    if (spicy.base_url.trim() && spicy.model.trim()) return { provider: spicy };
    // Spicy profile left blank: use the SFW chat model.
    const sfwPick = findSavedTextModel(settings, settings.task_models?.chat);
    if (sfwPick) return { provider: savedToProvider(settings, sfwPick), saved: sfwPick };
  }
  return { provider: withConnection(settings, settings.text_provider) };
}

/** Sampling with the chat model's own context / output limits applied. */
function withModelLimits(sampling: SamplingParams, saved?: SavedTextModel): SamplingParams {
  if (!saved) return sampling;
  return {
    ...sampling,
    max_tokens: saved.max_output_tokens && saved.max_output_tokens > 0 ? saved.max_output_tokens : sampling.max_tokens,
    context_budget: saved.context_length && saved.context_length > 0 ? saved.context_length : sampling.context_budget,
    ...(saved.reasoning_effort && saved.supports_reasoning !== false ? { reasoning_effort: saved.reasoning_effort } : {}),
  };
}

/**
 * Resolve the text provider for a chat: the chat's own pick, then the Default Models
 * choice, then the provider fields. Sampling and the spicy appendix follow SFW / Spicy mode.
 */
export function resolveActiveTextProvider(
  settings: AppSettings,
  spicyActive: boolean,
  chat?: ChatModelPick
): {
  provider: TextProviderConfig;
  sampling: SamplingParams;
  spicyAppendix: string;
  savedModel?: SavedTextModel;
} {
  const { provider, saved } = resolveChatModel(settings, spicyActive, chat);
  const baseSampling = spicyActive ? settings.spicy_text_profile.sampling : resolveActiveSampling(settings, false);
  return {
    provider,
    sampling: withModelLimits(baseSampling, saved),
    spicyAppendix: spicyActive ? settings.spicy_text_profile.system_appendix : '',
    savedModel: saved,
  };
}

export interface ResolvedTextModel {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Human-readable "model · host" for error messages and pickers. */
  label: string;
  /** Output cap for this model, when known. */
  maxOutputTokens?: number;
}

function fromSaved(settings: AppSettings, saved: SavedTextModel): ResolvedTextModel {
  const p = savedToProvider(settings, saved);
  return {
    baseUrl: p.base_url,
    apiKey: p.api_key,
    model: p.model,
    label: savedModelLabel(saved, settings),
    maxOutputTokens: saved.max_output_tokens,
  };
}

/**
 * Resolve the model for a helper task (memory/summary, creation wizard, lorebook writer,
 * scene image prompts). Order: an explicit override, the task's Default Model, the
 * Utility default, the legacy utility connection, then the chat model.
 */
export function resolveTaskTextModel(
  settings: AppSettings,
  task: Exclude<TextTask, 'chat' | 'chat_spicy'>,
  spicyActive: boolean,
  chat?: ChatModelPick,
  overrideId?: string
): ResolvedTextModel {
  const pick =
    findSavedTextModel(settings, overrideId) ??
    findSavedTextModel(settings, settings.task_models?.[task]) ??
    (task !== 'utility' ? findSavedTextModel(settings, settings.task_models?.utility) : undefined);
  if (pick) return fromSaved(settings, pick);

  const main = resolveChatModel(settings, spicyActive, chat);
  const mainProvider = main.provider;
  if (settings.utility_model.enabled) {
    const conn = settings.utility_model.use_main_provider
      ? { base_url: mainProvider.base_url, api_key: mainProvider.api_key }
      : withInheritedKey(settings, {
          base_url: settings.utility_model.base_url || mainProvider.base_url,
          api_key: settings.utility_model.api_key || (settings.utility_model.base_url ? '' : mainProvider.api_key),
        });
    const model = settings.utility_model.model || mainProvider.model;
    return { baseUrl: conn.base_url, apiKey: conn.api_key, model, label: `${model} · ${hostLabel(conn.base_url)}` };
  }
  if (main.saved) return fromSaved(settings, main.saved);
  return {
    baseUrl: mainProvider.base_url,
    apiKey: mainProvider.api_key,
    model: mainProvider.model,
    label: `${mainProvider.model} · ${hostLabel(mainProvider.base_url)}`,
  };
}

/** Back-compat wrapper: the memory/summary model. */
export function resolveUtilityTextProvider(
  settings: AppSettings,
  spicyActive: boolean,
  chat?: ChatModelPick
): ResolvedTextModel {
  return resolveTaskTextModel(settings, 'utility', spicyActive, chat);
}

/** Apply a model id to the matching field of an image profile backend. */
export function withImageModel(
  profile: ImageProfileConfig,
  backend: ImageBackendType,
  model: string
): ImageProfileConfig {
  switch (backend) {
    case 'openai':
      return { ...profile, backend, openai: { ...profile.openai, model } };
    case 'a1111':
      return { ...profile, backend, a1111: { ...profile.a1111, checkpoint: model } };
    case 'comfyui':
      return { ...profile, backend, comfyui: { ...profile.comfyui, checkpoint: model } };
    case 'sogni':
      return { ...profile, backend, sogni: { ...profile.sogni, model } };
    default:
      if (isPortedImageBackend(backend)) {
        const cfg = { ...defaultPortedConfig(backend), ...profile.ported?.[backend], model };
        return { ...profile, backend, ported: { ...profile.ported, [backend]: cfg } };
      }
      return profile;
  }
}

/**
 * Apply a requested width/height to the active backend's config where the backend has
 * dimensions (a1111, sogni, ported: width/height; openai: size "WxH"). ComfyUI ignores it:
 * its workflow fixes the dimensions. Used by the addon host's images.generate.
 */
export function withImageSize(
  profile: ImageProfileConfig,
  width: number,
  height: number
): ImageProfileConfig {
  switch (profile.backend) {
    case 'openai':
      return { ...profile, openai: { ...profile.openai, size: `${width}x${height}` } };
    case 'a1111':
      return { ...profile, a1111: { ...profile.a1111, width, height } };
    case 'sogni':
      return { ...profile, sogni: { ...profile.sogni, width, height } };
    case 'comfyui':
      return profile;
    default:
      if (isPortedImageBackend(profile.backend)) {
        const cfg = {
          ...defaultPortedConfig(profile.backend),
          ...profile.ported?.[profile.backend],
          width,
          height,
        };
        return { ...profile, ported: { ...profile.ported, [profile.backend]: cfg } };
      }
      return profile;
  }
}

export function getImageProfileModel(profile: ImageProfileConfig): string {
  switch (profile.backend) {
    case 'openai':
      return profile.openai.model;
    case 'a1111':
      return profile.a1111.checkpoint;
    case 'comfyui':
      return profile.comfyui.checkpoint ?? '';
    case 'sogni':
      return profile.sogni.model;
    default:
      if (isPortedImageBackend(profile.backend)) {
        return profile.ported?.[profile.backend]?.model ?? '';
      }
      return '';
  }
}

export function resolveActiveImageProfile(
  settings: AppSettings,
  spicyActive: boolean,
  chat?: ChatModelPick
): ImageProfileConfig {
  const profile = spicyActive ? settings.spicy_image_profile : settings.image_profile;
  const base = withImageConnection(profile, profile.backend, findImageConnection(settings, profile.connection_id));
  const picked =
    findSavedImageModel(settings, chat?.image_model_id) ??
    findSavedImageModel(settings, settings.task_models?.[spicyActive ? 'image_spicy' : 'image']);
  if (!picked) return base;
  const withModel = withImageModel(base, picked.backend, picked.model);
  return withImageConnection(withModel, picked.backend, findImageConnection(settings, picked.connection_id));
}

export const IMAGE_BACKEND_LABELS: Record<ImageBackendType, string> = {
  openai: 'OpenAI-Compatible',
  a1111: 'A1111 / Forge',
  comfyui: 'ComfyUI',
  sogni: 'Sogni',
  cloudflare: 'Cloudflare Workers AI',
  nvidia: 'NVIDIA',
  civitai: 'Civitai',
  gemini: 'Google Gemini / Imagen',
  chat_image: 'Chat model images',
  sdnext: 'SD.Next',
};

/** The backends ported from Alembic (text-to-image only; OpenArt needs an OAuth/MCP port first). */
export const PORTED_IMAGE_BACKENDS: PortedImageBackend[] = ['cloudflare', 'nvidia', 'civitai', 'gemini', 'chat_image', 'sdnext'];

export function isPortedImageBackend(backend: ImageBackendType): backend is PortedImageBackend {
  return (PORTED_IMAGE_BACKENDS as string[]).includes(backend);
}

/** Default settings for a ported backend; base URLs from Alembic's presets.ts. */
export function defaultPortedConfig(backend: PortedImageBackend): PortedImageConfig {
  const base: PortedImageConfig = {
    base_url: '',
    api_key: '',
    model: '',
    width: 1024,
    height: 1024,
    negative_prompt: '',
  };
  switch (backend) {
    case 'cloudflare':
      // The account id completes this URL; a full .../accounts/<id> base_url works too.
      return { ...base, base_url: 'https://api.cloudflare.com/client/v4/accounts' };
    case 'nvidia':
      return { ...base, base_url: 'https://ai.api.nvidia.com/v1' };
    case 'civitai':
      return { ...base, base_url: 'https://orchestration.civitai.com' };
    case 'gemini':
      return { ...base, base_url: 'https://generativelanguage.googleapis.com' };
    case 'chat_image':
      return { ...base, base_url: 'https://openrouter.ai/api/v1' };
    case 'sdnext':
      return { ...base, base_url: 'http://127.0.0.1:7860' };
  }
}

/**
 * The art style for a chat's images: the chat's own pick, else the card's, else the global
 * default. Returns undefined for 'none' / unknown ids, meaning no style is injected.
 */
export function resolveChatArtStyle(
  settings: AppSettings,
  chat?: Pick<ChatSession, 'art_style_id'> | null,
  card?: Pick<StoryCard, 'art_style_id'> | null
): ArtStyle | undefined {
  const id = chat?.art_style_id || card?.art_style_id || settings.advanced.default_art_style_id || 'none';
  if (id === 'none') return undefined;
  return settings.art_styles.find((s) => s.id === id);
}

/** The art style for a card's own portraits; unset card falls back to the global default. */
export function resolveCardArtStyle(
  settings: AppSettings,
  card?: Pick<StoryCard, 'art_style_id'> | null
): ArtStyle | undefined {
  return resolveChatArtStyle(settings, null, card);
}

/** Whether a backend takes a key (OpenAI-compatible key, Sogni token); local ones do not. */
export function imageBackendUsesKey(backend: ImageBackendType): boolean {
  return backend !== 'a1111' && backend !== 'comfyui' && backend !== 'sdnext';
}

/** URL and key from an image profile's own fields for one backend. */
export function imageBackendAccess(profile: ImageProfileConfig, backend: ImageBackendType): { base_url: string; api_key: string } {
  switch (backend) {
    case 'openai':
      return { base_url: profile.openai.base_url, api_key: profile.openai.api_key };
    case 'sogni':
      return { base_url: profile.sogni.base_url, api_key: profile.sogni.bearer_token };
    case 'a1111':
      return { base_url: profile.a1111.base_url, api_key: '' };
    case 'comfyui':
      return { base_url: profile.comfyui.base_url, api_key: '' };
    default:
      if (isPortedImageBackend(backend)) {
        const cfg = { ...defaultPortedConfig(backend), ...profile.ported?.[backend] };
        return { base_url: cfg.base_url, api_key: cfg.api_key };
      }
      return { base_url: '', api_key: '' };
  }
}

/** The profile with a connection's URL and key put into that backend's fields. */
export function withImageConnection(
  profile: ImageProfileConfig,
  backend: ImageBackendType,
  conn: ImageConnection | undefined
): ImageProfileConfig {
  if (!conn || conn.backend !== backend) return profile;
  switch (backend) {
    case 'openai':
      return { ...profile, openai: { ...profile.openai, base_url: conn.base_url, api_key: conn.api_key } };
    case 'sogni':
      return { ...profile, sogni: { ...profile.sogni, base_url: conn.base_url, bearer_token: conn.api_key } };
    case 'a1111':
      return { ...profile, a1111: { ...profile.a1111, base_url: conn.base_url } };
    case 'comfyui':
      return { ...profile, comfyui: { ...profile.comfyui, base_url: conn.base_url } };
    default:
      if (isPortedImageBackend(backend)) {
        const cfg = { ...defaultPortedConfig(backend), ...profile.ported?.[backend], base_url: conn.base_url, api_key: conn.api_key };
        return { ...profile, ported: { ...profile.ported, [backend]: cfg } };
      }
      return profile;
  }
}

export function findImageConnection(settings: AppSettings, id?: string): ImageConnection | undefined {
  return id ? settings.image_connections?.find((c) => c.id === id) : undefined;
}

export function imageConnectionLabel(settings: AppSettings, m: SavedImageModel): string {
  return findImageConnection(settings, m.connection_id)?.name || IMAGE_BACKEND_LABELS[m.backend];
}

/**
 * Like text connections: URLs and keys typed into the image profiles become connections (or join
 * a matching one), and saved image models without one run on their profile's connection.
 */
export function deriveImageConnections(settings: AppSettings, existing: ImageConnection[] = []): AppSettings {
  const conns: ImageConnection[] = existing.map((c) => ({ ...c }));
  const adopt = (backend: ImageBackendType, access: { base_url: string; api_key: string }): string | undefined => {
    const base = access.base_url?.trim();
    if (!base) return undefined;
    const key = access.api_key?.trim() ?? '';
    const sameUrl = conns.filter((c) => c.backend === backend && normalizeBase(c.base_url) === normalizeBase(base));
    let conn = sameUrl.find((c) => !key || !c.api_key || c.api_key === key);
    if (conn && key && !conn.api_key) conn.api_key = key;
    if (!conn) {
      const host = hostLabel(base).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
      let n = sameUrl.length;
      while (conns.some((c) => c.id === `img-${backend}-${host}${n > 0 ? `-${n + 1}` : ''}`)) n++;
      const sameBackend = conns.filter((c) => c.backend === backend).length;
      conn = {
        id: `img-${backend}-${host}${n > 0 ? `-${n + 1}` : ''}`,
        name: sameBackend > 0 ? `${IMAGE_BACKEND_LABELS[backend]} ${sameBackend + 1}` : IMAGE_BACKEND_LABELS[backend],
        backend,
        base_url: base,
        api_key: key,
      };
      conns.push(conn);
    }
    return conn.id;
  };
  const linkProfile = (profile: ImageProfileConfig): ImageProfileConfig => {
    const current = conns.find((c) => c.id === profile.connection_id);
    if (current && current.backend === profile.backend) return profile;
    const id = adopt(profile.backend, imageBackendAccess(profile, profile.backend));
    return id ? { ...profile, connection_id: id } : profile;
  };
  const image_profile = linkProfile(settings.image_profile);
  const spicy_image_profile = linkProfile(settings.spicy_image_profile);
  const saved_image_models = settings.saved_image_models.map((m) => {
    if (m.connection_id && conns.some((c) => c.id === m.connection_id)) return m;
    const fromProfile = [image_profile, spicy_image_profile].find((p) => p.backend === m.backend && p.connection_id)?.connection_id;
    const id = fromProfile ?? adopt(m.backend, imageBackendAccess(settings.image_profile, m.backend));
    return id ? { ...m, connection_id: id } : m;
  });
  return { ...settings, image_profile, spicy_image_profile, saved_image_models, image_connections: conns };
}
