export type CardType = 'character' | 'world';

export interface LorebookEntry {
  id: string;
  keys: string[];
  content: string;
  enabled: boolean;
  name?: string;
  priority?: number;
  /** Always injected regardless of keyword matches. */
  constant?: boolean;
}

/** A standalone, reusable lorebook managed in the Lorebook Manager. */
export interface Lorebook {
  id: string;
  name: string;
  description: string;
  entries: LorebookEntry[];
  created_at: number;
  updated_at: number;
}

export interface WorldLocation {
  id: string;
  name: string;
  description: string;
  visual_tags?: string;
  /** Generated backdrop shown behind the chat while the scene is here. */
  background_blob_id?: string;
  /** Words that bring the full description into the prompt ("bar", "the pub"); the name always does. */
  keywords?: string[];
  created_at: number;
}

export interface WorldNpc {
  id: string;
  name: string;
  short_description: string;
  visual_tags: string;
  avatar_blob_id?: string;
  fallback_avatar_url?: string;
  active_in_scene: boolean;
  /** Words that bring the full description into the prompt; the name and its parts always do. */
  keywords?: string[];
  created_at: number;
}

export interface StoryCard {
  id: string;
  type: CardType;
  name: string;
  /** The name the character goes by in the story, when the card name carries a title (V3 "nickname"). */
  nickname?: string;
  avatar_blob_id?: string;
  fallback_avatar_url?: string;
  description: string;
  personality: string;
  scenario: string;
  first_message: string;
  /** Other ways to open the story; new chats offer them as swipes on the first message. */
  alternate_greetings?: string[];
  /**
   * Per-opening scenarios, aligned by index with alternate_greetings (Wyvern-style):
   * a non-empty entry replaces the card's scenario when a chat starts with that opening.
   * '' or missing = use the card's scenario.
   */
  alternate_greeting_scenarios?: string[];
  mes_example: string;
  system_prompt: string;
  /** Read last, right after the chat history ("post-history instructions" in other apps). */
  post_history_instructions?: string;
  /**
   * The card's own prompts take over: the app's formatting rules, prose rules, speaker format and
   * final instructions are left out, for cards that depend on an exact output format.
   */
  custom_prompts?: boolean;
  /** How replies look in the chat (text thread, journal, …). Default: prose. */
  message_style?: MessageStyle;
  /** Where the story's clock starts for new chats on this card; unset = January - Day 1 - Monday - 12:00. */
  story_start?: StoryTime;
  /** Art style for this card's portraits and as fallback for its chats' images; unset = global default. */
  art_style_id?: string;
  /** The persona last used with this card; new chats start with it. */
  preferred_persona_id?: string;
  /** Per persona: how that persona's story in this card is going (injected into prompts). */
  persona_progress?: Record<string, string>;
  visual_tags: string;
  lorebook: LorebookEntry[];
  /** Prewritten NPCs only. NPCs the AI introduces live on the chat session. */
  npcs: WorldNpc[];
  /** Prewritten world locations. AI-discovered locations live on the chat session. */
  locations?: WorldLocation[];
  /** Standalone lorebooks linked to this card (merged into the export). */
  linked_lorebook_ids?: string[];
  /** Cards whose embedded lorebook entries are merged into this card's prompts and exports (direct links only). */
  linked_card_ids?: string[];
  creator?: string;
  tags: string[];
  created_at: number;
  updated_at: number;
}

export type MessageStyle = 'prose' | 'texting' | 'journal' | 'radio' | 'terminal' | 'letters';

export interface CharacterBookEntrySpec {
  keys: string[];
  content: string;
  enabled: boolean;
  insertion_order?: number;
  constant?: boolean;
  name?: string;
  priority?: number;
  id?: number | string;
  comment?: string;
  secondary_keys?: string[];
  selective?: boolean;
  case_sensitive?: boolean;
  position?: 'before_char' | 'after_char';
  extensions?: Record<string, unknown>;
}

export interface CharacterCardV2Spec {
  spec: 'chara_card_v2';
  spec_version: '2.0';
  data: {
    name: string;
    description: string;
    personality: string;
    scenario: string;
    first_mes: string;
    mes_example: string;
    creator_notes?: string;
    system_prompt?: string;
    post_history_instructions?: string;
    alternate_greetings?: string[];
    tags?: string[];
    creator?: string;
    character_version?: string;
    character_book?: {
      name?: string;
      description?: string;
      scan_depth?: number;
      token_budget?: number;
      recursive_scanning?: boolean;
      extensions?: Record<string, unknown>;
      entries: CharacterBookEntrySpec[];
    };
    extensions?: Record<string, unknown>;
  };
}

export interface CharacterCardV3Spec {
  spec: 'chara_card_v3';
  spec_version: '3.0';
  data: CharacterCardV2Spec['data'] & {
    nickname?: string;
    creation_date?: number;
    modification_date?: number;
    group_only_greetings?: string[];
    assets?: Array<{
      type: string;
      uri: string;
      name: string;
      ext: string;
    }>;
  };
}

export interface SceneImageAttachment {
  blob_id: string;
  prompt: string;
  negative_prompt?: string;
  is_spicy: boolean;
  backend: ImageBackendType;
  created_at: number;
  /** The addon extension that wrote the prompt, when a pipeline slot provided it. */
  by_addon?: string;
}

export type MessageRole = 'user' | 'assistant' | 'system';

/** In-story time of a reply, shown in its header while time tracking is on. */
export interface StoryTime {
  month: string;
  day: number;
  weekday: string;
  /** Clock time in the story, "HH:MM" (24h). */
  time: string;
  /** Ready-to-show "Month - Day(n) - Weekday - Time" label. */
  label: string;
}

export interface ChatMessage {
  id: string;
  chat_id: string;
  parent_id: string | null;
  role: MessageRole;
  content: string;
  /** The model's thinking before the reply, when the provider streams it. Never sent back. */
  reasoning?: string;
  created_at: number;
  updated_at: number;
  persona_id?: string;
  scene_image?: SceneImageAttachment;
  spawned_npc_names?: string[];
  spawned_location_names?: string[];
  /** Story threads this reply opened or settled (shown behind a spoiler). */
  threads_opened?: string[];
  threads_resolved?: string[];
  /** Known place the scene moved to with this reply. */
  moved_to?: string;
  /** Banned words/phrases left in this reply (mark mode, or a fix that failed). */
  banned_hits?: string[];
  model_used?: string;
  /** Feedback the user gave when regenerating; this reply was written with it. */
  regen_note?: string;
  /** Group chats: the character this reply was directed to speak as. */
  respond_as?: string;
  /** The addon extension that chose who speaks when the user left it on Auto. */
  speaker_by?: string;
  /** Addons that successfully polished this reply, in chain order. */
  polished_by?: string[];
  /** The reply text immediately before the addon polish chain ran. */
  pre_polish_content?: string;
  /** The addon that adjusted the final prompt sent for this reply. */
  prompt_by?: string;
  /** Director mode: the one-turn direction this reply was written with (never shown as dialogue). */
  director_note?: string;
  /** This reply finished `steps` steps of the story plan `plan_id` (<plan_step_done/>, or Skip step). */
  plan_advance?: { plan_id: string; steps: number };
  /** A custom opening: written from this description of how the story should start (Write my own opening). */
  opening_note?: string;
  /** Which opening this root greeting message is: 0 = first_message, N = alternate_greetings[N-1]. */
  greeting_index?: number;
  /** In-story time of this reply (<story_time/> tag; missing on old replies, carry the last known one forward). */
  story_time?: StoryTime;
  /** The reply's own time didn't hold up and the app set the clock instead (shown as "Clock corrected"). */
  story_time_corrected?: boolean;
  /** The addon extension that set this reply's story time, when a pipeline slot provided it. */
  story_time_by?: string;
  /** Token counts the provider reported for the request that wrote this reply. */
  usage?: { prompt_tokens: number; completion_tokens: number; reasoning_tokens?: number; cached_tokens?: number };
}

export type SpicyOverride = 'inherit' | 'on' | 'off';

/** 'faded': untouched for a long time or pushed out by the open-thread limit; can be reopened. */
export type StoryThreadStatus = 'open' | 'resolved' | 'dropped' | 'faded';

/** An open plot hook ("find the lost key"), tracked so the story does not forget it. */
export interface StoryThread {
  id: string;
  title: string;
  status: StoryThreadStatus;
  /** Pinned threads are pushed back into the story soon. */
  pinned?: boolean;
  /** Branch length when the thread was opened or last advanced; used to spot forgotten threads. */
  touched_at_msg: number;
  created_at: number;
  updated_at: number;
  /** The addon extension that created this thread, when a pipeline slot provided it. */
  by_addon?: string;
}

/** How one NPC (or character) sees the user's persona in this chat. */
export interface NpcRelation {
  note: string;
  updated_at: number;
}

/** Story state as of a branch length, so a rewind can restore it. Legacy entries only carry `text` (= summary). */
/** One step of a planned story arc (Story tab → Plan a story arc). */
export interface StoryPlanStep {
  id: string;
  /** Short title; shown once the story reaches the step. */
  title: string;
  /** What should happen in this step; hidden behind a spoiler. */
  detail: string;
  /** Rough in-story length in words ("about half a day"). */
  duration: string;
  /** The same estimate in minutes, for tracking against the story clock. */
  duration_minutes: number;
}

/** A planned story arc. Progress isn't stored here: replies that finish a step carry `plan_advance`. */
export interface StoryPlan {
  id: string;
  /** The kind of story agreed on, one or two sentences. */
  premise: string;
  steps: StoryPlanStep[];
  created_at: number;
  /** Story clock when the plan was made (the first step starts here). */
  started_at?: StoryTime;
  /** The addon extension that wrote this plan, when a pipeline slot provided it. */
  by_addon?: string;
}

export interface StateSnapshot {
  msg_count: number;
  at: number;
  summary?: string;
  /** The persona's progress note on the scene card. */
  progress?: string;
}

export interface ChatSession {
  id: string;
  card_id: string;
  title: string;
  persona_id: string;
  active_leaf_id: string | null;
  active_children: Record<string, string>;
  authors_note: string;
  authors_note_depth: number;
  scan_depth: number;
  /** Most memories sent with a reply, pinned ones not counted. Default 8. */
  memory_limit?: number;
  memory_interval: number;
  summary_interval: number;
  last_memory_msg_count: number;
  last_summary_msg_count: number;
  rolling_summary: string;
  /** The addon extension that wrote the current rolling summary, when a pipeline slot provided it. */
  summary_by?: string;
  /** How long the story summary may grow, in words (Story tab slider). Default 800. */
  summary_max_words?: number;
  auto_visualize_every: number;
  spicy_override: SpicyOverride;
  /** NPCs introduced by the AI (or added manually) during this chat. Never exported with the card. */
  chat_npcs?: WorldNpc[];
  /** Locations discovered during this chat. */
  chat_locations?: WorldLocation[];
  /** Per-chat in-scene state for the card's prewritten NPCs (keyed by NPC id). */
  npc_scene_overrides?: Record<string, boolean>;
  current_location_id?: string;
  /**
   * Group chats: additional cards participating besides card_id. Characters and
   * worlds can be mixed, but a chat holds at most one world card in total.
   */
  member_card_ids?: string[];
  /** Extra standalone lorebooks active only in this chat. */
  lorebook_ids?: string[];
  /** Saved model library picks for this chat (fall back to settings when unset). */
  text_model_id?: string;
  image_model_id?: string;
  forked_from_chat_id?: string;
  /** Open, resolved and dropped plot threads in this chat. */
  threads?: StoryThread[];
  /** Story tab: how many open threads the model sees (most recently active, plus pinned). Default 3. */
  thread_prompt_count?: number;
  /** Story tab: most threads open at once; past it the least active one fades. Default 5. */
  thread_max_open?: number;
  /** A planned story arc the narrator steers toward (Story tab). */
  story_plan?: StoryPlan;
  /** "Bring this step to its end": the next reply is told to conclude this step of the plan. */
  plan_push?: { plan_id: string; step: number };
  /** How each NPC sees you, keyed by NPC id (or `card:<id>` for character cards). */
  npc_relations?: Record<string, NpcRelation>;
  /** Show location backdrops behind the chat (default on). */
  show_backgrounds?: boolean;
  /** Generate a backdrop automatically when the scene enters a location without one. */
  auto_backgrounds?: boolean;
  /** In-story time tracking in message headers (default on; off = show the real clock). */
  story_time_enabled?: boolean;
  /** The story's latest known time; the model advances it each reply via <story_time/>. */
  current_story_time?: StoryTime;
  /** How quickly the story moves through its plot: 1 = linger, 5 = brisk. Default 3. */
  pacing?: number;
  /** How the world treats the player: -2 = hostile, 0 = neutral (no injection), +2 = gentle. Default 0. */
  hostility?: number;
  /** Art style for this chat's images; unset = use the global default from Settings. */
  art_style_id?: string;
  /** Story-state snapshots at each scan, so a rewind can restore summary/progress as of that point. */
  state_history?: StateSnapshot[];
  /** @deprecated use state_history; older builds stored only the summary text here. */
  summary_history?: { msg_count: number; text: string; at: number }[];
  /** Per-chat addon extension overrides: addon on/off and chat-scoped setting values (addon id keyed). */
  addon_overrides?: Record<string, { enabled?: boolean; values?: Record<string, unknown> }>;
  created_at: number;
  updated_at: number;
}

export interface MemoryEntry {
  id: string;
  chat_id: string;
  content: string;
  keywords: string[];
  pinned: boolean;
  source: 'auto' | 'manual';
  /** The extension that wrote this memory (for a "by X" badge). */
  addon_id?: string;
  created_at: number;
  updated_at: number;
}

export interface UserPersona {
  id: string;
  name: string;
  bio: string;
  /** How the persona looks; used for scene images. */
  appearance?: string;
  avatar_blob_id?: string;
  fallback_avatar_url?: string;
  created_at: number;
}

export interface MediaBlobRecord {
  id: string;
  blob: Blob;
  mime_type: string;
  created_at: number;
}

export type TextProviderPresetId =
  | 'openrouter'
  | 'nanogpt'
  | 'literouter'
  | 'featherless'
  | 'arliai'
  | 'custom'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'xai'
  | 'mistral'
  | 'deepseek'
  | 'groq'
  | 'together'
  | 'deepinfra'
  | 'opencode-go'
  | 'commandcode'
  | 'chutes'
  | 'requesty'
  | 'nvidia'
  | 'sogni'
  | 'ollama'
  | 'lmstudio';

/** A named provider account (URL + key). Several of the same provider are allowed. */
export interface TextConnection {
  id: string;
  name: string;
  preset: TextProviderPresetId;
  base_url: string;
  api_key: string;
  /** Max simultaneous requests to this host; all models/connections on the same host share it. Unset = default. */
  max_parallel?: number;
}

/** An entry in the saved text model library, pickable per chat. */
export interface SavedTextModel {
  id: string;
  label: string;
  /** The connection it runs on; its URL and key win over the copies below. */
  connection_id?: string;
  preset: TextProviderPresetId;
  base_url: string;
  api_key: string;
  model: string;
  /** Context window in tokens. Overrides the sampling profile's context budget when set. */
  context_length?: number;
  /** Max tokens per reply. Overrides the sampling profile's max tokens when set. */
  max_output_tokens?: number;
  /** How hard a reasoning model thinks before it answers. Unset = the provider's default. */
  reasoning_effort?: ReasoningEffort;
  /** From the provider's model list: false when it says the model takes no reasoning setting. */
  supports_reasoning?: boolean;
  /** This model rejects sampling controls (top_p, temperature, penalties…): send none of them. */
  omit_sampling_params?: boolean;
}

export type FinalInstructionsPlacement = 'system_end' | 'user_note' | 'system_prompt';

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

/** Jobs that call a text model; each can be pointed at a saved model in Settings → Default Models. */
export type TextTask = 'chat' | 'chat_spicy' | 'utility' | 'creation' | 'lorebook' | 'scene_prompt';
/** Image jobs that can be pointed at a saved image model. */
export type ImageTask = 'image' | 'image_spicy';

/** An entry in the saved image model library. Connection details come from the active image profile. */
export interface SavedImageModel {
  id: string;
  label: string;
  backend: ImageBackendType;
  model: string;
  /** The image connection it runs on (URL and key); else the image profile's own. */
  connection_id?: string;
}

/** An image provider account. Several per backend are fine (two Sogni tokens, two OpenAI keys). */
export interface ImageConnection {
  id: string;
  name: string;
  backend: ImageBackendType;
  base_url: string;
  /** API key (OpenAI-compatible) or bearer token (Sogni); empty for local A1111 / ComfyUI. */
  api_key: string;
  /** Max simultaneous requests to this host. Unset = default. */
  max_parallel?: number;
}

export type PromptBlockId =
  | 'main'
  | 'card'
  | 'world_npcs'
  | 'world_locations'
  | 'persona'
  | 'formatting'
  | 'prose_rules'
  | 'spicy'
  | 'addons'
  | 'summary'
  | 'lore'
  | 'memories'
  | 'custom'
  | 'tag_rules';

export interface PromptBlockSetting {
  id: PromptBlockId;
  enabled: boolean;
}

export interface AdvancedPromptSettings {
  /** Main system prompt for character cards when the card has no system prompt. Supports {{char}} / {{user}}. */
  character_main_prompt: string;
  /** Main system prompt for world cards when the card has no system prompt. */
  world_main_prompt: string;
  /** Main system prompt for group chats with several character cards and no world. */
  group_main_prompt: string;
  /** Final instruction when the user regenerates with feedback. {{reason}} = the feedback. */
  regeneration_instruction: string;
  formatting_rules: string;
  prose_rules: string;
  custom_instructions: string;
  /** Injected as a final system message after chat history (jailbreak / post-history slot). */
  post_history_instructions: string;
  /**
   * Where the final instructions (post-history, formatting reminder, banned words, per-reply
   * notes) go: a system message after the history, a note on the last user message, or the
   * end of the top system prompt.
   */
  final_instructions_placement: FinalInstructionsPlacement;
  /** Ask for a reply length in words, sent with the final instructions. */
  response_length_enabled: boolean;
  response_words_min: number;
  response_words_max: number;
  world_npc_instruction: string;
  world_location_instruction: string;
  world_speaker_instruction: string;
  scene_image_instruction: string;
  block_order: PromptBlockSetting[];
  /** Defaults applied to new chats. */
  default_memory_interval: number;
  default_summary_interval: number;
  /** Opt-in: let the AI decide when to illustrate a scene. */
  ai_scene_visualization: boolean;
  /** Minimum assistant replies between AI-triggered images. */
  ai_scene_min_gap: number;
  /** World chats: show the current location's backdrop behind the messages. */
  show_backdrops: boolean;
  /** World chats: generate a backdrop when the scene enters a location without one. */
  auto_backdrops: boolean;
  /** Banned words/phrases, one per line; "phrase — note"; * = any word ending. */
  banned_phrases: string;
  /** fix: rewrite offending sentences after each reply; mark: only flag them. */
  banned_mode: 'fix' | 'mark';
  /** One combined request for the memory/relations/summary scans instead of separate ones. Required: an optional field would leak undefined into AdvancedPromptPanel's string-key union. */
  consolidate_maintenance: boolean;
  /** Recall memories by meaning too, with a small local embedding model (downloaded on first use). */
  semantic_memory: boolean;
  /** At most this many recent chat messages go with each request (0 = as many as fit the context). */
  max_history_messages: number;
  /** Art style new chats start with for images; 'none' or unknown = no style. Required: an optional field would leak undefined into AdvancedPromptPanel's string-key union. */
  default_art_style_id: string;
}

export interface SamplingParams {
  temperature: number;
  top_p: number;
  min_p: number;
  presence_penalty: number;
  frequency_penalty: number;
  max_tokens: number;
  context_budget: number;
  /** Set from the saved model; never stored in a sampling profile. */
  reasoning_effort?: ReasoningEffort;
}

export interface SamplingProfile {
  id: string;
  name: string;
  params: SamplingParams;
}

export interface TextProviderConfig {
  /** The connection it runs on; its URL and key win over the copies below. */
  connection_id?: string;
  preset: TextProviderPresetId;
  base_url: string;
  api_key: string;
  model: string;
  available_models: string[];
}

export interface UtilityModelConfig {
  enabled: boolean;
  use_main_provider: boolean;
  base_url: string;
  api_key: string;
  model: string;
  available_models: string[];
}

export interface SpicyTextProfile {
  provider: TextProviderConfig;
  sampling: SamplingParams;
  system_appendix: string;
}

export type ImageBackendType =
  | 'openai'
  | 'a1111'
  | 'comfyui'
  | 'sogni'
  | 'cloudflare'
  | 'nvidia'
  | 'civitai'
  | 'gemini'
  | 'chat_image'
  | 'sdnext';

/**
 * Image backends ported from Alembic (text-to-image only). OpenArt is not among them:
 * it signs in with OAuth and talks MCP, which Mezzanine does not have yet.
 */
export type PortedImageBackend = 'cloudflare' | 'nvidia' | 'civitai' | 'gemini' | 'chat_image' | 'sdnext';

/** Settings for a ported image backend, stored under ImageProfileConfig.ported. */
export interface PortedImageConfig {
  base_url: string;
  api_key: string;
  model: string;
  width: number;
  height: number;
  steps?: number;
  negative_prompt: string;
  /** Cloudflare account id; alternative to a base_url that already contains /accounts/<id>. */
  account_id?: string;
}

export interface OpenAIImageConfig {
  base_url: string;
  api_key: string;
  model: string;
  size: string;
  quality: string;
}

export interface A1111ImageConfig {
  base_url: string;
  checkpoint: string;
  available_checkpoints: string[];
  sampler: string;
  steps: number;
  cfg_scale: number;
  width: number;
  height: number;
  negative_prompt: string;
}

export interface ComfyUINodeMapping {
  positive_node_id: string;
  positive_field: string;
  negative_node_id: string;
  negative_field: string;
  seed_node_id: string;
  seed_field: string;
}

export interface ComfyUIImageConfig {
  base_url: string;
  /** Optional checkpoint injected into every CheckpointLoaderSimple node. */
  checkpoint?: string;
  workflow_json: string;
  mapping: ComfyUINodeMapping;
  negative_prompt: string;
}

export interface SogniImageConfig {
  base_url: string;
  bearer_token: string;
  model: string;
  style: string;
  width: number;
  height: number;
  steps: number;
  negative_prompt: string;
  /** Send safe_content_filter: false so mature prompts are not paused for safety review. */
  allow_mature?: boolean;
  /** Set once the "filter off by default" migration has run for this profile. */
  mature_default_applied?: boolean;
}

/** A named art style for image generation; `prompt` is the style directive added to image prompts. */
export interface ArtStyle {
  id: string;
  label: string;
  prompt: string;
  /** Preset styles ship with the app and can't be deleted; custom ones can. */
  preset?: boolean;
}

export interface ImageProfileConfig {
  backend: ImageBackendType;
  /** Image connection for the active backend; its URL and key win over the backend fields. */
  connection_id?: string;
  openai: OpenAIImageConfig;
  a1111: A1111ImageConfig;
  comfyui: ComfyUIImageConfig;
  sogni: SogniImageConfig;
  /** Ported backends (cloudflare, nvidia, …). Absent on settings saved before they existed. */
  ported?: Partial<Record<PortedImageBackend, PortedImageConfig>>;
  prompt_extractor_instructions: string;
}

export interface AppSettings {
  id: 'app_settings';
  global_spicy_mode: boolean;
  spicy_blur_images: boolean;
  auto_portrait_on_npc_spawn: boolean;
  default_persona_id: string;
  active_sampling_profile_id: string;
  sampling_profiles: SamplingProfile[];
  text_provider: TextProviderConfig;
  /** Provider accounts that the providers and saved models point to. */
  text_connections: TextConnection[];
  utility_model: UtilityModelConfig;
  spicy_text_profile: SpicyTextProfile;
  image_profile: ImageProfileConfig;
  spicy_image_profile: ImageProfileConfig;
  /** Selectable art styles for image generation; presets plus user-added customs. */
  art_styles: ArtStyle[];
  saved_text_models: SavedTextModel[];
  saved_image_models: SavedImageModel[];
  /** Image provider accounts that the image profiles and saved image models point to. */
  image_connections: ImageConnection[];
  /** Saved-model id per task. Missing/empty = fall back to the provider settings. */
  task_models: Partial<Record<TextTask | ImageTask, string>>;
  advanced: AdvancedPromptSettings;
  /** Addon extension state (API v3): slot owner picks and per-addon global setting values. */
  addon_extensions?: {
    /** slot name -> addon id the user picked when two extensions want the same slot */
    slot_owners?: Record<string, string>;
    /** addonId -> settingId -> global value */
    values?: Record<string, Record<string, unknown>>;
    /** addonId -> true: the extension may run in chats where Spicy Mode is in effect (default off). */
    spicy_allowed?: Record<string, boolean>;
    /** slot name -> addon ids in the order their contributions are combined. */
    slot_order?: Record<string, string[]>;
  };
}

export interface SerializedMediaBlob {
  id: string;
  mime_type: string;
  base64: string;
  created_at: number;
}

export interface FullBackupArchive {
  format: 'foliorp_backup_v1';
  exported_at: number;
  settings: AppSettings;
  personas: UserPersona[];
  cards: StoryCard[];
  chats: ChatSession[];
  messages: ChatMessage[];
  memories: MemoryEntry[];
  lorebooks?: Lorebook[];
  media_blobs: SerializedMediaBlob[];
}

export interface ToastItem {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  description?: string;
  /** Optional action button (e.g. Undo for changes an addon made). Stays until dismissed. */
  action?: { label: string; onClick: () => void };
}
