import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ART_STYLES, DEFAULT_SETTINGS, normalizeSettings } from '../../db';
import { resolveCardArtStyle, resolveChatArtStyle } from './presets';
import { applyArtStyleToPrompt, artStyleInstruction } from '../image';
import type { AppSettings } from '../../types';

test('art style defaults: none selected, presets seeded, old settings backfilled', () => {
  assert.equal(DEFAULT_SETTINGS.advanced.default_art_style_id, 'none');
  assert.ok(DEFAULT_SETTINGS.art_styles.length >= 5);
  assert.ok(DEFAULT_SETTINGS.art_styles.every((s) => s.preset));
  assert.ok(DEFAULT_SETTINGS.art_styles.some((s) => s.id === 'none' && s.prompt === ''));

  // A stored settings record from before the feature gets presets + default backfilled.
  const { art_styles: _omit, ...old } = DEFAULT_SETTINGS;
  const s = normalizeSettings(old as Partial<AppSettings>);
  assert.deepEqual(s.art_styles.map((a) => a.id), DEFAULT_ART_STYLES.map((a) => a.id));
  assert.equal(s.advanced.default_art_style_id, 'none');

  // Custom styles survive normalization; preset list stays canonical.
  const custom = { id: 'style-x', label: 'Retro JRPG', prompt: 'pixel art, 16-bit', preset: false };
  const s2 = normalizeSettings({ ...DEFAULT_SETTINGS, art_styles: [...DEFAULT_SETTINGS.art_styles, custom] });
  assert.ok(s2.art_styles.some((a) => a.id === 'style-x' && !a.preset));
  assert.ok(s2.art_styles.filter((a) => a.preset).length === DEFAULT_ART_STYLES.length);
});

test('resolveChatArtStyle: chat pick wins, then global default, none/unknown = undefined', () => {
  const base = normalizeSettings(DEFAULT_SETTINGS);
  const anime = DEFAULT_ART_STYLES.find((s) => s.id === 'anime')!;

  // No chat, default none -> no style.
  assert.equal(resolveChatArtStyle(base, null), undefined);
  assert.equal(resolveChatArtStyle(base, {}), undefined);

  // Global default applies when the chat has no pick.
  const withDefault = {
    ...base,
    advanced: { ...base.advanced, default_art_style_id: 'anime' },
  };
  assert.equal(resolveChatArtStyle(withDefault, null)?.id, 'anime');
  assert.equal(resolveChatArtStyle(withDefault, { art_style_id: undefined })?.id, 'anime');

  // Chat override wins over the global default; 'none' disables it for that chat.
  assert.equal(resolveChatArtStyle(withDefault, { art_style_id: 'watercolor' })?.id, 'watercolor');
  assert.equal(resolveChatArtStyle(withDefault, { art_style_id: 'none' }), undefined);

  // Unknown id falls back to no style rather than crashing.
  assert.equal(resolveChatArtStyle(base, { art_style_id: 'style-gone' }), undefined);
  assert.ok(anime.prompt.length > 0);
});

test('resolveChatArtStyle precedence: chat > card > global default; card style for portraits', () => {
  const base = normalizeSettings(DEFAULT_SETTINGS);
  const withDefault = { ...base, advanced: { ...base.advanced, default_art_style_id: 'anime' } };
  const card = { art_style_id: 'watercolor' };

  // Card style beats the global default when the chat has no pick.
  assert.equal(resolveChatArtStyle(withDefault, null, card)?.id, 'watercolor');
  assert.equal(resolveChatArtStyle(withDefault, {}, card)?.id, 'watercolor');
  // Chat pick beats the card.
  assert.equal(resolveChatArtStyle(withDefault, { art_style_id: 'comic' }, card)?.id, 'comic');
  // Card can also opt out explicitly.
  assert.equal(resolveChatArtStyle(withDefault, null, { art_style_id: 'none' }), undefined);
  // Portraits use the card's style, else the global default.
  assert.equal(resolveCardArtStyle(withDefault, card)?.id, 'watercolor');
  assert.equal(resolveCardArtStyle(withDefault, {})?.id, 'anime');
  assert.equal(resolveCardArtStyle(base, null), undefined);
});

test('applyArtStyleToPrompt appends the style, tag-style for SD backends, sentence otherwise', () => {
  const style = { id: 'anime', label: 'Anime', prompt: 'anime style, cel shading' };
  assert.equal(applyArtStyleToPrompt('1girl, looking at viewer', style, true), '1girl, looking at viewer, anime style, cel shading');
  assert.equal(
    applyArtStyleToPrompt('A knight in a tavern.', style, false),
    'A knight in a tavern. Rendered in this art style: anime style, cel shading.'
  );
  // No style / empty prompt: untouched.
  assert.equal(applyArtStyleToPrompt('1girl', undefined, true), '1girl');
  assert.equal(applyArtStyleToPrompt('1girl', { id: 'none', label: 'None', prompt: '' }, true), '1girl');
  assert.equal(applyArtStyleToPrompt('', style, true), '');
});

test('artStyleInstruction is empty for none, directive otherwise', () => {
  assert.equal(artStyleInstruction(undefined), '');
  assert.equal(artStyleInstruction({ id: 'none', label: 'None', prompt: '' }), '');
  assert.equal(
    artStyleInstruction({ id: 'anime', label: 'Anime', prompt: 'anime style' }),
    'Render everything in this art style: anime style.'
  );
});
