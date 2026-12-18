import test from 'node:test';
import assert from 'node:assert/strict';
import {
  embedCardJsonIntoPng,
  extractCardJsonFromPng,
  isPngBytes,
  parseImportedCardJson,
  readPngTextChunks,
  serializePngChunks,
} from './pngCard';
import type { StoryCard } from '../types';

function makeMinimalValidPng(): Uint8Array {
  // Valid minimal PNG with IHDR (1x1 RGBA) and IEND chunks
  const ihdr = new Uint8Array([
    0, 0, 0, 1, // width 1
    0, 0, 0, 1, // height 1
    8, // bit depth
    6, // RGBA
    0, // compression
    0, // filter
    0, // interlace
  ]);
  return serializePngChunks([
    { type: 'IHDR', data: ihdr },
    { type: 'IEND', data: new Uint8Array(0) },
  ]);
}

const sampleWorldCard: StoryCard = {
  id: 'world-1',
  type: 'world',
  name: 'The Ashfall Reach',
  description: 'Obsidian citadel above misty northern fjords.',
  personality: 'Grounded low-magic RPG rules.',
  scenario: 'Lantern Steps and Brass Compass Tavern.',
  first_message: 'Fog curls up from the black fjord…',
  mes_example: '',
  system_prompt: 'Act as a fair atmospheric GM.',
  visual_tags: 'obsidian citadel, basalt cliffs, amber dusk',
  lorebook: [
    {
      id: 'lore-1',
      name: 'Tide Bells',
      keys: ['tide-bell', 'chains'],
      content: 'Seven bronze bells signal the closing of the harbor chains.',
      enabled: true,
      priority: 10,
    },
  ],
  npcs: [
    {
      id: 'npc-1',
      name: 'Kaelen Orlov',
      short_description: 'Guild cartographer',
      visual_tags: 'silver-streaked hair, brass compass',
      active_in_scene: true,
      created_at: 1700000000000,
    },
  ],
  creator: 'FolioRP',
  tags: ['Dark Fantasy', 'RPG'],
  created_at: 1700000000000,
  updated_at: 1700000001000,
};

test('PNG V2 (chara) tEXt chunk round-trip preserves fields, lorebook, and visual_tags', () => {
  const basePng = makeMinimalValidPng();
  assert.equal(isPngBytes(basePng), true);

  const encoded = embedCardJsonIntoPng(basePng, sampleWorldCard, 'v2');
  const chunks = readPngTextChunks(encoded);
  assert.ok(chunks['chara'], 'Expected chara tEXt chunk for V2');
  assert.equal(chunks['ccv3'], undefined, 'V2 export should not add ccv3 chunk');

  const extracted = extractCardJsonFromPng(encoded);
  assert.equal(extracted.specVersion, 'v2');
  const parsed = parseImportedCardJson(extracted.raw, () => 'generated-id');

  assert.equal(parsed.name, 'The Ashfall Reach');
  assert.equal(parsed.type, 'world');
  assert.equal(parsed.visual_tags, 'obsidian citadel, basalt cliffs, amber dusk');
  assert.equal(parsed.lorebook.length, 1);
  assert.deepEqual(parsed.lorebook[0].keys, ['tide-bell', 'chains']);
  assert.equal(parsed.npcs.length, 1);
  assert.equal(parsed.npcs[0].name, 'Kaelen Orlov');
});

test('PNG V3 (ccv3) tEXt chunk round-trip prefers ccv3 and supports UTF-8 characters', () => {
  const utf8Card: StoryCard = {
    ...sampleWorldCard,
    name: 'Élodie — Café Archivist',
    description: 'Studies gilded folios — “l’archive secrète” — by lamplight.',
  };

  const encoded = embedCardJsonIntoPng(makeMinimalValidPng(), utf8Card, 'v3');
  const chunks = readPngTextChunks(encoded);
  assert.ok(chunks['ccv3'], 'Expected ccv3 tEXt chunk for V3');
  assert.ok(chunks['chara'], 'Expected fallback chara chunk alongside ccv3');

  const extracted = extractCardJsonFromPng(encoded);
  assert.equal(extracted.specVersion, 'v3');
  const parsed = parseImportedCardJson(extracted.raw, () => 'id-v3');
  assert.equal(parsed.name, 'Élodie — Café Archivist');
  assert.equal(parsed.description, utf8Card.description);
});

function wyvernRaw(greetings: unknown[]): Record<string, unknown> {
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'Wyvern Card',
      scenario: 'Card scenario',
      first_mes: 'Main opening',
      alternate_greetings: ['plain alt'],
      extensions: { wyvern: { greetings } },
    },
  };
}

test('import: Wyvern greetings become the alternates with their per-opening scenarios', () => {
  const parsed = parseImportedCardJson(
    wyvernRaw([
      { id: 'g1', name: 'One', content: 'Opening one text', scenario: 'Scenario one' },
      { id: 'g2', name: 'Two', content: 'Opening two text', scenario: '' },
    ]),
    () => 'id'
  );
  assert.deepEqual(parsed.alternate_greetings, ['Opening one text', 'Opening two text']);
  assert.deepEqual(parsed.alternate_greeting_scenarios, ['Scenario one', '']);
});

test('import: swapped Wyvern fields are detected by the "Opening message:" prefix and swapped back', () => {
  const parsed = parseImportedCardJson(
    wyvernRaw([
      { content: 'A short summary of the scene', scenario: 'Opening message: The real opening text' },
      { content: 'Scenario: summary two', scenario: 'opening message: real opening two' },
    ]),
    () => 'id'
  );
  assert.deepEqual(parsed.alternate_greetings, ['The real opening text', 'real opening two']);
  assert.deepEqual(parsed.alternate_greeting_scenarios, ['A short summary of the scene', 'summary two']);
});

test('import: swapped Wyvern fields are detected by length alone', () => {
  const longOpening = 'Rain lashes the harbor while the clan argues over the map. '.repeat(8);
  const parsed = parseImportedCardJson(
    wyvernRaw([{ content: 'Short summary', scenario: longOpening.trim() }]),
    () => 'id'
  );
  assert.deepEqual(parsed.alternate_greetings, [longOpening.trim()]);
  assert.deepEqual(parsed.alternate_greeting_scenarios, ['Short summary']);
});

test('import: no Wyvern extension keeps the plain alternate_greetings behaviour', () => {
  const parsed = parseImportedCardJson(
    {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: 'Plain Card',
        first_mes: 'Main opening',
        alternate_greetings: ['Alt A', '', 'Alt B'],
      },
    },
    () => 'id'
  );
  assert.deepEqual(parsed.alternate_greetings, ['Alt A', 'Alt B']);
  assert.equal(parsed.alternate_greeting_scenarios, undefined);
});

test('export then import round-trips alternate_greeting_scenarios aligned with cleaned greetings', () => {
  const card: StoryCard = {
    ...sampleWorldCard,
    alternate_greetings: ['Alt one', '', 'Alt two'],
    alternate_greeting_scenarios: ['Scen one', 'Scen dropped with the empty greeting', 'Scen two'],
  };
  const encoded = embedCardJsonIntoPng(makeMinimalValidPng(), card, 'v3');
  const extracted = extractCardJsonFromPng(encoded);
  const parsed = parseImportedCardJson(extracted.raw, () => 'id-roundtrip');
  assert.deepEqual(parsed.alternate_greetings, ['Alt one', 'Alt two']);
  assert.deepEqual(parsed.alternate_greeting_scenarios, ['Scen one', 'Scen two']);
});
