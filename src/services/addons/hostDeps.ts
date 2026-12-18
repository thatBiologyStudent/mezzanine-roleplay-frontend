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
  SamplingParams,
  StoryCard,
  ToastItem,
  UserPersona,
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
import { getActiveBranchMessages, type OpenAIMessage } from '../llm/logic';
import {
  chatWithTools,
  fetchConnectionModels,
  listTextConnectionsForAddons,
  resolveTextTarget,
} from '../llm/toolChat';
import {
  findConnection,
  findImageConnection,
  findSavedTextModel,
  isEffectiveSpicyMode,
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
} from './api';
import type { AddonHostDeps, CardSummary, CurrentChatMessage } from './handlers/deps';
import { bytesToBase64, MAX_FILE_BYTES } from './handlers/dataUrl';

export interface HostDepsOpts {
  notify: (toast: Omit<ToastItem, 'id'>) => void;
  /** The chat the user currently has open, if any. */
  getOpenChat: () => { chatId: string } | null;
  setTitle: (addonId: string, title: string) => void;
  /** Display name used in toasts ("<name> created …"). */
  addonName: string;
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

/**
 * Whether the model resolveTaskTextModel picks for this task is a saved model that rejects
 * sampling params. Mirrors resolveTaskTextModel's pick order: the task's saved model, the
 * utility saved model, then (unless the utility connection is enabled) the chat model.
 */
function omitSamplingForTask(
  settings: AppSettings,
  task: 'creation' | 'utility',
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

  const personaNameFor = (personas: UserPersona[]) => (chat: ChatSession) =>
    personas.find((p) => p.id === chat.persona_id)?.name || 'Traveler';

  return {
    chat: async ({ messages, maxTokens, temperature, task, signal, onDelta }) => {
      const settings = await loadSettings();
      const chat = await loadOpenChat();
      const spicy = isEffectiveSpicyMode(settings, chat);
      const taskKind = task === 'creation' ? 'creation' : 'utility';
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

    listPersonas: async () =>
      (await loadPersonas()).map((p) => ({ id: p.id, name: p.name, description: p.bio })),

    currentChat: async () => {
      const chat = await loadOpenChat();
      if (!chat) return null;
      const card = await db.cards.get(chat.card_id);
      const all = await db.messages.where('chat_id').equals(chat.id).toArray();
      // The visible branch, like the chat view picks it (active swipe per parent).
      const branch = getActiveBranchMessages(all, chat.active_children);
      const personas = await loadPersonas();
      return {
        chatId: chat.id,
        cardId: chat.card_id,
        cardName: card?.name ?? '',
        messages: mapChatMessagesForAddon(branch.slice(-200), {
          personaName: personas.find((p) => p.id === chat.persona_id)?.name,
          cardName: card?.name,
        }),
      };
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
      return listTextConnectionsForAddons(settings).map((c) => ({ ...c, isDefault: c.id === defaultId }));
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
      return listImageConnectionsForEngine(settings).map((c) => ({
        ...c,
        isDefault: !!defaultConn && c.id === defaultConn.id,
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
