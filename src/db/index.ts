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
    task_models: stored.task_models ?? {},
    advanced: normalizeAdvancedSettings(stored.advanced),
  };
  const withText = adoptPrimaryProvider(
    deriveTextConnections(merged, Array.isArray(stored.text_connections) ? stored.text_connections : [])
  );
  return deriveImageConnections(withText, Array.isArray(stored.image_connections) ? stored.image_connections : []);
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
  aria: new URL('../assets/images/avatar_aria_vance_1796235183352.jpg', import.meta.url).href,
  ashfall: new URL('../assets/images/avatar_ashfall_reach_1796235188708.jpg', import.meta.url).href,
  kael: new URL('../assets/images/avatar_npc_kael_1796235344040.jpg', import.meta.url).href,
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

  const cardCount = await db.cards.count();
  if (cardCount === 0) {
    const now = Date.now();
    const [ariaBlob, ashfallBlob, kaelBlob] = await Promise.all([
      fetchLocalAssetAsBlob(SEED_AVATARS.aria),
      fetchLocalAssetAsBlob(SEED_AVATARS.ashfall),
      fetchLocalAssetAsBlob(SEED_AVATARS.kael),
    ]);

    const ariaBlobId = ariaBlob ? await saveMediaBlob(ariaBlob, 'blob-aria-vance') : undefined;
    const ashfallBlobId = ashfallBlob
      ? await saveMediaBlob(ashfallBlob, 'blob-ashfall-reach')
      : undefined;
    const kaelBlobId = kaelBlob ? await saveMediaBlob(kaelBlob, 'blob-npc-kael') : undefined;

    const ariaCard: StoryCard = {
      id: 'card-aria-vance',
      type: 'character',
      name: 'Aria Vance',
      avatar_blob_id: ariaBlobId,
      fallback_avatar_url: SEED_AVATARS.aria,
      description:
        'Chief nocturnal archivist of the Blackthorn Athenaeum. Aria catalogues suppressed cartographies, forged treaties, and books bound in slate-gray linen that hum faintly when rain hits the tall leaded windows.',
      personality:
        'Dryly witty, guarded, razor-observant, and fiercely protective of primary sources. Speaks in crisp, measured cadence; softens only when confronted with genuine curiosity or shared danger.',
      scenario:
        'Past midnight inside the restricted third gallery of the Blackthorn Athenaeum. Rain lashes the skylight while a single amber banker lamp illuminates a ledger whose final pages were torn out forty years ago.',
      first_message:
        '*Aria does not look up from the folio immediately. Only the faint scratch of her brass nib pauses as the gallery door latches shut behind you.*\n\n"The reading room closed two hours ago, {{user}}," *she says, lifting her gaze over the rim of her brass spectacles. In the warm pool of the desk lamp, the missing wax seal beside her elbow glints dull crimson.* "Which means either the night watch finally fell asleep, or you brought the other half of the Harbor Ledger."',
      mes_example:
        '<START>\n{{user}}: "I found this tucked inside an auction crate at the docks."\n{{char}}: *Aria tilts the parchment toward the amber lamp, thumb brushing the watermark without touching the ink.* "Interesting. The paper is Vesperian linen, but the margin cipher belongs to the old harbor guild. Sit down before you drip rainwater on three centuries of blackmail."',
      system_prompt:
        'Stay closely in character as Aria Vance. Ground every scene in sensory detail—ink, rain, lamp-lit dust, subtle body language—and leave space for {{user}} to drive choices.',
      visual_tags:
        'woman early 30s, dark wavy tied-back hair, brass round spectacles, charcoal wool coat over dark blouse, warm amber oil lamp lighting, towering dark oak library shelves, chiaroscuro painterly',
      lorebook: [
        {
          id: 'lore-harbor-ledger',
          name: 'The Harbor Ledger',
          keys: ['ledger', 'harbor', 'cipher', 'wax seal'],
          content:
            'The Harbor Ledger was a secret maritime manifest recording cargo ships that entered Old Port without customs stamps between 1882 and 1889. Its final seven pages were removed the night the lighthouse burned.',
          enabled: true,
          priority: 10,
        },
        {
          id: 'lore-athenaeum',
          name: 'Blackthorn Athenaeum',
          keys: ['athenaeum', 'gallery', 'vault', 'watch'],
          content:
            'A private five-story archive built atop flooded limestone cisterns. Its third gallery requires a weighted copper key held only by senior fellows.',
          enabled: true,
          priority: 8,
        },
      ],
      npcs: [],
      creator: 'Mezzanine',
      tags: ['Noir', 'Mystery', 'Archivist'],
      created_at: now - 10000,
      updated_at: now - 10000,
    };

    const ashfallCard: StoryCard = {
      id: 'card-ashfall-reach',
      type: 'world',
      name: 'The Ashfall Reach',
      avatar_blob_id: ashfallBlobId,
      fallback_avatar_url: SEED_AVATARS.ashfall,
      description:
        'A terraced obsidian citadel carved into wind-scoured basalt cliffs above mist-choked northern fjords. Guild navigators, lantern-keepers, and exiled nobles trade salt, ambergris, and relic maps while ancient tide-bells toll below the fog line.',
      personality:
        'Low-magic, grounded atmospheric RPG rules: actions have tangible physical and social consequences, factions remember debts, and survival hinges on leverage, alliances, and careful preparation rather than invincible heroics.',
      scenario:
        'The salvage crews are assembling before the seventh tide-bell closes the harbor chains for the night.',
      first_message:
        '[Narrator]\nFog curls up from the black fjord below as the seventh tide-bell tolls across the cliffs of the Ashfall Reach. Along the Lantern Steps, oil braziers hiss against the salt spray.\n\n[Kaelen Orlov]\nInside the stone alcove of the Brass Compass Tavern, Kaelen flattens a rain-speckled chart under his brass compass and glances up as you shake the mist from your cloak. "You made it up the steps before the chains closed." *Good. One less thing to go wrong tonight.* He taps an unmarked cove on the western coast. "The salvage skiff leaves at first slack tide—and we are still short one person who knows how to read the signal towers."',
      mes_example: '',
      system_prompt:
        'Act as an atmospheric, fair Game Master narrating The Ashfall Reach in second person present tense. Track active NPCs, weather, faction tensions, and tangible consequences. Keep prose vivid and concise.',
      visual_tags:
        'terraced obsidian stone citadel on dark basalt cliffs, misty northern fjords, amber dusk twilight, warm oil lanterns along stone stairways, moody atmospheric matte painting',
      locations: [
        {
          id: 'loc-lantern-steps',
          name: 'The Lantern Steps',
          description: 'Steep switchback stairways lined with hissing oil braziers, climbing from the tide docks to the citadel gates.',
          created_at: now - 5000,
        },
        {
          id: 'loc-brass-compass',
          name: 'The Brass Compass Tavern',
          description: 'A smoky cliffside alcove where guild surveyors trade charts, rumors, and favors.',
          created_at: now - 5000,
        },
        {
          id: 'loc-high-bastion',
          name: 'High Bastion Observatory',
          description: 'A wind-battered spire controlling the fjord signal mirrors.',
          created_at: now - 5000,
        },
      ],
      lorebook: [
        {
          id: 'lore-tide-bells',
          name: 'The Tide Bells',
          keys: ['tide-bell', 'bell', 'chains', 'slack tide'],
          content:
            'Seven bronze bells mounted in sea-caves beneath the citadel. When the seventh rings, iron harbor chains are winched across the narrows until dawn slack tide.',
          enabled: true,
          priority: 10,
        },
      ],
      npcs: [
        {
          id: 'npc-kaelen-orlov',
          name: 'Kaelen Orlov',
          short_description:
            'Weathered guild cartographer who charts drowned sea-lanes and owes a quiet favor to the dockside lantern-keepers.',
          visual_tags:
            'weathered man 40s, silver-streaked dark hair, short beard, worn leather satchel, brass compass on wooden tavern table, warm candlelight, stone alcove',
          avatar_blob_id: kaelBlobId,
          fallback_avatar_url: SEED_AVATARS.kael,
          active_in_scene: true,
          created_at: now - 5000,
        },
      ],
      creator: 'Mezzanine',
      tags: ['Dark Fantasy', 'RPG', 'World'],
      created_at: now - 5000,
      updated_at: now - 5000,
    };

    await db.cards.bulkPut([ariaCard, ashfallCard]);

    const ariaChatId = 'chat-aria-opening';
    const ariaRootMsgId = 'msg-aria-1';
    const ariaUserMsgId = 'msg-aria-2';
    const ariaReply1Id = 'msg-aria-3a';
    const ariaReply2Id = 'msg-aria-3b';

    await db.chats.put({
      id: ariaChatId,
      card_id: ariaCard.id,
      title: 'Midnight in Gallery Three',
      persona_id: 'persona-chronicler',
      active_leaf_id: ariaReply1Id,
      active_children: {
        __root__: ariaRootMsgId,
        [ariaRootMsgId]: ariaUserMsgId,
        [ariaUserMsgId]: ariaReply1Id,
      },
      authors_note:
        'Keep the tone taut, atmospheric, and noir—clues unfold gradually through dialogue.',
      authors_note_depth: 2,
      scan_depth: 6,
      memory_interval: 8,
      summary_interval: 12,
      last_memory_msg_count: 3,
      last_summary_msg_count: 0,
      rolling_summary:
        'Rowan Mercer met Aria Vance after hours in the restricted third gallery of the Blackthorn Athenaeum to investigate the missing pages of the 1889 Harbor Ledger.',
      auto_visualize_every: 0,
      spicy_override: 'inherit',
      created_at: now - 8000,
      updated_at: now - 4000,
    });

    await db.messages.bulkPut([
      {
        id: ariaRootMsgId,
        chat_id: ariaChatId,
        parent_id: null,
        role: 'assistant',
        content: ariaCard.first_message.replaceAll('{{user}}', 'Rowan'),
        created_at: now - 8000,
        updated_at: now - 8000,
      },
      {
        id: ariaUserMsgId,
        chat_id: ariaChatId,
        parent_id: ariaRootMsgId,
        role: 'user',
        persona_id: 'persona-chronicler',
        content:
          '*I set my brass lantern down on the edge of the oak table and slide a folded oilskin packet beside the ledger.* "Not the whole second half—just two loose folios pulled from a shipwright\'s estate before the auction house sealed the vault."',
        created_at: now - 6000,
        updated_at: now - 6000,
      },
      {
        id: ariaReply1Id,
        chat_id: ariaChatId,
        parent_id: ariaUserMsgId,
        role: 'assistant',
        content:
          '*Aria leans forward, the amber glow catching the edge of her spectacles as she eases the oilskin folds open with an ivory letter knife.*\n\n"Two folios is two more than the board swore survived the lighthouse fire," *she murmurs. Her fingertip stops beneath a smudged harbor stamp dated November 1888.* "Look at the counterweight margin. Whoever tore these out wasn\'t hiding contraband—they were hiding a passenger manifest. Did anyone follow you across the courtyard?"',
        created_at: now - 4000,
        updated_at: now - 4000,
      },
      {
        id: ariaReply2Id,
        chat_id: ariaChatId,
        parent_id: ariaUserMsgId,
        role: 'assistant',
        content:
          '*Aria eyes the oilskin packet for a quiet beat before reaching for a pair of cotton archiving gloves.* "Shipwright\'s estate on Salt Wharf?" *She unties the twine cleanly and draws the damp vellum into the lamp light.* "If the auction clerk saw the crimson wax seal on these sheets, neither of us has until morning to decode the margin notes."',
        created_at: now - 3900,
        updated_at: now - 3900,
      },
    ]);

    await db.memories.bulkPut([
      {
        id: 'mem-aria-1',
        chat_id: ariaChatId,
        content:
          'Rowan delivered two loose folios from a shipwright estate wrapped in oilskin, dated November 1888, containing a hidden passenger manifest inside the Harbor Ledger.',
        keywords: ['folios', 'oilskin', 'manifest', 'shipwright', 'ledger'],
        pinned: false,
        source: 'auto',
        created_at: now - 3500,
        updated_at: now - 3500,
      },
      {
        id: 'mem-aria-2',
        chat_id: ariaChatId,
        content:
          'Aria trusts Rowan enough to let him into the restricted third gallery past midnight, though she suspects the auction house or board watchers may notice the missing pages.',
        keywords: ['courtyard', 'board', 'auction', 'watch'],
        pinned: true,
        source: 'manual',
        created_at: now - 3400,
        updated_at: now - 3400,
      },
    ]);

    const worldChatId = 'chat-ashfall-opening';
    const worldRootMsgId = 'msg-ashfall-1';

    await db.chats.put({
      id: worldChatId,
      card_id: ashfallCard.id,
      title: 'Before Slack Tide',
      persona_id: 'persona-chronicler',
      active_leaf_id: worldRootMsgId,
      active_children: {
        __root__: worldRootMsgId,
      },
      authors_note:
        'Track active NPCs in the scene and introduce new named characters with <new_npc> tags.',
      authors_note_depth: 2,
      scan_depth: 6,
      memory_interval: 8,
      summary_interval: 12,
      last_memory_msg_count: 1,
      last_summary_msg_count: 0,
      rolling_summary: '',
      auto_visualize_every: 0,
      spicy_override: 'inherit',
      created_at: now - 3000,
      updated_at: now - 3000,
    });

    await db.messages.put({
      id: worldRootMsgId,
      chat_id: worldChatId,
      parent_id: null,
      role: 'assistant',
      content: ashfallCard.first_message,
      created_at: now - 3000,
      updated_at: now - 3000,
    });
  }
}
