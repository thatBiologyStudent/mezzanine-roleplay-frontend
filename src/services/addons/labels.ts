/**
 * Plain-word labels for addon permissions and sources, shared by the Settings
 * panel, the consent panel and the dev host. Pure: unit-tested.
 */
import type { AddonInfo, AddonSource } from './types';

/**
 * Every permission the manifest validator accepts (src-tauri/src/addons/manifest.rs
 * KNOWN_PERMISSIONS). Unknown names fall back to the raw name.
 */
const PERMISSION_LABELS: Record<string, string> = {
  'cards.read': 'Read your character and world cards',
  'cards.write': 'Create and change cards',
  'llm.chat': 'Use your text AI connection',
  'images.generate': 'Use your image connection',
  'chat.read': 'Read the chat you have open',
  'personas.read': 'Read your personas',
};

/** Plain words for a permission; unknown permissions show their raw name. */
export function permissionLabel(permission: string): string {
  return PERMISSION_LABELS[permission] ?? permission;
}

/** "GitHub · owner/repo", "File", "Developer · url". */
export function sourceLabel(source: AddonSource): string {
  switch (source.kind) {
    case 'github':
      return `GitHub · ${source.owner}/${source.repo}`;
    case 'dev':
      return `Developer · ${source.url}`;
    case 'file':
      return 'File';
  }
}

/** The source label for an installed addon record. */
export function addonSourceLabel(addon: AddonInfo): string {
  return sourceLabel(addon.source);
}
