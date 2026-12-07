import { convertSpeakerLines } from '../services/chatImport';
import type { LorebookEntry, StoryCard, WorldLocation, WorldNpc } from '../types';

/**
 * Character cards from Wyvern (and many from Chub/JanitorAI) carry a whole cast and setting in
 * their lorebook: one entry per supporting character and per place. Run as a character card,
 * those people only exist when a keyword happens to trigger their entry. As a world card they
 * become NPCs and locations the narrator always knows about. This module spots such cards and
 * converts them.
 */

const PLACE_WORDS =
  /\b(pier|harbou?r|breakwater|docks?|port|pub|inn|tavern|rest|bar|diner|caf[eé]|restaurant|chapel|church|cathedral|temple|shrine|library|archives?|hall|station|grocer|shop|store|market|surgery|clinic|hospital|road|street|lane|square|plaza|bridge|castle|keep|tower|fort(ress)?|palace|manor|mansion|house|cottage|estate|cellar|basement|school|academy|university|forest|woods?|cave|mine|lake|river|bay|coast|beach|cliffs?|bluffs?|mountain|valley|village|town|city|district|quarter|camp|base|ship|office|apartment|garden|park|cemetery|graveyard|farm|mill|warehouse|factory|lab(oratory)?|arena|theat(er|re)|club|hotel|motel|bank|prison|jail)\b/i;

export type BookEntryKind = 'person' | 'place' | 'other';

/** Guess whether a lorebook entry describes a person, a place or something else. */
export function classifyBookEntry(entry: Pick<LorebookEntry, 'name' | 'content' | 'keys'>): BookEntryKind {
  const name = (entry.name ?? entry.keys[0] ?? '').trim();
  const text = entry.content;
  const personPronouns = (text.match(/\b(he|she|him|his|hers|himself|herself)\b/gi) ?? []).length;
  const sentenceHeShe = (text.match(/(?:^|[.!?]\s+)(?:He|She)\b/g) ?? []).length;
  const sentenceIt = (text.match(/(?:^|[.!?]\s+)(?:It|Its)\b/g) ?? []).length;
  const firstSentence = text.split(/(?<=[.!?])\s/)[0] ?? '';

  if (/^the\s/i.test(name) || /&/.test(name) || PLACE_WORDS.test(name)) {
    // "Dr. Julian Ward" and "Lyndon Hunt" never get here; a surname like "Hall" needs pronouns to win.
    if (sentenceHeShe >= 2 && sentenceIt === 0 && !/^the\s/i.test(name) && !/&/.test(name)) return 'person';
    return 'place';
  }
  if (sentenceHeShe >= 1 || personPronouns >= 3) return 'person';
  // they/them characters: "Sarah is the officer… They are brisk…"
  const theyCount = (text.match(/\b(they|them|their|themselves)\b/gi) ?? []).length;
  const firstName = name.split(/\s+/).find((w) => /^[A-Z][a-z]/.test(w) && !/^(Dr|Mr|Mrs|Ms|Sir|Lady|Lord)\.?$/.test(w));
  const namedAgain = firstName ? new RegExp(`(?:^|[.!?]\\s+)${firstName}\\b`, 'g') : null;
  if (theyCount >= 3 && namedAgain && (text.match(namedAgain) ?? []).length >= 2) return 'person';
  if (sentenceIt >= 1 || PLACE_WORDS.test(firstSentence)) return 'place';
  return 'other';
}

export interface WorldCandidate {
  people: LorebookEntry[];
  places: LorebookEntry[];
}

/**
 * A character card whose lorebook describes other people: worth importing as a world.
 * The card's own character is not counted.
 */
export function worldCandidate(card: Pick<StoryCard, 'type' | 'name' | 'nickname' | 'lorebook'>): WorldCandidate | null {
  if (card.type !== 'character') return null;
  const selves = [card.name, card.nickname ?? ''].map((n) => n.trim().toLowerCase()).filter(Boolean);
  const people: LorebookEntry[] = [];
  const places: LorebookEntry[] = [];
  for (const e of card.lorebook) {
    if (!e.enabled || !e.content.trim()) continue;
    if (selves.includes((e.name ?? '').trim().toLowerCase())) continue;
    const kind = classifyBookEntry(e);
    if (kind === 'person') people.push(e);
    else if (kind === 'place') places.push(e);
  }
  return people.length >= 1 ? { people, places } : null;
}

/** Split off a trailing "Visual description:" / "Appearance:" paragraph for image prompts. */
export function splitAppearance(content: string): { text: string; look: string } {
  const m = content.match(/(?:^|\n)\s*(?:\*\*)?(?:visual description|appearance|looks?)(?:\*\*)?\s*:\s*([\s\S]+)$/i);
  if (!m || m.index === undefined) return { text: content.trim(), look: '' };
  const text = content.slice(0, m.index).trim();
  return text ? { text, look: m[1].trim() } : { text: content.trim(), look: '' };
}

/**
 * Turn the card into a world: its own character becomes the first NPC, the people and places
 * from the lorebook become NPCs and locations, and the rest of the lorebook stays.
 */
export function convertToWorld(
  card: StoryCard,
  candidate: WorldCandidate,
  createId: () => string = () => crypto.randomUUID()
): StoryCard {
  const now = Date.now();
  const used = new Set([...candidate.people, ...candidate.places].map((e) => e.id));
  // The card keeps its title ("Rosanne Weeks | Oceans of Ennsbrook"); the person goes by her chat name.
  const mainName = mainCharacterName(card);
  const main: WorldNpc = {
    id: createId(),
    name: mainName,
    short_description: `The main character of this story. Full profile in the world description.${
      card.personality.trim() ? `\n${card.personality.trim()}` : ''
    }`,
    visual_tags: card.visual_tags,
    avatar_blob_id: card.avatar_blob_id,
    fallback_avatar_url: card.fallback_avatar_url,
    active_in_scene: true,
    created_at: now,
  };
  const npcs: WorldNpc[] = candidate.people.map((e) => {
    const { text, look } = splitAppearance(e.content);
    return {
      id: createId(),
      name: (e.name ?? e.keys[0] ?? 'Unnamed').trim(),
      short_description: text,
      visual_tags: look,
      active_in_scene: true,
      keywords: extraKeys(e),
      created_at: now,
    };
  });
  const locations: WorldLocation[] = candidate.places.map((e) => ({
    id: createId(),
    name: (e.name ?? e.keys[0] ?? 'Unnamed place').trim(),
    description: e.content.trim(),
    keywords: extraKeys(e),
    created_at: now,
  }));
  const allNpcs = [main, ...card.npcs, ...npcs];
  const speakers = allNpcs.map((n) => n.name);
  const sections = (text: string) => worldSpeakerSections(text, speakers, mainName, card.name);
  return {
    ...card,
    type: 'world',
    first_message: sections(card.first_message),
    alternate_greetings: card.alternate_greetings?.map(sections),
    mes_example: worldSpeakerSections(card.mes_example, speakers, mainName, card.name, false),
    npcs: allNpcs,
    locations: [...(card.locations ?? []), ...locations],
    lorebook: card.lorebook.filter((e) => !used.has(e.id)),
    updated_at: now,
  };
}

/** A lorebook entry's trigger words, minus its name (the name always triggers anyway). */
function extraKeys(e: LorebookEntry): string[] {
  const name = (e.name ?? '').trim().toLowerCase();
  const seen = new Set<string>();
  return e.keys
    .map((k) => k.trim())
    .filter((k) => k && k.toLowerCase() !== name && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase()));
}

/** The name the card's own character goes by: the V3 nickname, else the card name minus a "| subtitle". */
export function mainCharacterName(card: Pick<StoryCard, 'name' | 'nickname'>): string {
  const nick = card.nickname?.trim();
  if (nick) return nick;
  const titled = card.name.match(/^([^|]{2,60}?)\s+\|\s+\S/);
  return (titled ? titled[1] : card.name).trim();
}

/**
 * Other apps mark speech with "Name: " lines; worlds use [Name] sections. Narration before the
 * first named line goes under [Narrator]. Text without any "Name: " line is left alone.
 */
export function worldSpeakerSections(
  text: string,
  speakers: string[],
  mainName: string,
  cardName = '',
  narratorFirst = true
): string {
  if (!text.trim()) return text;
  // "Rosanne Weeks | Oceans of Ennsbrook: …" is the main character too.
  const aliased = cardName
    ? text
        .split('\n')
        .map((l) => (l.startsWith(`${cardName}:`) ? `${mainName}:${l.slice(cardName.length + 1)}` : l))
        .join('\n')
    : text;
  const { text: converted, changed } = convertSpeakerLines(aliased, speakers, 'world', mainName);
  if (!changed) return text;
  const firstLine = converted.split('\n').find((l) => l.trim()) ?? '';
  return !narratorFirst || /^\s*\[[^\]\n]+\]\s*$/.test(firstLine) ? converted : `[Narrator]\n${converted.replace(/^\s+/, '')}`;
}

/** Character cards: the character's own "Name: " prefix is redundant in their messages. */
export function dropOwnNamePrefix(text: string, card: Pick<StoryCard, 'name' | 'nickname'>): string {
  const main = mainCharacterName(card);
  let out = text;
  for (const name of new Set([main, card.name])) out = convertSpeakerLines(out, [name], 'character', name).text;
  return out;
}
