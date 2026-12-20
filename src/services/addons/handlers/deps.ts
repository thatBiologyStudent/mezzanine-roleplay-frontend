/**
 * The host capabilities the addon API handlers need, as plain async functions.
 * Tests supply fakes; part b supplies the real app implementations. Nothing here
 * knows about Tauri, the DB or React.
 *
 * The API v2 members (Phase 7c) are optional so hosts and test fakes built for
 * v1 keep compiling; the v2 handlers answer `failed` "Not available yet." when
 * one is missing. createHostDeps implements all of them.
 */
import type { TokenUsage } from '../../llm/client';
import type { LLMMessage, TextTaskDefaults, ToolCall, ToolDef } from '../../llm/toolChat';
import type { BackendCapabilities, ImageBackend } from '../../image/backends/types';

export type CardKind = 'character' | 'world';

/** A saved model offered on a connection list (id = the model name the provider expects). */
export interface ConnectionModelRef {
  id: string;
  label: string;
}

export interface CardSummary {
  id: string;
  name: string;
  kind: CardKind;
  tags: string[];
  updatedAt: number;
  hasPortrait: boolean;
}

/** One standalone lorebook in the list (lorebooks.list). */
export interface LorebookSummary {
  id: string;
  name: string;
  description: string;
  entryCount: number;
  updatedAt: number;
}

/** One lorebook entry as the addon API sees it (lorebooks.get / lorebooks.save). */
export interface LorebookEntryData {
  id: string;
  name: string;
  keys: string[];
  content: string;
  enabled: boolean;
  priority: number;
  constant: boolean;
}

/** A standalone lorebook's content, without its id or timestamps. */
export interface LorebookData {
  name: string;
  description: string;
  entries: LorebookEntryData[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CurrentChatMessage {
  role: 'user' | 'assistant' | 'system';
  name?: string;
  content: string;
}

export interface CurrentChat {
  chatId: string;
  cardId: string;
  cardName: string;
  messages: CurrentChatMessage[];
}

/** One NPC or location of a world card, with its image when it has one (cards.images). */
export interface CardImageEntry {
  id: string;
  name: string;
  /** The NPC's short_description, or the location's description. */
  description: string;
  /** visual_tags, when non-empty. */
  visualTags?: string;
  /** The stored image; the handler turns it into a data URL. Absent when none or unreadable. */
  image?: Blob | null;
  source: 'card' | 'chat';
  /** Chat-discovered entries only: the chat they were discovered in. */
  chatId?: string;
  chatTitle?: string;
}

export interface AddonHostDeps {
  /** Text generation through the user's connection. The addon never sees URL, key or model. */
  chat(args: {
    messages: ChatMessage[];
    maxTokens?: number;
    temperature?: number;
    task?: 'creation' | 'utility' | 'scene_prompt';
    signal: AbortSignal;
    onDelta?: (delta: string) => void;
  }): Promise<{ text: string; finishReason?: string | null }>;

  /** Image generation through the user's image connection. */
  generateImage(args: {
    prompt: string;
    negativePrompt?: string;
    width: number;
    height: number;
    signal: AbortSignal;
  }): Promise<Blob>;

  listCards(args: { kind?: CardKind }): Promise<CardSummary[]>;

  /** The Character Card V3 object plus its portrait; null when the id is unknown. */
  getCard(id: string): Promise<{ kind: CardKind; card: unknown; portrait?: Blob | null } | null>;

  /** Import/create or update a card; shows the undo toast in the app (part b). */
  saveCard(args: { card: unknown; id?: string; portrait?: Blob | null }): Promise<{ id: string; created: boolean }>;

  /** The standalone lorebooks (the db.lorebooks table), newest first. */
  listLorebooks(): Promise<LorebookSummary[]>;

  /** One standalone lorebook; null when the id is unknown. */
  getLorebook(id: string): Promise<{ id: string; book: LorebookData } | null>;

  /** Create or update a standalone lorebook; throws when the id is unknown. */
  saveLorebook(args: { id?: string; book: LorebookData }): Promise<{ id: string; created: boolean }>;

  setPortrait(id: string, image: Blob): Promise<void>;

  listPersonas(): Promise<{ id: string; name: string; description: string }[]>;

  /** The open chat, or null when no chat is open. No memories or persona progress. */
  currentChat(): Promise<CurrentChat | null>;

  /** Per-addon key-value storage (Rust commands in part b wire these). */
  storageGet(addonId: string, key: string): Promise<unknown | null>;
  storageSet(addonId: string, key: string, value: unknown): Promise<void>;
  storageRemove(addonId: string, key: string): Promise<void>;
  storageKeys(addonId: string): Promise<string[]>;

  setTitle(addonId: string, title: string): Promise<void>;

  /** Always through the user's dialog; null when cancelled. */
  pickFile(args: { accept?: string[]; signal: AbortSignal }): Promise<{ name: string; blob: Blob } | null>;

  /** Shows the save dialog; resolves false when cancelled. */
  saveFile(args: { name: string; blob: Blob; signal: AbortSignal }): Promise<boolean>;

  /**
   * Host-side fetch to a declared site. Must apply a 60 s timeout and must not
   * follow the addon's headers for cookie/host/origin/referer (the handler
   * already drops those). Returns the raw response for the handler to size-check.
   */
  fetch(args: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
  }): Promise<{ status: number; headers: Record<string, string>; blob: Blob }>;

  // --- API v2 (Phase 7c) ---

  /**
   * The user's text connections for addon pickers, default flagged. No URL, no key.
   * `models` are the user's saved models on that connection; `defaultModel` is the
   * model Settings → Default Models assigns to the chat task, when it is on this
   * connection.
   */
  listTextConnections?(): Promise<
    {
      id: string;
      name: string;
      preset: string;
      isDefault: boolean;
      models: ConnectionModelRef[];
      defaultModel?: string;
    }[]
  >;

  /** The default connection and model for every text task, or null when unavailable. No URL or key. */
  listTextTaskDefaults?(): Promise<TextTaskDefaults>;

  /** The model catalog of one text connection (context length when the provider reports it). */
  listTextModels?(connectionId: string): Promise<{ id: string; name?: string; contextLength?: number }[]>;

  /**
   * Tool-calling chat (7b) on a resolved connection. Used only when the call carries
   * v2 fields or message shapes; plain calls keep the v1 `chat` path above.
   */
  chatV2?(args: {
    connectionId?: string;
    model?: string;
    system?: string;
    messages: LLMMessage[];
    tools?: ToolDef[];
    toolChoice?: 'auto' | 'none' | 'required';
    maxTokens?: number;
    temperature?: number;
    task?: 'creation' | 'utility' | 'scene_prompt';
    signal: AbortSignal;
    onDelta?: (delta: string) => void;
  }): Promise<{ text: string; finishReason?: string; toolCalls: ToolCall[]; usage?: TokenUsage }>;

  /**
   * The user's image connections with what each engine can do. No URL, no key.
   * `models` are the user's saved image models on that connection; `defaultModel`
   * is the image task's Default Models pick, when it is on this connection.
   */
  listImageConnections?(): Promise<
    {
      id: string;
      name: string;
      backend: string;
      capabilities: BackendCapabilities;
      isDefault: boolean;
      models: ConnectionModelRef[];
      defaultModel?: string;
    }[]
  >;

  /**
   * The full image engine (7a) for a connection — the one behind Mezzanine's normal
   * image profile when connectionId is absent. Throws a clear error when there is none.
   */
  imageEngine?(args: { connectionId?: string; model?: string }): Promise<{
    connection: { id: string; name: string; backend: string };
    engine: ImageBackend;
  }>;

  /** Per-addon large binary blobs (Rust-backed; no permission needed). */
  blobsPut?(addonId: string, key: string, blob: Blob): Promise<{ size: number }>;
  blobsGet?(addonId: string, key: string): Promise<{ blob: Blob; mime: string; size: number; updatedAt: number } | null>;
  blobsRemove?(addonId: string, key: string): Promise<void>;
  blobsList?(addonId: string, prefix?: string): Promise<{ key: string; size: number; mime: string; updatedAt: number }[]>;
  blobsUsage?(addonId: string): Promise<{ used: number; quota: number }>;

  // --- API v2 (world images: NPC portraits and location backdrops) ---

  /**
   * A card's portrait plus its NPC and location entries (world cards; character
   * cards answer empty arrays). `includeChat` adds the entries discovered in the
   * card's chats (source 'chat'); the handler passes it only when the addon also
   * holds chat.read. Null when the card id is unknown. Images are Blobs; one
   * unreadable image must not fail the whole call — omit it instead.
   */
  cardImages?(args: {
    id: string;
    includeChat: boolean;
  }): Promise<{ portrait?: Blob | null; npcs: CardImageEntry[]; locations: CardImageEntry[] } | null>;

  /**
   * Set an NPC portrait or a location backdrop on a card, or on one of its chats
   * when chatId is given (the chat must belong to the card). Mirrors the app's own
   * save paths and shows the undo toast. Throws a clear Error for an unknown card,
   * chat or target. Portraits go through setPortrait instead.
   */
  setCardImage?(args: {
    id: string;
    target: 'npc' | 'location';
    targetId: string;
    chatId?: string;
    image: Blob;
  }): Promise<void>;

  // --- API v3 (memory, chat state, extension settings) ---
  //
  // Every method takes a chatId and answers null when the chat does not exist;
  // the handler turns that into BridgeError('not_found'). updateMemory and
  // removeMemory additionally answer false when the memory is not in that chat
  // (the ownership check), which the handler also maps to 'not_found'.

  /** One memory as the addon API sees it (camelCase). */
  listMemories?(chatId: string): Promise<
    {
      id: string;
      content: string;
      keywords: string[];
      pinned: boolean;
      source: 'auto' | 'manual';
      addonId?: string;
      createdAt: number;
      updatedAt: number;
    }[] | null
  >;

  /** Store a new memory written by the calling addon; null when the chat is unknown. */
  addMemory?(args: {
    chatId: string;
    content: string;
    keywords: string[];
    pinned: boolean;
    addonId: string;
  }): Promise<{ id: string } | null>;

  /** true = updated, false = memory not found in that chat, null = chat unknown. */
  updateMemory?(args: {
    chatId: string;
    id: string;
    content?: string;
    keywords?: string[];
    pinned?: boolean;
  }): Promise<boolean | null>;

  /** true = removed (its memory vector row goes too), false = not in that chat, null = chat unknown. */
  removeMemory?(args: { chatId: string; id: string }): Promise<boolean | null>;

  /** Any chat's visible branch, like currentChat but for a given chatId and limit. Null = unknown chat. */
  getChat?(args: { chatId: string; limit: number }): Promise<CurrentChat | null>;

  /** The chat's story state for the addon; null when the chat is unknown. */
  getChatState?(
    chatId: string
  ): Promise<{
    summary: string;
    summaryMaxWords: number;
    messageCount: number;
    relations: { key: string; note: string; updatedAt: number }[];
  } | null>;

  /** Write the chat's rolling summary plus a state snapshot; true = done, null = chat unknown. */
  setChatSummary?(args: { chatId: string; summary: string }): Promise<boolean | null>;

  /**
   * The calling addon's effective settings (declared defaults, global values and
   * chat-scoped overrides merged). Unknown addon -> {}.
   */
  getAddonSettings?(addonId: string, chatId: string | null): Promise<Record<string, unknown>>;
}
