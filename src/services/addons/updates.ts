/**
 * Scheduled addon update checks. The Rust side skips addons checked under 6 h ago,
 * so the schedule here is simple: a first check 15 s after start, then every 6 h.
 * Phase 4's Settings → Addons screen reuses checkNow/outcomeToast; this module holds
 * all the logic so the screen only renders.
 */
import type { ToastItem } from '../../types';
import { isTauriRuntime } from '../platform/http';
import { checkAddonUpdates } from './api';
import type { UpdateOutcome } from './types';

type Notify = (toast: Omit<ToastItem, 'id'>) => void;

export interface UpdateCheckOpts {
  notify: Notify;
  /** Called after any outcome other than upToDate, so lists can refresh. */
  onChange?: () => void;
}

/**
 * Map an update outcome to a toast, or null when it should stay quiet.
 * Errors only log (a flaky network shouldn't nag); upToDate is silent.
 * Pure: unit-tested.
 */
export function outcomeToast(outcome: UpdateOutcome): Omit<ToastItem, 'id'> | null {
  switch (outcome.outcome) {
    case 'updated':
      return { type: 'info', title: `${outcome.name} updated to ${outcome.to}` };
    case 'needsConsent':
      return {
        type: 'info',
        title: `${outcome.name} ${outcome.version} needs your OK for new permissions`,
      };
    case 'incompatible':
      return {
        type: 'warning',
        title: `${outcome.name} has an update this Mezzanine can't run`,
        description: outcome.message,
      };
    case 'error':
    case 'upToDate':
      return null;
  }
}

/** Run an update check right now, ignoring the 6 h skip. Returns the outcomes. */
export async function checkNow(): Promise<UpdateOutcome[]> {
  if (!isTauriRuntime()) return [];
  return checkAddonUpdates(true);
}

const FIRST_DELAY_MS = 15_000;
const INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Start the periodic update checks. Returns a stop function. No-op outside the
 * Tauri runtime (browser dev has no addons).
 */
export function startAddonUpdateChecks(opts: UpdateCheckOpts): () => void {
  if (!isTauriRuntime()) return () => {};
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = (delay: number) => {
    if (stopped) return;
    timer = setTimeout(() => void run(), delay);
  };

  const run = async () => {
    let outcomes: UpdateOutcome[] = [];
    try {
      outcomes = await checkAddonUpdates(false);
    } catch (err) {
      console.warn('Addon update check failed', err);
    }
    if (stopped) return;
    for (const outcome of outcomes) {
      if (outcome.outcome === 'error') {
        // Log only: a flaky network shouldn't nag.
        console.warn(`Addon update check failed for ${outcome.id}: ${outcome.message}`);
      } else {
        const toast = outcomeToast(outcome);
        if (toast) opts.notify(toast);
      }
      if (outcome.outcome !== 'upToDate') opts.onChange?.();
    }
    schedule(INTERVAL_MS);
  };

  schedule(FIRST_DELAY_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
