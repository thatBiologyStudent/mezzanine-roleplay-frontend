import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPortraitPrompt, fallbackPortraitPrompt } from './index';
import { registerPlatformFetch } from '../platform/http';
import type { ImageProfileConfig } from '../../types';

const profile = (backend: string) =>
  ({ backend, prompt_extractor_instructions: '' }) as unknown as ImageProfileConfig;

const npc = { name: 'Kael', kind: 'npc' as const, visualTags: 'grey beard, oilskin coat', description: 'Old ferryman.' };
const world = { name: 'Saltmere', visualTags: 'flooded streets, lanterns', description: 'A half-sunken city.' };

test('fallback portrait prompts frame one subject and add the world as background', () => {
  const tags = fallbackPortraitPrompt(npc, world, true);
  assert.ok(tags.startsWith('solo, portrait, upper body'));
  assert.ok(tags.includes('grey beard, oilskin coat'));
  assert.ok(tags.includes('flooded streets'));
  assert.ok(!tags.includes('Kael'), 'image models do not know names');
  const prose = fallbackPortraitPrompt(npc, null, false);
  assert.ok(prose.startsWith('Upper-body character portrait'));
  const scenery = fallbackPortraitPrompt({ ...world, kind: 'world' }, null, true);
  assert.ok(scenery.startsWith('scenery, no humans'));
});

test('portrait prompt falls back with a reason when the prompt model has no key', async () => {
  const r = await buildPortraitPrompt({
    promptModel: { baseUrl: 'https://api.example.com/v1', apiKey: '', model: 'm' },
    imageProfile: profile('a1111'),
    subject: npc,
    setting: world,
  });
  assert.ok(r.fallbackReason?.includes('No API key'));
  assert.ok(r.prompt.includes('grey beard'));
});

test('portrait prompt asks the model for a nameless, format-matched portrait', async () => {
  let system = '';
  let user = '';
  registerPlatformFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    system = body.messages[0].content;
    user = body.messages[1].content;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '"1boy, solo, portrait, old man, grey beard"' }, finish_reason: 'stop' }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  });
  const r = await buildPortraitPrompt({
    promptModel: { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm' },
    imageProfile: profile('comfyui'),
    subject: npc,
    setting: world,
  });
  registerPlatformFetch(null);
  assert.equal(r.prompt, '1boy, solo, portrait, old man, grey beard');
  assert.equal(r.fallbackReason, undefined);
  assert.ok(system.includes('never use names'));
  assert.ok(system.includes('booru tags'));
  assert.ok(user.includes('World: Saltmere'));
});
