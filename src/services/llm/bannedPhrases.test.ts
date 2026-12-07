import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bannedPromptSection,
  enforceBannedPhrases,
  findBannedHits,
  parseBannedList,
  parseRewrites,
  sentenceSpans,
} from './bannedPhrases';

const list = parseBannedList(
  '# my list\narithmetic* — only for actual maths\nshiver* down * spine\n\nArithmetic\nministrations'
);

test('parses lines, notes, comments and duplicates', () => {
  assert.deepEqual(list.map((e) => e.phrase), ['arithmetic*', 'shiver* down * spine', 'Arithmetic', 'ministrations']);
  assert.equal(list[0].note, 'only for actual maths');
  assert.ok(bannedPromptSection(list).includes('- arithmetic* (only for actual maths)'));
  assert.equal(bannedPromptSection([]), '');
});

test('matches whole words, case-insensitive, with wildcards', () => {
  const text = 'The Arithmetical tension. A shiver down her spine. Shivers down his spine! Chemistry.';
  const hits = findBannedHits(text, list).map((h) => h.match);
  assert.deepEqual(hits, ['Arithmetical', 'shiver down her spine', 'Shivers down his spine']);
  assert.deepEqual(findBannedHits('mathematics, prearithmetic', parseBannedList('arithmetic')), []);
});

test('finds the sentences around hits', () => {
  const text = 'First line.\n"Pure arithmetic," she said. He nods. Ministrations again!';
  const hits = findBannedHits(text, list);
  const spans = sentenceSpans(text, hits).map(([s, e]) => text.slice(s, e));
  assert.deepEqual(spans, ['"Pure arithmetic," she said.', 'Ministrations again!']);
});

test('reads JSON or numbered rewrites', () => {
  assert.deepEqual(parseRewrites('```json\n["a","b"]\n```', 2), ['a', 'b']);
  assert.deepEqual(parseRewrites('1. a\n2) b', 2), ['a', 'b']);
  assert.equal(parseRewrites('["a"]', 2), null);
});

test('fix mode rewrites only the offending sentences', async () => {
  const text = 'He walks in. The arithmetic of the room shifts. She smiles.';
  const result = await enforceBannedPhrases({
    text,
    entries: list,
    mode: 'fix',
    complete: async (messages) => {
      assert.deepEqual(JSON.parse(messages[1].content), ['The arithmetic of the room shifts.']);
      return '["The mood of the room shifts."]';
    },
  });
  assert.equal(result.text, 'He walks in. The mood of the room shifts. She smiles.');
  assert.equal(result.fixed, 1);
  assert.deepEqual(result.remaining, []);
});

test('mark mode leaves the text and reports hits', async () => {
  const result = await enforceBannedPhrases({
    text: 'Her ministrations. More ministrations.',
    entries: list,
    mode: 'mark',
    complete: async () => {
      throw new Error('should not be called');
    },
  });
  assert.equal(result.text, 'Her ministrations. More ministrations.');
  assert.deepEqual(result.remaining, ['ministrations']);
});
