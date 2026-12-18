/**
 * App-wide addon state: one list of installed addons shared by the Settings
 * panel, the sidebar, the addon view and the update checks. A tiny module-level
 * event lets any writer (update checks, the Settings panel) tell every
 * subscriber to refresh. No-op outside the Tauri runtime.
 */
import { useCallback, useEffect, useState } from 'react';
import { listAddons } from '../services/addons/api';
import type { AddonInfo } from '../services/addons/types';
import { isTauriRuntime } from '../services/platform/http';

type Listener = () => void;
const listeners = new Set<Listener>();

/** Tell every useAddons subscriber that the addon list may have changed. */
export function notifyAddonsChanged(): void {
  for (const listener of listeners) listener();
}

export function useAddons(): { addons: AddonInfo[]; loaded: boolean; refresh: () => Promise<void> } {
  const [addons, setAddons] = useState<AddonInfo[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    if (!isTauriRuntime()) {
      setAddons([]);
      setLoaded(true);
      return;
    }
    try {
      setAddons(await listAddons());
    } catch (err) {
      console.warn('Could not list addons', err);
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    void refresh();
    const listener: Listener = () => void refresh();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [refresh]);

  return { addons, loaded, refresh };
}
