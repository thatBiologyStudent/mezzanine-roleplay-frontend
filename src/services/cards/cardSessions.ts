/**
 * Card/chat persistence shared by App.tsx and the addon host (cards.save). Extracted from
 * App.tsx (createNewChatForCard, handleSaveCard, handleDeleteCard) so both call the same
 * code; behaviour is unchanged.
 */
import { db } from '../../db';
import type { AppSettings, ChatSession, StoryCard, UserPersona } from '../../types';
import {
  buildGreetingMessages,
  DEFAULT_STORY_TIME,
  openingScenePresence,
  ROOT_PARENT_KEY,
} from '../llm/logic';

/** The persona a new chat on this card starts with. */
export function pickPersonaForCard(
  card: StoryCard,
  settings: Pick<AppSettings, 'default_persona_id'>,
  personas: UserPersona[]
): { personaId: string; personaName: string } {
  // Each card remembers the persona you last played it with.
  const preferred = card.preferred_persona_id && personas.some((p) => p.id === card.preferred_persona_id);
  const personaId = preferred
    ? card.preferred_persona_id!
    : settings.default_persona_id || personas[0]?.id || 'persona-chronicler';
  const personaName = personas.find((p) => p.id === personaId)?.name || 'Traveler';
  return { personaId, personaName };
}

export interface NewChatOptions {
  personaId: string;
  personaName: string;
  memoryInterval: number;
  summaryInterval: number;
  now?: number;
}

/**
 * Create the first chat session for a card: the greeting and alternate greetings become
 * sibling openings you can swipe between. DB only — the caller sets the active selection.
 */
export async function createChatSessionForCard(card: StoryCard, opts: NewChatOptions): Promise<ChatSession> {
  const now = opts.now ?? Date.now();
  const chatId = `chat-${crypto.randomUUID().slice(0, 10)}`;

  const activeChildren: Record<string, string> = {};
  let activeLeafId: string | null = null;

  const greetingMessages = buildGreetingMessages(card, chatId, opts.personaName, now);
  if (greetingMessages.length > 0) {
    await db.messages.bulkPut(greetingMessages);
    activeChildren[ROOT_PARENT_KEY] = greetingMessages[0].id;
    activeLeafId = greetingMessages[0].id;
  }

  const session: ChatSession = {
    id: chatId,
    card_id: card.id,
    title: `Session ${new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    persona_id: opts.personaId,
    active_leaf_id: activeLeafId,
    active_children: activeChildren,
    authors_note: '',
    authors_note_depth: 2,
    scan_depth: 6,
    memory_interval: opts.memoryInterval,
    summary_interval: opts.summaryInterval,
    last_memory_msg_count: activeLeafId ? 1 : 0,
    last_summary_msg_count: 0,
    rolling_summary: '',
    auto_visualize_every: 0,
    spicy_override: 'inherit',
    // The story clock starts where the card says, else at the default start.
    current_story_time: card.story_start ?? DEFAULT_STORY_TIME,
    chat_npcs: [],
    chat_locations: [],
    // Worlds start with only the people the greeting brings on stage.
    npc_scene_overrides:
      card.type === 'world' && card.npcs.length > 0
        ? openingScenePresence(card.npcs, card.first_message)
        : {},
    created_at: now,
    updated_at: now,
  };
  await db.chats.put(session);
  return session;
}

/**
 * Merge an edited card over the stored one: persona progress and location backdrops change
 * outside the editor, so the stored ones win. Linked lorebook and card ids the edit does not
 * set (e.g. a save built from card JSON) also stay as stored.
 */
export function mergeCardEdits(previous: StoryCard | undefined, edited: StoryCard): StoryCard {
  if (!previous) return edited;
  return {
    ...edited,
    linked_lorebook_ids: edited.linked_lorebook_ids ?? previous.linked_lorebook_ids,
    linked_card_ids: edited.linked_card_ids ?? previous.linked_card_ids,
    preferred_persona_id: previous.preferred_persona_id ?? edited.preferred_persona_id,
    persona_progress: previous.persona_progress ?? edited.persona_progress,
    locations: (edited.locations ?? []).map((l) => {
      const stored = previous.locations?.find((pl) => pl.id === l.id);
      return stored?.background_blob_id && !l.background_blob_id
        ? { ...l, background_blob_id: stored.background_blob_id }
        : l;
    }),
  };
}

export interface GreetingRefresh {
  greetingsChanged: boolean;
  refreshed: number;
}

/**
 * Chats hold a copy of the greetings. Refresh them in chats that are still just the
 * greetings (untouched); chats under way keep their old greeting.
 */
export async function refreshGreetingsInUntouchedChats(
  card: StoryCard,
  previous: StoryCard,
  personaNameFor: (chat: ChatSession) => string
): Promise<GreetingRefresh> {
  const greetingsChanged =
    previous.first_message !== card.first_message ||
    JSON.stringify(previous.alternate_greetings ?? []) !== JSON.stringify(card.alternate_greetings ?? []);
  if (!greetingsChanged || !card.first_message.trim()) return { greetingsChanged, refreshed: 0 };
  let refreshed = 0;
  const chats = await db.chats.where('card_id').equals(card.id).toArray();
  for (const chat of chats) {
    const msgs = await db.messages.where('chat_id').equals(chat.id).toArray();
    if (msgs.length === 0 || msgs.some((m) => m.role !== 'assistant' || m.parent_id !== null)) continue;
    const fresh = buildGreetingMessages(card, chat.id, personaNameFor(chat), Date.now());
    await db.transaction('rw', [db.messages, db.chats], async () => {
      await db.messages.bulkDelete(msgs.map((m) => m.id));
      await db.messages.bulkPut(fresh);
      await db.chats.update(chat.id, {
        active_children: { [ROOT_PARENT_KEY]: fresh[0].id },
        active_leaf_id: fresh[0].id,
        ...(card.type === 'world' && card.npcs.length > 0
          ? { npc_scene_overrides: openingScenePresence(card.npcs, card.first_message) }
          : {}),
      });
    });
    refreshed += 1;
  }
  return { greetingsChanged, refreshed };
}

/** Delete a card with its chats, their messages and memories, and unlink it from other cards. */
export async function deleteCardWithChats(cardId: string): Promise<void> {
  const relatedChats = await db.chats.where('card_id').equals(cardId).toArray();
  await db.transaction('rw', [db.cards, db.chats, db.messages, db.memories], async () => {
    for (const ch of relatedChats) {
      await db.messages.where('chat_id').equals(ch.id).delete();
      await db.memories.where('chat_id').equals(ch.id).delete();
    }
    await db.chats.where('card_id').equals(cardId).delete();
    await db.cards.toCollection().modify((c) => {
      if (c.linked_card_ids?.includes(cardId)) {
        c.linked_card_ids = c.linked_card_ids.filter((id) => id !== cardId);
      }
    });
    await db.cards.delete(cardId);
  });
}
