import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../db';
import {
  defaultPortedConfig,
  resolveActiveImageProfile,
  resolveActiveTextProvider,
  resolveTaskTextModel,
  TEXT_PROVIDER_PRESETS,
  getPresetMeta,
  withImageModel,
} from './presets';
import type { AppSettings, SavedTextModel } from '../../types';

const LR = 'https://api.literouter.com/v1';
const saved = (id: string, key: string): SavedTextModel => ({
  id,
  label: id,
  preset: 'literouter',
  base_url: LR,
  api_key: key,
  model: `model-${id}`,
});

test('old settings get one connection per URL + key, with deterministic ids', () => {
  const { text_connections: _omit, ...old } = {
    ...DEFAULT_SETTINGS,
    text_provider: { ...DEFAULT_SETTINGS.text_provider, preset: 'literouter' as const, base_url: LR, api_key: 'KEY-A' },
    spicy_text_profile: {
      ...DEFAULT_SETTINGS.spicy_text_profile,
      provider: { ...DEFAULT_SETTINGS.spicy_text_profile.provider, preset: 'literouter' as const, base_url: LR, api_key: 'KEY-B' },
    },
    saved_text_models: [saved('a', 'KEY-A'), saved('b', 'KEY-B'), saved('c', '')],
  };
  const s = normalizeSettings(old as Partial<AppSettings>);
  assert.deepEqual(
    s.text_connections.map((c) => [c.id, c.name, c.api_key]),
    [
      ['conn-api-literouter-com', 'Literouter', 'KEY-A'],
      ['conn-api-literouter-com-2', 'Literouter 2', 'KEY-B'],
    ]
  );
  assert.deepEqual(
    s.saved_text_models.map((m) => m.connection_id),
    // The last one is the old Primary provider, adopted as the Chat default.
    ['conn-api-literouter-com', 'conn-api-literouter-com-2', 'conn-api-literouter-com', 'conn-api-literouter-com']
  );
  assert.equal(s.spicy_text_profile.provider.connection_id, 'conn-api-literouter-com-2');
  // Stored connections are kept as they are.
  assert.equal(normalizeSettings({ ...s, text_connections: [] }).text_connections.length, 0);
});

test('a linked model uses its connection key, so two keys for one provider stay apart', () => {
  const s: AppSettings = {
    ...DEFAULT_SETTINGS,
    text_connections: [
      { id: 'n', name: 'LR normal', preset: 'literouter', base_url: LR, api_key: 'NORMAL' },
      { id: 's', name: 'LR spicy', preset: 'literouter', base_url: LR, api_key: 'SPICY' },
    ],
    saved_text_models: [
      { ...saved('m1', ''), connection_id: 'n' },
      { ...saved('m2', ''), connection_id: 's' },
    ],
    task_models: { chat: 'm1', chat_spicy: 'm2', creation: 'm2' },
  };
  assert.equal(resolveActiveTextProvider(s, false).provider.api_key, 'NORMAL');
  assert.equal(resolveActiveTextProvider(s, true).provider.api_key, 'SPICY');
  const creation = resolveTaskTextModel(s, 'creation', false);
  assert.equal(creation.apiKey, 'SPICY');
  assert.equal(creation.label, 'm2 · LR spicy');
});

test('image profiles and saved image models get connections; a picked model uses its own key', () => {
  const OA = 'https://img.example.com/v1';
  const base = {
    ...DEFAULT_SETTINGS,
    image_profile: {
      ...DEFAULT_SETTINGS.image_profile,
      backend: 'openai' as const,
      openai: { ...DEFAULT_SETTINGS.image_profile.openai, base_url: OA, api_key: 'IMG-A' },
    },
    saved_image_models: [{ id: 'im-1', label: 'one', backend: 'openai' as const, model: 'flux' }],
  };
  const { image_connections: _omit, ...old } = base;
  const s = normalizeSettings(old as Partial<AppSettings>);
  const openaiConns = s.image_connections.filter((c) => c.backend === 'openai');
  assert.equal(openaiConns.length, 1);
  const conn = openaiConns[0];
  assert.equal(conn.api_key, 'IMG-A');
  assert.equal(s.image_profile.connection_id, conn.id);
  assert.equal(s.saved_image_models[0].connection_id, conn.id);

  // Second connection with another key, used by the saved model only.
  const s2 = normalizeSettings({
    ...s,
    image_connections: [...s.image_connections, { id: 'img-b', name: 'Second', backend: 'openai', base_url: OA, api_key: 'IMG-B' }],
    saved_image_models: [{ ...s.saved_image_models[0], connection_id: 'img-b' }],
  });
  assert.equal(resolveActiveImageProfile(s2, false).openai.api_key, 'IMG-A');
  const picked = resolveActiveImageProfile(s2, false, { image_model_id: 'im-1' } as never);
  assert.equal(picked.openai.api_key, 'IMG-B');
  assert.equal(picked.openai.model, 'flux');
});

// ---- Provider preset catalogue (Phase 1b: Alembic text presets) ----

test('every preset has a base URL and ids are unique', () => {
  const ids = TEXT_PROVIDER_PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate preset ids');
  for (const p of TEXT_PROVIDER_PRESETS) {
    assert.ok(p.baseUrl.trim().length > 0, `${p.id} has no base URL`);
    assert.ok(p.label.trim().length > 0, `${p.id} has no label`);
    assert.ok(p.description.trim().length > 0, `${p.id} has no description`);
  }
});

test('every Alembic chat preset we decided to include is present', () => {
  // From Alembic src/providers/presets.ts: every preset with chatApi 'openai' or
  // 'anthropic', minus the ACP agents, demo, the sidecars and Cloudflare (its URL
  // embeds the account ID and needs a field Mezzanine does not have).
  const expected = [
    'openai',
    'anthropic',
    'gemini',
    'xai',
    'mistral',
    'deepseek',
    'groq',
    'together',
    'deepinfra',
    'opencode-go',
    'commandcode',
    'chutes',
    'requesty',
    'nvidia',
    'sogni',
    'ollama',
    'lmstudio',
  ];
  const ids = new Set(TEXT_PROVIDER_PRESETS.map((p) => p.id));
  for (const id of expected) {
    assert.ok(ids.has(id as never), `missing preset ${id}`);
  }
});

test("Mezzanine's original six presets are unchanged", () => {
  const original = [
    ['openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', 'Unified routing across Claude, DeepSeek, Llama, Mistral, and more.', true],
    ['nanogpt', 'NanoGPT', 'https://nano-gpt.com/api/v1', 'Pay-per-prompt access to frontier and roleplay-tuned models.', true],
    ['literouter', 'Literouter', 'https://api.literouter.com/v1', 'Lightweight OpenAI-compatible multi-model inference router.', true],
    ['featherless', 'Featherless', 'https://api.featherless.ai/v1', 'Serverless hosting for thousands of open-weight & uncensored RP models.', true],
    ['arliai', 'ArliAI', 'https://api.arliai.com/v1', 'Dedicated creative writing and roleplay model inference.', true],
    ['custom', 'Custom OpenAI-Compatible', 'http://127.0.0.1:11434/v1', 'Ollama, LM Studio, KoboldCpp, TabbyAPI, or any self-hosted endpoint.', false],
  ] as const;
  for (const [id, label, baseUrl, description, requiresKey] of original) {
    const meta = getPresetMeta(id);
    assert.equal(meta.id, id);
    assert.equal(meta.label, label);
    assert.equal(meta.baseUrl, baseUrl);
    assert.equal(meta.description, description);
    assert.equal(meta.requiresKey, requiresKey);
  }
});

test('local presets need no key and every preset sits in a known group', () => {
  for (const id of ['ollama', 'lmstudio'] as const) {
    assert.equal(getPresetMeta(id).requiresKey, false);
  }
  const groups = new Set(TEXT_PROVIDER_PRESETS.map((p) => p.group));
  assert.ok(!groups.has(undefined), 'every preset has a group');
});

test('withImageModel sets the ported backend and model on the profile', () => {
  const profile = {
    ...DEFAULT_SETTINGS.image_profile,
    ported: { nvidia: { ...defaultPortedConfig('nvidia'), api_key: 'k' } },
  };
  const next = withImageModel(profile, 'nvidia', 'black-forest-labs/flux.1-schnell');
  assert.equal(next.backend, 'nvidia');
  assert.equal(next.ported?.nvidia?.model, 'black-forest-labs/flux.1-schnell');
  assert.equal(next.ported?.nvidia?.api_key, 'k'); // other fields kept
  // Existing backends are untouched by the change.
  const a = withImageModel({ ...DEFAULT_SETTINGS.image_profile }, 'a1111', 'ckpt.safetensors');
  assert.equal(a.a1111.checkpoint, 'ckpt.safetensors');
});

test('a saved image model on a ported backend generates with its model and connection', () => {
  const s = normalizeSettings({
    ...DEFAULT_SETTINGS,
    image_profile: {
      ...DEFAULT_SETTINGS.image_profile,
      backend: 'nvidia',
      ported: { nvidia: { ...defaultPortedConfig('nvidia'), api_key: 'profile-key' } },
    },
    image_connections: [
      { id: 'img-1', name: 'NVIDIA main', backend: 'nvidia', base_url: 'https://ai.api.nvidia.com/v1', api_key: 'conn-key' },
    ],
    saved_image_models: [
      { id: 'im-1', label: 'FLUX schnell', backend: 'nvidia', model: 'black-forest-labs/flux.1-schnell', connection_id: 'img-1' },
    ],
    task_models: { image: 'im-1' },
  });
  const profile = resolveActiveImageProfile(s, false);
  assert.equal(profile.backend, 'nvidia');
  assert.equal(profile.ported?.nvidia?.model, 'black-forest-labs/flux.1-schnell');
  // The connection's URL and key win over the profile's own copies.
  assert.equal(profile.ported?.nvidia?.api_key, 'conn-key');
  assert.equal(profile.ported?.nvidia?.base_url, 'https://ai.api.nvidia.com/v1');
});
