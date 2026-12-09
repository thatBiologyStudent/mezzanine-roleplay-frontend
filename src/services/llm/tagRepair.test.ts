import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStructuredTags, stripStructuredTagsForDisplay } from './logic';

test('a < stranded at the end of the paragraph above still reads the tag', () => {
  const raw = 'She turned to the window.<\nscene_image prompt="a woman at a rain-streaked window" />';
  const out = parseStructuredTags(raw);
  assert.equal(out.sceneImagePrompt, 'a woman at a rain-streaked window');
  assert.equal(out.cleanContent, 'She turned to the window.');
  assert.deepEqual(out.malformedTags, []);
});

test('spaces, missing <, / >, backticks and curly quotes are repaired', () => {
  assert.equal(parseStructuredTags('Text.\n< scene_image prompt="a" />').sceneImagePrompt, 'a');
  assert.equal(parseStructuredTags('Text.\nscene_image prompt="b" />').sceneImagePrompt, 'b');
  assert.equal(parseStructuredTags('Text.\n<scene_image prompt="c" / >').sceneImagePrompt, 'c');
  const ticked = parseStructuredTags('Text.\n`<move_to name="Harbor" />`');
  assert.equal(ticked.movedTo, 'Harbor');
  assert.equal(ticked.cleanContent, 'Text.');
  assert.equal(parseStructuredTags('Text.\n<thread_open title=“Find the key” />').threadsOpened[0], 'Find the key');
});

test('an unclosed tag at the very end is read; one mid-reply never eats the story', () => {
  assert.equal(parseStructuredTags('Text.\n<scene_image prompt="d"').sceneImagePrompt, 'd');
  const mid = parseStructuredTags('Start.\n<move_to name="Harbor"\n"Hello," she said. The end.');
  assert.ok(mid.cleanContent.includes('"Hello," she said. The end.'));
  assert.deepEqual(mid.malformedTags, ['move_to']);
});

test('quoted values may contain >', () => {
  assert.equal(parseStructuredTags('<scene_image prompt="a > b" />').sceneImagePrompt, 'a > b');
});

test('multi-line tags still parse, and a normal reply reports nothing', () => {
  const out = parseStructuredTags('Hi.\n<new_npc\n  name="Mara"\n  desc="a smuggler"\n/>');
  assert.equal(out.spawnedNpcs[0]?.name, 'Mara');
  assert.deepEqual(parseStructuredTags('Just a story about a new location.').malformedTags, []);
});

test('display hides a tag whose < was stranded on the line above', () => {
  assert.equal(stripStructuredTagsForDisplay('Story.<\nscene_image prompt="x" />'), 'Story.');
});

test('model JSON with trailing commas still parses, commas inside strings stay', async () => {
  const { parseModelJson } = await import('./client');
  assert.deepEqual(parseModelJson('{"a": [1, 2,], "b": "x,}",}'), { a: [1, 2], b: 'x,}' });
});
