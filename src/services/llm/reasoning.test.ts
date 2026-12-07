import test from 'node:test';
import assert from 'node:assert/strict';
import { reasoningBody, splitThinking, streamChatCompletion } from './client';
import { registerPlatformFetch } from '../platform/http';
import type { SamplingParams } from '../../types';

const sampling: SamplingParams = {
  temperature: 0.8,
  top_p: 1,
  min_p: 0,
  presence_penalty: 0,
  frequency_penalty: 0,
  max_tokens: 500,
  context_budget: 8000,
};

function sse(chunks: object[]): Response {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}
const delta = (d: object) => ({ choices: [{ delta: d }] });

test('splitThinking separates a leading think block, open or closed', () => {
  assert.deepEqual(splitThinking('<think>plan it</think>\n\nHello.'), { reasoning: 'plan it', content: 'Hello.' });
  assert.deepEqual(splitThinking('<think>still going'), { reasoning: 'still going', content: '' });
  assert.deepEqual(splitThinking('No thinking here.'), { reasoning: '', content: 'No thinking here.' });
});

test('reasoningBody uses OpenRouter shape there and reasoning_effort elsewhere', () => {
  assert.deepEqual(reasoningBody('https://openrouter.ai/api/v1', 'high'), { reasoning: { effort: 'high' } });
  assert.deepEqual(reasoningBody('https://openrouter.ai/api/v1', 'none'), { reasoning: { enabled: false } });
  assert.deepEqual(reasoningBody('https://api.example.com/v1', 'low'), { reasoning_effort: 'low' });
  assert.deepEqual(reasoningBody('https://api.example.com/v1', undefined), {});
});

test('stream reports reasoning fields and think tags apart from the reply', async () => {
  let sentBody: Record<string, unknown> = {};
  registerPlatformFetch(async (_input, init) => {
    sentBody = JSON.parse(String(init?.body));
    return sse([
      delta({ reasoning_content: 'First ' }),
      delta({ reasoning: 'idea.' }),
      delta({ content: '<think>tag ' }),
      delta({ content: 'thought</think>' }),
      delta({ content: '\nShe smiles.' }),
    ]);
  });
  let thinking = '';
  const out = await streamChatCompletion({
    baseUrl: 'http://llm.test/v1',
    apiKey: 'k',
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
    sampling: { ...sampling, reasoning_effort: 'medium' },
    onToken: () => {},
    onReasoning: (full) => {
      thinking = full;
    },
  });
  registerPlatformFetch(null);
  assert.equal(out, 'She smiles.');
  assert.equal(thinking, 'First idea.\n\ntag thought');
  assert.equal(sentBody.reasoning_effort, 'medium');
});
