/**
 * The real AddonHostDeps, wired to Mezzanine's db, settings and services. Settings are read
 * fresh per call (normalizeSettings(db.settings.get('app_settings'))), so a settings change
 * takes effect on the addon's next call. Pure helpers (withImageSize lives in
 * services/llm/presets.ts, mapChatMessagesForAddon and responseHeadersForAddon here) are
 * exported for tests.
 */
import { db, normalizeSettings, saveMediaBlob } from '../../db';
import type {
  AppSettings,
  ChatMessage as DbChatMessage,
  ChatSession,
  Lorebook,
  LorebookEntry,
  SamplingParams,
  SavedImageModel,
  SavedTextModel,
  StoryCard,
  ToastItem,
  UserPersona,
  WorldLocation,
  WorldNpc,
} from '../../types';
import { importCardFromJsonObject } from '../backup';
import {
  createChatSessionForCard,
  deleteCardWithChats,
  mergeCardEdits,
  pickPersonaForCard,
  refreshGreetingsInUntouchedChats,
} from '../cards/cardSessions';
import { generateImageWithProfile } from '../image';
import { defaultImageConnection, getImageEngineForConnection, listImageConnectionsForEngine } from '../image/engine';
import { completeTextWithReason, streamChatCompletion } from '../llm/client';
import { getActiveBranchMessages, withStateSnapshot, type OpenAIMessage } from '../llm/logic';
import {
  chatWithTools,
  fetchConnectionModels,
  listTextConnectionsForAddons,
  resolveTextTarget,
  taskDefaultsForAddons,
} from '../llm/toolChat';
import {
  findConnection,
  findImageConnection,
  findSavedImageModel,
  findSavedTextModel,
  isEffectiveSpicyMode,
  normalizeBase,
  resolveActiveImageProfile,
  resolveActiveSampling,
  resolveActiveTextProvider,
  resolveTaskTextModel,
  withImageSize,
} from '../llm/presets';
import { pickFile as pickFileDialog, saveBlobFile } from '../platform/files';
import { platformFetch } from '../platform/http';
import { parseImportedCardJson, storyCardToV3 } from '../../utils/pngCard';
import {
  addonBlobsGet,
  addonBlobsList,
  addonBlobsPut,
  addonBlobsRemove,
  addonBlobsUsage,
  addonStorageGet,
  addonStorageKeys,
  addonStorageRemove,
  addonStorageSet,
  listAddons,
} from './api';
import { BridgeError } from './bridge';
import { effectiveSettings, spicyAllowed } from './extensions';
import type {
  AddonHostDeps,
  CardImageEntry,
  CardSummary,
  ConnectionModelRef,
  CurrentChatMessage,
  LorebookData,
  LorebookSummary,
} from './handlers/deps';
import { bytesToBase64, MAX_FILE_BYTES } from './handlers/dataUrl';

export interface HostDepsOpts {
  notify: (toast: Omit<ToastItem, 'id'>) => void;
  /** The chat the user currently has open, if any. */
  getOpenChat: () => { chatId: string } | null;
  setTitle: (addonId: string, title: string) => void;
  /** Display name used in toasts ("<name> created …"). */
  addonName: string;
  /** The addon's id: spicy chats hide their chat/memory data unless the addon opted in. */
  addonId: string;
}

/** Map stored chat messages to the addon's currentChat shape (pure; exported for tests). */
export function mapChatMessagesForAddon(
  messages: DbChatMessage[],
  names: { personaName?: string; cardName?: string }
): CurrentChatMessage[] {
  return messages.map((m) => {
    // The speaker: the persona for user messages, the responding character (group chats)
    // or the card for assistant messages, nothing for system messages.
    const name =
      m.role === 'user' ? names.personaName : m.role === 'assistant' ? (m.respond_as ?? names.cardName) : undefined;
    return { role: m.role, ...(name ? { name } : {}), content: m.content };
  });
}

/** Response headers for net.fetch as a plain object; set-cookie never crosses the bridge. */
export function responseHeadersForAddon(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    out[key] = value;
  });
  return out;
}

/** The db lorebook as the addon wire shape; legacy rows get the entry defaults filled in. */
export function lorebookToData(book: Lorebook): LorebookData {
  return {
    name: book.name,
    description: book.description,
    entries: book.entries.map((e) => ({
      id: e.id,
      name: e.name ?? '',
      keys: e.keys,
      content: e.content,
      enabled: e.enabled,
      priority: e.priority ?? 10,
      constant: e.constant === true,
    })),
  };
}

// ---------------------------------------------------------------------------
// Saved models on the connection lists (pure; exported for tests)
// ---------------------------------------------------------------------------

export interface ConnectionModels {
  models: ConnectionModelRef[];
  defaultModel?: string;
}

/**
 * The listed text connection a saved model runs on, or undefined when none does.
 * - With `connection_id`: that connection, when it still exists (a removed
 *   connection leaves the model with nothing to attach to).
 * - Legacy entries without `connection_id` carry their own base_url/key; they
 *   resolve to a listed connection by URL + key, the same matching
 *   deriveTextConnections uses to link old settings. When no listed connection
 *   matches, the model still works (resolveTextTarget synthesizes an unlisted
 *   connection for model-only calls), but there is no listed connection to
 *   attach it to, so it is left out of the lists.
 */
export function savedTextModelConnection(settings: AppSettings, saved: SavedTextModel): string | undefined {
  if (saved.connection_id) {
    return findConnection(settings, saved.connection_id) ? saved.connection_id : undefined;
  }
  const norm = normalizeBase(saved.base_url);
  const key = saved.api_key.trim();
  const match = (settings.text_connections ?? []).find(
    (c) => normalizeBase(c.base_url) === norm && (!key || !c.api_key || c.api_key === key)
  );
  return match?.id;
}

/**
 * The listed image connection a saved image model runs on, or undefined.
 * - With `connection_id`: that connection, when it still exists.
 * - Without: the default image connection (defaultImageConnection) when the
 *   backend matches — a legacy entry runs on the image profile's own URL/key,
 *   which is what that connection resolves to. When the default is the
 *   synthesized connection (id '', old settings with no linked connection) it
 *   is not one of the listed connections and cannot be passed as a connectionId
 *   (the bridge rejects an empty id), so the entry is left out; it still works
 *   by passing just `model`, since omitting connectionId uses the default.
 */
export function savedImageModelConnection(settings: AppSettings, saved: SavedImageModel): string | undefined {
  if (saved.connection_id) {
    return findImageConnection(settings, saved.connection_id) ? saved.connection_id : undefined;
  }
  const def = defaultImageConnection(settings);
  if (!def || def.backend !== saved.backend || def.id === '') return undefined;
  return def.id;
}

/** Saved text models per listed connection, plus the chat task's Default Models pick. */
export function textConnectionModels(settings: AppSettings): Record<string, ConnectionModels> {
  const out: Record<string, ConnectionModels> = {};
  const attach = (connId: string | undefined, model: string, label: string): void => {
    if (!connId) return; // resolves to no listed connection: left out (see above)
    const entry = (out[connId] ??= { models: [] });
    entry.models.push({ id: model, label: label.trim() ? label : model });
  };
  for (const saved of settings.saved_text_models ?? []) {
    attach(savedTextModelConnection(settings, saved), saved.model, saved.label);
  }
  // The chat task's Default Models pick, when it resolves to a listed connection
  // (it is one of the saved models above, so its entry already exists).
  const chatDefault = findSavedTextModel(settings, settings.task_models?.chat);
  if (chatDefault) {
    const connId = savedTextModelConnection(settings, chatDefault);
    if (connId && out[connId]) out[connId].defaultModel = chatDefault.model;
  }
  return out;
}

/** Saved image models per listed connection, plus the image task's Default Models pick. */
export function imageConnectionModels(settings: AppSettings): Record<string, ConnectionModels> {
  const out: Record<string, ConnectionModels> = {};
  const attach = (connId: string | undefined, model: string, label: string): void => {
    if (!connId) return;
    const entry = (out[connId] ??= { models: [] });
    entry.models.push({ id: model, label: label.trim() ? label : model });
  };
  for (const saved of settings.saved_image_models ?? []) {
    attach(savedImageModelConnection(settings, saved), saved.model, saved.label);
  }
  // The image task's Default Models pick, when it resolves to a listed connection.
  const imageDefault = findSavedImageModel(settings, settings.task_models?.image);
  if (imageDefault) {
    const connId = savedImageModelConnection(settings, imageDefault);
    if (connId && out[connId]) out[connId].defaultModel = imageDefault.model;
  }
  return out;
}

/**
 * Whether the model resolveTaskTextModel picks for this task is a saved model that rejects
 * sampling params. Mirrors resolveTaskTextModel's pick order: the task's saved model, the
 * utility saved model, then (unless the utility connection is enabled) the chat model.
 */
function omitSamplingForTask(
  settings: AppSettings,
  task: 'creation' | 'utility' | 'scene_prompt',
  spicy: boolean,
  chat: ChatSession | null
): boolean {
  const taskPick =
    findSavedTextModel(settings, settings.task_models?.[task]) ??
    (task !== 'utility' ? findSavedTextModel(settings, settings.task_models?.utility) : undefined);
  if (taskPick) return taskPick.omit_sampling_params === true;
  if (settings.utility_model.enabled) return false;
  return resolveActiveTextProvider(settings, spicy, chat).savedModel?.omit_sampling_params === true;
}

/** Read a response body with a hard cap; throws once past maxBytes. */
async function readCappedBlob(res: Response, maxBytes: number): Promise<Blob> {
  const type = res.headers.get('content-type') ?? '';
  if (!res.body) {
    const blob = await res.blob();
    if (blob.size > maxBytes) throw new Error('The response is too large (max 20 MB).');
    return blob;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error('The response is too large (max 20 MB).');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new Blob([all], { type });
}

export function createHostDeps(opts: HostDepsOpts): AddonHostDeps {
  const loadSettings = async (): Promise<AppSettings> =>
    normalizeSettings(await db.settings.get('app_settings'));

  const loadOpenChat = async (): Promise<ChatSession | null> => {
    const open = opts.getOpenChat();
    if (!open) return null;
    return (await db.chats.get(open.chatId)) ?? null;
  };

  const loadPersonas = async (): Promise<UserPersona[]> => db.personas.toArray();

  /**
   * False when the chat is spicy and this addon has not opted in: the addon gets
   * nothing for that chat — the handlers answer not_found, as if it did not exist.
   */
  const chatVisibleToAddon = async (chat: ChatSession): Promise<boolean> => {
    const settings = await loadSettings();
    return !isEffectiveSpicyMode(settings, chat) || spicyAllowed(opts.addonId, settings);
  };

  const personaNameFor = (personas: UserPersona[]) => (chat: ChatSession) =>
    personas.find((p) => p.id === chat.persona_id)?.name || 'Traveler';

  /** Any chat's visible branch in the addon shape (shared by currentChat and chat.get). Null when the addon may not see the chat. */
  const loadChatForAddon = async (chat: ChatSession, limit: number) => {
    if (!(await chatVisibleToAddon(chat))) return null;
    const card = await db.cards.get(chat.card_id);
    const all = await db.messages.where('chat_id').equals(chat.id).toArray();
    // The visible branch, like the chat view picks it (active swipe per parent).
    const branch = getActiveBranchMessages(all, chat.active_children);
    const personas = await loadPersonas();
    return {
      chatId: chat.id,
      cardId: chat.card_id,
      cardName: card?.name ?? '',
      messages: mapChatMessagesForAddon(branch.slice(-limit), {
        personaName: personas.find((p) => p.id === chat.persona_id)?.name,
        cardName: card?.name,
      }),
    };
  };

  return {
    chat: async ({ messages, maxTokens, temperature, task, signal, onDelta }) => {
      const settings = await loadSettings();
      const chat = await loadOpenChat();
      const spicy = isEffectiveSpicyMode(settings, chat);
      const taskKind = task ?? 'utility';
      const model = resolveTaskTextModel(settings, taskKind, spicy, chat);
      if (!model.baseUrl.trim() || !model.model.trim()) {
        throw new Error('No text model is set up in Mezzanine yet. Connect a provider in Settings → Providers.');
      }
      const omitSampling = omitSamplingForTask(settings, taskKind, spicy, chat);
      const base = resolveActiveSampling(settings, spicy);
      const sampling: SamplingParams = {
        ...base,
        max_tokens: maxTokens ?? model.maxOutputTokens ?? base.max_tokens,
        temperature: temperature ?? base.temperature,
      };
      const openAiMessages: OpenAIMessage[] = messages.map((m) => ({ role: m.role, content: m.content }));
      if (onDelta) {
        // Streaming: reasoning is split off inside streamChatCompletion, like the chat view.
        const text = await streamChatCompletion({
          baseUrl: model.baseUrl,
          apiKey: model.apiKey,
          model: model.model,
          messages: openAiMessages,
          sampling,
          omitSampling,
          signal,
          onToken: (delta) => onDelta(delta),
        });
        return { text };
      }
      const { text, finishReason } = await completeTextWithReason({
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        model: model.model,
        messages: openAiMessages,
        temperature: sampling.temperature,
        maxTokens: sampling.max_tokens,
        signal,
        reasoningEffort: sampling.reasoning_effort,
        omitSampling,
      });
      return { text, finishReason };
    },

    generateImage: async ({ prompt, negativePrompt, width, height, signal }) => {
      const settings = await loadSettings();
      const chat = await loadOpenChat();
      const spicy = isEffectiveSpicyMode(settings, chat);
      // No art style is applied: the addon writes its own prompt.
      const profile = withImageSize(resolveActiveImageProfile(settings, spicy, chat), width, height);
      const result = await generateImageWithProfile(profile, {
        prompt,
        negativePromptOverride: negativePrompt,
        signal,
      });
      return result.blob;
    },

    listCards: async ({ kind }) => {
      const all = await db.cards.toArray();
      const summaries: CardSummary[] = all
        .filter((c) => !kind || c.type === kind)
        .map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.type,
          tags: c.tags ?? [],
          updatedAt: c.updated_at,
          hasPortrait: !!c.avatar_blob_id,
        }));
      return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    },

    getCard: async (id) => {
      const card = await db.cards.get(id);
      if (!card) return null;
      const portrait = card.avatar_blob_id
        ? ((await db.mediaBlobs.get(card.avatar_blob_id))?.blob ?? null)
        : null;
      return { kind: card.type, card: storyCardToV3(card), portrait };
    },

    saveCard: async ({ card, id, portrait }) => {
      const raw = card as Record<string, unknown>;
      if (id) {
        // Update: parse the same way an import does, then keep the stored identity fields.
        const stored = await db.cards.get(id);
        if (!stored) throw new Error('Card not found.');
        const parsed = parseImportedCardJson(raw);
        const portraitId = portrait ? await saveMediaBlob(portrait) : undefined;
        const edited: StoryCard = {
          ...parsed,
          id: stored.id,
          created_at: stored.created_at,
          updated_at: Date.now(),
          avatar_blob_id: portraitId ?? stored.avatar_blob_id,
        };
        const merged = mergeCardEdits(stored, edited);
        await db.cards.put(merged);
        const personas = await loadPersonas();
        const { greetingsChanged, refreshed } = await refreshGreetingsInUntouchedChats(
          merged,
          stored,
          personaNameFor(personas)
        );
        opts.notify({
          type: 'success',
          title: `${opts.addonName} updated "${merged.name}"`,
          description: greetingsChanged
            ? refreshed > 0
              ? `Updated the greeting in ${refreshed} unstarted chat${refreshed === 1 ? '' : 's'}.`
              : 'Chats already under way keep their old greeting.'
            : undefined,
          action: {
            label: 'Undo',
            onClick: () => {
              void (async () => {
                await db.cards.put(stored);
                await refreshGreetingsInUntouchedChats(stored, merged, personaNameFor(personas));
              })();
            },
          },
        });
        return { id: merged.id, created: false };
      }
      // Create: the same code path as the app's JSON card import, then a first chat like
      // the import makes. No import-type dialog: the card keeps the type its JSON declares.
      const { card: created } = await importCardFromJsonObject(raw, portrait ?? undefined);
      const settings = await loadSettings();
      const personas = await loadPersonas();
      const { personaId, personaName } = pickPersonaForCard(created, settings, personas);
      await createChatSessionForCard(created, {
        personaId,
        personaName,
        memoryInterval: settings.advanced.default_memory_interval,
        summaryInterval: settings.advanced.default_summary_interval,
      });
      opts.notify({
        type: 'success',
        title: `${opts.addonName} created "${created.name}"`,
        action: {
          label: 'Undo',
          onClick: () => {
            void deleteCardWithChats(created.id);
          },
        },
      });
      return { id: created.id, created: true };
    },

    listLorebooks: async () => {
      const all = await db.lorebooks.toArray();
      const summaries: LorebookSummary[] = all.map((b) => ({
        id: b.id,
        name: b.name,
        description: b.description,
        entryCount: b.entries.length,
        updatedAt: b.updated_at,
      }));
      return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    },

    getLorebook: async (id) => {
      const book = await db.lorebooks.get(id);
      if (!book) return null;
      return { id: book.id, book: lorebookToData(book) };
    },

    saveLorebook: async ({ id, book }) => {
      const entries: LorebookEntry[] = book.entries.map((e) => ({
        id: e.id,
        name: e.name,
        keys: e.keys,
        content: e.content,
        enabled: e.enabled,
        priority: e.priority,
        constant: e.constant,
      }));
      if (id) {
        // Update: keep the stored identity fields, bump updated_at.
        const stored = await db.lorebooks.get(id);
        if (!stored) throw new BridgeError('failed', 'Lorebook not found.');
        await db.lorebooks.put({
          ...stored,
          name: book.name,
          description: book.description,
          entries,
          updated_at: Date.now(),
        });
        return { id: stored.id, created: false };
      }
      // Create: a fresh id and timestamps, like the Lorebook Manager's own save.
      const now = Date.now();
      const created: Lorebook = {
        id: crypto.randomUUID(),
        name: book.name,
        description: book.description,
        entries,
        created_at: now,
        updated_at: now,
      };
      await db.lorebooks.put(created);
      return { id: created.id, created: true };
    },

    setPortrait: async (id, image) => {
      const stored = await db.cards.get(id);
      if (!stored) throw new Error('Card not found.');
      const previousAvatar = stored.avatar_blob_id;
      const newBlobId = await saveMediaBlob(image);
      await db.cards.put({ ...stored, avatar_blob_id: newBlobId, updated_at: Date.now() });
      opts.notify({
        type: 'success',
        title: `${opts.addonName} set the portrait of "${stored.name}"`,
        action: {
          label: 'Undo',
          onClick: () => {
            void (async () => {
              const current = await db.cards.get(id);
              if (current) await db.cards.put({ ...current, avatar_blob_id: previousAvatar });
            })();
          },
        },
      });
    },

    cardImages: async ({ id, includeChat }) => {
      const card = await db.cards.get(id);
      if (!card) return null;
      // One unreadable image omits its own image, never the whole answer.
      const loadBlob = async (blobId: string | undefined): Promise<Blob | undefined> => {
        if (!blobId) return undefined;
        try {
          return (await db.mediaBlobs.get(blobId))?.blob ?? undefined;
        } catch {
          return undefined;
        }
      };
      const portrait = await loadBlob(card.avatar_blob_id);
      const npcs: CardImageEntry[] = [];
      const locations: CardImageEntry[] = [];
      if (card.type === 'world') {
        const npcEntry = async (npc: WorldNpc, source: 'card' | 'chat', chat?: ChatSession): Promise<CardImageEntry> => {
          const image = await loadBlob(npc.avatar_blob_id);
          return {
            id: npc.id,
            name: npc.name,
            description: npc.short_description,
            ...(npc.visual_tags?.trim() ? { visualTags: npc.visual_tags } : {}),
            ...(image ? { image } : {}),
            source,
            ...(source === 'chat' && chat ? { chatId: chat.id, chatTitle: chat.title } : {}),
          };
        };
        const locEntry = async (
          loc: WorldLocation,
          source: 'card' | 'chat',
          chat?: ChatSession
        ): Promise<CardImageEntry> => {
          const image = await loadBlob(loc.background_blob_id);
          return {
            id: loc.id,
            name: loc.name,
            description: loc.description,
            ...(loc.visual_tags?.trim() ? { visualTags: loc.visual_tags } : {}),
            ...(image ? { image } : {}),
            source,
            ...(source === 'chat' && chat ? { chatId: chat.id, chatTitle: chat.title } : {}),
          };
        };
        for (const npc of card.npcs ?? []) npcs.push(await npcEntry(npc, 'card'));
        for (const loc of card.locations ?? []) locations.push(await locEntry(loc, 'card'));
        if (includeChat) {
          // Chats reference their card directly (card_id) or as a group-chat member
          // (member_card_ids; a chat holds at most one world card in total).
          const chats = (await db.chats.toArray()).filter(
            (c) => c.card_id === id || (c.member_card_ids ?? []).includes(id)
          );
          for (const chat of chats) {
            for (const npc of chat.chat_npcs ?? []) npcs.push(await npcEntry(npc, 'chat', chat));
            for (const loc of chat.chat_locations ?? []) locations.push(await locEntry(loc, 'chat', chat));
          }
        }
      }
      return { portrait: portrait ?? null, npcs, locations };
    },

    setCardImage: async ({ id, target, targetId, chatId, image }) => {
      const card = await db.cards.get(id);
      if (!card) throw new Error('Card not found.');
      let chat: ChatSession | null = null;
      if (chatId) {
        chat = (await db.chats.get(chatId)) ?? null;
        if (!chat) throw new Error('Chat not found.');
        // Group chats can hold the world as a member card.
        if (chat.card_id !== id && !(chat.member_card_ids ?? []).includes(id)) {
          throw new Error(`Chat "${chat.title || chat.id}" does not belong to card "${card.name}".`);
        }
      }
      // A const alias, so the undo closures below keep the narrowed type.
      const targetChat = chat;
      if (targetChat) {
        if (target === 'npc') {
          const list = targetChat.chat_npcs ?? [];
          const npc = list.find((n) => n.id === targetId);
          if (!npc) throw new Error(`NPC "${targetId}" not found in chat "${targetChat.title || targetChat.id}".`);
          const previous = { avatar_blob_id: npc.avatar_blob_id, fallback_avatar_url: npc.fallback_avatar_url };
          const newBlobId = await saveMediaBlob(image);
          // Mirrors the app's storeNpcPortrait: patch the chat's NPC and clear the fallback URL.
          await db.chats.update(targetChat.id, {
            chat_npcs: list.map((n) =>
              n.id === targetId ? { ...n, avatar_blob_id: newBlobId, fallback_avatar_url: undefined } : n
            ),
          });
          const undo = async () => {
            const current = await db.chats.get(targetChat.id);
            if (!current) return;
            await db.chats.update(targetChat.id, {
              chat_npcs: (current.chat_npcs ?? []).map((n) =>
                n.id === targetId ? { ...n, ...previous } : n
              ),
            });
          };
          opts.notify({
            type: 'success',
            title: `${opts.addonName} set the portrait of "${npc.name}"`,
            action: { label: 'Undo', onClick: undo },
          });
          return;
        }
        const list = targetChat.chat_locations ?? [];
        const loc = list.find((l) => l.id === targetId);
        if (!loc) throw new Error(`Location "${targetId}" not found in chat "${targetChat.title || targetChat.id}".`);
        const previousBlobId = loc.background_blob_id;
        const newBlobId = await saveMediaBlob(image);
        await db.chats.update(targetChat.id, {
          chat_locations: list.map((l) => (l.id === targetId ? { ...l, background_blob_id: newBlobId } : l)),
        });
        const undo = async () => {
          const current = await db.chats.get(targetChat.id);
          if (!current) return;
          await db.chats.update(targetChat.id, {
            chat_locations: (current.chat_locations ?? []).map((l) =>
              l.id === targetId ? { ...l, background_blob_id: previousBlobId } : l
            ),
          });
        };
        opts.notify({
          type: 'success',
          title: `${opts.addonName} set the backdrop of "${loc.name}"`,
          action: { label: 'Undo', onClick: undo },
        });
        return;
      }
      // Card-level: patch the card and bump updated_at, like the app's own save paths.
      if (target === 'npc') {
        const list = card.npcs ?? [];
        const npc = list.find((n) => n.id === targetId);
        if (!npc) throw new Error(`NPC "${targetId}" not found on card "${card.name}".`);
        const previous = { avatar_blob_id: npc.avatar_blob_id, fallback_avatar_url: npc.fallback_avatar_url };
        const newBlobId = await saveMediaBlob(image);
        await db.cards.update(id, {
          npcs: list.map((n) =>
            n.id === targetId ? { ...n, avatar_blob_id: newBlobId, fallback_avatar_url: undefined } : n
          ),
          updated_at: Date.now(),
        });
        const undo = async () => {
          const current = await db.cards.get(id);
          if (!current) return;
          await db.cards.update(id, {
            npcs: (current.npcs ?? []).map((n) => (n.id === targetId ? { ...n, ...previous } : n)),
          });
        };
        opts.notify({
          type: 'success',
          title: `${opts.addonName} set the portrait of "${npc.name}"`,
          action: { label: 'Undo', onClick: undo },
        });
        return;
      }
      const list = card.locations ?? [];
      const loc = list.find((l) => l.id === targetId);
      if (!loc) throw new Error(`Location "${targetId}" not found on card "${card.name}".`);
      const previousBlobId = loc.background_blob_id;
      const newBlobId = await saveMediaBlob(image);
      await db.cards.update(id, {
        locations: list.map((l) => (l.id === targetId ? { ...l, background_blob_id: newBlobId } : l)),
        updated_at: Date.now(),
      });
      const undo = async () => {
        const current = await db.cards.get(id);
        if (!current) return;
        await db.cards.update(id, {
          locations: (current.locations ?? []).map((l) =>
            l.id === targetId ? { ...l, background_blob_id: previousBlobId } : l
          ),
        });
      };
      opts.notify({
        type: 'success',
        title: `${opts.addonName} set the backdrop of "${loc.name}"`,
        action: { label: 'Undo', onClick: undo },
      });
    },

    listPersonas: async () =>
      (await loadPersonas()).map((p) => ({ id: p.id, name: p.name, description: p.bio })),

    currentChat: async () => {
      const chat = await loadOpenChat();
      if (!chat) return null;
      return loadChatForAddon(chat, 200);
    },

    // --- API v3: memory, chat state and extension settings ---

    listMemories: async (chatId) => {
      const chat = await db.chats.get(chatId);
      if (!chat) return null;
      if (!(await chatVisibleToAddon(chat))) return null;
      const memories = await db.memories.where('chat_id').equals(chatId).toArray();
      return memories.map((m) => ({
        id: m.id,
        content: m.content,
        keywords: m.keywords,
        pinned: m.pinned,
        source: m.source,
        ...(m.addon_id ? { addonId: m.addon_id } : {}),
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      }));
    },

    addMemory: async ({ chatId, content, keywords, pinned, addonId }) => {
      const chat = await db.chats.get(chatId);
      if (!chat) return null;
      if (!(await chatVisibleToAddon(chat))) return null;
      const now = Date.now();
      const id = `mem-${crypto.randomUUID().slice(0, 10)}`;
      await db.memories.put({
        id,
        chat_id: chatId,
        content,
        keywords,
        pinned,
        source: 'auto',
        addon_id: addonId,
        created_at: now,
        updated_at: now,
      });
      return { id };
    },

    updateMemory: async ({ chatId, id, content, keywords, pinned }) => {
      const chat = await db.chats.get(chatId);
      if (!chat) return null;
      if (!(await chatVisibleToAddon(chat))) return null;
      const memory = await db.memories.get(id);
      if (!memory || memory.chat_id !== chatId) return false;
      await db.memories.put({
        ...memory,
        ...(content !== undefined ? { content } : {}),
        ...(keywords !== undefined ? { keywords } : {}),
        ...(pinned !== undefined ? { pinned } : {}),
        updated_at: Date.now(),
      });
      return true;
    },

    removeMemory: async ({ chatId, id }) => {
      const chat = await db.chats.get(chatId);
      if (!chat) return null;
      if (!(await chatVisibleToAddon(chat))) return null;
      const memory = await db.memories.get(id);
      if (!memory || memory.chat_id !== chatId) return false;
      await db.memories.delete(id);
      await db.memoryVectors.delete(id);
      return true;
    },

    getChat: async ({ chatId, limit }) => {
      const chat = await db.chats.get(chatId);
      if (!chat) return null;
      return loadChatForAddon(chat, limit);
    },

    getChatState: async (chatId) => {
      const chat = await db.chats.get(chatId);
      if (!chat) return null;
      if (!(await chatVisibleToAddon(chat))) return null;
      const all = await db.messages.where('chat_id').equals(chatId).toArray();
      const branch = getActiveBranchMessages(all, chat.active_children);
      return {
        summary: chat.rolling_summary,
        summaryMaxWords: chat.summary_max_words ?? 800,
        messageCount: branch.length,
        relations: Object.entries(chat.npc_relations ?? {}).map(([key, relation]) => ({
          key,
          note: relation.note,
          updatedAt: relation.updated_at,
        })),
      };
    },

    setChatSummary: async ({ chatId, summary }) => {
      const chat = await db.chats.get(chatId);
      if (!chat) return null;
      if (!(await chatVisibleToAddon(chat))) return null;
      const all = await db.messages.where('chat_id').equals(chatId).toArray();
      const branch = getActiveBranchMessages(all, chat.active_children);
      // The same write runRollingSummaryForChat makes in App.tsx: the summary plus
      // a state snapshot so a rewind can restore the story as of this point. The
      // addon covered these messages, so the next auto summary starts after them.
      await db.chats.update(chatId, {
        rolling_summary: summary,
        last_summary_msg_count: branch.length,
        state_history: withStateSnapshot(chat.state_history ?? chat.summary_history, branch.length, Date.now(), {
          summary,
        }),
        updated_at: Date.now(),
      });
      return true;
    },

    getAddonSettings: async (addonId, chatId) => {
      const addons = await listAddons();
      const manifest = addons.find((a) => a.id === addonId)?.manifest;
      if (!manifest) return {};
      const settings = await loadSettings();
      let chatValues: Record<string, unknown> | undefined;
      if (chatId) {
        const chat = await db.chats.get(chatId);
        chatValues = chat?.addon_overrides?.[addonId]?.values;
      }
      return effectiveSettings(manifest, settings.addon_extensions?.values?.[addonId], chatValues);
    },

    storageGet: (addonId, key) => addonStorageGet(addonId, key),
    storageSet: (addonId, key, value) => addonStorageSet(addonId, key, value),
    storageRemove: (addonId, key) => addonStorageRemove(addonId, key),
    storageKeys: (addonId) => addonStorageKeys(addonId),

    // --- API v2 (Phase 7c) ---

    listTextConnections: async () => {
      const settings = await loadSettings();
      let defaultId = '';
      try {
        defaultId = resolveTextTarget(settings, {}).connection.id;
      } catch {
        // No text model configured: nothing is the default.
      }
      const models = textConnectionModels(settings);
      return listTextConnectionsForAddons(settings).map((c) => ({
        ...c,
        isDefault: c.id === defaultId,
        models: models[c.id]?.models ?? [],
        ...(models[c.id]?.defaultModel ? { defaultModel: models[c.id].defaultModel } : {}),
      }));
    },

    listTextTaskDefaults: async () => {
      const settings = await loadSettings();
      const defaults = taskDefaultsForAddons(settings);
      if (!spicyAllowed(opts.addonId, settings)) defaults.chat_spicy = null;
      return defaults;
    },

    listTextModels: async (connectionId) => {
      const settings = await loadSettings();
      const connection = findConnection(settings, connectionId);
      if (!connection) throw new Error(`Unknown text connection "${connectionId}".`);
      const catalog = await fetchConnectionModels(connection);
      return catalog.map((m) => ({
        id: m.id,
        ...(typeof m.context_length === 'number' ? { contextLength: m.context_length } : {}),
      }));
    },

    chatV2: async ({ connectionId, model, system, messages, tools, toolChoice, maxTokens, temperature, task, signal, onDelta }) => {
      const settings = await loadSettings();
      const target = resolveTextTarget(settings, { connectionId, model, task });
      const result = await chatWithTools({
        connection: target.connection,
        model: target.model,
        system,
        messages,
        tools,
        toolChoice,
        temperature,
        maxTokens,
        signal,
        onText: onDelta,
      });
      return {
        text: result.text,
        ...(result.finishReason ? { finishReason: result.finishReason } : {}),
        toolCalls: result.toolCalls,
        ...(result.usage ? { usage: result.usage } : {}),
      };
    },

    listImageConnections: async () => {
      const settings = await loadSettings();
      const defaultConn = defaultImageConnection(settings);
      const models = imageConnectionModels(settings);
      return listImageConnectionsForEngine(settings).map((c) => ({
        ...c,
        isDefault: !!defaultConn && c.id === defaultConn.id,
        models: models[c.id]?.models ?? [],
        ...(models[c.id]?.defaultModel ? { defaultModel: models[c.id].defaultModel } : {}),
      }));
    },

    imageEngine: async ({ connectionId, model }) => {
      const settings = await loadSettings();
      const connection = connectionId
        ? findImageConnection(settings, connectionId)
        : defaultImageConnection(settings);
      if (!connection) {
        throw new Error(
          connectionId
            ? 'That image connection does not exist (it may have been removed).'
            : 'No image connection is set up in Mezzanine yet. Connect a provider in Settings → Images.'
        );
      }
      return {
        connection: { id: connection.id, name: connection.name, backend: connection.backend },
        engine: getImageEngineForConnection(connection, model),
      };
    },

    blobsPut: async (addonId, key, blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const size = await addonBlobsPut(addonId, key, blob.type || 'application/octet-stream', bytesToBase64(bytes));
      return { size };
    },

    blobsGet: async (addonId, key) => {
      const got = await addonBlobsGet(addonId, key);
      if (!got) return null;
      const bytes = Uint8Array.from(atob(got.dataBase64), (c) => c.charCodeAt(0));
      return { blob: new Blob([bytes], { type: got.mime }), mime: got.mime, size: got.size, updatedAt: got.updatedAt };
    },

    blobsRemove: (addonId, key) => addonBlobsRemove(addonId, key),

    blobsList: (addonId, prefix) => addonBlobsList(addonId, prefix),

    blobsUsage: (addonId) => addonBlobsUsage(addonId),

    setTitle: async (addonId, title) => {
      opts.setTitle(addonId, title);
    },

    pickFile: async ({ accept }) => {
      const file = await pickFileDialog(accept && accept.length > 0 ? accept.join(',') : '');
      if (!file) return null;
      // The handler reads text/dataUrl and refuses files over 20 MB.
      return { name: file.name, blob: file };
    },

    saveFile: async ({ name, blob }) => {
      // saveBlobFile triggers a download via an anchor; it cannot tell a cancelled save
      // dialog from a success, so we report saved either way.
      await saveBlobFile(blob, name);
      return true;
    },

    fetch: async ({ url, method, headers, body, signal }) => {
      const res = await platformFetch(url, {
        method,
        headers,
        body,
        signal,
        timeoutMs: 60_000,
        // No redirect following: a declared site must not bounce the request to an
        // undeclared host. The Tauri http plugin honors maxRedirections: 0 and returns
        // the 3xx as-is. (Plain window.fetch ignores it; addons only run in the app.)
        maxRedirections: 0,
      });
      const declared = Number(res.headers.get('content-length') ?? '');
      if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
        throw new Error('The response is too large (max 20 MB).');
      }
      const blob = await readCappedBlob(res, MAX_FILE_BYTES);
      return { status: res.status, headers: responseHeadersForAddon(res.headers), blob };
    },
  };
}
