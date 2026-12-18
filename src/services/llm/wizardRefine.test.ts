import test from 'node:test';
import assert from 'node:assert/strict';
import { refineCardWithAI } from './wizardChat';
import type { WizardCardDraft } from './client';
import { registerPlatformFetch } from '../platform/http';

function reply(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const conn = { baseUrl: 'http://llm.test/v1', apiKey: 'k', model: 'm' };

function card(): WizardCardDraft {
  return {
    name: 'Harbor',
    description: 'd',
    personality: 'p',
    scenario: 's',
    first_message: 'MAIN OPENING',
    alternate_greetings: ['ALT ONE', 'ALT TWO'],
    mes_example: '',
    system_prompt: '',
    visual_tags: '',
    tags: [],
  };
}

interface Seen {
  rewrites: string[];
  planUser: string;
  planSystem: string;
}

/** Mock the model; the plan call and the rewrite calls are told apart by the system prompt. */
function mockModel(planJson: string, rewriteText: string, seen: Seen): void {
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    const system = body.messages[0].content;
    const user = body.messages[body.messages.length - 1].content;
    if (system.includes('You revise one field')) {
      seen.rewrites.push(user);
      return reply(rewriteText);
    }
    seen.planUser = user;
    seen.planSystem = system;
    return reply(planJson);
  });
}

test('refine: rewriting alternative opening 2 leaves the main opening and the other alternatives alone', async () => {
  const seen: Seen = { rewrites: [], planUser: '', planSystem: '' };
  mockModel('{"summary":"Change the second alternative.","rewrite":[{"field":"alternate_greeting","index":2,"how":"make it rain"}]}', 'ALT TWO REVISED', seen);
  const steps: string[] = [];
  const c = card();
  const { patch, changed } = await refineCardWithAI({
    ...conn,
    cardType: 'character',
    card: c,
    instruction: 'change the second alternative opening',
    history: [],
    onProgress: (p) => steps.push(`${p.step}/${p.total} ${p.label}`),
  });
  registerPlatformFetch(null);
  assert.equal(patch.first_message, 'MAIN OPENING', 'main opening untouched');
  assert.deepEqual(patch.alternate_greetings, ['ALT ONE', 'ALT TWO REVISED']);
  assert.ok(changed.includes('Alternative opening 2'));
  assert.equal(seen.rewrites.length, 1);
  assert.ok(seen.rewrites[0].includes('# Field to revise: Alternative opening 2'));
  assert.ok(seen.rewrites[0].includes('ALT TWO'), 'current text shown in the field slot');
  assert.deepEqual(steps, ['1/2 Planning changes', '2/2 Alternative opening 2'], 'alternative rewrites count in the progress total');
  assert.deepEqual(c.alternate_greetings, ['ALT ONE', 'ALT TWO'], 'input card not mutated');
  // The planner sees the alternatives as a numbered list, separate from the first message.
  assert.ok(seen.planUser.includes('## alternate_greetings (Alternative openings)'));
  assert.ok(seen.planUser.includes('1. ALT ONE') && seen.planUser.includes('2. ALT TWO'));
  assert.ok(seen.planSystem.includes('"field":"alternate_greeting"') && seen.planSystem.includes('remove_greetings'));
});

test('refine: index 0 appends a new alternative opening', async () => {
  const seen: Seen = { rewrites: [], planUser: '', planSystem: '' };
  mockModel('{"summary":"Add an alternative.","rewrite":[{"field":"alternate_greeting","index":0,"how":"a quiet opening"}]}', 'BRAND NEW OPENING', seen);
  const { patch, changed } = await refineCardWithAI({
    ...conn,
    cardType: 'character',
    card: card(),
    instruction: 'add another alternative opening',
    history: [],
  });
  registerPlatformFetch(null);
  assert.equal(patch.first_message, 'MAIN OPENING');
  assert.deepEqual(patch.alternate_greetings, ['ALT ONE', 'ALT TWO', 'BRAND NEW OPENING']);
  assert.ok(changed.includes('New alternative opening'));
  assert.ok(seen.rewrites[0].includes('# Field to revise: New alternative opening'));
  assert.ok(seen.rewrites[0].includes('(empty)'), 'field slot is empty for a new opening');
});

test('refine: remove_greetings deletes by original number', async () => {
  const seen: Seen = { rewrites: [], planUser: '', planSystem: '' };
  mockModel('{"summary":"Drop the first alternative.","remove_greetings":[1]}', 'unused', seen);
  const { patch, changed } = await refineCardWithAI({
    ...conn,
    cardType: 'character',
    card: card(),
    instruction: 'delete the first alternative opening',
    history: [],
  });
  registerPlatformFetch(null);
  assert.deepEqual(patch.alternate_greetings, ['ALT TWO']);
  assert.ok(changed.includes('Removed alternative opening 1'));
  assert.equal(patch.first_message, 'MAIN OPENING');
  assert.equal(seen.rewrites.length, 0, 'no rewrite calls for a pure removal');
});

test('refine: a first_message rewrite still works and leaves the alternatives alone', async () => {
  const seen: Seen = { rewrites: [], planUser: '', planSystem: '' };
  mockModel('{"summary":"New main opening.","rewrite":[{"field":"first_message","how":"colder"}]}', 'MAIN REVISED', seen);
  const { patch, changed } = await refineCardWithAI({
    ...conn,
    cardType: 'character',
    card: card(),
    instruction: 'rewrite the main opening',
    history: [],
  });
  registerPlatformFetch(null);
  assert.equal(patch.first_message, 'MAIN REVISED');
  assert.deepEqual(patch.alternate_greetings, ['ALT ONE', 'ALT TWO']);
  assert.ok(changed.includes('First message'));
  assert.ok(seen.rewrites[0].includes('# Field to revise: First message'));
});

test('refine: remove_greetings keeps alternate_greeting_scenarios aligned', async () => {
  const seen: Seen = { rewrites: [], planUser: '', planSystem: '' };
  mockModel('{"summary":"Drop the first alternative.","remove_greetings":[1]}', 'unused', seen);
  const c = { ...card(), alternate_greeting_scenarios: ['SCEN ONE', 'SCEN TWO'] };
  const { patch } = await refineCardWithAI({
    ...conn,
    cardType: 'character',
    card: c,
    instruction: 'delete the first alternative opening',
    history: [],
  });
  registerPlatformFetch(null);
  assert.deepEqual(patch.alternate_greetings, ['ALT TWO']);
  assert.deepEqual(patch.alternate_greeting_scenarios, ['SCEN TWO']);
  assert.deepEqual(c.alternate_greeting_scenarios, ['SCEN ONE', 'SCEN TWO'], 'input card not mutated');
  // The planner sees each opening's scenario next to it.
  assert.ok(seen.planUser.includes('(scenario: SCEN ONE)'));
  assert.ok(seen.planUser.includes('(scenario: SCEN TWO)'));
});

test('refine: a new alternative opening appends an empty scenario', async () => {
  const seen: Seen = { rewrites: [], planUser: '', planSystem: '' };
  mockModel('{"summary":"Add an alternative.","rewrite":[{"field":"alternate_greeting","index":0,"how":"a quiet opening"}]}', 'BRAND NEW OPENING', seen);
  const c = { ...card(), alternate_greeting_scenarios: ['SCEN ONE', 'SCEN TWO'] };
  const { patch } = await refineCardWithAI({
    ...conn,
    cardType: 'character',
    card: c,
    instruction: 'add another alternative opening',
    history: [],
  });
  registerPlatformFetch(null);
  assert.deepEqual(patch.alternate_greetings, ['ALT ONE', 'ALT TWO', 'BRAND NEW OPENING']);
  assert.deepEqual(patch.alternate_greeting_scenarios, ['SCEN ONE', 'SCEN TWO', '']);
});
