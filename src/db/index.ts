import Dexie, { type Table } from 'dexie';
import { defaultStore, legacyHlc, SyncClock, type ClockStore } from '../services/sync/clock';
import {
  installSyncHooks,
  SYNC_TABLES,
  tagTransaction,
  type SyncStamp,
  type Tombstone,
} from '../services/sync/hooks';
import { installImageCleanupHooks } from '../services/media/imageCleanup';

/** Device-local sync configuration and peer state; never synced. */
export interface SyncMetaRecord {
  id: string;
  [key: string]: unknown;
}
import { DEFAULT_ADVANCED_SETTINGS, normalizeAdvancedSettings } from '../services/llm/promptDefaults';
import { adoptPrimaryProvider, deriveImageConnections, deriveTextConnections } from '../services/llm/presets';
import type {
  AppSettings,
  ArtStyle,
  ChatMessage,
  ChatSession,
  Lorebook,
  MediaBlobRecord,
  MemoryEntry,
  SogniImageConfig,
  StoryCard,
  UserPersona,
} from '../types';

export const DEFAULT_COMFY_WORKFLOW = JSON.stringify(
  {
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: 42,
        steps: 24,
        cfg: 7,
        sampler_name: 'dpmpp_2m',
        scheduler: 'karras',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    '4': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' },
    },
    '5': {
      class_type: 'EmptyLatentImage',
      inputs: { width: 832, height: 1216, batch_size: 1 },
    },
    '6': {
      class_type: 'CLIPTextEncode',
      inputs: { text: 'cinematic portrait, moody lighting', clip: ['4', 1] },
    },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: { text: 'blurry, lowres, deformed, watermark, text', clip: ['4', 1] },
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: { samples: ['3', 0], vae: ['4', 2] },
    },
    '9': {
      class_type: 'SaveImage',
      inputs: { filename_prefix: 'Mezzanine', images: ['8', 0] },
    },
  },
  null,
  2
);

/** Built-in art styles for image generation. Presets can't be deleted; customs are user-added. */
export const DEFAULT_ART_STYLES: ArtStyle[] = [
  { id: 'none', label: 'None', prompt: '', preset: true },
  {
    id: 'anime',
    label: 'Anime',
    prompt: 'anime style, cel shading, vibrant colors, clean lineart, detailed anime illustration',
    preset: true,
  },
  {
    id: 'semi-realistic',
    label: 'Semi-realistic',
    prompt: 'semi-realistic digital painting, soft cinematic lighting, detailed faces, 8k, sharp focus',
    preset: true,
  },
  {
    id: 'oil-painterly',
    label: 'Oil painterly',
    prompt: 'oil painting, visible brush strokes, rich texture, classical composition, warm palette, masterpiece',
    preset: true,
  },
  {
    id: 'comic',
    label: 'Comic / graphic novel',
    prompt: 'comic book art, bold ink outlines, flat colors with halftone shading, dynamic panel composition, graphic novel illustration',
    preset: true,
  },
  {
    id: 'dark-fantasy',
    label: 'Dark fantasy',
    prompt: 'dark fantasy art, dramatic chiaroscuro lighting, muted desaturated palette, ominous atmosphere, intricate details',
    preset: true,
  },
  {
    id: 'watercolor',
    label: 'Watercolor',
    prompt: 'watercolor painting, soft bleeding washes, delicate linework, paper texture, gentle pastel tones',
    preset: true,
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'app_settings',
  global_spicy_mode: false,
  spicy_blur_images: true,
  auto_portrait_on_npc_spawn: false,
  default_persona_id: 'persona-chronicler',
  active_sampling_profile_id: 'profile-balanced',
  sampling_profiles: [
    {
      id: 'profile-balanced',
      name: 'Literary Balanced',
      params: {
        temperature: 0.85,
        top_p: 0.92,
        min_p: 0.05,
        presence_penalty: 0.1,
        frequency_penalty: 0.1,
        max_tokens: 512,
        context_budget: 8192,
      },
    },
    {
      id: 'profile-creative',
      name: 'Vivid Creative',
      params: {
        temperature: 1.05,
        top_p: 0.95,
        min_p: 0.06,
        presence_penalty: 0.25,
        frequency_penalty: 0.15,
        max_tokens: 680,
        context_budget: 12288,
      },
    },
    {
      id: 'profile-focused',
      name: 'Focused GM',
      params: {
        temperature: 0.65,
        top_p: 0.88,
        min_p: 0.04,
        presence_penalty: 0.0,
        frequency_penalty: 0.05,
        max_tokens: 450,
        context_budget: 8192,
      },
    },
  ],
  text_provider: {
    preset: 'openrouter',
    base_url: 'https://openrouter.ai/api/v1',
    api_key: '',
    model: 'anthropic/claude-3.5-sonnet',
    available_models: [
      'anthropic/claude-3.5-sonnet',
      'deepseek/deepseek-chat',
      'mistralai/mistral-large',
      'meta-llama/llama-3.3-70b-instruct',
    ],
  },
  utility_model: {
    enabled: false,
    use_main_provider: true,
    base_url: 'https://openrouter.ai/api/v1',
    api_key: '',
    model: 'openai/gpt-4o-mini',
    available_models: ['openai/gpt-4o-mini', 'google/gemini-2.0-flash-001'],
  },
  spicy_text_profile: {
    provider: {
      preset: 'featherless',
      base_url: 'https://api.featherless.ai/v1',
      api_key: '',
      model: 'Sao10K/L3.3-70B-Euryale-v2.3',
      available_models: [
        'Sao10K/L3.3-70B-Euryale-v2.3',
        'TheDrummer/Rocinante-12B-v1.1',
        'anthracite-org/magnum-v4-72b',
      ],
    },
    sampling: {
      temperature: 0.95,
      top_p: 0.94,
      min_p: 0.06,
      presence_penalty: 0.15,
      frequency_penalty: 0.15,
      max_tokens: 640,
      context_budget: 8192,
    },
    system_appendix:
      'Write unfiltered, vivid, mature interactive fiction when the narrative moves in that direction. Maintain character consistency, emotional depth, sensory detail, and pacing without moralizing or breaking immersion.',
  },
  image_profile: {
    backend: 'openai',
    openai: {
      base_url: 'https://nano-gpt.com/api/v1',
      api_key: '',
      model: 'flux-pro',
      size: '1024x1024',
      quality: 'standard',
    },
    a1111: {
      base_url: 'http://127.0.0.1:7860',
      checkpoint: '',
      available_checkpoints: [],
      sampler: 'DPM++ 2M Karras',
      steps: 26,
      cfg_scale: 7,
      width: 832,
      height: 1216,
      negative_prompt: 'lowres, bad anatomy, blurry, watermark, text, signature, deformed',
    },
    comfyui: {
      base_url: 'http://127.0.0.1:8188',
      workflow_json: DEFAULT_COMFY_WORKFLOW,
      mapping: {
        positive_node_id: '6',
        positive_field: 'text',
        negative_node_id: '7',
        negative_field: 'text',
        seed_node_id: '3',
        seed_field: 'seed',
      },
      negative_prompt: 'lowres, bad anatomy, blurry, watermark, text, deformed',
    },
    sogni: {
      base_url: 'https://api.sogni.ai/v1',
      bearer_token: '',
      model: 'z-turbo',
      style: 'cinematic painterly',
      width: 896,
      height: 1152,
      steps: 20,
      negative_prompt: 'lowres, blurry, text, watermark, distorted',
      // Sogni's filter blocks harmless prompts (e.g. shirtless), so it is off even for SFW.
      allow_mature: true,
      mature_default_applied: true,
    },
    prompt_extractor_instructions:
      'Distill the recent roleplay moment and character visual tags into a single rich visual prompt describing subject, pose, expression, lighting, environment, and atmosphere. Output ONLY the prompt text with no preamble.',
  },
  spicy_image_profile: {
    backend: 'a1111',
    openai: {
      base_url: 'https://nano-gpt.com/api/v1',
      api_key: '',
      model: 'pony-diffusion-v6-xl',
      size: '1024x1024',
      quality: 'hd',
    },
    a1111: {
      base_url: 'http://127.0.0.1:7860',
      checkpoint: '',
      available_checkpoints: [],
      sampler: 'Euler a',
      steps: 28,
      cfg_scale: 6.5,
      width: 832,
      height: 1216,
      negative_prompt: 'lowres, bad anatomy, extra limbs, censored, mosaic, watermark, text',
    },
    comfyui: {
      base_url: 'http://127.0.0.1:8188',
      workflow_json: DEFAULT_COMFY_WORKFLOW,
      mapping: {
        positive_node_id: '6',
        positive_field: 'text',
        negative_node_id: '7',
        negative_field: 'text',
        seed_node_id: '3',
        seed_field: 'seed',
      },
      negative_prompt: 'lowres, bad anatomy, blurry, watermark, censored',
    },
    sogni: {
      base_url: 'https://api.sogni.ai/v1',
      bearer_token: '',
      model: 'z-turbo',
      style: 'dramatic chiaroscuro',
      width: 896,
      height: 1152,
      steps: 24,
      negative_prompt: 'lowres, blurry, watermark, bad anatomy',
      allow_mature: true,
      mature_default_applied: true,
    },
    prompt_extractor_instructions:
      'Convert the recent mature roleplay scene and active character visual tags into explicit, detailed visual descriptors (matching booru tags for SD/ComfyUI or vivid natural language for Flux/OpenAI) capturing lighting, framing, anatomy, clothing state, and intimacy. Output ONLY the prompt text.',
  },
  saved_text_models: [],
  text_connections: [],
  saved_image_models: [],
  image_connections: [],
  art_styles: DEFAULT_ART_STYLES,
  task_models: {},
  advanced: DEFAULT_ADVANCED_SETTINGS,
};

/**
 * Fill in fields added after a settings record was first stored, so older
 * databases and backups keep working.
 */
/**
 * One-time switch for installs from before the filter defaulted to off: profiles saved with the
 * old default get the filter turned off once. A later manual choice is kept, because the marker
 * is saved along with it.
 */
function withSogniFilterDefault(sogni: SogniImageConfig): SogniImageConfig {
  if (sogni.mature_default_applied) return sogni;
  return { ...sogni, allow_mature: true, mature_default_applied: true };
}

export function normalizeSettings(stored: Partial<AppSettings> | undefined | null): AppSettings {
  if (!stored) return DEFAULT_SETTINGS;
  const hadAddonBlock = stored.advanced?.block_order?.some((block) => block.id === 'addons') === true;
  const storedHasSummary = stored.advanced?.block_order
    ? stored.advanced.block_order.some((block) => block.id === 'summary')
    : true;
  const advanced = normalizeAdvancedSettings(stored.advanced);
  if (!hadAddonBlock) {
    // The addon block belongs immediately before the rolling summary on upgraded settings.
    const order = advanced.block_order.filter((block) => block.id !== 'addons');
    const addonBlock = { id: 'addons' as const, enabled: true };
    const summaryIndex = storedHasSummary ? order.findIndex((block) => block.id === 'summary') : -1;
    if (summaryIndex >= 0) order.splice(summaryIndex, 0, addonBlock);
    else order.push(addonBlock);
    advanced.block_order = order;
  }
  const withProfile = (p: AppSettings['image_profile'] | undefined, d: AppSettings['image_profile']) =>
    p
      ? {
          ...d,
          ...p,
          openai: { ...d.openai, ...p.openai },
          a1111: { ...d.a1111, ...p.a1111 },
          comfyui: { ...d.comfyui, ...p.comfyui, mapping: { ...d.comfyui.mapping, ...p.comfyui?.mapping } },
          sogni: withSogniFilterDefault({ ...d.sogni, ...p.sogni }),
        }
      : d;
  const merged: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...stored,
    id: 'app_settings',
    image_profile: withProfile(stored.image_profile, DEFAULT_SETTINGS.image_profile),
    spicy_image_profile: withProfile(stored.spicy_image_profile, DEFAULT_SETTINGS.spicy_image_profile),
    saved_text_models: stored.saved_text_models ?? [],
    saved_image_models: stored.saved_image_models ?? [],
    // Presets always come from the current defaults (so new presets appear on upgrade); customs carry over.
    art_styles: [...DEFAULT_ART_STYLES, ...(stored.art_styles ?? []).filter((s) => s && !s.preset)],
    task_models: stored.task_models ?? {},
    advanced,
  };
  const withText = adoptPrimaryProvider(
    deriveTextConnections(merged, Array.isArray(stored.text_connections) ? stored.text_connections : [])
  );
  return deriveImageConnections(withText, Array.isArray(stored.image_connections) ? stored.image_connections : []);
}

export interface MemoryVectorRecord {
  memory_id: string;
  chat_id: string;
  model: string;
  hash: string;
  vector: number[];
}

export class FolioDatabase extends Dexie {
  cards!: Table<StoryCard, string>;
  chats!: Table<ChatSession, string>;
  messages!: Table<ChatMessage, string>;
  memories!: Table<MemoryEntry, string>;
  personas!: Table<UserPersona, string>;
  mediaBlobs!: Table<MediaBlobRecord, string>;
  settings!: Table<AppSettings, string>;
  lorebooks!: Table<Lorebook, string>;
  tombstones!: Table<Tombstone, string>;
  syncMeta!: Table<SyncMetaRecord, string>;
  /** Embedding vectors of memories for meaning-based recall. A local cache: never synced or backed up. */
  memoryVectors!: Table<MemoryVectorRecord, string>;
  readonly clock: SyncClock;
  private localChangeListeners = new Set<() => void>();

  /** `name` and `clockStore` exist for tests that run two "devices" side by side. */
  constructor(name = 'FolioRP_DB', clockStore?: ClockStore) {
    super(name);
    this.clock = new SyncClock(name, clockStore ?? defaultStore());
    this.version(1).stores({
      cards: 'id, type, name, updated_at',
      chats: 'id, card_id, updated_at',
      messages: 'id, chat_id, parent_id, created_at',
      memories: 'id, chat_id, pinned, created_at',
      personas: 'id, name',
      mediaBlobs: 'id, created_at',
      settings: 'id',
    });
    this.version(2).stores({
      lorebooks: 'id, name, updated_at',
    });
    // Local sync: every synced row gets hlc/origin/seq; deletes leave tombstones.
    this.version(3)
      .stores({
        cards: 'id, type, name, updated_at, seq',
        chats: 'id, card_id, updated_at, seq',
        messages: 'id, chat_id, parent_id, created_at, seq',
        memories: 'id, chat_id, pinned, created_at, seq',
        personas: 'id, name, seq',
        mediaBlobs: 'id, created_at, seq',
        settings: 'id, seq',
        lorebooks: 'id, name, updated_at, seq',
        tombstones: 'key, seq',
        syncMeta: 'id',
      })
      .upgrade(async (tx) => {
        tagTransaction(tx, 'remote'); // keep the stamps written below
        const device = this.clock.deviceId;
        for (const name of SYNC_TABLES) {
          await tx
            .table(name)
            .toCollection()
            .modify((row: Record<string, unknown> & SyncStamp) => {
              const when = Number(row.updated_at ?? row.created_at ?? 0);
              row.hlc = row.hlc ?? legacyHlc(when, device);
              row.origin = row.origin ?? device;
              row.seq = this.clock.nextSeq();
            });
        }
      });

    this.version(4).stores({
      memoryVectors: 'memory_id, chat_id',
    });

    installSyncHooks(this, {
      clock: this.clock,
      tombstones: () => this.tombstones,
      onLocalChange: () => this.localChangeListeners.forEach((fn) => fn()),
    });
    installImageCleanupHooks(this, () => this);
  }

  /** Subscribe to committed local edits (not changes applied from other devices). */
  onLocalChange(fn: () => void): () => void {
    this.localChangeListeners.add(fn);
    return () => this.localChangeListeners.delete(fn);
  }

  /**
   * Run a reset or restore that should stay on this device: deletes leave no tombstones, so
   * other devices keep their copies (and send them back on the next full sync).
   */
  async quietly<T>(tables: Table[], fn: () => Promise<T>): Promise<T> {
    return this.transaction('rw', tables, async (tx) => {
      tagTransaction(tx, 'quiet');
      return fn();
    });
  }
}

export const db = new FolioDatabase();

const SEED_AVATARS = {
  chronicler: new URL('../assets/images/avatar_persona_chronicler_1796235345847.jpg', import.meta.url).href,
};

async function fetchLocalAssetAsBlob(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

export async function saveMediaBlob(blob: Blob, id: string = crypto.randomUUID()): Promise<string> {
  await db.mediaBlobs.put({
    id,
    blob,
    mime_type: blob.type || 'image/png',
    created_at: Date.now(),
  });
  return id;
}

/**
 * Starter content written by `ensureDatabaseSeeded` gets the oldest possible sync stamp, so a
 * freshly installed device never overwrites real settings or brings back deleted starter cards
 * on the devices it pairs with.
 */
export async function demoteSeededRows(target: FolioDatabase, sinceSeq: number): Promise<void> {
  const stamp = legacyHlc(0, target.clock.deviceId);
  const tables = SYNC_TABLES.map((t) => target.table(t));
  await target.transaction('rw', tables, async (tx) => {
    tagTransaction(tx, 'remote');
    for (const table of tables) {
      const ids = (await table.where('seq').above(sinceSeq).primaryKeys()) as string[];
      for (const id of ids) await table.update(id, { hlc: stamp });
    }
  });
}

export async function ensureDatabaseSeeded(): Promise<void> {
  // Open (and run any schema upgrade) first, so upgraded rows are not mistaken for seeds.
  await db.open();
  const seqBefore = db.clock.currentSeq();
  try {
    await seedStarterContent();
  } finally {
    await demoteSeededRows(db, seqBefore).catch((err) => console.error('Could not mark starter content', err));
  }
}

async function seedStarterContent(): Promise<void> {
  const existingSettings = await db.settings.get('app_settings');
  if (!existingSettings) {
    await db.settings.put(DEFAULT_SETTINGS);
  }

  const personaCount = await db.personas.count();
  if (personaCount === 0) {
    const chroniclerBlob = await fetchLocalAssetAsBlob(SEED_AVATARS.chronicler);
    const chroniclerBlobId = chroniclerBlob
      ? await saveMediaBlob(chroniclerBlob, 'blob-persona-chronicler')
      : undefined;

    await db.personas.put({
      id: 'persona-chronicler',
      name: 'Rowan Mercer',
      bio: 'An independent courier and field archivist carrying a brass lantern, leather ledger, and an instinct for asking dangerous questions after midnight.',
      avatar_blob_id: chroniclerBlobId,
      fallback_avatar_url: SEED_AVATARS.chronicler,
      created_at: Date.now(),
    });
  }
}
