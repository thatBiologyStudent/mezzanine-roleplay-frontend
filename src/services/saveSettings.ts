import type { AppSettings } from '../types';

/**
 * SettingsModal saves a draft that was taken when the dialog opened, but some
 * panels write settings straight to the DB while it is open (AddonsPanel writes
 * addon_extensions on every setting value, slot owner and conflict answer, and
 * the addon api cleans it up on uninstall). The draft never edits that field,
 * so a save always takes it from the freshly stored record instead of the
 * stale draft — otherwise saving Settings wipes the addon settings.
 */
export function mergeSaveSettings(draft: AppSettings, stored: AppSettings | undefined): AppSettings {
  return { ...draft, addon_extensions: stored?.addon_extensions };
}
