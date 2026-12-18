import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureSpeakerSections, fixFormattingBatch, heuristicSpeakerSections, nameLinesToSections, speakerSectionsBatch } from './client';
import { splitSpeakerSegments } from './logic';
import { registerPlatformFetch } from '../platform/http';

function reply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const conn = { baseUrl: 'http://llm.test/v1', apiKey: 'k', model: 'm' };
const scene = [
  '*The yard stinks of wet straw and iron.*',
  '*Ilsa Harrow sits with her ledger open.*',
  '"I heard the gate. Sit if you like."',
  '*She draws a line under a name.*',
  '*Rook comes through the inner door hauling on a chain.*',
  '"Move, you great lump."',
  '```He does not. But the slow ones are worth more.```',
].join('\n\n');

test('the model inserts markers and the prose is kept', async () => {
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    const text = body.messages[1].content.split('# Scene\n')[1];
    const parts = text.split('\n\n');
    return reply(
      ['[Narrator]', parts[0], '', '[Ilsa Harrow]', parts[1], '', parts[2], '', parts[3], '', '[Rook]', parts[4], '', parts[5], '', '[Ilsa Harrow]', parts[6]].join('\n')
    );
  });
  const out = await ensureSpeakerSections({ ...conn, text: scene, names: ['Ilsa Harrow', 'Rook'] });
  assert.equal(out.method, 'model');
  const speakers = splitSpeakerSegments(out.text).map((s) => s.speaker);
  assert.deepEqual(speakers, ['Narrator', 'Ilsa Harrow', 'Rook', 'Ilsa Harrow']);
  assert.ok(!out.text.includes('```'), 'fenced thought line becomes italics');
});

test('a model that rewrites the prose is rejected for the rule-based fallback', async () => {
  registerPlatformFetch(async () => reply('[Narrator]\nSomething else entirely, rewritten from scratch.'));
  const out = await ensureSpeakerSections({ ...conn, text: scene, names: ['Ilsa Harrow', 'Rook'] });
  assert.equal(out.method, 'heuristic');
  const segs = splitSpeakerSegments(out.text);
  assert.equal(segs[0].speaker, 'Narrator');
  assert.ok(segs.some((s) => s.speaker === 'Ilsa Harrow' && s.text.includes('I heard the gate')));
  assert.ok(segs.some((s) => s.speaker === 'Rook' && s.text.includes('great lump')));
});

test('greetings that already have markers are left alone, offline included', async () => {
  registerPlatformFetch(async () => {
    throw new Error('should not be called');
  });
  const marked = '[Narrator]\nFog.\n\n[Rook]\n"Hey."';
  assert.deepEqual(await ensureSpeakerSections({ ...conn, text: marked, names: ['Rook'] }), {
    text: marked,
    method: 'already',
  });
});

test('heuristic keeps a speaker\'s own actions in their section', () => {
  const out = heuristicSpeakerSections(scene, ['Ilsa Harrow', 'Rook']);
  const ilsa = splitSpeakerSegments(out).find((s) => s.speaker === 'Ilsa Harrow');
  assert.ok(ilsa?.text.includes('She draws a line'));
});

test('batched formatting: each message is checked on its own', async () => {
  let asked = '';
  registerPlatformFetch(async (_url, init) => {
    asked = String((init as RequestInit).body);
    return reply(
      '<message id="1">She sits down. "Hi."</message>\n<message id="2">Something completely different was written here instead.</message>'
    );
  });
  const out = await fixFormattingBatch({
    ...conn,
    texts: ['*She sits down.* "Hi."', '*He waves.* "Bye then, friend."', '*Rain.*'],
    maxTokens: 5000,
  });
  assert.deepEqual(out, ['She sits down. "Hi."', null, null], 'reworded and missing messages come back as null');
  assert.ok(asked.includes('<message id=\\"3\\">'), 'all messages were sent in one request');
  assert.ok(asked.includes('"max_tokens":5000'), 'the request asks for the model output limit');
});

test('batched speaker sections keep the prose', async () => {
  registerPlatformFetch(async () =>
    reply('<message id="1">[Narrator]\nFog.\n[Rook]\n"Hey."</message><message id="2">[Rook]\n"Nope."</message>')
  );
  const out = await speakerSectionsBatch({ ...conn, texts: ['Fog.\nRook: "Hey."', 'Ilsa: "Yes."'], names: ['Rook', 'Ilsa'], maxTokens: 4000 });
  assert.equal(out[0], '[Narrator]\nFog.\n[Rook]\n"Hey."');
  assert.equal(out[1], null);
});

test('model adds markers but keeps "Ilsa Harrow: " prefixes: the result has markers and no prefix lines', async () => {
  registerPlatformFetch(async () =>
    reply('[Ilsa Harrow]\nIlsa Harrow: "Sit." *She draws a line under a name.*\n[Rook]\nRook: "Move, you great lump."')
  );
  const out = await ensureSpeakerSections({
    ...conn,
    text: 'Ilsa Harrow: "Sit." *She draws a line under a name.*\nRook: "Move, you great lump."',
    names: ['Ilsa Harrow', 'Rook'],
  });
  registerPlatformFetch(null);
  assert.ok(out.text.includes('[Ilsa Harrow]'), 'markers are present');
  assert.ok(out.text.includes('[Rook]'));
  assert.ok(!out.text.split('\n').some((l) => l.startsWith('Ilsa Harrow:')), 'no "Ilsa Harrow:" lines left');
  assert.ok(!out.text.split('\n').some((l) => l.startsWith('Rook:')));
  assert.ok(out.text.includes('great lump'), 'words kept');
});

test('model return with first-name prefixes kept is accepted and cleaned on the way out', async () => {
  registerPlatformFetch(async () => reply('[Ilsa Harrow]\nIlsa: "Sit."\n[Pip Tower]\nPip: "Move, you great lump."'));
  const out = await ensureSpeakerSections({
    ...conn,
    text: 'Ilsa: "Sit."\nPip: "Move, you great lump."',
    names: ['Ilsa Harrow', 'Pip Tower'],
  });
  registerPlatformFetch(null);
  assert.equal(out.method, 'model');
  assert.ok(!out.text.split('\n').some((l) => l.startsWith('Ilsa:') || l.startsWith('Pip:')), 'prefixes dropped');
  assert.ok(out.text.includes('[Ilsa Harrow]') && out.text.includes('[Pip Tower]'));
});

test('already-marked source with old prefixes: prefixes become markers, no duplicates', async () => {
  registerPlatformFetch(async () => {
    throw new Error('should not be called');
  });
  const marked = ['[Narrator]', 'Fog curls over the harbor.', '[Rook]', 'Rook: "Hey."', 'Ilsa Harrow: "Sit."'].join('\n');
  const out = await ensureSpeakerSections({ ...conn, text: marked, names: ['Ilsa Harrow', 'Rook'] });
  assert.equal(out.method, 'already');
  assert.equal(out.text.split('\n').filter((l) => l === '[Rook]').length, 1, 'no duplicate [Rook] marker');
  assert.ok(out.text.includes('[Ilsa Harrow]'), 'marker inserted for the new speaker');
  assert.ok(!out.text.split('\n').some((l) => l.startsWith('Rook:') || l.startsWith('Ilsa Harrow:')), 'no prefixes left');
  assert.ok(out.text.includes('"Hey."') && out.text.includes('"Sit."'), 'words kept');
});

test('model rubbish on a prefixed source: fallback turns every prefix into a marker', async () => {
  registerPlatformFetch(async () => reply('Something else entirely, rewritten from scratch.'));
  const out = await ensureSpeakerSections({
    ...conn,
    text: 'Ilsa Harrow: "Sit."\nRook: "Move, you great lump."',
    names: ['Ilsa Harrow', 'Rook'],
  });
  registerPlatformFetch(null);
  assert.equal(out.method, 'heuristic');
  assert.ok(out.text.includes('[Ilsa Harrow]') && out.text.includes('[Rook]'), 'every prefix became a marker');
  assert.ok(!out.text.split('\n').some((l) => l.startsWith('Ilsa Harrow:') || l.startsWith('Rook:')), 'no prefixes left');
  assert.ok(out.text.includes('"Sit."') && out.text.includes('great lump'), 'words kept');
});

test('nameLinesToSections: first-name prefix maps to the full name marker', () => {
  assert.equal(nameLinesToSections('Ilsa: "Sit."', ['Ilsa Harrow']), '[Ilsa Harrow]\n"Sit."');
});

test('nameLinesToSections: text without any prefix or marker is returned unchanged', () => {
  const prose = 'Just narration.\nMore narration, no speakers.';
  assert.equal(nameLinesToSections(prose, ['Ilsa Harrow']), prose);
});

test('nameLinesToSections: {{user}} and unknown names are never touched', () => {
  assert.equal(nameLinesToSections('{{user}}: hi', ['Ilsa Harrow']), '{{user}}: hi');
  const marked = '[Rook]\n"Yo."\n{{user}}: hi';
  assert.equal(nameLinesToSections(marked, ['Rook']), marked);
  const stranger = nameLinesToSections('Stranger: hello\nRook: "Yo."', ['Rook']);
  assert.ok(stranger.startsWith('Stranger: hello'), 'unknown name line kept verbatim');
  assert.ok(stranger.includes('[Rook]'));
});
