import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage as DbChatMessage, ImageProfileConfig } from '../../types';
import { defaultPortedConfig, withImageSize } from '../llm/presets';
import { mapChatMessagesForAddon, responseHeadersForAddon } from './hostDeps';

function makeProfile(backend: ImageProfileConfig['backend']): ImageProfileConfig {
  return {
    backend,
    openai: { base_url: 'https://api.openai.com/v1', api_key: 'k', model: 'gpt-image-1', size: '1024x1024', quality: 'high' },
    a1111: {
      base_url: 'http://127.0.0.1:7860',
      checkpoint: 'model.safetensors',
      available_checkpoints: [],
      sampler: 'DPM++ 2M',
      steps: 20,
      cfg_scale: 7,
      width: 512,
      height: 512,
      negative_prompt: '',
    },
    comfyui: {
      base_url: 'http://127.0.0.1:8188',
      workflow_json: '{}',
      mapping: { positive_node_id: '6', positive_field: 'text', negative_node_id: '7', negative_field: 'text', seed_node_id: '3', seed_field: 'seed' },
      negative_prompt: '',
    },
    sogni: {
      base_url: 'https://api.sogni.ai',
      bearer_token: 't',
      model: 'sogni-xl',
      style: 'photo',
      width: 1024,
      height: 1024,
      steps: 30,
      negative_prompt: '',
    },
    prompt_extractor_instructions: '',
  };
}

test('withImageSize: openai gets size "WxH"', () => {
  const profile = makeProfile('openai');
  const sized = withImageSize(profile, 512, 768);
  assert.equal(sized.openai.size, '512x768');
  assert.equal(sized.openai.model, 'gpt-image-1');
  assert.equal(profile.openai.size, '1024x1024', 'original untouched');
});

test('withImageSize: a1111 and sogni get width/height', () => {
  const a1111 = withImageSize(makeProfile('a1111'), 640, 384);
  assert.equal(a1111.a1111.width, 640);
  assert.equal(a1111.a1111.height, 384);
  const sogni = withImageSize(makeProfile('sogni'), 640, 384);
  assert.equal(sogni.sogni.width, 640);
  assert.equal(sogni.sogni.height, 384);
});

test('withImageSize: comfyui ignores the size (workflow fixes dimensions)', () => {
  const profile = makeProfile('comfyui');
  assert.equal(withImageSize(profile, 640, 384), profile);
});

test('withImageSize: ported backends merge defaults under the stored config', () => {
  const profile = makeProfile('nvidia');
  const sized = withImageSize(profile, 512, 512);
  const cfg = sized.ported?.nvidia;
  assert.ok(cfg);
  assert.equal(cfg.width, 512);
  assert.equal(cfg.height, 512);
  assert.equal(cfg.base_url, defaultPortedConfig('nvidia').base_url, 'provider default base URL');

  const withStored = makeProfile('nvidia');
  withStored.ported = { nvidia: { ...defaultPortedConfig('nvidia'), api_key: 'secret', model: 'my-model', width: 1024, height: 1024 } };
  const sized2 = withImageSize(withStored, 256, 256);
  assert.equal(sized2.ported?.nvidia?.width, 256);
  assert.equal(sized2.ported?.nvidia?.api_key, 'secret', 'stored values kept');
  assert.equal(sized2.ported?.nvidia?.model, 'my-model');
});

function msg(partial: Partial<DbChatMessage> & Pick<DbChatMessage, 'role' | 'content'>): DbChatMessage {
  return {
    id: 'm1',
    chat_id: 'c1',
    parent_id: null,
    created_at: 1,
    updated_at: 1,
    ...partial,
  };
}

test('mapChatMessagesForAddon: roles, speaker names and content', () => {
  const mapped = mapChatMessagesForAddon(
    [
      msg({ role: 'system', content: 'rules' }),
      msg({ role: 'user', content: 'hi' }),
      msg({ role: 'assistant', content: 'hello' }),
      msg({ role: 'assistant', content: 'group reply', respond_as: 'Kaelen' }),
    ],
    { personaName: 'Traveler', cardName: 'Aria' }
  );
  assert.deepEqual(mapped, [
    { role: 'system', content: 'rules' },
    { role: 'user', name: 'Traveler', content: 'hi' },
    { role: 'assistant', name: 'Aria', content: 'hello' },
    { role: 'assistant', name: 'Kaelen', content: 'group reply' },
  ]);
});

test('mapChatMessagesForAddon: no names when none are known', () => {
  const mapped = mapChatMessagesForAddon([msg({ role: 'user', content: 'hi' })], {});
  assert.deepEqual(mapped, [{ role: 'user', content: 'hi' }]);
});

test('responseHeadersForAddon: plain object, set-cookie dropped', () => {
  const headers = new Headers({
    'content-type': 'text/plain',
    'x-custom': 'yes',
    'set-cookie': 'session=secret',
  });
  const out = responseHeadersForAddon(headers);
  assert.equal(out['content-type'], 'text/plain');
  assert.equal(out['x-custom'], 'yes');
  assert.equal('set-cookie' in out, false);
});
