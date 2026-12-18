/**
 * What enabled addons contribute to the app's own UI: entries in the New Card
 * menu and buttons in the card editor. Pure helpers (icon resolution is injected
 * so tests stay free of the Tauri runtime); dev addons are included like any
 * other source.
 */
import type { CardType } from '../../types';
import type { AddonInfo } from './types';

export interface NewCardEntry {
  addonId: string;
  addonName: string;
  contributionId: string;
  label: string;
  iconUrl?: string;
}

export interface CardActionEntry {
  addonId: string;
  addonName: string;
  contributionId: string;
  label: string;
  iconUrl?: string;
}

export type IconResolver = (addon: AddonInfo) => string | undefined;

function usable(addon: AddonInfo): boolean {
  return addon.enabled && addon.manifest != null;
}

/** New Card menu entries from every enabled addon that declares them. */
export function newCardEntries(
  addons: AddonInfo[],
  resolveIcon?: IconResolver
): NewCardEntry[] {
  const out: NewCardEntry[] = [];
  for (const addon of addons) {
    if (!usable(addon)) continue;
    const manifest = addon.manifest!;
    const iconUrl = resolveIcon?.(addon);
    for (const c of manifest.contributes.newCard) {
      out.push({
        addonId: addon.id,
        addonName: manifest.name,
        contributionId: c.id,
        label: c.label,
        ...(iconUrl ? { iconUrl } : {}),
      });
    }
  }
  return out;
}

/**
 * Card editor buttons for one card type: enabled addons whose cardActions declare
 * the type in `kinds`. An action with an empty kinds list never matches (authors
 * list the types explicitly).
 */
export function cardActionsFor(
  addons: AddonInfo[],
  cardType: CardType,
  resolveIcon?: IconResolver
): CardActionEntry[] {
  const out: CardActionEntry[] = [];
  for (const addon of addons) {
    if (!usable(addon)) continue;
    const manifest = addon.manifest!;
    const iconUrl = resolveIcon?.(addon);
    for (const c of manifest.contributes.cardActions) {
      if (!c.kinds.includes(cardType)) continue;
      out.push({
        addonId: addon.id,
        addonName: manifest.name,
        contributionId: c.id,
        label: c.label,
        ...(iconUrl ? { iconUrl } : {}),
      });
    }
  }
  return out;
}

/** Enabled addons that contribute a page (shown in the sidebar's Addons section). */
export function pageAddons(addons: AddonInfo[]): AddonInfo[] {
  return addons.filter((a) => usable(a) && a.manifest!.contributes.page != null);
}
