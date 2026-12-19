import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeSaveSettings } from './saveSettings';
import type { AppSettings } from '../types';

function settingsWith(overrides: Partial<AppSettings>): AppSettings {
  return { id: 'app_settings', ...overrides } as AppSettings;
}

test('mergeSaveSettings: the stored addon_extensions wins over the stale draft', () => {
  const draft = settingsWith({
    addon_extensions: { values: { 'com.example.old': { dev_fail: 'off' } } },
    task_models: { creation: 'stale-model' },
  });
  const stored = settingsWith({
    addon_extensions: {
      values: { 'app.mezzanine.everyone-is-a-cat': { dev_fail: 'throw' } },
      slot_owners: { 'scene.prompt': 'app.mezzanine.everyone-is-a-cat' },
      slot_order: { 'prompt.block': ['app.mezzanine.everyone-is-a-cat'] },
    },
  });
  const merged = mergeSaveSettings(draft, stored);
  assert.deepEqual(merged.addon_extensions, stored.addon_extensions);
  // The draft's own edits are kept untouched.
  assert.deepEqual(merged.task_models, { creation: 'stale-model' });
});

test('mergeSaveSettings: no stored record means no addon_extensions (not the stale draft value)', () => {
  const draft = settingsWith({ addon_extensions: { values: { 'com.example.old': {} } } });
  const merged = mergeSaveSettings(draft, undefined);
  assert.equal(merged.addon_extensions, undefined);
});

test('mergeSaveSettings: a stored record without addon_extensions clears the draft value', () => {
  const draft = settingsWith({ addon_extensions: { values: { 'com.example.old': {} } } });
  const stored = settingsWith({});
  const merged = mergeSaveSettings(draft, stored);
  assert.equal(merged.addon_extensions, undefined);
});

test('mergeSaveSettings: stored addon_extensions undefined stays undefined', () => {
  const draft = settingsWith({ task_models: { creation: 'model-a' } });
  const stored = settingsWith({ addon_extensions: undefined });
  const merged = mergeSaveSettings(draft, stored);
  assert.equal(merged.addon_extensions, undefined);
  assert.deepEqual(merged.task_models, { creation: 'model-a' });
});
