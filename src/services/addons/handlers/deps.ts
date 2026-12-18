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
import type { LLMMessage, ToolCall, ToolDef } from '../../llm/toolChat';
import type { BackendCapabilities, ImageBackend } from '../../image/backends/types';

export type CardKind = 'character' | 'world';

export interface CardSummary {
  id: string;
  name: string;
  kind: CardKind;
  tags: string[];
  updatedAt: number;
  hasPortrait: boolean;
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

export interface AddonHostDeps {
  /** Text generation through the user's connection. The addon never sees URL, key or model. */
  chat(args: {
    messages: ChatMessage[];
    maxTokens?: number;
    temperature?: number;
    task?: 'creation' | 'utility';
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

  /** The user's text connections for addon pickers, default flagged. No URL, no key. */
  listTextConnections?(): Promise<{ id: string; name: string; preset: string; isDefault: boolean }[]>;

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
    task?: 'creation' | 'utility';
    signal: AbortSignal;
    onDelta?: (delta: string) => void;
  }): Promise<{ text: string; finishReason?: string; toolCalls: ToolCall[]; usage?: TokenUsage }>;

  /** The user's image connections with what each engine can do. No URL, no key. */
  listImageConnections?(): Promise<
    { id: string; name: string; backend: string; capabilities: BackendCapabilities; isDefault: boolean }[]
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
}
