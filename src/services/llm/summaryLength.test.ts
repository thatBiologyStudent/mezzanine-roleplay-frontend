import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countWords, enforceSummaryLength, paragraphBudgets, removeSentences, splitSummaryParagraphs, trimSummaryToWords } from './client';
import { registerPlatformFetch } from '../platform/http';

const MODEL = { baseUrl: 'https://example.test/v1', apiKey: 'test', model: 'test-model' };

function reply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A summary of `paras` paragraphs, each `per` words in sentences of ten. */
function longSummary(paras: number, per: number): string {
  return Array.from({ length: paras }, (_, p) =>
    Array.from({ length: per / 10 }, (_, s) => `Paragraph ${p} sentence ${s} has exactly ten words in it.`).join(' ')
  ).join('\n\n');
}

test('paragraphBudgets add up to the target, cut older paragraphs hardest and never grow one', () => {
  const paras = ['a '.repeat(200).trim(), 'b '.repeat(200).trim(), 'c '.repeat(50).trim()];
  const budgets = paragraphBudgets(paras, 300);
  assert.ok(budgets.reduce((a, b) => a + b, 0) <= 300);
  assert.ok(budgets[0] < budgets[1], 'oldest gets the smallest share');
  assert.ok(budgets[2] <= 50, 'never asked to grow');
});

test('splitSummaryParagraphs chunks one long block by sentences', () => {
  const block = longSummary(1, 400);
  const parts = splitSummaryParagraphs(block);
  assert.ok(parts.length >= 3);
  assert.equal(countWords(parts.join(' ')), 400);
});

test('trimSummaryToWords keeps the newest paragraph and fits the limit', () => {
  const text = longSummary(4, 100);
  const trimmed = trimSummaryToWords(text, 250);
  assert.ok(countWords(trimmed) <= 250);
  assert.ok(trimmed.includes('Paragraph 3 sentence 9'), 'newest paragraph survives intact');
});

test('enforceSummaryLength holds the limit even when the model ignores every budget', async () => {
  const original = longSummary(8, 240); // 1920 words, like the 1945-word report
  let calls = 0;
  registerPlatformFetch(async (_input, init) => {
    calls++;
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    // Echo every paragraph back unchanged: no shortening at all.
    const paras = body.messages[1].content.split(/\n\n(?=\[\d+\])/).map((p) => p.replace(/^\[\d+\][^\n]*\n/, ''));
    return reply(JSON.stringify({ paragraphs: paras }));
  });
  try {
    const out = await enforceSummaryLength(original, 900, MODEL);
    assert.ok(countWords(out) <= 900, `got ${countWords(out)} words`);
    assert.equal(calls, 4, 'three shortening passes, then one sentence-cut call');
    assert.ok(out.includes('Paragraph 7 sentence 23'), 'newest events are kept');
  } finally {
    registerPlatformFetch(null);
  }
});

test('enforceSummaryLength uses the model when it follows the per-paragraph budgets', async () => {
  const original = longSummary(6, 300); // 1800 words
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    const budgets = [...body.messages[1].content.matchAll(/about (\d+)\)/g)].map((m) => Number(m[1]));
    return reply(JSON.stringify({ paragraphs: budgets.map((b, i) => `Condensed ${i} `.repeat(Math.floor(b / 2)).trim()) }));
  });
  try {
    const out = await enforceSummaryLength(original, 900, MODEL);
    assert.ok(countWords(out) <= 900);
    assert.ok(out.startsWith('Condensed 0'), 'the model\'s rewrite is used, not the trim');
  } finally {
    registerPlatformFetch(null);
  }
});

test('enforceSummaryLength stops after a reply that ran out of tokens and trims instead', async () => {
  const original = longSummary(8, 240);
  let calls = 0;
  registerPlatformFetch(async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'length' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  try {
    const out = await enforceSummaryLength(original, 900, MODEL);
    assert.equal(calls, 2, 'no second shortening attempt; only the small sentence-cut call');
    assert.ok(countWords(out) <= 900);
  } finally {
    registerPlatformFetch(null);
  }
});

test('enforceSummaryLength asks for low reasoning effort and retries without it if rejected', async () => {
  const sent: Array<Record<string, unknown>> = [];
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    if ('reasoning_effort' in body) return new Response('unknown parameter reasoning_effort', { status: 400 });
    return reply(JSON.stringify({ paragraphs: ['Short one.', 'Short two.'] }));
  });
  try {
    const out = await enforceSummaryLength(longSummary(2, 300), 100, MODEL);
    assert.equal(sent[0].reasoning_effort, 'low');
    assert.ok(!('reasoning_effort' in sent[1]));
    assert.equal(out, 'Short one.\n\nShort two.');
  } finally {
    registerPlatformFetch(null);
  }
});

test('later passes only resend paragraphs still over budget, and a reply with missing paragraphs is rejected', async () => {
  const original = longSummary(4, 200);
  const sentCounts: number[] = [];
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    const budgets = [...body.messages[1].content.matchAll(/about (\d+)\)/g)].map((m) => Number(m[1]));
    sentCounts.push(budgets.length);
    if (sentCounts.length === 1) {
      // Drops a paragraph: must not be applied.
      return reply(JSON.stringify({ paragraphs: budgets.slice(1).map(() => 'x') }));
    }
    if (sentCounts.length === 2) {
      // Only the first paragraph is shortened; the rest come back unchanged.
      const paras = body.messages[1].content.split(/\n\n(?=\[\d+\])/).map((p) => p.replace(/^\[\d+\][^\n]*\n/, ''));
      return reply(JSON.stringify({ paragraphs: paras.map((p, k) => (k === 0 ? 'Oldest kept short.' : p)) }));
    }
    return reply(JSON.stringify({ paragraphs: budgets.map((b) => 'y '.repeat(b).trim()) }));
  });
  try {
    const out = await enforceSummaryLength(original, 400, MODEL);
    assert.deepEqual(sentCounts, [4, 4, 3]);
    assert.ok(out.startsWith('Oldest kept short.'), 'the oldest paragraph is not cut again');
    assert.equal(out.split('\n\n').length, 4, 'no paragraph lost');
    assert.ok(countWords(out) <= 400);
  } finally {
    registerPlatformFetch(null);
  }
});

test('removeSentences drops numbered sentences across paragraphs but never empties one', () => {
  const out = removeSentences(['One a. One b.', 'Two a. Two b. Two c.'], [2, 3, 4, 99]);
  assert.equal(out, 'One a.\n\nTwo c.');
  assert.equal(removeSentences(['Only one.'], [1]), 'Only one.');
});

test('when shortening fails, the model picks which sentences to cut and the app deletes them', async () => {
  // 3 paragraphs of 10 sentences x 10 words = 300 words; limit 200.
  const original = longSummary(3, 100);
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    if (body.messages[0].content.includes('"delete"')) {
      // Cut the last 5 sentences of paragraph 0 and of paragraph 1 (S6-S10, S16-S20): 100 words.
      return reply(JSON.stringify({ delete: [6, 7, 8, 9, 10, 16, 17, 18, 19, 20] }));
    }
    const paras = body.messages[1].content.split(/\n\n(?=\[\d+\])/).map((p) => p.replace(/^\[\d+\][^\n]*\n/, ''));
    return reply(JSON.stringify({ paragraphs: paras }));
  });
  try {
    const out = await enforceSummaryLength(original, 200, MODEL);
    assert.equal(countWords(out), 200);
    assert.ok(out.includes('Paragraph 0 sentence 4') && !out.includes('Paragraph 0 sentence 5'));
    assert.ok(out.includes('Paragraph 2 sentence 9'), 'the model kept the newest paragraph whole');
  } finally {
    registerPlatformFetch(null);
  }
});

test('splitSentences keeps quotes, closing quotes and all-caps inscriptions whole', async () => {
  const { splitSentences } = await import('./client');
  assert.deepEqual(splitSentences(`Tam: "Mama first. That was the order." Bera nodded.`), [
    'Tam: "Mama first. That was the order."',
    'Bera nodded.',
  ]);
  assert.deepEqual(splitSentences(`She conceded: 'When he's asleep. My mistake.' Daggot asked.`), [
    "She conceded: 'When he's asleep. My mistake.'",
    'Daggot asked.',
  ]);
  assert.deepEqual(splitSentences(`He cut WREN OF THE HOLLOW. KEEPER into the post. Then left.`), [
    'He cut WREN OF THE HOLLOW. KEEPER into the post.',
    'Then left.',
  ]);
  assert.deepEqual(splitSentences(`No 'was'—'That was the order.' The bees stay.`), [
    "No 'was'—'That was the order.'",
    'The bees stay.',
  ]);
  assert.deepEqual(splitSentences(`Tam's mother left. Wren's bees stay! Done…`), ["Tam's mother left.", "Wren's bees stay!", 'Done…']);
});

test('the sentence-cut call never removes the opening sentence', async () => {
  const original = longSummary(3, 100);
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    if (body.messages[0].content.includes('"delete"')) {
      assert.ok(body.messages[1].content.includes('S1 (keep)'));
      return reply(JSON.stringify({ delete: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }));
    }
    const paras = body.messages[1].content.split(/\n\n(?=\[\d+\])/).map((p) => p.replace(/^\[\d+\][^\n]*\n/, ''));
    return reply(JSON.stringify({ paragraphs: paras }));
  });
  try {
    const out = await enforceSummaryLength(original, 200, MODEL);
    assert.ok(out.startsWith('Paragraph 0 sentence 0 '), 'opening sentence kept');
    assert.ok(countWords(out) <= 200);
  } finally {
    registerPlatformFetch(null);
  }
});
