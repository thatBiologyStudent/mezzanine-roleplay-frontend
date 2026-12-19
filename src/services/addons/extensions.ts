// Pure helpers for addon extensions (background addons that provide pipeline
// slots and declare settings). No DB, no DOM: everything here is unit-tested.
import type { AppSettings, ChatSession } from '../../types';
import { isEffectiveSpicyMode } from '../llm/presets';
import type { AddonInfo, Manifest, SettingDecl } from './types';

/**
 * The settings needed to decide whether an extension may run for a chat.
 * global_spicy_mode is optional so older partial settings objects still work
 * (undefined behaves as non-spicy).
 */
export type AddonRunSettings = Pick<AppSettings, 'addon_extensions'> &
  Partial<Pick<AppSettings, 'global_spicy_mode'>>;

/** The chat fields the addon run rules read; a missing spicy override means "inherit". */
export type AddonChatContext = Pick<ChatSession, 'addon_overrides'> &
  Partial<Pick<ChatSession, 'spicy_override'>>;

/** True when the user allowed this extension to run in spicy chats (default off). */
export function spicyAllowed(addonId: string, settings: Pick<AppSettings, 'addon_extensions'>): boolean {
  return settings.addon_extensions?.spicy_allowed?.[addonId] === true;
}

/** True when the manifest declares at least one slot or event (a background addon). */
export function isExtension(manifest: Manifest | null | undefined): boolean {
  return !!manifest && ((manifest.slots?.length ?? 0) > 0 || (manifest.events?.length ?? 0) > 0);
}

/**
 * Whether the addon runs for this chat: the chat's on/off override wins when it
 * is a boolean, otherwise the addon's global enabled flag. Always false when the
 * manifest cannot be read.
 */
export function effectiveEnabled(
  addon: AddonInfo,
  chat?: Pick<ChatSession, 'addon_overrides'> | null,
): boolean {
  if (!addon.manifest) return false;
  const override = chat?.addon_overrides?.[addon.id]?.enabled;
  return typeof override === 'boolean' ? override : addon.enabled;
}

/**
 * Whether the addon runs for this chat: the usual enabled rule, plus the spicy
 * opt-in. In a chat where Spicy Mode is in effect an extension the user has not
 * allowed is treated as off — its slots fall back to the built-in step, it gets
 * no events, and its chat and memory calls for that chat fail with not_found.
 * A null chat uses the global spicy flag (chats inherit it unless overridden).
 */
export function activeForChat(
  addon: AddonInfo,
  settings: AddonRunSettings,
  chat?: AddonChatContext | null,
): boolean {
  if (!effectiveEnabled(addon, chat)) return false;
  return !isEffectiveSpicyMode(settings, chat) || spicyAllowed(addon.id, settings);
}

/**
 * Coerce a stored/raw value into the setting's declared kind, or undefined when
 * it is not valid. Numbers are clamped into [min, max] and rounded to step
 * multiples from min (or 0); text is cut to maxLength; connection is capped at
 * 400 characters.
 */
export function coerceSettingValue(decl: SettingDecl, raw: unknown): unknown | undefined {
  switch (decl.type) {
    case 'boolean':
      return typeof raw === 'boolean' ? raw : undefined;
    case 'number': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
      let n = raw;
      if (decl.min !== undefined && n < decl.min) n = decl.min;
      if (decl.max !== undefined && n > decl.max) n = decl.max;
      if (decl.step !== undefined && decl.step > 0) {
        const base = decl.min ?? 0;
        n = Math.round((n - base) / decl.step) * decl.step + base;
        n = Number(n.toFixed(10)); // kill floating-point dust (0.30000000000000004)
        if (decl.min !== undefined && n < decl.min) n = decl.min;
        if (decl.max !== undefined && n > decl.max) n = decl.max;
      }
      return n;
    }
    case 'select':
      return typeof raw === 'string' && (decl.options ?? []).some((o) => o.value === raw)
        ? raw
        : undefined;
    case 'text':
    case 'textarea':
      return typeof raw === 'string' ? raw.slice(0, decl.maxLength ?? 10000) : undefined;
    case 'connection':
      return typeof raw === 'string' && raw.length <= 400 ? raw : undefined;
    default:
      return undefined;
  }
}

/** The value used when neither a global nor a chat value coerces: the declared default if valid, else a kind-specific fallback. */
export function settingDefault(decl: SettingDecl): unknown {
  if (decl.default !== undefined) {
    const coerced = coerceSettingValue(decl, decl.default);
    if (coerced !== undefined) return coerced;
  }
  switch (decl.type) {
    case 'boolean':
      return false;
    case 'number':
      return decl.min ?? 0;
    case 'select':
      return decl.options?.[0]?.value ?? '';
    case 'text':
    case 'textarea':
    case 'connection':
      return '';
    default:
      return undefined;
  }
}

/**
 * The settings to hand to one addon run: for each declared setting, a chat-scoped
 * setting takes the chat value when it coerces; every setting falls back to the
 * global value, then to the declared default.
 */
export function effectiveSettings(
  manifest: Manifest,
  globalValues?: Record<string, unknown>,
  chatValues?: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const decl of manifest.settings ?? []) {
    let value: unknown | undefined;
    if (decl.scope === 'chat' && chatValues) {
      value = coerceSettingValue(decl, chatValues[decl.id]);
    }
    if (value === undefined && globalValues) {
      value = coerceSettingValue(decl, globalValues[decl.id]);
    }
    if (value === undefined) {
      value = settingDefault(decl);
    }
    result[decl.id] = value;
  }
  return result;
}

/**
 * What a slot provider needs besides being enabled: pipeline.provide plus the
 * slot's own permissions (mirrors slot_permissions in manifest.rs).
 */
export const SLOT_REQUIRED_PERMISSIONS: Record<string, string[]> = {
  summary: ['pipeline.provide', 'chat.read', 'memory.write'],
  'memory.extract': ['pipeline.provide', 'chat.read', 'memory.write'],
  'memory.recall': ['pipeline.provide', 'memory.read'],
  'memory.embed': ['pipeline.provide', 'memory.read'],
  'memory.keywords': ['pipeline.provide', 'memory.read', 'memory.write'],
  relations: ['pipeline.provide', 'chat.read', 'memory.write'],
  'scene.prompt': ['pipeline.provide', 'chat.read'],
  threads: ['pipeline.provide', 'chat.read', 'memory.write'],
  'storyPlan.create': ['pipeline.provide', 'chat.read', 'memory.write'],
  'storyPlan.check': ['pipeline.provide', 'chat.read', 'memory.write'],
  clock: ['pipeline.provide', 'chat.read', 'memory.write'],
  discovery: ['pipeline.provide', 'chat.read', 'memory.write'],
  presence: ['pipeline.provide', 'chat.read', 'memory.write'],
  'prompt.block': ['pipeline.provide', 'chat.read', 'prompt.write'],
  'lorebook.match': ['pipeline.provide', 'chat.read', 'prompt.write'],
  'speaker.pick': ['pipeline.provide', 'chat.read'],
  impersonate: ['pipeline.provide', 'chat.read'],
  'scene.trigger': ['pipeline.provide', 'chat.read'],
  'backdrop.prompt': ['pipeline.provide', 'chat.read'],
  'reply.post': ['pipeline.provide', 'chat.read', 'prompt.write'],
  'prompt.final': ['pipeline.provide', 'chat.read', 'prompt.write'],
  'card.assist': ['pipeline.provide', 'cards.read'],
  'world.convert': ['pipeline.provide', 'chat.read', 'memory.read', 'cards.read'],
  'import.format': ['pipeline.provide'],
};

/** Slots whose active providers all contribute, rather than one replace provider. */
export const EXTEND_SLOTS: ReadonlySet<string> = new Set(['prompt.block', 'reply.post', 'import.format']);

/**
 * Pick the addon that provides `slot` for this chat. Candidates declare the slot,
 * hold every required permission and are effectiveEnabled for the chat. One
 * candidate wins outright; with several, the user's slot_owners pick wins when it
 * is a candidate, otherwise the earliest install (and the conflict is reported).
 */
export function resolveSlotProvider(
  slot: string,
  addons: AddonInfo[],
  settings: AddonRunSettings,
  chat?: AddonChatContext | null,
): { addon: AddonInfo; conflict: boolean } | null {
  if (EXTEND_SLOTS.has(slot)) return null;
  const required = SLOT_REQUIRED_PERMISSIONS[slot] ?? [];
  const candidates = addons.filter((addon) => {
    if (!addon.manifest?.slots?.includes(slot)) return false;
    if (!required.every((p) => addon.grantedPermissions.includes(p))) return false;
    return activeForChat(addon, settings, chat);
  });
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return { addon: candidates[0], conflict: false };
  const ownerId = settings.addon_extensions?.slot_owners?.[slot];
  const owner = candidates.find((a) => a.id === ownerId);
  if (owner) return { addon: owner, conflict: false };
  const earliest = [...candidates].sort((a, b) => a.installedAt - b.installedAt)[0];
  return { addon: earliest, conflict: true };
}

/**
 * Every addon that contributes to an extend slot, in contribution order. The
 * user's slot_order picks come first; all other candidates follow by install time.
 */
export function extendSlotProviders(
  slot: string,
  addons: AddonInfo[],
  settings: AddonRunSettings,
  chat?: AddonChatContext | null,
): AddonInfo[] {
  const required = SLOT_REQUIRED_PERMISSIONS[slot] ?? [];
  const candidates = addons.filter((addon) => {
    if (!addon.manifest?.slots?.includes(slot)) return false;
    if (!required.every((p) => addon.grantedPermissions.includes(p))) return false;
    return activeForChat(addon, settings, chat);
  });
  const order = settings.addon_extensions?.slot_order?.[slot] ?? [];
  const orderIndex = new Map(order.map((id, index) => [id, index] as const));
  return candidates.sort((a, b) => {
    const ai = orderIndex.get(a.id);
    const bi = orderIndex.get(b.id);
    if (ai !== undefined || bi !== undefined) {
      if (ai === undefined) return 1;
      if (bi === undefined) return -1;
      return ai - bi;
    }
    return a.installedAt - b.installedAt || a.id.localeCompare(b.id);
  });
}

/**
 * Slots of `addon` that another enabled extension already provides — the UI asks
 * before switching the addon on which of them takes over. A slot is contested when,
 * without `addon` in the picture, resolveSlotProvider picks a different addon; the
 * user's own slot_owners pick for `addon` counts as already decided and is skipped.
 */
export function contestedSlots(
  addon: AddonInfo,
  addons: AddonInfo[],
  settings: AddonRunSettings,
): Array<{ slot: string; ownerId: string }> {
  const ownerPick = settings.addon_extensions?.slot_owners;
  const others = addons.filter((a) => a.id !== addon.id);
  const contested: Array<{ slot: string; ownerId: string }> = [];
  for (const slot of addon.manifest?.slots ?? []) {
    if (EXTEND_SLOTS.has(slot)) continue;
    if (ownerPick?.[slot] === addon.id) continue;
    const provider = resolveSlotProvider(slot, others, settings, null);
    if (provider && provider.addon.id !== addon.id) {
      contested.push({ slot, ownerId: provider.addon.id });
    }
  }
  return contested;
}
export function slotConflicts(
  addon: AddonInfo,
  addons: AddonInfo[],
): Array<{ slot: string; other: AddonInfo }> {
  const conflicts: Array<{ slot: string; other: AddonInfo }> = [];
  for (const slot of addon.manifest?.slots ?? []) {
    if (EXTEND_SLOTS.has(slot)) continue;
    for (const other of addons) {
      if (other.id === addon.id || !other.enabled || !isExtension(other.manifest)) continue;
      if (other.manifest?.slots?.includes(slot)) {
        conflicts.push({ slot, other });
      }
    }
  }
  return conflicts;
}
