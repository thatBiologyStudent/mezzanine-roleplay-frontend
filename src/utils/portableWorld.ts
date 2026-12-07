/**
 * Portable world export.
 *
 * FolioRP runs a world card as a narrator at chat time: the narrator rules, the NPC roster and
 * the known locations are added to the prompt by the app, and NPCs/locations live in a
 * FolioRP-only extension. Other apps (Wyvern, SillyTavern, …) see none of that, so a plain export
 * behaves like a single character named after the world.
 *
 * This module writes those parts into the standard card fields every app reads, the way Wyvern
 * exports its own narrator cards:
 * - system prompt and post-history instructions carry the narrator rules;
 * - the description lists the world's people and places;
 * - every NPC and location becomes a named lorebook entry triggered by its name.
 *
 * The untouched originals are kept in `extensions.foliorp.portable`, and the generated lorebook
 * entries are marked, so importing the file back into FolioRP restores the world exactly.
 */
import type { LorebookEntry, StoryCard, WorldLocation, WorldNpc } from '../types';
import { DEFAULT_ADVANCED_SETTINGS } from '../services/llm/promptDefaults';

export type GeneratedEntrySource = 'npc' | 'location';

/** A character_book entry in the shape SillyTavern and Wyvern write. */
export interface PortableBookEntry {
  id: string;
  name: string;
  comment: string;
  keys: string[];
  secondary_keys: string[];
  content: string;
  enabled: boolean;
  constant: boolean;
  selective: boolean;
  case_sensitive: boolean;
  insertion_order: number;
  priority: number;
  position: 'before_char' | 'after_char';
  extensions: Record<string, unknown>;
}

/** Original FolioRP fields, restored on re-import. */
export interface PortableOriginals {
  description: string;
  personality: string;
  system_prompt: string;
  post_history_instructions?: string;
}

/** Words that are titles or articles, not names someone would be called by on their own. */
const NON_NAME_WORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'von', 'van', 'de', 'du', 'la', 'le',
  'sir', 'ser', 'dame', 'lord', 'lady', 'king', 'queen', 'prince', 'princess', 'duke', 'duchess',
  'baron', 'baroness', 'count', 'countess', 'captain', 'capt', 'commander', 'general', 'sergeant',
  'lieutenant', 'admiral', 'master', 'mistress', 'mister', 'mr', 'mrs', 'ms', 'miss', 'dr', 'doctor',
  'professor', 'father', 'mother', 'brother', 'sister', 'old', 'young', 'elder', 'saint', 'st',
  'high', 'grand', 'chief', 'mayor', 'magistrate', 'abbot', 'priest', 'priestess',
]);

/** Trigger words for an NPC: the full name, plus the first real name word ("Kaelen" for "Captain Kaelen Orlov"). */
export function npcKeys(name: string): string[] {
  const full = name.trim();
  if (!full) return [];
  const keys = [full];
  const words = full.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}'’-]/gu, ''));
  const first = words.find((w) => w.length > 2 && !NON_NAME_WORDS.has(w.toLowerCase()));
  if (first && first.toLowerCase() !== full.toLowerCase()) keys.push(first);
  return keys;
}

/** Trigger words for a place: its name, and the name without a leading "The". */
export function locationKeys(name: string): string[] {
  const full = name.trim();
  if (!full) return [];
  const keys = [full];
  const bare = full.replace(/^the\s+/i, '');
  if (bare && bare.toLowerCase() !== full.toLowerCase()) keys.push(bare);
  return keys;
}

function firstSentence(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const match = flat.match(/^.+?[.!?](?=\s|$)/);
  const sentence = match ? match[0] : flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

function entry(
  id: string,
  name: string,
  keys: string[],
  content: string,
  source: GeneratedEntrySource | null,
  extra: Partial<PortableBookEntry> = {}
): PortableBookEntry {
  return {
    id,
    name,
    comment: '',
    keys,
    secondary_keys: [],
    content,
    enabled: true,
    constant: false,
    selective: false,
    case_sensitive: false,
    insertion_order: 100,
    priority: 10,
    position: 'before_char',
    extensions: {
      position: 0,
      depth: 4,
      role: 0,
      ...(source ? { foliorp: { generated: source } } : {}),
    },
    ...extra,
  };
}

function mergeKeys(base: string[], extra?: string[]): string[] {
  const seen = new Set<string>();
  return [...base, ...(extra ?? [])].filter((k) => {
    const key = k.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function npcEntry(npc: WorldNpc): PortableBookEntry {
  const lines = [`${npc.name}: ${npc.short_description.trim() || 'A person in this world.'}`];
  if (npc.visual_tags.trim()) lines.push(`Appearance: ${npc.visual_tags.trim()}`);
  return entry(`npc-${npc.id}`, npc.name, mergeKeys(npcKeys(npc.name), npc.keywords), lines.join('\n'), 'npc');
}

export function locationEntry(loc: WorldLocation): PortableBookEntry {
  const lines = [`${loc.name}: ${loc.description.trim() || 'A place in this world.'}`];
  if (loc.visual_tags?.trim()) lines.push(`Looks like: ${loc.visual_tags.trim()}`);
  return entry(`loc-${loc.id}`, loc.name, mergeKeys(locationKeys(loc.name), loc.keywords), lines.join('\n'), 'location');
}

export function lorebookEntry(e: LorebookEntry, idx: number): PortableBookEntry {
  return entry(e.id, e.name || `Entry ${idx + 1}`, e.keys, e.content, null, {
    enabled: e.enabled,
    constant: e.constant ?? false,
    priority: e.priority ?? 10,
    insertion_order: 100 + idx,
  });
}

/** The description other apps see: premise, rules, and who and what exists in the world. */
export function portableDescription(card: StoryCard): string {
  const parts: string[] = [
    `{{char}} is a whole world, not a single character. The AI is its narrator and plays every person in it except {{user}}.`,
  ];
  if (card.description.trim()) parts.push(`## World Premise\n${card.description.trim()}`);
  if (card.personality.trim()) parts.push(`## World Rules & Lore\n${card.personality.trim()}`);
  const npcs = card.npcs.filter((n) => n.name.trim());
  if (npcs.length > 0) {
    parts.push(
      `## People of this world\n${npcs
        .map((n) => `- ${n.name}${n.short_description.trim() ? `: ${firstSentence(n.short_description)}` : ''}`)
        .join('\n')}`
    );
  }
  const locs = (card.locations ?? []).filter((l) => l.name.trim());
  if (locs.length > 0) {
    parts.push(
      `## Places in this world\n${locs
        .map((l) => `- ${l.name}${l.description.trim() ? `: ${firstSentence(l.description)}` : ''}`)
        .join('\n')}`
    );
  }
  return parts.join('\n\n');
}

/** Narrator rules: the card's own system prompt, or FolioRP's default world narrator prompt. */
export function portableSystemPrompt(card: StoryCard): string {
  const own = card.system_prompt.trim();
  return own || DEFAULT_ADVANCED_SETTINGS.world_main_prompt;
}

/** Read last, right before the reply: narrator duty and the speaker-section format. */
export function portablePostHistory(card?: StoryCard): string {
  const own = card?.post_history_instructions?.trim() ?? '';
  // A card whose own prompts take over keeps its own output format.
  if (card?.custom_prompts && own) return own;
  return [
    'You are the narrator of {{char}} and voice every person in it. Never write actions, words, thoughts or feelings for {{user}}.',
    'The people and places listed in the description, and the lore entries, are canon: keep their names, roles and looks consistent.',
    card?.custom_prompts ? '' : DEFAULT_ADVANCED_SETTINGS.world_speaker_instruction,
    own,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export const PORTABLE_CREATOR_NOTE =
  'World card exported from Mezzanine. The AI narrates the world and plays every NPC; the people and places are listed in the description and have their own lorebook entries, triggered by their names.';

export function portableOriginals(card: StoryCard): PortableOriginals {
  return {
    description: card.description,
    personality: card.personality,
    system_prompt: card.system_prompt,
    post_history_instructions: card.post_history_instructions ?? '',
  };
}

/** Entries made by this export (NPCs, locations): skipped on re-import into FolioRP. */
export function generatedEntrySource(raw: Record<string, unknown>): GeneratedEntrySource | null {
  const ext = raw.extensions;
  if (!ext || typeof ext !== 'object') return null;
  const foliorp = (ext as Record<string, unknown>).foliorp;
  if (!foliorp || typeof foliorp !== 'object') return null;
  const source = (foliorp as Record<string, unknown>).generated;
  return source === 'npc' || source === 'location' ? source : null;
}
