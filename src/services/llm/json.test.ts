import test from 'node:test';
import assert from 'node:assert/strict';
import { repairTruncatedJson, parseModelJson } from './client';

const cases: Array<[string, unknown]> = [
  ['{"name":"A","desc":"abc', { name: 'A', desc: 'abc' }],
  ['{"name":"A","npcs":[{"name":"B","short', { name: 'A', npcs: [{ name: 'B' }] }],
  ['{"a":"x","b":', { a: 'x' }],
  ['{"a":"x",', { a: 'x' }],
  ['{"a":[1,2', { a: [1, 2] }],
  ['{"a":"x","b":"y', { a: 'x', b: 'y' }],
  ['{"b"', {}],
  ['{"a":"line\\', { a: 'line' }],
  ['{"a":true,"b":fal', { a: true }],
  ['{"tags":["x","y', { tags: ['x', 'y'] }],
];

test('repairTruncatedJson closes cut-off model output', () => {
  for (const [input, expected] of cases) {
    const repaired = repairTruncatedJson(input);
    assert.ok(repaired, `no repair for ${input}`);
    assert.deepEqual(JSON.parse(repaired!), expected, `input: ${input} -> ${repaired}`);
  }
});

test('parseModelJson handles fences, reasoning, prose and truncation', () => {
  assert.deepEqual(parseModelJson('<think>plan</think>```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseModelJson('Sure! Here it is: {"a":[1,2]} Enjoy.'), { a: [1, 2] });
  assert.deepEqual(parseModelJson('```json\n{"name":"W","locations":[{"name":"Port","description":"Fog'), {
    name: 'W',
    locations: [{ name: 'Port', description: 'Fog' }],
  });
});
