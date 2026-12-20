/**
 * "Turn into a world": a character chat that grew a cast of its own becomes a world chat.
 *
 * Nothing is changed in place. A new world card is made (the character becomes its first NPC) and
 * the chat is copied onto it with every message, swipe, memory, thread and plan. The original card
 * and chat stay as they are.
 *
 * The roster is drafted in one model call from compact sources only (the story summary, saved
 * memories and thread titles), so the cost does not grow with the length of the chat.
 */
import type { ChatMessage, ChatSession, MemoryEntry, StoryCard, WorldLocation, WorldNpc } from '../types';
import { clip, completeTextWithReason, stripReasoning } from './llm/client';
import { ROOT_PARENT_KEY } from './llm/logic';

export interface WorldDraftEntry {
  name: string;
  description: string;
}

export interface WorldDraft {
  name: string;
  premise: string;
  rules: string;
  npcs: WorldDraftEntry[];
  locations: WorldDraftEntry[];
}

/** How much of each source goes to the model. */
const SUMMARY_CHARS = 8000;
const MEMORY_CHARS = 6000;
const CARD_CHARS = 2500;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** The character's own text with `{{char}}` filled in, since a world uses `{{char}}` for its narrator. */
function ownText(card: StoryCard, text: string): string {
  return text.replace(/\{\{char\}\}/gi, card.nickname?.trim() || card.name).trim();
}

/** Memories for the draft: pinned first, then newest, until the budget is used. */
export function memoriesForDraft(memories: MemoryEntry[], budget = MEMORY_CHARS): string[] {
  const ordered = [...memories].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.created_at - a.created_at);
  const out: string[] = [];
  let used = 0;
  for (const m of ordered) {
    const line = m.content.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (used + line.length > budget) continue;
    out.push(line);
    used += line.length;
  }
  return out;
}

export function worldDraftSources(params: {
  card: StoryCard;
  chat: ChatSession;
  memories: MemoryEntry[];
}): string {
  const { card, chat } = params;
  const mems = memoriesForDraft(params.memories);
  const threads = (chat.threads ?? []).filter((t) => t.status === 'open').map((t) => t.title.trim()).filter(Boolean);
  return [
    `# The character this chat started with: ${card.name}`,
    card.description.trim() && `## Description\n${clip(ownText(card, card.description), CARD_CHARS)}`,
    card.scenario.trim() && `## Original scenario\n${clip(ownText(card, card.scenario), 1200)}`,
    `# Story so far (summary)\n${chat.rolling_summary.trim() ? clip(chat.rolling_summary.trim(), SUMMARY_CHARS) : '(no summary yet)'}`,
    mems.length > 0 && `# Remembered facts\n${mems.map((m) => `- ${m}`).join('\n')}`,
    threads.length > 0 && `# Open plot threads\n${threads.map((t) => `- ${t}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function worldDraftSystemPrompt(characterName: string, personaName: string): string {
  return `A roleplay began as a one-on-one chat with the character ${characterName} and grew into a whole setting with its own people and places. Turn it into a world card: a narrator runs the world, ${characterName} becomes one of its characters, and the player keeps playing as ${personaName}.

From the material given, write:
- name: a short title for the world (2–5 words), not just the character's name.
- premise: 120–250 words on the setting as it stands now: where and when, its tone, what is going on, and the player's place in it. Describe the world, not a retelling of the story.
- rules: up to 120 words on how this world works (customs, powers, dangers, what is normal here). Leave it empty if nothing stands out.
- people: every named person who matters, except ${characterName} and ${personaName}. One to two sentences each: who they are and how they relate to the others. Leave out unnamed extras ("a guard").
- places: every named place the story uses, one sentence each.

Use only what the material shows; do not invent new people or places.

Answer in exactly this format, nothing else:
<name>the world's title</name>
<premise>the premise</premise>
<rules>the rules, or nothing</rules>
<npc name="Full Name">description</npc>
<place name="Place Name">description</place>`;
}

const SECTION_NAMES = ['name', 'premise', 'rules', 'npc', 'place'];

/**
 * One section of the answer. Tolerates what models often do: a missing closing tag (the section
 * then runs to the next tag), or Markdown instead of tags ("**Premise:** …", "## Premise").
 */
export function draftSection(text: string, name: string): string {
  const next = `(?=<\\/?(?:${SECTION_NAMES.join('|')})\\b|$)`;
  const tagged = text.match(new RegExp(`<${name}\\s*>\\s*([\\s\\S]*?)\\s*(?:</${name}\\s*>|${next})`, 'i'));
  if (tagged) return tagged[1].trim();
  const labels = `(?:${SECTION_NAMES.join('|')}|world name|title|people|places|world rules)`;
  const md = text.match(
    new RegExp(`(?:^|\\n)\\s*(?:#+\\s*)?\\**${name}\\**\\s*:?\\**\\s*:?\\s*([\\s\\S]*?)(?=\\n\\s*(?:#+\\s*)?\\**${labels}\\**\\s*:|\\n\\s*<|$)`, 'i')
  );
  return md ? md[1].replace(/^\*+|\*+$/g, '').trim() : '';
}

function entries(text: string, name: string, exclude: Set<string>): WorldDraftEntry[] {
  const out: WorldDraftEntry[] = [];
  const seen = new Set<string>();
  // The closing tag may be missing: an entry then runs to the next tag.
  const re = new RegExp(`<${name}\\s+name\\s*=\\s*["“']([^"”']+)["”']\\s*>([\\s\\S]*?)(?=</${name}\\s*>|<(?:npc|place|/?(?:name|premise|rules))\\b|$)`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const entryName = m[1].trim();
    const key = norm(entryName);
    if (!key || seen.has(key) || exclude.has(key)) continue;
    seen.add(key);
    out.push({ name: entryName, description: m[2].replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** Reads the drafted world. `exclude` names (the character, the persona) never become roster entries. */
export function parseWorldDraft(raw: string, exclude: string[]): WorldDraft {
  const text = stripReasoning(raw).replace(/```[a-z]*\n?/gi, '');
  const skip = new Set(exclude.map(norm).filter(Boolean));
  // Also skip a bare first name of an excluded person ("Mara" for "Mara Vell").
  for (const n of [...skip]) skip.add(n.split(' ')[0]);
  const draft: WorldDraft = {
    name: draftSection(text, 'name').split('\n')[0].trim(),
    premise: draftSection(text, 'premise'),
    rules: draftSection(text, 'rules'),
    npcs: entries(text, 'npc', skip),
    locations: entries(text, 'place', new Set()),
  };
  if (!draft.premise) {
    const shown = text.replace(/\s+/g, ' ').trim();
    throw new Error(
      shown
        ? `The model's answer had no world premise. It began: "${clip(shown, 160)}". Try again or pick another model for card creation.`
        : 'The model returned an empty answer (some refuse or only "think"). Try again or pick another model for card creation.'
    );
  }
  return draft;
}

export async function draftWorldFromChat(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  card: StoryCard;
  chat: ChatSession;
  memories: MemoryEntry[];
  personaName: string;
}): Promise<WorldDraft> {
  const characterName = params.card.nickname?.trim() || params.card.name;
  const { text: raw, finishReason } = await completeTextWithReason({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.5,
    // Reasoning models spend part of this on thinking; the answer itself is about 1–2k tokens.
    maxTokens: 8000,
    reasoningEffort: 'low',
    timeoutMs: 240000,
    messages: [
      { role: 'system', content: worldDraftSystemPrompt(characterName, params.personaName) },
      { role: 'user', content: worldDraftSources(params) },
    ],
  });
  try {
    return parseWorldDraft(raw, [params.card.name, characterName, params.personaName]);
  } catch (err) {
    if (finishReason === 'length') {
      throw new Error("The model's answer was cut off by its output limit before the premise was done. Try again, or pick a model with a larger output limit for card creation.");
    }
    throw err;
  }
}

/** The character as a prewritten NPC of the new world. */
export function characterAsNpc(card: StoryCard, id: string, now: number): WorldNpc {
  const description = [
    card.description.trim() && clip(ownText(card, card.description), CARD_CHARS),
    card.personality.trim() && `Personality: ${clip(ownText(card, card.personality), 800)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const nickname = card.nickname?.trim();
  return {
    id,
    name: nickname || card.name,
    short_description: description,
    visual_tags: card.visual_tags,
    avatar_blob_id: card.avatar_blob_id,
    fallback_avatar_url: card.fallback_avatar_url,
    active_in_scene: true,
    ...(nickname && nickname !== card.name ? { keywords: [card.name] } : {}),
    created_at: now,
  };
}

export interface WorldConversion {
  card: StoryCard;
  chat: ChatSession;
  messages: ChatMessage[];
  memories: MemoryEntry[];
}

/**
 * Everything the conversion writes. `draft` is what the player kept in the dialog.
 * Message ids are remapped across the whole tree, so swipes and branches come along.
 */
export function buildWorldConversion(params: {
  card: StoryCard;
  chat: ChatSession;
  messages: ChatMessage[];
  memories: MemoryEntry[];
  draft: WorldDraft;
  now: number;
  createId: (prefix: string) => string;
}): WorldConversion {
  const { card, chat, draft, now, createId } = params;
  const cardId = createId('card');
  const chatId = createId('chat');
  const mainNpc = characterAsNpc(card, createId('npc'), now);

  const world: StoryCard = {
    id: cardId,
    type: 'world',
    name: draft.name.trim() || `${card.name}'s World`,
    avatar_blob_id: card.avatar_blob_id,
    fallback_avatar_url: card.fallback_avatar_url,
    description: draft.premise.trim(),
    personality: draft.rules.trim(),
    scenario: '',
    first_message: '',
    mes_example: '',
    system_prompt: '',
    message_style: card.message_style,
    story_start: card.story_start,
    art_style_id: card.art_style_id,
    preferred_persona_id: card.preferred_persona_id,
    persona_progress: card.persona_progress ? { ...card.persona_progress } : undefined,
    visual_tags: '',
    lorebook: card.lorebook.map((e) => ({ ...e })),
    npcs: [mainNpc],
    locations: [],
    linked_lorebook_ids: card.linked_lorebook_ids ? [...card.linked_lorebook_ids] : undefined,
    linked_card_ids: card.linked_card_ids ? [...card.linked_card_ids] : undefined,
    creator: card.creator,
    tags: [...card.tags],
    created_at: now,
    updated_at: now,
  };

  const idMap = new Map<string, string>();
  for (const m of params.messages) idMap.set(m.id, createId('msg'));
  const messages = params.messages.map((m) => ({
    ...m,
    id: idMap.get(m.id)!,
    chat_id: chatId,
    parent_id: m.parent_id ? (idMap.get(m.parent_id) ?? null) : null,
  }));
  const activeChildren: Record<string, string> = {};
  for (const [parent, child] of Object.entries(chat.active_children ?? {})) {
    const to = idMap.get(child);
    if (!to) continue;
    activeChildren[parent === ROOT_PARENT_KEY ? parent : (idMap.get(parent) ?? parent)] = to;
  }

  const known = new Set([norm(mainNpc.name), ...(chat.chat_npcs ?? []).map((n) => norm(n.name))]);
  const chatNpcs: WorldNpc[] = [...(chat.chat_npcs ?? [])];
  for (const n of draft.npcs) {
    if (!n.name.trim() || known.has(norm(n.name))) continue;
    known.add(norm(n.name));
    chatNpcs.push({
      id: createId('npc'),
      name: n.name.trim(),
      short_description: n.description.trim(),
      visual_tags: '',
      active_in_scene: false,
      created_at: now,
    });
  }
  const knownPlaces = new Set((chat.chat_locations ?? []).map((l) => norm(l.name)));
  const chatLocations: WorldLocation[] = [...(chat.chat_locations ?? [])];
  for (const l of draft.locations) {
    if (!l.name.trim() || knownPlaces.has(norm(l.name))) continue;
    knownPlaces.add(norm(l.name));
    chatLocations.push({ id: createId('loc'), name: l.name.trim(), description: l.description.trim(), created_at: now });
  }

  // How the character saw you carries over to the NPC they became.
  const relations = chat.npc_relations ? { ...chat.npc_relations } : undefined;
  if (relations?.[`card:${card.id}`]) {
    relations[mainNpc.id] = relations[`card:${card.id}`];
    delete relations[`card:${card.id}`];
  }

  const newChat: ChatSession = {
    ...chat,
    id: chatId,
    card_id: cardId,
    title: `${chat.title} (World)`,
    active_children: activeChildren,
    active_leaf_id: chat.active_leaf_id ? (idMap.get(chat.active_leaf_id) ?? null) : null,
    chat_npcs: chatNpcs,
    chat_locations: chatLocations,
    npc_relations: relations,
    forked_from_chat_id: chat.id,
    created_at: now,
    updated_at: now,
  };

  const memories = params.memories.map((m) => ({ ...m, id: createId('mem'), chat_id: chatId }));
  return { card: world, chat: newChat, messages, memories };
}
