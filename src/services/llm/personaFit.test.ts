import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardContextForPersona, parsePersonaFit } from './personaFit';
import type { StoryCard } from '../../types';

test('parsePersonaFit reads the three tags', () => {
  const d = parsePersonaFit('<think>hm</think>\n<reply>A smuggler who owes Mara.</reply>\n<bio>Lukas is a smuggler.\nHe is careful.</bio>\n<appearance>tall man, grey coat</appearance>');
  assert.equal(d.reply, 'A smuggler who owes Mara.');
  assert.equal(d.bio, 'Lukas is a smuggler.\nHe is careful.');
  assert.equal(d.appearance, 'tall man, grey coat');
});

test('parsePersonaFit tolerates a missing closing tag and fences', () => {
  const d = parsePersonaFit('```xml\n<reply>Idea.</reply>\n<bio>Bio text here.\n<appearance>short hair</appearance>\n```');
  assert.equal(d.bio, 'Bio text here.');
  assert.equal(d.appearance, 'short hair');
});

test('parsePersonaFit throws without a bio', () => {
  assert.throws(() => parsePersonaFit('Sure! Here is a persona.'));
});

test('cardContextForPersona lists world NPCs and places by first sentence', () => {
  const card = {
    id: 'c', type: 'world', name: 'Saltmarsh', description: 'A harbour town.', personality: '', scenario: '{{user}} arrives by boat.',
    first_message: '[Narrator]\nFog.', mes_example: '', system_prompt: '', visual_tags: '', lorebook: [], tags: [],
    npcs: [{ id: 'n', name: 'Mara Venn', short_description: 'Harbourmaster. She runs the quay.', visual_tags: '', active_in_scene: true, created_at: 0 }],
    locations: [{ id: 'l', name: 'The Quay', description: 'Wet stone docks. Busy at dawn.', visual_tags: '' }],
    created_at: 0, updated_at: 0,
  } as unknown as StoryCard;
  const ctx = cardContextForPersona(card);
  assert.match(ctx, /World card: Saltmarsh/);
  assert.match(ctx, /- Mara Venn: Harbourmaster\.$/m);
  assert.match(ctx, /- The Quay: Wet stone docks\.$/m);
  assert.match(ctx, /\{\{user\}\} arrives by boat/);
});
