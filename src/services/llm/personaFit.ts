import type { StoryCard } from '../../types';
import { clip, completeText, stripReasoning } from './client';

/** One turn of the persona helper chat. Assistant turns keep the raw tagged answer. */
export interface PersonaFitTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface PersonaFitDraft {
  /** The helper's short note to the player (what it went for, maybe one question). */
  reply: string;
  bio: string;
  appearance: string;
}

function firstSentence(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = flat.match(/^.+?[.!?](?=\s|$)/);
  return clip(m ? m[0] : flat, max);
}

/** The parts of a card that decide what kind of persona fits it. */
export function cardContextForPersona(card: StoryCard): string {
  const world = card.type === 'world';
  const parts = [
    `# ${world ? 'World' : 'Character'} card: ${card.name}`,
    card.description.trim() && `## ${world ? 'World Premise' : 'Description'}\n${clip(card.description.trim(), 3000)}`,
    card.personality.trim() && `## ${world ? 'World Rules & Lore' : 'Personality'}\n${clip(card.personality.trim(), 1500)}`,
    card.scenario.trim() && `## Scenario\n${clip(card.scenario.trim(), 1200)}`,
    card.first_message.trim() && `## Opening message\n${clip(card.first_message.trim(), 1500)}`,
  ];
  if (world && card.npcs.length > 0) {
    parts.push(`## People in this world\n${card.npcs.map((n) => `- ${n.name}: ${firstSentence(n.short_description || '')}`).join('\n')}`);
  }
  if (world && card.locations?.length) {
    parts.push(`## Places\n${card.locations.map((l) => `- ${l.name}: ${firstSentence(l.description || '')}`).join('\n')}`);
  }
  return parts.filter(Boolean).join('\n\n');
}

export function personaFitSystemPrompt(personaName: string): string {
  return `You help a roleplayer write their own persona: the character they will play as {{user}} in a roleplay. You are given the card they will play with. Write a persona that fits that card: someone who belongs in its setting, fits the role the scenario and opening message give {{user}}, and gives the story's characters something to react to (a want, a secret, a skill, a weakness, a reason to be there).

The persona is called ${personaName}. Keep that name.

Rules:
- The persona is not one of the card's characters or NPCs, and does not take over their roles.
- The bio is third person, 100–250 words: who they are, background, personality, how they act and talk, and why they are here. It describes the person, not events of the story: no scenes, no dialogue, and no decisions or feelings for the card's characters.
- The appearance is comma-separated visual tags for image prompts: apparent age, build, hair, eyes, skin, clothing, distinctive features. Physical look only.
- If you give an age, it is 18 or older.
- Follow the player's wishes. When they ask for changes, change the draft and keep what they did not mention.

Answer in exactly this format, nothing else:
<reply>One to three sentences to the player: the idea behind this persona, and at most one short question if something important is open.</reply>
<bio>the full bio</bio>
<appearance>the appearance tags</appearance>`;
}

function tag(text: string, name: string): string {
  const m = text.match(new RegExp(`<${name}>\\s*([\\s\\S]*?)\\s*(?:</${name}>|(?=<(?:reply|bio|appearance)>)|$)`, 'i'));
  return m ? m[1].trim() : '';
}

/** Reads the helper's tagged answer. Throws when it has no bio. */
export function parsePersonaFit(raw: string): PersonaFitDraft {
  const text = stripReasoning(raw).replace(/```[a-z]*\n?/gi, '');
  const draft = { reply: tag(text, 'reply'), bio: tag(text, 'bio'), appearance: tag(text, 'appearance') };
  if (!draft.bio) throw new Error('The model did not return a persona bio. Try again or pick another model for card creation.');
  return draft;
}

export async function personaFitTurn(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  card: StoryCard;
  personaName: string;
  /** The persona's current text, used as the starting point when there is one. */
  currentBio: string;
  currentAppearance: string;
  /** Earlier turns, then the player's new message last. */
  turns: PersonaFitTurn[];
}): Promise<{ draft: PersonaFitDraft; raw: string }> {
  const start = [
    cardContextForPersona(params.card),
    params.currentBio.trim() || params.currentAppearance.trim()
      ? `# ${params.personaName}'s current persona (use what fits, change what does not)\nBio: ${params.currentBio.trim() || '(empty)'}\nAppearance: ${params.currentAppearance.trim() || '(empty)'}`
      : `# ${params.personaName}'s current persona\n(empty: write one from scratch)`,
  ].join('\n\n');
  const [first, ...rest] = params.turns;
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.8,
    maxTokens: 2500,
    timeoutMs: 120000,
    messages: [
      { role: 'system', content: personaFitSystemPrompt(params.personaName) },
      { role: 'user', content: `${start}\n\n# The player's wishes\n${first?.content.trim() || 'No wishes given: suggest a persona that fits this card well.'}` },
      ...rest.map((t) => ({ role: t.role, content: t.content })),
    ],
  });
  return { draft: parsePersonaFit(raw), raw };
}
