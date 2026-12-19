import { completeText, parseModelJson } from './client';

/** Capitalised words that are not names (sentence starters, pronouns, titles, days…). */
const NOT_NAMES = new Set(
  `I I'm I'll I've I'd A An The This That These Those He She It They We You Your Yours His Her Hers Its Their Theirs Our My Me Him Them Us
  But And Or So Then When While If As At In On Of For With Without From To Into Onto Over Under After Before Behind Beside Between
  Through Around About Above Below Across Along Against Among Upon Near Not No Yes Oh Ah Eh Hm Hmm Well Now Here There Where What Who
  Why How Which Whose Whom Something Someone Somebody Nothing Nobody Everyone Everybody Everything Anyone Anything All Some Each Every
  Both Either Neither One Two Three Four Five Six Seven Eight Nine Ten First Second Third Last Next Still Just Only Even Maybe Perhaps
  Yet Once Again Sir Madam Ma'am Lord Lady Master Mistress Captain Mister Miss Mrs Mr Ms Dr Doctor Father Mother Brother Sister
  Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October
  November December God Gods Okay OK Please Thanks Thank Sorry Good Great Fine Right Wait Look Listen Come Go Stop Run Let Don't
  Can't Won't Didn't Doesn't Isn't Aren't Wasn't Weren't It's That's There's Here's What's Who's He's She's They're We're You're
  Narrator Scene`.split(/\s+/)
);

/**
 * Names in a reply that might be characters the chat does not know yet: capitalised words
 * that are not common words and not part of any known name. Only a cheap pre-filter; a model
 * decides which are real new characters.
 */
export function unknownNameCandidates(text: string, knownNames: string[]): string[] {
  const known = new Set(
    knownNames.flatMap((n) => n.toLowerCase().split(/[\s'’-]+/)).filter((t) => t.length > 1)
  );
  const plain = text.replace(/^\s*\[[^\]\n]+\]\s*$/gm, ' ');
  // Any word is capitalised at the start of a sentence; a name is also capitalised mid-sentence,
  // or keeps starting sentences.
  const seen = new Map<string, { midSentence: boolean; count: number }>();
  for (const m of plain.matchAll(/(?<![\p{L}'’])(\p{Lu}[\p{Ll}'’-]+)(?![\p{L}])/gu)) {
    const word = m[1].replace(/['’]s$/, '');
    if (word.length < 3 || NOT_NAMES.has(word) || known.has(word.toLowerCase())) continue;
    const before = plain.slice(Math.max(0, (m.index ?? 0) - 3), m.index).trimEnd();
    const sentenceStart = before === '' || /[.!?…:;"“”'‘(\[*—–-]$/.test(before);
    const entry = seen.get(word) ?? { midSentence: false, count: 0 };
    entry.count += 1;
    if (!sentenceStart) entry.midSentence = true;
    seen.set(word, entry);
  }
  return [...seen].filter(([, e]) => e.midSentence || e.count >= 2).map(([word]) => word);
}

export interface ScannedNpc {
  name: string;
  desc: string;
  visual: string;
}

/**
 * Asks a (cheap) model which characters a reply introduced that are not in the cast yet.
 * Returns only named people who appear in the scene, with a short description and look.
 */
export interface ScannedPlace {
  name: string;
  desc: string;
}

/**
 * Asks a (cheap) model which named people and places in a reply are not in the chat yet.
 * Only names that actually appear in the reply are kept, so it cannot invent anyone.
 */
export async function scanForNewEntries(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  reply: string;
  /** Earlier text for context (a previous reply or two), optional. */
  context?: string;
  knownNames: string[];
  knownPlaces: string[];
  personaName: string;
  candidates: string[];
  /** Names that have their own `[Name]` section in the reply but no cast entry: always kept. */
  speakers?: string[];
}): Promise<{ npcs: ScannedNpc[]; places: ScannedPlace[] }> {
  const speakers = params.speakers ?? [];
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.1,
    maxTokens: 1200,
    messages: [
      {
        role: 'system',
        content: `You keep the cast list and the map of a roleplay. Read the newest reply.

People: list every NAMED person who appears in the scene (speaks, acts or is present) and is not in the known cast. Do not list: the player's character (${params.personaName}), anyone in the known cast (also under a short form or title of their name), unnamed people ("a guard"), ships, organisations, gods, or people only mentioned in passing who are not there. For each, write a one-sentence description (role and demeanour, from the text) and comma-separated visual tags for a portrait (only what the text says or clearly implies).

Places: list every NAMED place the scene is in, moves to, or describes as a setting (a tavern, a district, a ship's deck with a name) that is not in the known places. Not places only mentioned in passing, and not generic ones ("the street"). For each, a one- or two-sentence description from the text.

Every name under "Speakers with their own section" speaks or acts in the reply and is not in the cast yet: always include each of them under "npcs" with a description.

Answer with JSON only: {"npcs":[{"name":"Full Name","desc":"…","visual":"…"}],"places":[{"name":"Place Name","desc":"…"}]} with empty lists when nothing new appears.`,
      },
      {
        role: 'user',
        content: `# Known cast\n${params.knownNames.join(', ') || '(none)'}\n\n# Known places\n${params.knownPlaces.join(', ') || '(none)'}\n\n# Speakers with their own section\n${speakers.join(', ') || '(none)'}\n\n# Capitalised words worth checking\n${params.candidates.join(', ') || '(none)'}\n\n${params.context ? `# Earlier\n${params.context}\n\n` : ''}# Newest reply\n${params.reply}`,
      },
    ],
  });
  const parsed = parseModelJson<{ npcs?: Array<Partial<ScannedNpc>>; places?: Array<Partial<ScannedPlace>> }>(raw);
  return parseScannedEntries(parsed, params.reply, speakers);
}

/**
 * Clean a scan result with the same rules as the built-in model path. When `reply`
 * is supplied, names must occur in it; omitted speakers are always added.
 */
export function parseScannedEntries(
  parsed: unknown,
  reply?: string,
  speakers: string[] = [],
): { npcs: ScannedNpc[]; places: ScannedPlace[] } {
  const raw = parsed as { npcs?: Array<Partial<ScannedNpc>>; places?: Array<Partial<ScannedPlace>> };
  const text = reply?.toLowerCase();
  // The name has to be in the reply: guards against invented entries.
  const inReply = (name: string) => {
    if (text === undefined) return true;
    const words = name.toLowerCase().replace(/^(the|a|an)\s+/, '').split(/\s+/);
    return text.includes(words[0]);
  };
  const npcs = (Array.isArray(raw?.npcs) ? raw.npcs : [])
    .filter((n) => typeof n?.name === 'string' && n.name.trim().length > 1)
    .map((n) => ({ name: String(n.name).trim(), desc: String(n.desc ?? '').trim(), visual: String(n.visual ?? '').trim() }))
    .filter((n) => inReply(n.name));
  const places = (Array.isArray(raw?.places) ? raw.places : [])
    .filter((l) => typeof l?.name === 'string' && l.name.trim().length > 1)
    .map((l) => ({ name: String(l.name).trim(), desc: String(l.desc ?? '').trim() }))
    .filter((l) => inReply(l.name));
  return { npcs: withSpeakers(npcs, speakers), places };
}

/**
 * The model's finds plus every `[Name]` speaker it left out (with an empty description): someone
 * who speaks in their own section clearly exists, whatever the model thought.
 */
export function withSpeakers(npcs: ScannedNpc[], speakers: string[]): ScannedNpc[] {
  const out = [...npcs];
  const same = (a: string, b: string) => {
    const x = a.trim().toLowerCase();
    const y = b.trim().toLowerCase();
    return x === y || x.split(/\s+/)[0] === y.split(/\s+/)[0];
  };
  for (const name of speakers) {
    if (!out.some((n) => same(n.name, name))) out.push({ name, desc: '', visual: '' });
  }
  return out;
}
