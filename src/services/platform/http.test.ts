import test from 'node:test';
import assert from 'node:assert/strict';
import {
  configureProviderConcurrency,
  DEFAULT_MAX_PARALLEL,
  platformFetch,
  registerPlatformFetch,
} from './http';
import { CONTEXT_HEADROOM } from '../llm/logic';

const okResponse = () => new Response('ok', { status: 200 });

function trackingImpl(delayMs: number, tracker: { active: number; max: number }) {
  return (async () => {
    tracker.active += 1;
    tracker.max = Math.max(tracker.max, tracker.active);
    await new Promise((r) => setTimeout(r, delayMs));
    tracker.active -= 1;
    return okResponse();
  }) as never;
}

test('platformFetch queues per host: never more than the configured limit in flight', async () => {
  configureProviderConcurrency([{ baseUrl: 'https://api.limited.test/v1', limit: 2 }]);
  const tracker = { active: 0, max: 0 };
  registerPlatformFetch(trackingImpl(15, tracker));
  try {
    // Six requests, two different paths on the SAME host share the pool.
    await Promise.all([
      platformFetch('https://api.limited.test/v1/chat/completions'),
      platformFetch('https://api.limited.test/v1/models'),
      platformFetch('https://api.limited.test/v1/chat/completions'),
      platformFetch('https://api.limited.test/v1/embeddings'),
      platformFetch('https://api.limited.test/v1/chat/completions'),
      platformFetch('https://api.limited.test/v1/completions'),
    ]);
    assert.equal(tracker.max, 2);

    // A different host is not throttled by that limit.
    const other = { active: 0, max: 0 };
    registerPlatformFetch(trackingImpl(15, other));
    await Promise.all(
      Array.from({ length: 6 }, () => platformFetch('https://api.other.test/v1/x'))
    );
    assert.equal(other.max, DEFAULT_MAX_PARALLEL); // default limit for unconfigured hosts
  } finally {
    registerPlatformFetch(null);
    configureProviderConcurrency([]);
  }
});

test('context headroom is the total reserve, shared with the output cap', () => {
  assert.equal(CONTEXT_HEADROOM, 0.97);
  // Same formula as the prompt assembler: budget - max(3% headroom, maxTokens) - fixed.
  const budget = 32768;
  const fixed = 300;
  const headroom = Math.floor(budget * (1 - CONTEXT_HEADROOM));
  // Output cap inside the 3% slice: the headroom alone is the reserve, prompt fills ~97%.
  const available = Math.max(512, budget - Math.max(headroom, 512) - fixed);
  assert.equal(available, budget - headroom - fixed);
  assert.ok(Math.abs(available - (Math.floor(budget * CONTEXT_HEADROOM) - fixed)) <= 1);
  // Output cap larger than the headroom takes the bigger slice instead of stacking on it.
  assert.equal(
    Math.max(512, budget - Math.max(headroom, 4096) - fixed),
    budget - 4096 - fixed
  );
  // The small floor still applies for tiny budgets.
  assert.equal(Math.max(512, 600 - Math.max(Math.floor(600 * (1 - CONTEXT_HEADROOM)), 512) - 10), 512);
});
