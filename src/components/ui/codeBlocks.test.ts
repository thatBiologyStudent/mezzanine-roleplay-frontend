import test from 'node:test';
import assert from 'node:assert/strict';
import { splitCodeBlocks } from './ProseRenderer';

test('a code box keeps its first word unless it is a language name on its own line', () => {
  assert.deepEqual(splitCodeBlocks('```I can do this all night.```'), [{ type: 'code', text: 'I can do this all night.' }]);
  assert.deepEqual(splitCodeBlocks('```js\nlet a = 1;\n```'), [{ type: 'code', text: 'let a = 1;\n', lang: 'js' }]);
  assert.deepEqual(splitCodeBlocks('```\nplain\n```'), [{ type: 'code', text: 'plain\n' }]);
});
