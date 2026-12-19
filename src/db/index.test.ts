import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings } from './index';

test('normalizeSettings inserts the addon block before summary exactly once', () => {
  const stored = {
    ...DEFAULT_SETTINGS,
    advanced: {
      ...DEFAULT_SETTINGS.advanced,
      block_order: DEFAULT_SETTINGS.advanced.block_order.filter((block) => block.id !== 'addons'),
    },
  };
  const normalized = normalizeSettings(stored);
  const ids = normalized.advanced.block_order.map((block) => block.id);
  assert.equal(ids.filter((id) => id === 'addons').length, 1);
  assert.equal(ids[ids.indexOf('summary') - 1], 'addons');
  assert.deepEqual(normalizeSettings(normalized).advanced.block_order, normalized.advanced.block_order);
});

test('normalizeSettings appends the addon block when the stored order has no summary', () => {
  const stored = {
    ...DEFAULT_SETTINGS,
    advanced: {
      ...DEFAULT_SETTINGS.advanced,
      block_order: DEFAULT_SETTINGS.advanced.block_order.filter(
        (block) => block.id !== 'addons' && block.id !== 'summary',
      ),
    },
  };
  const normalized = normalizeSettings(stored);
  const ids = normalized.advanced.block_order.map((block) => block.id);
  assert.equal(ids.filter((id) => id === 'addons').length, 1);
  assert.equal(ids[ids.length - 1], 'addons');
});
