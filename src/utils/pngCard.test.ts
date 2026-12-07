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
