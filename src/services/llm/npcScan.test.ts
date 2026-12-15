import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unknownNameCandidates, withSpeakers } from './npcScan';
import { unannouncedSpeakers } from './logic';
import { promptBreakdown } from './tokenBreakdown';
import { readUsage } from './client';

test('unknownNameCandidates finds new capitalised names, not common words or known people', () => {
  const text = '[Narrator]\nThe door opens. A woman named Lira Vance steps in. She nods to Mara. "Welcome to the Quay," Lira says. Then silence.';
  const found = unknownNameCandidates(text, ['Mara Venn', 'The Quay', 'Lukas']);
  assert.deepEqual(found.sort(), ['Lira', 'Vance']);
});

test('unknownNameCandidates ignores speaker markers and possessives of known names', () => {
  const found = unknownNameCandidates("[Mara Venn]\nMara's hands shake. Welcome back.", ['Mara Venn']);
  assert.deepEqual(found, []);
});

test('unannouncedSpeakers returns named speakers, skips narrator, persona, roles and announced ones', () => {
  const content = '[Narrator]\nFog.\n\n[Lira Vance]\n"Hello."\n\n[A guard]\n"Halt."\n\n[Lukas]\nHe waves.\n\n[Tobin]\n"Hi."';
  assert.deepEqual(unannouncedSpeakers(content, { personaName: 'Lukas', announced: ['Tobin'] }), ['Lira Vance']);
});

test('withSpeakers keeps every [Name] speaker the model left out, once', () => {
  const model = [{ name: 'Lira Vance', desc: 'A smuggler.', visual: 'red coat' }];
  const out = withSpeakers(model, ['Lira', 'Tobin Hale']);
  assert.deepEqual(out.map((n) => n.name), ['Lira Vance', 'Tobin Hale']);
  assert.equal(out[1].desc, '');
  assert.deepEqual(withSpeakers([], []), []);
});

test('promptBreakdown splits system sections and groups history', () => {
  const rows = promptBreakdown([
    { role: 'system', content: 'You are the narrator.\n## World Premise\nA harbour town with fog.\n## NPCs\n- Mara' },
    { role: 'assistant', content: 'Fog rolls in.' },
    { role: 'user', content: 'I walk.' },
    { role: 'system', content: 'Keep it short.' },
  ]);
  assert.deepEqual(rows.map((r) => [r.label, r.group]), [
    ['Main prompt', 'prompt'],
    ['World Premise', 'prompt'],
    ['NPCs', 'prompt'],
    ['Chat history (2 messages)', 'history'],
    ['After history: Main prompt', 'after'],
  ]);
});

test('readUsage reads OpenAI-style counts with details', () => {
  assert.deepEqual(
    readUsage({ prompt_tokens: 900, completion_tokens: 300, completion_tokens_details: { reasoning_tokens: 120 }, prompt_tokens_details: { cached_tokens: 0 } }),
    { prompt_tokens: 900, completion_tokens: 300, reasoning_tokens: 120 }
  );
  assert.equal(readUsage({ total: 3 }), null);
});
