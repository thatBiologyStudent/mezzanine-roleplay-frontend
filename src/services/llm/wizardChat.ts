import type { CardType } from '../../types';
import {
  cleanFieldText,
  clip,
  completeText,
  ensureSpeakerSections,
  parseModelJson,
  stripReasoning,
  type StagedWizardProgress,
  type WizardCardDraft,
  WORLD_GREETING_FORMAT,
} from './client';

/** One message in the creation-wizard chat. */
export interface WizardChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Tap-to-answer suggestions offered with an assistant question. */
  options?: string[];
  /** UI-only notes (build results, changes made) that are kept out of the model's history. */
  note?: boolean;
}

interface Connection {
  baseUrl: string;
  apiKey: string;
  model: string;
  signal?: AbortSignal;
}

export type RefinableField =
  | 'description'
  | 'personality'
  | 'scenario'
  | 'first_message'
  | 'mes_example'
  | 'system_prompt';

const REFINABLE: RefinableField[] = [
  'description',
  'personality',
  'scenario',
  'first_message',
  'mes_example',
  'system_prompt',
];

export function fieldLabel(field: RefinableField | 'name' | 'tags' | 'visual_tags', isWorld: boolean): string {
  const labels: Record<string, [string, string]> = {
    name: ['Name', 'Name'],
    tags: ['Tags', 'Tags'],
    visual_tags: ['Visual tags', 'Visual tags'],
    description: ['Description', 'World premise'],
    personality: ['Personality', 'World rules'],
    scenario: ['Scenario', 'Scenario'],
    first_message: ['First message', 'Opening scene'],
    mes_example: ['Example dialogue', 'Example dialogue'],
    system_prompt: ['System prompt', 'Narrator style'],
  };
  return labels[field]?.[isWorld ? 1 : 0] ?? field;
}

/** The conversation as plain text, newest part kept when it gets long. */
export function wizardTranscript(history: WizardChatMessage[], maxChars = 6000): string {
  const lines = history
    .filter((m) => !m.note && m.content.trim())
    .map((m) => `${m.role === 'user' ? 'User' : 'Designer'}: ${m.content.trim()}`);
  let text = lines.join('\n');
  if (text.length > maxChars) text = `…${text.slice(text.length - maxChars)}`;
  return text;
}

/** Brief handed to the card generators after an interview. */
export function wizardBrief(history: WizardChatMessage[]): string {
  return `The user planned this card in a conversation with a designer. Follow everything they decided; fill gaps in the same spirit.\n\n# Planning conversation\n${wizardTranscript(history)}`;
}

/** The parts of a character card the world conversion reads. */
export interface ConvertibleCard {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_message: string;
  mes_example: string;
  system_prompt: string;
  tags: string[];
  lorebook?: Array<{ name?: string; keys?: string[]; content: string }>;
}

/**
 * Brief that turns a character card (often a setting in disguise) into a World / RPG card.
 * The source is clipped so the brief stays affordable when repeated in every field request.
 */
export function characterToWorldBrief(card: ConvertibleCard, maxChars = 9000): string {
  const name = card.name.trim() || 'the character';
  const real = (text: string) => text.replace(/\{\{char\}\}/gi, name).replace(/<char>/gi, name).trim();
  const lore = (card.lorebook ?? [])
    .filter((e) => e.content?.trim())
    .map((e) => `- ${e.name?.trim() || (e.keys ?? []).slice(0, 3).join(', ') || 'Entry'}: ${clip(real(e.content), 400)}`)
    .slice(0, 20)
    .join('\n');
  const parts: Array<[string, string, number]> = [
    ['Description', card.description, 3000],
    ['Personality', card.personality, 1200],
    ['Scenario', card.scenario, 1200],
    ['First message', card.first_message, 2000],
    ['Example dialogue', card.mes_example, 800],
    ['System prompt', card.system_prompt, 600],
  ];
  let source = parts
    .filter(([, text]) => text?.trim())
    .map(([label, text, max]) => `## ${label}\n${clip(real(text), max)}`)
    .join('\n\n');
  if (lore) source += `\n\n## Lorebook entries\n${lore}`;
  if (card.tags.length > 0) source += `\n\n## Tags\n${card.tags.join(', ')}`;
  source = clip(source, maxChars);

  return [
    `Convert the character card "${name}" below into a World / RPG card. Cards like this are often really a setting, scenario or narrator presented as a character.`,
    'Keep every established name, faction, place, rule, custom and plot hook. Do not contradict the source; fill gaps in the same spirit.',
    `Name the world after its setting if the card has one; use "${name}" only if that is the place or the story itself.`,
    `If ${name} is a person, make them one of the NPCs with their personality, voice and look intact. Turn every named side character into an NPC and every named place into a location.`,
    "The opening scene adapts the source's first message into second-person narration addressed to {{user}}, keeping its situation and hook.",
    `\n# Source card\n${source}`,
  ].join('\n');
}

/**
 * One interviewer turn: react briefly, ask about what matters most and is still open,
 * offer quick answers. Never writes the card itself.
 */
export async function wizardInterviewTurn(params: Connection & {
  cardType: CardType;
  history: WizardChatMessage[];
  spicy: boolean;
}): Promise<{ reply: string; options: string[]; ready: boolean }> {
  const isWorld = params.cardType === 'world';
  const topics = isWorld
    ? 'genre and tone, scale (one town or a whole realm), what makes the world special, factions and conflicts, the role {{user}} plays, how the story opens'
    : "who they are, look and age range, personality and voice, their relationship to {{user}}, setting and era, how the first scene begins";
  const system = [
    `You are a friendly roleplay card designer helping the user plan a ${isWorld ? 'World / RPG setting' : 'character'} card through a short chat.`,
    'Each turn: react to what they said in at most one sentence, then ask one or two focused questions about the most important thing still open.',
    `Topics worth covering: ${topics}. Skip anything they already answered and do not ask about everything.`,
    'Offer 2-4 short, concrete answer suggestions the user can tap (each under 8 words, distinct from each other).',
    'Never write the card or its fields yourself.',
    'Once the core idea, tone and opening are clear (usually after 2-4 answers), set ready to true and say they can press Build, while still offering one optional extra question.',
    params.spicy ? 'Mature and explicit themes are allowed when the user wants them.' : '',
    'Output ONLY JSON: {"reply":"your message","options":["suggestion"],"ready":false}',
  ]
    .filter(Boolean)
    .join('\n');

  const messages = [
    { role: 'system' as const, content: system },
    ...params.history
      .filter((m) => !m.note && m.content.trim())
      .slice(-16)
      .map((m) => ({ role: m.role, content: m.content })),
  ];

  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    signal: params.signal,
    temperature: 0.8,
    maxTokens: 1200,
    timeoutMs: 90000,
    messages,
  });

  try {
    const parsed = parseModelJson<{ reply?: unknown; options?: unknown; ready?: unknown }>(raw);
    const reply = String(parsed.reply ?? '').trim();
    if (!reply) throw new Error('empty');
    const options = Array.isArray(parsed.options)
      ? parsed.options.map((o) => String(o).trim()).filter((o) => o && o.length <= 80).slice(0, 4)
      : [];
    return { reply, options, ready: parsed.ready === true };
  } catch {
    // Model ignored the JSON format: show what it said as plain text.
    return { reply: stripReasoning(raw).trim() || 'Tell me more about what you have in mind.', options: [], ready: false };
  }
}

interface CastChanges<T> {
  add?: T[];
  update?: Array<Partial<T> & { name?: string; new_name?: string }>;
  remove?: string[];
}

type NpcDraft = NonNullable<WizardCardDraft['npcs']>[number];
type LocationDraft = NonNullable<WizardCardDraft['locations']>[number];

interface RefinePlan {
  summary?: string;
  name?: string;
  tags?: unknown;
  visual_tags?: string;
  rewrite?: Array<{ field?: string; how?: string }>;
  npcs?: CastChanges<NpcDraft>;
  locations?: CastChanges<LocationDraft>;
}

function applyCast<T extends { name: string }>(list: T[], changes: CastChanges<T> | undefined, touched: string[], noun: string): T[] {
  if (!changes) return list;
  let next = [...list];
  const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  for (const name of Array.isArray(changes.remove) ? changes.remove : []) {
    const before = next.length;
    next = next.filter((item) => !sameName(item.name, String(name)));
    if (next.length < before) touched.push(`removed ${noun} ${name}`);
  }
  for (const upd of Array.isArray(changes.update) ? changes.update : []) {
    const idx = next.findIndex((item) => sameName(item.name, String(upd?.name ?? '')));
    if (idx < 0) continue;
    const { new_name, name: _ignored, ...rest } = upd;
    const clean = Object.fromEntries(Object.entries(rest).filter(([, v]) => typeof v === 'string' && v.trim()));
    next[idx] = { ...next[idx], ...clean, ...(new_name ? { name: String(new_name) } : {}) };
    touched.push(`updated ${noun} ${next[idx].name}`);
  }
  for (const add of Array.isArray(changes.add) ? changes.add : []) {
    if (!add || typeof add.name !== 'string' || !add.name.trim()) continue;
    if (next.some((item) => sameName(item.name, add.name))) continue;
    next.push(add);
    touched.push(`added ${noun} ${add.name}`);
  }
  return next;
}

/**
 * Apply a plain-language change request to a finished card: a small plan says what to
 * touch, then each affected text field is rewritten in its own request.
 */
export async function refineCardWithAI(params: Connection & {
  cardType: CardType;
  card: WizardCardDraft;
  instruction: string;
  history: WizardChatMessage[];
  maxOutputTokens?: number;
  onProgress?: (p: StagedWizardProgress) => void;
}): Promise<{ patch: WizardCardDraft; summary: string; changed: string[] }> {
  const isWorld = params.cardType === 'world';
  const conn = { baseUrl: params.baseUrl, apiKey: params.apiKey, model: params.model, signal: params.signal };
  const card = params.card;
  const fieldBudget = Math.max(1500, Math.min(params.maxOutputTokens ?? 4000, 8000));

  const cardText = (perField: number) =>
    [
      `Name: ${card.name}`,
      `Tags: ${card.tags.join(', ')}`,
      `Visual tags: ${card.visual_tags}`,
      ...REFINABLE.filter((f) => !(isWorld && f === 'mes_example')).map(
        (f) => `## ${f} (${fieldLabel(f, isWorld)})\n${clip(card[f] || '(empty)', perField)}`
      ),
      isWorld && (card.npcs ?? []).length > 0
        ? `## NPCs\n${(card.npcs ?? []).map((n) => `- ${n.name}: ${clip(n.short_description, 300)}`).join('\n')}`
        : '',
      isWorld && (card.locations ?? []).length > 0
        ? `## Locations\n${(card.locations ?? []).map((l) => `- ${l.name}: ${clip(l.description, 300)}`).join('\n')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

  params.onProgress?.({ step: 1, total: 2, label: 'Planning changes' });
  const planRaw = await completeText({
    ...conn,
    temperature: 0.4,
    maxTokens: Math.max(1500, Math.min(fieldBudget, 4000)),
    timeoutMs: 120000,
    messages: [
      {
        role: 'system',
        content: [
          `You edit a roleplay ${isWorld ? 'world' : 'character'} card on request. Decide the smallest set of changes that fully does what the user asks, keeping everything else as it is.`,
          `Long text fields are rewritten later: list them in "rewrite" with exact field keys (${REFINABLE.join(', ')}) and short instructions. Include a field only if it must change, but do include every field the change affects so the card stays consistent.`,
          'Set name, tags or visual_tags only if they change.',
          isWorld
            ? 'NPC and location changes go in "npcs" / "locations" with add (full entries), update (by current name; new_name to rename) and remove (names).'
            : '',
          'Output ONLY JSON: {"summary":"one sentence for the user","name":"","tags":[],"visual_tags":"","rewrite":[{"field":"personality","how":"what to change"}]' +
            (isWorld
              ? ',"npcs":{"add":[{"name":"","short_description":"","visual_tags":""}],"update":[],"remove":[]},"locations":{"add":[{"name":"","description":""}],"update":[],"remove":[]}}'
              : '}'),
        ]
          .filter(Boolean)
          .join('\n'),
      },
      {
        role: 'user',
        content: `# Planning conversation so far\n${wizardTranscript(params.history, 3000)}\n\n# Current card\n${cardText(1500)}\n\n# Change request\n${params.instruction}`,
      },
    ],
  });
  const plan = parseModelJson<RefinePlan>(planRaw);

  const patch: WizardCardDraft = {
    ...card,
    tags: [...card.tags],
    npcs: [...(card.npcs ?? [])],
    locations: [...(card.locations ?? [])],
  };
  const changed: string[] = [];

  if (typeof plan.name === 'string' && plan.name.trim() && plan.name.trim() !== card.name) {
    patch.name = plan.name.trim();
    changed.push(fieldLabel('name', isWorld));
  }
  if (Array.isArray(plan.tags) && plan.tags.length > 0) {
    patch.tags = plan.tags.map(String).filter(Boolean);
    changed.push(fieldLabel('tags', isWorld));
  }
  if (typeof plan.visual_tags === 'string' && plan.visual_tags.trim() && plan.visual_tags !== card.visual_tags) {
    patch.visual_tags = plan.visual_tags.trim();
    changed.push(fieldLabel('visual_tags', isWorld));
  }
  if (isWorld) {
    patch.npcs = applyCast(patch.npcs ?? [], plan.npcs, changed, 'NPC').map((n) => ({
      name: n.name,
      short_description: n.short_description ?? '',
      visual_tags: n.visual_tags ?? '',
    }));
    patch.locations = applyCast(patch.locations ?? [], plan.locations, changed, 'location').map((l) => ({
      name: l.name,
      description: l.description ?? '',
    }));
  }

  const rewrites = (Array.isArray(plan.rewrite) ? plan.rewrite : []).filter(
    (r): r is { field: RefinableField; how?: string } => REFINABLE.includes(r?.field as RefinableField)
  );
  const total = 1 + rewrites.length;
  for (let i = 0; i < rewrites.length; i++) {
    const { field, how } = rewrites[i];
    const label = fieldLabel(field, isWorld);
    params.onProgress?.({ step: i + 2, total, label });
    const raw = await completeText({
      ...conn,
      temperature: 0.8,
      maxTokens: fieldBudget,
      timeoutMs: 150000,
      messages: [
        {
          role: 'system',
          content:
            'You revise one field of a roleplay card. Output ONLY the full new text of that field: no heading, no quotes, no commentary. Keep what the request does not touch, keep the length similar unless asked otherwise, and stay consistent with the rest of the card. Use {{char}} and {{user}} placeholders where the card does.' +
            (isWorld && field === 'first_message' ? `\n${WORLD_GREETING_FORMAT}` : ''),
        },
        {
          role: 'user',
          content: `# Card (other fields shortened)\n${cardText(1200)}\n\n# Field to revise: ${label}\n${card[field] || '(empty)'}\n\n# Change request\n${params.instruction}${
            how ? `\n\n# What to change in this field\n${how}` : ''
          }`,
        },
      ],
    });
    let text = cleanFieldText(raw, label);
    if (text && isWorld && field === 'first_message') {
      const names = (patch.npcs ?? card.npcs ?? []).map((n) => n.name);
      text = (await ensureSpeakerSections({ ...conn, text, names })).text;
    }
    if (text) {
      patch[field] = text;
      changed.push(label);
    }
  }

  const summary = String(plan.summary ?? '').trim() || (changed.length > 0 ? 'Done.' : 'Nothing needed changing.');
  return { patch, summary, changed };
}
