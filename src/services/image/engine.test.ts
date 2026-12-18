import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings } from '../../db';
import type { AppSettings, ImageBackendType, ImageConnection } from '../../types';
import { getImageEngine, getImageEngineForConnection, listImageConnectionsForEngine } from './engine';
import { A1111Backend, SDNextBackend } from './backends/a1111';
import { ChatImageBackend } from './backends/chatImage';
import { CivitaiImageBackend } from './backends/civitai';
import { CloudflareImageBackend } from './backends/cloudflare';
import { ComfyBackend } from './backends/comfy';
import { GeminiImageBackend } from './backends/gemini';
import { NvidiaImageBackend } from './backends/nvidia';
import { OpenAIImagesBackend } from './backends/openaiImages';
import { SogniBackend } from './backends/sogni';
import { SDNextImageBackend } from './backends/sdnext';
import { PORTED_CAPABILITIES, createPortedBackend } from './backends';
import type { BackendCapabilities } from './backends/types';

function conn(backend: ImageBackendType, id: string): ImageConnection {
  return { id, name: `Test ${backend}`, backend, base_url: 'https://images.example.com/v1', api_key: 'key' };
}

function settingsWith(connections: ImageConnection[]): AppSettings {
  return normalizeSettings({ image_connections: connections });
}

test('getImageEngine picks the right engine class for every backend', () => {
  const cases: [ImageBackendType, new (...args: any[]) => unknown][] = [
    ['openai', OpenAIImagesBackend],
    ['a1111', A1111Backend],
    ['comfyui', ComfyBackend],
    ['sogni', SogniBackend],
    ['sdnext', SDNextBackend],
    ['cloudflare', CloudflareImageBackend],
    ['nvidia', NvidiaImageBackend],
    ['civitai', CivitaiImageBackend],
    ['gemini', GeminiImageBackend],
    ['chat_image', ChatImageBackend],
  ];
  for (const [backend, cls] of cases) {
    const engine = getImageEngineForConnection(conn(backend, `conn-${backend}`), 'some-model');
    assert.ok(engine instanceof cls, `${backend} → ${cls.name}`);
  }
  // the old ported registry and the engine agree on sdnext's lineage
  assert.ok(createPortedBackend('sdnext', { name: 's', baseUrl: 'http://127.0.0.1:7860', apiKey: '' }) instanceof SDNextImageBackend);
  assert.ok(getImageEngineForConnection(conn('sdnext', 'conn-sdnext-2')) instanceof SDNextImageBackend === false);
});

test('getImageEngine resolves the connection by id and fails clearly for unknown ids', () => {
  const settings = settingsWith([conn('nvidia', 'nv-1')]);
  const engine = getImageEngine('nv-1', settings, 'black-forest-labs/flux.1-schnell');
  assert.ok(engine instanceof NvidiaImageBackend);
  assert.throws(() => getImageEngine('nope', settings), /does not exist/);
});

test('capabilities snapshots per backend', () => {
  const expect: Record<ImageBackendType, Partial<BackendCapabilities>> = {
    openai: { img2img: true, inpaint: true, upscale: false, interrogate: false, negative: false, steps: false, samplers: false, promptStyle: 'natural' },
    a1111: { img2img: true, inpaint: true, upscale: true, interrogate: true, negative: true, steps: true, samplers: true, seed: true, denoise: true, promptStyle: 'tags', pose: true },
    comfyui: { img2img: true, inpaint: true, upscale: true, interrogate: false, negative: true, steps: true, samplers: true, promptStyle: 'tags' },
    sogni: { img2img: true, inpaint: false, upscale: false, interrogate: false, negative: true, steps: false, samplers: false, seed: true, denoise: true, promptStyle: 'natural' },
    sdnext: { img2img: true, inpaint: true, upscale: true, interrogate: true, samplers: true, promptStyle: 'tags' },
    cloudflare: { img2img: true, inpaint: false, upscale: false, interrogate: false, negative: true, steps: true, samplers: false, promptStyle: 'natural' },
    nvidia: { img2img: true, inpaint: false, negative: false, steps: true, samplers: false, seed: true, denoise: false, promptStyle: 'natural' },
    civitai: { img2img: true, inpaint: false, negative: true, steps: true, samplers: false, seed: true, denoise: true, promptStyle: 'tags' },
    gemini: { img2img: true, inpaint: true, negative: false, steps: false, samplers: false, seed: false, denoise: false, promptStyle: 'natural' },
    chat_image: { img2img: true, inpaint: true, negative: false, steps: false, samplers: false, seed: false, denoise: false, promptStyle: 'natural' },
  };
  for (const [backend, want] of Object.entries(expect) as [ImageBackendType, Partial<BackendCapabilities>][]) {
    const baseUrl = backend === 'openai' ? 'https://api.openai.com/v1' : 'https://images.example.com/v1';
    const got = getImageEngineForConnection({ ...conn(backend, `caps-${backend}`), base_url: baseUrl }).capabilities;
    for (const [k, v] of Object.entries(want)) {
      assert.equal(got[k as keyof BackendCapabilities], v, `${backend}.${k}`);
    }
  }
});

test('a1111 capabilities honour the extra flags; openai advertises sd fields only with sdParams', () => {
  const flagged = new A1111Backend({ name: 'flagged', baseUrl: 'http://127.0.0.1:7860', apiKey: '', extra: { noInpaint: true, noInterrogate: true, noControl: true } });
  assert.equal(flagged.capabilities.inpaint, false);
  assert.equal(flagged.capabilities.interrogate, false);
  assert.equal(flagged.capabilities.pose, false);

  const plain = new OpenAIImagesBackend({ name: 'plain', baseUrl: 'https://llm.example.com/v1', apiKey: 'k' });
  assert.equal(plain.capabilities.negative, false);
  assert.equal(plain.capabilities.steps, false);
  const sd = new OpenAIImagesBackend({ name: 'sd', baseUrl: 'https://llm.example.com/v1', apiKey: 'k', extra: { sdParams: true } });
  assert.equal(sd.capabilities.negative, true);
  assert.equal(sd.capabilities.steps, true);
  assert.equal(sd.capabilities.seed, true);
  assert.equal(sd.capabilities.denoise, true);
});

test('listImageConnectionsForEngine lists id, name, backend, capabilities — no URL, no key', () => {
  // A minimal settings object: normalizeSettings would also derive connections from the
  // default profiles, which is not what this test is about.
  const settings = { image_connections: [conn('nvidia', 'l-1'), conn('a1111', 'l-2')] } as AppSettings;
  const list = listImageConnectionsForEngine(settings);
  assert.equal(list.length, 2);
  assert.deepEqual(Object.keys(list[0]).sort(), ['backend', 'capabilities', 'id', 'name']);
  assert.equal(list[0].id, 'l-1');
  assert.equal(list[0].backend, 'nvidia');
  assert.equal(list[0].capabilities.img2img, true);
  assert.equal(JSON.stringify(list).includes('images.example.com'), false);
  assert.equal(JSON.stringify(list).includes('"key"'), false);
});

test('PORTED_CAPABILITIES matches each ported class capabilities (negative/steps)', () => {
  const backends = ['cloudflare', 'nvidia', 'civitai', 'gemini', 'chat_image', 'sdnext'] as const;
  for (const b of backends) {
    const backend = createPortedBackend(b, { name: `pc-${b}`, baseUrl: 'https://x.example.com', apiKey: 'k' });
    assert.equal(PORTED_CAPABILITIES[b].negative, backend.capabilities.negative, `${b} negative`);
    assert.equal(PORTED_CAPABILITIES[b].steps, backend.capabilities.steps, `${b} steps`);
  }
});
