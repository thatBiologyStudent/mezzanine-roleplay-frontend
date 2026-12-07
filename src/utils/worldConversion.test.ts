import test from 'node:test';
import assert from 'node:assert/strict';
import { parseImportedCardJson } from './pngCard';
import { classifyBookEntry, convertToWorld, splitAppearance, worldCandidate, mainCharacterName, worldSpeakerSections, dropOwnNamePrefix } from './worldConversion';

const entry = (name: string, content: string, keys = [name]) => ({ name, content, keys });

test('sorts lorebook entries into people, places and other lore', () => {
  assert.equal(classifyBookEntry(entry('Dr. Julian Ward', 'Dr. Julian Ward is the only physician. He works long hours.')), 'person');
  assert.equal(
    classifyBookEntry(entry('Sarah Malachy', 'Sarah Malachy is the officer. They are brisk. Sarah has heard it all. They handle the paperwork. Their hair is grey.')),
    'person'
  );
  assert.equal(classifyBookEntry(entry("Anchor's Rest", 'The only pub, run by Izabelle. She pulls the pints.')), 'place');
  assert.equal(classifyBookEntry(entry('The Cliff Road', 'A single winding lane. It floods.')), 'place');
  assert.equal(classifyBookEntry(entry('Tideguard Rules', 'Members swear an oath and meet at night.')), 'other');
});

test('a Wyvern-style character with a cast becomes a world with NPCs and locations', () => {
  let n = 0;
  const id = () => `id${n++}`;
  const card = parseImportedCardJson(
    {
      spec: 'chara_card_v2',
      data: {
        name: 'Rosanne Weeks',
        description: 'Rosanne is a librarian.',
        personality: 'Dry, warm.',
        first_mes: 'Hi.',
        extensions: { wyvern: {} },
        character_book: {
          entries: [
            { name: 'Aron Rhodes', keys: ['Aron'], content: 'Aron Rhodes is a fisherman. He owns a trawler.\n\nVisual description: weathered, grey beard', enabled: true },
            { name: 'The Pier', keys: ['pier'], content: 'The working harbour. It creaks.', enabled: true },
            { name: 'Tideguard Rules', keys: ['oath'], content: 'Members swear an oath.', enabled: true },
          ],
        },
      },
    },
    id
  );
  const candidate = worldCandidate(card);
  assert.ok(candidate);
  assert.equal(worldCandidate({ ...card, lorebook: card.lorebook.slice(1) }), null, 'no other people: stays a character');
  const world = convertToWorld(card, candidate, id);
  assert.equal(world.type, 'world');
  assert.deepEqual(world.npcs.map((x) => x.name), ['Rosanne Weeks', 'Aron Rhodes']);
  assert.equal(world.npcs[1].short_description, 'Aron Rhodes is a fisherman. He owns a trawler.');
  assert.equal(world.npcs[1].visual_tags, 'weathered, grey beard');
  assert.deepEqual(world.locations?.map((l) => l.name), ['The Pier']);
  assert.deepEqual(world.lorebook.map((e) => e.name), ['Tideguard Rules'], 'other lore stays in the lorebook');
});

test('appearance split needs text before it', () => {
  assert.deepEqual(splitAppearance('Appearance: tall'), { text: 'Appearance: tall', look: '' });
});

test('main character goes by the chat name, the card keeps its title', () => {
  assert.equal(mainCharacterName({ name: 'Rosanne Weeks | Oceans of Ennsbrook', nickname: 'Rosanne Weeks' }), 'Rosanne Weeks');
  assert.equal(mainCharacterName({ name: 'Rosanne Weeks | Oceans of Ennsbrook' }), 'Rosanne Weeks');
  assert.equal(mainCharacterName({ name: 'Ilsa Harrow' }), 'Ilsa Harrow');
});

test('world greetings: "Name:" lines become speaker sections, narration first', () => {
  const text = 'Rain falls.\n\nRosanne Weeks: "Peace offering."\n\nShe sets the plate down.\n\nAron Rhodes: "Nets came up empty."';
  assert.equal(
    worldSpeakerSections(text, ['Rosanne Weeks', 'Aron Rhodes'], 'Rosanne Weeks', 'Rosanne Weeks | Oceans'),
    '[Narrator]\nRain falls.\n\n[Rosanne Weeks]\n"Peace offering."\n\nShe sets the plate down.\n\n[Aron Rhodes]\n"Nets came up empty."'
  );
  // The card title as a speaker is the main character too; text without name lines is untouched.
  assert.equal(
    worldSpeakerSections('Rosanne Weeks | Oceans: "Hi."', ['Rosanne Weeks'], 'Rosanne Weeks', 'Rosanne Weeks | Oceans'),
    '[Rosanne Weeks]\n"Hi."'
  );
  assert.equal(worldSpeakerSections('Just narration.', ['Rosanne Weeks'], 'Rosanne Weeks'), 'Just narration.');
});

test('character greetings lose only their own name prefix', () => {
  const card = { name: 'Rosanne Weeks | Oceans', nickname: 'Rosanne Weeks' };
  assert.equal(
    dropOwnNamePrefix('Rosanne Weeks: "Hi."\nAron Rhodes: "Hey."', card),
    '"Hi."\nAron Rhodes: "Hey."'
  );
});
