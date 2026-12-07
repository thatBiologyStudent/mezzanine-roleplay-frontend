import test from 'node:test';
import assert from 'node:assert/strict';
import { parseImportedCardJson, storyCardToV2, storyCardToV3 } from './pngCard';
import { locationKeys, npcKeys } from './portableWorld';
import type { StoryCard } from '../types';

const world: StoryCard = {
  id: 'world-1',
  type: 'world',
  name: 'The Ashfall Reach',
  description: 'Obsidian citadel above misty northern fjords.',
  personality: 'Grounded low-magic rules.',
  scenario: 'Lantern Steps and the Brass Compass Tavern.',
  first_message: '[Narrator]\nFog curls up from the black fjord.',
  mes_example: '',
  system_prompt: '',
  visual_tags: 'obsidian citadel, basalt cliffs',
  lorebook: [
    { id: 'lore-1', name: 'Tide Bells', keys: ['tide-bell'], content: 'Seven bronze bells.', enabled: true, priority: 10 },
  ],
  npcs: [
    {
      id: 'npc-1',
      name: 'Captain Kaelen Orlov',
      short_description: 'Guild cartographer. Dry and patient.',
      visual_tags: 'silver-streaked hair, brass compass',
      active_in_scene: true,
      created_at: 1,
    },
  ],
  locations: [
    { id: 'loc-1', name: 'The Brass Compass Tavern', description: 'A smoky stone alcove by the harbor.', created_at: 1 },
  ],
  creator: 'FolioRP',
  tags: ['Fantasy'],
  created_at: 1700000000000,
  updated_at: 1700000001000,
};

test('npcKeys and locationKeys pick names people actually use', () => {
  assert.deepEqual(npcKeys('Captain Kaelen Orlov'), ['Captain Kaelen Orlov', 'Kaelen']);
  assert.deepEqual(npcKeys('Mira'), ['Mira']);
  assert.deepEqual(locationKeys('The Brass Compass Tavern'), ['The Brass Compass Tavern', 'Brass Compass Tavern']);
  assert.deepEqual(locationKeys('Lapis Canyon'), ['Lapis Canyon']);
});

test('world export puts narrator rules, people and places into standard card fields', () => {
  const { data } = storyCardToV2(world);
  assert.match(data.description, /whole world, not a single character/);
  assert.match(data.description, /## People of this world\n- Captain Kaelen Orlov: Guild cartographer\./);
  assert.match(data.description, /## Places in this world\n- The Brass Compass Tavern: A smoky stone alcove/);
  assert.match(data.description, /## World Rules & Lore\nGrounded low-magic rules\./);
  assert.equal(data.personality, '');
  assert.match(data.system_prompt ?? '', /Game Master and narrator/);
  assert.match(data.post_history_instructions ?? '', /\[Narrator\]/);
  assert.doesNotMatch(data.post_history_instructions ?? '', /new_npc|new_location/);

  const entries = data.character_book!.entries;
  assert.equal(entries.length, 3);
  const kaelen = entries.find((e) => e.name === 'Captain Kaelen Orlov')!;
  assert.deepEqual(kaelen.keys, ['Captain Kaelen Orlov', 'Kaelen']);
  assert.match(kaelen.content, /Appearance: silver-streaked hair/);
  assert.equal(kaelen.position, 'before_char');
  const tavern = entries.find((e) => e.name === 'The Brass Compass Tavern')!;
  assert.deepEqual(tavern.keys, ['The Brass Compass Tavern', 'Brass Compass Tavern']);
  assert.ok(entries.find((e) => e.name === 'Tide Bells'));
});

test('a card with its own system prompt keeps it as the narrator prompt', () => {
  const { data } = storyCardToV2({ ...world, system_prompt: 'You are the GM of {{char}}.' });
  assert.equal(data.system_prompt, 'You are the GM of {{char}}.');
});

test('re-importing a portable world export into FolioRP restores it exactly', () => {
  for (const spec of [storyCardToV2(world), storyCardToV3(world)]) {
    const back = parseImportedCardJson(JSON.parse(JSON.stringify(spec)) as Record<string, unknown>, () => 'new-id');
    assert.equal(back.type, 'world');
    assert.equal(back.description, world.description);
    assert.equal(back.personality, world.personality);
    assert.equal(back.system_prompt, world.system_prompt);
    assert.equal(back.first_message, world.first_message);
    assert.deepEqual(back.lorebook.map((e) => e.name), ['Tide Bells']);
    assert.deepEqual(back.npcs.map((n) => n.name), ['Captain Kaelen Orlov']);
    assert.deepEqual(back.locations?.map((l) => l.name), ['The Brass Compass Tavern']);
  }
});

test('character cards export unchanged', () => {
  const character: StoryCard = { ...world, type: 'character', name: 'Aria', npcs: [], locations: [] };
  const { data } = storyCardToV2(character);
  assert.equal(data.description, world.description);
  assert.equal(data.personality, world.personality);
  assert.equal(data.post_history_instructions, undefined);
});

test('foreign prose cards keep their prompts as additions, with the app formatting rules still on', () => {
  const back = parseImportedCardJson(
    {
      spec: 'chara_card_v3',
      data: {
        name: 'Sahleth',
        description: 'A blue mage.',
        system_prompt: 'Play Sahleth.',
        post_history_instructions: 'You are also the narrator.',
        character_book: { entries: [{ name: 'Pashenine', keys: ['Pashenine'], content: 'A Whalaqee blue mage.', enabled: true }] },
      },
    },
    () => 'id'
  );
  assert.equal(back.system_prompt, 'Play Sahleth.');
  assert.equal(back.post_history_instructions, 'You are also the narrator.');
  assert.equal(back.custom_prompts, undefined);
  assert.equal(back.type, 'character');
  assert.deepEqual(back.lorebook.map((e) => e.name), ['Pashenine']);
});

test('custom prompts and final instructions survive an export round trip', () => {
  const character: StoryCard = {
    ...world, type: 'character', name: 'Brian', npcs: [], locations: [],
    system_prompt: 'Text messages only.', post_history_instructions: 'REMINDER: thread format.', custom_prompts: true,
  };
  const { data } = storyCardToV2(character);
  assert.equal(data.post_history_instructions, 'REMINDER: thread format.');
  const back = parseImportedCardJson({ spec: 'chara_card_v2', data }, () => 'id');
  assert.equal(back.post_history_instructions, 'REMINDER: thread format.');
  assert.equal(back.custom_prompts, true);

  const plain = parseImportedCardJson({ spec: 'chara_card_v2', data: storyCardToV2({ ...character, custom_prompts: false }).data }, () => 'id');
  assert.ok(!plain.custom_prompts);
});

test('a portable world with custom prompts exports its own final instructions', () => {
  const custom = { ...world, system_prompt: 'Run it as a text adventure.', post_history_instructions: 'End with > prompt.', custom_prompts: true };
  const { data } = storyCardToV2(custom);
  assert.equal(data.post_history_instructions, 'End with > prompt.');
  const back = parseImportedCardJson({ spec: 'chara_card_v2', data }, () => 'id');
  assert.equal(back.post_history_instructions, 'End with > prompt.');
  assert.equal(back.custom_prompts, true);
});
