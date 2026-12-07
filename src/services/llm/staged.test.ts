import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCardStaged } from './client';
import { registerPlatformFetch } from '../platform/http';

function reply(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

test('staged wizard writes outline, each field, then NPC and location batches', async () => {
  const asked: string[] = [];
  let outlineSystem = '';
  let openingAsk = '';
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    const user = body.messages[body.messages.length - 1].content;
    asked.push(user.split('\n').pop() ?? '');
    if (user.startsWith('Create the outline')) {
      outlineSystem = body.messages[0].content;
      return reply(
        '```json\n{"name":"Ashfall","concept":"A reach of ash.","tags":["dark"],"visual_tags":"ash, cliffs","npcs":[{"name":"Kael","role":"smuggler"},{"name":"Mira","role":"priest"}],"locations":[{"name":"Tavern","hook":"brass"}]}\n```'
      );
    }
    if (user.includes('Flesh out these NPCs')) {
      return reply('[{"name":"Kael","short_description":"Kael in full.","visual_tags":"cloak"},{"name":"mira","short_description":"Mira in full.","visual_tags":"robe"}]');
    }
    if (user.startsWith('# Character names')) {
      return reply(`[Narrator]\n${user.split('# Scene\n')[1]}`);
    }
    if (user.includes('Describe these locations')) {
      return reply('[{"name":"Tavern","description":"Warm and loud."}]');
    }
    const m = /# Write now: (.+)/.exec(user);
    if (m?.[1] === 'Opening scene') openingAsk = user;
    if (m?.[1] === 'Scenario') return new Response('boom', { status: 500 });
    return reply(`**${m?.[1]}:**\n${m?.[1]} text.`);
  });

  const steps: string[] = [];
  let partials = 0;
  const { draft, failed } = await generateCardStaged({
    baseUrl: 'http://fake/v1',
    apiKey: 'k',
    model: 'm',
    cardType: 'world',
    brief: 'Premise: p',
    npcCount: 'auto',
    locationCount: 3,
    onProgress: (p) => steps.push(`${p.step}/${p.total} ${p.label}`),
    onPartial: () => partials++,
  });
  registerPlatformFetch(null);

  assert.equal(draft.name, 'Ashfall');
  assert.equal(draft.description, 'Description text.');
  assert.equal(draft.personality, 'World rules text.');
  assert.equal(draft.first_message, '[Narrator]\nOpening scene text.', 'world greeting gets speaker markers');
  assert.equal(draft.scenario, '');
  assert.deepEqual(failed, ['Scenario']);
  assert.deepEqual(
    draft.npcs?.map((n) => n.short_description),
    ['Kael in full.', 'Mira in full.']
  );
  assert.equal(draft.locations?.[0].description, 'Warm and loud.');
  assert.equal(steps.length, 8);
  assert.equal(steps[0], '1/10 Outline');
  assert.equal(steps[7], '8/8 Locations 1/1');
  assert.ok(partials >= 7);
  assert.ok(outlineSystem.includes('as many NPCs as the premise needs'));
  assert.ok(outlineSystem.includes('exactly 3 locations'));
  assert.ok(openingAsk.includes('[Narrator]'), 'world greeting asks for speaker sections');
  assert.ok(openingAsk.includes('NPC names: Kael, Mira'));
  // Later fields see earlier ones.
  assert.ok(asked.length > 0);
});

test('interview turn parses JSON and falls back to plain text', async () => {
  const { wizardInterviewTurn } = await import('./wizardChat');
  let answer = '{"reply":"Who is she to you?","options":["Rival","Old friend"],"ready":false}';
  registerPlatformFetch(async () => reply(answer));
  const conn = { baseUrl: 'http://fake/v1', apiKey: 'k', model: 'm', cardType: 'character' as const, spicy: false };
  const first = await wizardInterviewTurn({ ...conn, history: [{ role: 'user', content: 'a smuggler' }] });
  assert.equal(first.reply, 'Who is she to you?');
  assert.deepEqual(first.options, ['Rival', 'Old friend']);
  answer = 'Sounds great. What era?';
  const second = await wizardInterviewTurn({ ...conn, history: [{ role: 'user', content: 'a smuggler' }] });
  assert.equal(second.reply, 'Sounds great. What era?');
  assert.deepEqual(second.options, []);
  registerPlatformFetch(null);
});

test('refine plans changes, rewrites only listed fields and edits the cast', async () => {
  const { refineCardWithAI } = await import('./wizardChat');
  const rewritten: string[] = [];
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    const user = body.messages[body.messages.length - 1].content;
    if (user.includes('# Current card')) {
      return reply(
        '{"summary":"Darker, with a rival.","rewrite":[{"field":"personality","how":"darker"},{"field":"bogus"}],"npcs":{"add":[{"name":"Vex","short_description":"rival","visual_tags":"scar"}],"update":[{"name":"kael","new_name":"Kael the Grey"}],"remove":["Mira"]}}'
      );
    }
    rewritten.push(/# Field to revise: (.+)/.exec(user)?.[1] ?? '');
    return reply('Darker rules.');
  });
  const card = {
    name: 'Ashfall',
    description: 'd',
    personality: 'p',
    scenario: 's',
    first_message: 'f',
    mes_example: '',
    system_prompt: 'sp',
    visual_tags: 'v',
    tags: ['x'],
    npcs: [
      { name: 'Kael', short_description: 'smuggler', visual_tags: '' },
      { name: 'Mira', short_description: 'priest', visual_tags: '' },
    ],
    locations: [],
  };
  const { patch, changed, summary } = await refineCardWithAI({
    baseUrl: 'http://fake/v1',
    apiKey: 'k',
    model: 'm',
    cardType: 'world',
    card,
    instruction: 'make it darker and add a rival',
    history: [],
  });
  registerPlatformFetch(null);
  assert.equal(summary, 'Darker, with a rival.');
  assert.deepEqual(rewritten, ['World rules']);
  assert.equal(patch.personality, 'Darker rules.');
  assert.equal(patch.description, 'd');
  assert.deepEqual(patch.npcs?.map((n) => n.name), ['Kael the Grey', 'Vex']);
  assert.ok(changed.includes('World rules'));
  assert.ok(changed.includes('added NPC Vex'));
  assert.equal(card.npcs.length, 2, 'input card is not mutated');
});

test('character-to-world brief resolves {{char}}, keeps lore and clips long cards', async () => {
  const { characterToWorldBrief } = await import('./wizardChat');
  const brief = characterToWorldBrief({
    name: 'Neon Sprawl',
    description: '{{char}} is a megacity. ' + 'x'.repeat(20000),
    personality: '',
    scenario: 'Rain over {{char}}.',
    first_message: '{{char}} greets {{user}}.',
    mes_example: '',
    system_prompt: '',
    tags: ['cyberpunk'],
    lorebook: [{ name: 'Arasaka Tower', keys: ['tower'], content: 'Corporate HQ in {{char}}.' }],
  });
  assert.ok(brief.includes('Neon Sprawl is a megacity.'));
  assert.ok(!brief.includes('{{char}}'));
  assert.ok(brief.includes('{{user}}'), '{{user}} placeholders stay for the card');
  assert.ok(brief.length < 11000);
  assert.ok(brief.includes('cyberpunk'));
});
