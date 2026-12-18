import {
  generatedEntrySource,
  locationEntry,
  lorebookEntry,
  npcEntry,
  PORTABLE_CREATOR_NOTE,
  portableDescription,
  portableOriginals,
  portablePostHistory,
  portableSystemPrompt,
} from './portableWorld';
import type {
  CharacterCardV2Spec,
  CharacterCardV3Spec,
  LorebookEntry,
  MessageStyle,
  StoryCard,
  WorldLocation,
  WorldNpc,
} from '../types';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export interface PngChunk {
  type: string;
  data: Uint8Array;
}

export function parsePngChunks(bytes: Uint8Array): PngChunk[] {
  if (!isPngBytes(bytes)) {
    throw new Error('Invalid PNG file signature.');
  }
  const chunks: PngChunk[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Truncated PNG chunk "${type}".`);
    }
    const data = bytes.slice(dataStart, dataEnd);
    chunks.push({ type, data });
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }

  return chunks;
}

export function serializePngChunks(chunks: PngChunk[]): Uint8Array {
  let totalSize = 8;
  for (const chunk of chunks) {
    totalSize += 12 + chunk.data.length;
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out.set(PNG_SIGNATURE, 0);
  let offset = 8;

  for (const chunk of chunks) {
    view.setUint32(offset, chunk.data.length, false);
    const typeBytes = new Uint8Array(4);
    for (let i = 0; i < 4; i += 1) {
      typeBytes[i] = chunk.type.charCodeAt(i) & 0xff;
    }
    out.set(typeBytes, offset + 4);
    out.set(chunk.data, offset + 8);

    const crcInput = new Uint8Array(4 + chunk.data.length);
    crcInput.set(typeBytes, 0);
    crcInput.set(chunk.data, 4);
    view.setUint32(offset + 8 + chunk.data.length, crc32(crcInput), false);

    offset += 12 + chunk.data.length;
  }

  return out;
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUtf8(base64: string): string {
  const binary = atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function buildTextChunk(keyword: string, textValue: string): PngChunk {
  const keyBytes = new TextEncoder().encode(keyword);
  const valBytes = new TextEncoder().encode(textValue);
  const data = new Uint8Array(keyBytes.length + 1 + valBytes.length);
  data.set(keyBytes, 0);
  data[keyBytes.length] = 0;
  data.set(valBytes, keyBytes.length + 1);
  return { type: 'tEXt', data };
}

export function readPngTextChunks(bytes: Uint8Array): Record<string, string> {
  const chunks = parsePngChunks(bytes);
  const result: Record<string, string> = {};
  for (const chunk of chunks) {
    if (chunk.type !== 'tEXt') continue;
    const nulIdx = chunk.data.indexOf(0);
    if (nulIdx < 0) continue;
    const keyword = new TextDecoder('latin1').decode(chunk.data.subarray(0, nulIdx));
    const value = new TextDecoder('latin1').decode(chunk.data.subarray(nulIdx + 1));
    result[keyword.toLowerCase()] = value;
  }
  return result;
}

export function extractCardJsonFromPng(bytes: Uint8Array): {
  specVersion: 'v3' | 'v2';
  raw: Record<string, unknown>;
} {
  const textChunks = readPngTextChunks(bytes);
  const v3Encoded = textChunks['ccv3'];
  const v2Encoded = textChunks['chara'];

  if (v3Encoded) {
    const jsonStr = base64ToUtf8(v3Encoded);
    return { specVersion: 'v3', raw: JSON.parse(jsonStr) as Record<string, unknown> };
  }
  if (v2Encoded) {
    const jsonStr = base64ToUtf8(v2Encoded);
    return { specVersion: 'v2', raw: JSON.parse(jsonStr) as Record<string, unknown> };
  }
  throw new Error('No Character Card metadata ("ccv3" or "chara" tEXt chunk) found in this PNG.');
}

export function embedCardJsonIntoPng(
  pngBytes: Uint8Array,
  card: StoryCard,
  version: 'v2' | 'v3'
): Uint8Array {
  const chunks = parsePngChunks(pngBytes).filter((chunk) => {
    if (chunk.type !== 'tEXt') return true;
    const nulIdx = chunk.data.indexOf(0);
    if (nulIdx < 0) return true;
    const keyword = new TextDecoder('latin1')
      .decode(chunk.data.subarray(0, nulIdx))
      .toLowerCase();
    return keyword !== 'chara' && keyword !== 'ccv3';
  });

  const iendIdx = chunks.findIndex((c) => c.type === 'IEND');
  const insertAt = iendIdx >= 0 ? iendIdx : chunks.length;

  const newTextChunks: PngChunk[] = [];
  const v2Json = JSON.stringify(storyCardToV2(card));
  newTextChunks.push(buildTextChunk('chara', utf8ToBase64(v2Json)));

  if (version === 'v3') {
    const v3Json = JSON.stringify(storyCardToV3(card));
    newTextChunks.push(buildTextChunk('ccv3', utf8ToBase64(v3Json)));
  }

  chunks.splice(insertAt, 0, ...newTextChunks);
  return serializePngChunks(chunks);
}

const MESSAGE_STYLES: MessageStyle[] = ['prose', 'texting', 'journal', 'radio', 'terminal', 'letters'];

/** Cards written as a text-message thread (`**Name 14:24**` headers over `> ` lines) get the texting look. */
export function detectMessageStyle(firstMessage: string): MessageStyle {
  const headers = firstMessage.match(/^\*\*[^*\n]+?\s\d{1,2}:\d{2}(?:\s?[AP]M)?\*\*\s*$/gim) ?? [];
  return headers.length >= 2 && /^>\s?/m.test(firstMessage) ? 'texting' : 'prose';
}

function cleanGreetings(greetings: string[] | undefined): string[] {
  return (greetings ?? []).filter((g) => g.trim());
}

/**
 * Wyvern cards (CCv3) carry per-opening data in data.extensions.wyvern.greetings: one entry
 * per ALTERNATIVE opening (same order as data.alternate_greetings; first_mes is not in it).
 * `content` is the opening message and `scenario` replaces the card's scenario for chats that
 * start with that opening. Newer Wyvern exports put the two the other way round; that is detected here.
 *
 * Returns null when the card carries no usable Wyvern greetings, so the caller keeps the
 * plain alternate_greetings behaviour.
 */
export function wyvernGreetings(
  data: Record<string, unknown>
): { greetings: string[]; scenarios: string[] } | null {
  const extensions =
    data.extensions && typeof data.extensions === 'object'
      ? (data.extensions as Record<string, unknown>)
      : {};
  const wyvern =
    extensions.wyvern && typeof extensions.wyvern === 'object'
      ? (extensions.wyvern as Record<string, unknown>)
      : {};
  const list = wyvern.greetings;
  if (!Array.isArray(list) || list.length === 0) return null;
  const entries = list.filter(
    (e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object'
  );
  const hasText = entries.some((e) => {
    const c = typeof e.content === 'string' ? e.content.trim() : '';
    const s = typeof e.scenario === 'string' ? e.scenario.trim() : '';
    return Boolean(c || s);
  });
  if (!hasText) return null;

  const greetings: string[] = [];
  const scenarios: string[] = [];
  for (const e of entries) {
    let msg = (typeof e.content === 'string' ? e.content : '').trim();
    let scen = (typeof e.scenario === 'string' ? e.scenario : '').trim();
    // Swapped fields: scenario holds the real opening (often prefixed "Opening message:"),
    // or is far longer than the content (a full opening vs a short summary).
    let swapped = false;
    if (/^opening message:\s*/i.test(scen)) {
      scen = scen.replace(/^opening message:\s*/i, '').trim();
      swapped = true;
    } else if (scen.length > 2 * msg.length && scen.length > 300) {
      swapped = true;
    }
    if (swapped) {
      [msg, scen] = [scen, msg];
      scen = scen.replace(/^scenario:\s*/i, '').trim();
    }
    if (!msg) continue;
    greetings.push(msg);
    scenarios.push(scen);
  }
  if (greetings.length === 0) return null;
  return { greetings, scenarios };
}

/** Scenarios aligned with the greetings that survive cleanGreetings (same indices kept). */
function alignedGreetingScenarios(card: StoryCard): string[] {
  const scenarios = card.alternate_greeting_scenarios ?? [];
  const out: string[] = [];
  (card.alternate_greetings ?? []).forEach((g, i) => {
    if (!g.trim()) return;
    out.push(scenarios[i] ?? '');
  });
  return out;
}

function foliorpExtension(card: StoryCard): Record<string, unknown> {
  const greetingScenarios = alignedGreetingScenarios(card);
  return {
    card_type: card.type,
    custom_prompts: card.custom_prompts ?? false,
    message_style: card.message_style ?? 'prose',
    visual_tags: card.visual_tags,
    // Aligned with the cleaned alternate_greetings written next to this extension.
    ...(greetingScenarios.some((s) => s.trim())
      ? { alternate_greeting_scenarios: greetingScenarios }
      : {}),
    npcs: card.npcs.map((n) => ({
      id: n.id,
      name: n.name,
      short_description: n.short_description,
      visual_tags: n.visual_tags,
      active_in_scene: n.active_in_scene,
      keywords: n.keywords?.length ? n.keywords : undefined,
      created_at: n.created_at,
    })),
    locations: (card.locations ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      description: l.description,
      visual_tags: l.visual_tags,
      keywords: l.keywords?.length ? l.keywords : undefined,
    })),
  };
}

export function storyCardToV2(card: StoryCard): CharacterCardV2Spec {
  if (card.type === 'world') return worldCardToPortableV2(card);
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: card.name,
      description: card.description,
      personality: card.personality,
      scenario: card.scenario,
      first_mes: card.first_message,
      mes_example: card.mes_example,
      system_prompt: card.system_prompt,
      post_history_instructions: card.post_history_instructions?.trim() || undefined,
      alternate_greetings: cleanGreetings(card.alternate_greetings),
      creator: card.creator || 'Mezzanine User',
      tags: card.tags || [],
      character_book:
        card.lorebook.length > 0
          ? {
              name: `${card.name} Lorebook`,
              entries: card.lorebook.map((entry, idx) => ({
                id: entry.id,
                name: entry.name || `Entry ${idx + 1}`,
                keys: entry.keys,
                content: entry.content,
                enabled: entry.enabled,
                priority: entry.priority ?? 10,
                insertion_order: idx,
                constant: entry.constant ?? false,
              })),
            }
          : undefined,
      extensions: {
        foliorp: foliorpExtension(card),
      },
    },
  };
}

/**
 * World cards: write the narrator rules, the people and the places into standard fields so other
 * apps (Wyvern, SillyTavern, …) run the card as a world. See utils/portableWorld.ts.
 */
function worldCardToPortableV2(card: StoryCard): CharacterCardV2Spec {
  const entries = [
    ...card.npcs.filter((n) => n.name.trim()).map(npcEntry),
    ...(card.locations ?? []).filter((l) => l.name.trim()).map(locationEntry),
    ...card.lorebook.map(lorebookEntry),
  ];
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: card.name,
      description: portableDescription(card),
      personality: '',
      scenario: card.scenario,
      first_mes: card.first_message,
      mes_example: card.mes_example,
      creator_notes: PORTABLE_CREATOR_NOTE,
      system_prompt: portableSystemPrompt(card),
      post_history_instructions: portablePostHistory(card),
      alternate_greetings: cleanGreetings(card.alternate_greetings),
      creator: card.creator || 'Mezzanine User',
      character_version: '1.0',
      tags: card.tags || [],
      character_book:
        entries.length > 0
          ? {
              name: `${card.name} Lorebook`,
              description: '',
              scan_depth: 2,
              recursive_scanning: false,
              extensions: {},
              entries,
            }
          : undefined,
      extensions: {
        foliorp: { ...foliorpExtension(card), portable: portableOriginals(card) },
      },
    },
  };
}

export function storyCardToV3(card: StoryCard): CharacterCardV3Spec {
  const v2 = storyCardToV2(card);
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      ...v2.data,
      nickname: card.nickname || card.name,
      creation_date: Math.floor(card.created_at / 1000),
      modification_date: Math.floor(card.updated_at / 1000),
      group_only_greetings: [],
    },
  };
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

export function parseImportedCardJson(
  raw: Record<string, unknown>,
  createId: () => string = () => crypto.randomUUID()
): Omit<StoryCard, 'avatar_blob_id'> {
  const now = Date.now();
  const data =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : raw;

  const extensions =
    data.extensions && typeof data.extensions === 'object'
      ? (data.extensions as Record<string, unknown>)
      : {};

  const foliorpExt =
    extensions.foliorp && typeof extensions.foliorp === 'object'
      ? (extensions.foliorp as Record<string, unknown>)
      : {};

  const cardType = foliorpExt.card_type === 'world' ? 'world' : 'character';

  const visualTags =
    asString(foliorpExt.visual_tags) ||
    asString(data.visual_tags) ||
    asString((extensions.visual_tags as unknown) ?? '');

  const lorebook: LorebookEntry[] = [];
  const book =
    data.character_book && typeof data.character_book === 'object'
      ? (data.character_book as Record<string, unknown>)
      : null;

  if (book && book.entries) {
    const rawEntries = Array.isArray(book.entries)
      ? book.entries
      : typeof book.entries === 'object'
        ? Object.values(book.entries as Record<string, unknown>)
        : [];
    for (const item of rawEntries) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      // NPC and location entries written by FolioRP's own world export: the NPCs and locations
      // come back from the FolioRP extension instead, so skip them to avoid duplicates.
      if (generatedEntrySource(e) && foliorpExt.card_type === 'world') continue;
      const keys = asStringArray(e.keys ?? e.key);
      const content = asString(e.content);
      if (!content && keys.length === 0) continue;
      lorebook.push({
        id: typeof e.id === 'string' && e.id ? e.id : createId(),
        name: asString(e.name) || asString(e.comment) || keys[0] || 'Lore Entry',
        keys,
        content,
        enabled: typeof e.enabled === 'boolean' ? e.enabled : e.disable !== true,
        priority: typeof e.priority === 'number' ? e.priority : 10,
        constant: e.constant === true,
      });
    }
  }

  const npcs: WorldNpc[] = [];
  if (Array.isArray(foliorpExt.npcs)) {
    for (const item of foliorpExt.npcs) {
      if (!item || typeof item !== 'object') continue;
      const n = item as Record<string, unknown>;
      const name = asString(n.name);
      if (!name) continue;
      npcs.push({
        id: asString(n.id) || createId(),
        name,
        short_description: asString(n.short_description),
        visual_tags: asString(n.visual_tags),
        active_in_scene: typeof n.active_in_scene === 'boolean' ? n.active_in_scene : true,
        ...(asStringArray(n.keywords).length > 0 ? { keywords: asStringArray(n.keywords) } : {}),
        created_at: typeof n.created_at === 'number' ? n.created_at : now,
      });
    }
  }

  const locations: WorldLocation[] = [];
  if (Array.isArray(foliorpExt.locations)) {
    for (const item of foliorpExt.locations) {
      if (!item || typeof item !== 'object') continue;
      const l = item as Record<string, unknown>;
      const name = asString(l.name);
      if (!name) continue;
      locations.push({
        id: asString(l.id) || createId(),
        name,
        description: asString(l.description),
        visual_tags: asString(l.visual_tags) || undefined,
        ...(asStringArray(l.keywords).length > 0 ? { keywords: asStringArray(l.keywords) } : {}),
        created_at: now,
      });
    }
  }

  // A FolioRP world exported in portable form: restore the fields it rewrote.
  const portable =
    foliorpExt.portable && typeof foliorpExt.portable === 'object'
      ? (foliorpExt.portable as Record<string, unknown>)
      : null;

  const systemPrompt = portable ? asString(portable.system_prompt) : asString(data.system_prompt).trim();
  const postHistory = portable
    ? asString(portable.post_history_instructions)
    : asString(data.post_history_instructions).trim();
  const firstMessage = asString(data.first_mes) || asString(data.first_message);
  const nickname = asString(data.nickname).trim();
  const messageStyle = MESSAGE_STYLES.includes(foliorpExt.message_style as MessageStyle)
    ? (foliorpExt.message_style as MessageStyle)
    : detectMessageStyle(firstMessage);
  // A FolioRP card keeps its own setting. A card from another app only takes over the prompts
  // when it needs an exact output format (text messages, a terminal…); prose cards keep the
  // app's formatting rules, with the card's own prompts added to them.
  const customPrompts =
    typeof foliorpExt.custom_prompts === 'boolean'
      ? foliorpExt.custom_prompts
      : Boolean(systemPrompt || postHistory) && messageStyle !== 'prose';

  // Openings: Wyvern's per-opening greetings win when present; otherwise the plain
  // alternate_greetings, with any FolioRP scenarios kept aligned through the same cleaning.
  const wyvern = wyvernGreetings(data);
  const rawAlternates = Array.isArray(data.alternate_greetings) ? data.alternate_greetings : [];
  const foliorpScenarios = Array.isArray(foliorpExt.alternate_greeting_scenarios)
    ? foliorpExt.alternate_greeting_scenarios
    : [];
  const plainGreetings: string[] = [];
  const plainScenarios: string[] = [];
  rawAlternates.forEach((g, i) => {
    if (typeof g !== 'string' || !g.trim()) return;
    plainGreetings.push(g);
    plainScenarios.push(typeof foliorpScenarios[i] === 'string' ? foliorpScenarios[i] : '');
  });
  const alternateGreetings = wyvern ? wyvern.greetings : plainGreetings;
  const scenarioList = wyvern ? wyvern.scenarios : plainScenarios;
  const alternateGreetingScenarios = scenarioList.some((s) => s.trim()) ? scenarioList : undefined;

  return {
    id: createId(),
    type: cardType,
    name: asString(data.name) || 'Untitled Card',
    ...(nickname && nickname !== asString(data.name).trim() ? { nickname } : {}),
    description: portable ? asString(portable.description) : asString(data.description),
    personality: portable ? asString(portable.personality) : asString(data.personality),
    scenario: asString(data.scenario),
    first_message: firstMessage,
    alternate_greetings: alternateGreetings,
    ...(alternateGreetingScenarios ? { alternate_greeting_scenarios: alternateGreetingScenarios } : {}),
    mes_example: asString(data.mes_example),
    system_prompt: systemPrompt,
    post_history_instructions: postHistory || undefined,
    custom_prompts: customPrompts || undefined,
    message_style: messageStyle === 'prose' ? undefined : messageStyle,
    visual_tags: visualTags,
    lorebook,
    npcs,
    locations,
    creator: asString(data.creator),
    tags: asStringArray(data.tags),
    created_at: now,
    updated_at: now,
  };
}
