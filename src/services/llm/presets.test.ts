import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../db';
import { resolveActiveImageProfile, resolveActiveTextProvider, resolveTaskTextModel } from './presets';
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
