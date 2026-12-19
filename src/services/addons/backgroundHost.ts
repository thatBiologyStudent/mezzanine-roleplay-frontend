// The background addon host singleton: keeps extension iframes running outside
// any visible addon view, so pipeline slots and events can reach them. The React
// component (BackgroundAddonHost) renders one hidden AddonFrame per running entry
// and registers its bridge here; everything else (slot calls, events, idle
// sweeping) goes through this module. No React, no DB — unit-tested with fakes.
import type { Bridge } from './bridge';
import { isExtension } from './extensions';
import type { AddonInfo } from './types';

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
}

interface BackgroundEntry {
  addon: AddonInfo;
  bridge: Bridge | null;
  ready: boolean;
  waiters: Waiter[];
  lastUsed: number;
  chatId: string | null;
  /** Slot calls currently in flight; an idle sweep never stops a busy entry. */
  inFlight: number;
}

const START_TIMEOUT_MS = 15000;
const IDLE_MS = 5 * 60 * 1000;

const running = new Map<string, BackgroundEntry>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

/** Subscribe to running-set changes; returns an unsubscribe function. */
export function subscribeBackground(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The addons currently kept running in the background. */
export function getRunningBackground(): AddonInfo[] {
  return [...running.values()].map((entry) => entry.addon);
}

/** The chat a background addon last worked on, if any (drives its model choice). */
export function getBackgroundChatId(id: string): string | null {
  return running.get(id)?.chatId ?? null;
}

/** Called by the frame when its bridge is created (bridge) or disposed (null). */
export function setBackgroundBridge(id: string, bridge: Bridge | null): void {
  const entry = running.get(id);
  if (!entry) return;
  entry.bridge = bridge;
}

/** Called by the frame when the addon's hello arrives; resolves start waiters. */
export function markBackgroundReady(id: string): void {
  const entry = running.get(id);
  if (!entry || entry.ready) return;
  entry.ready = true;
  const waiters = entry.waiters.splice(0);
  for (const waiter of waiters) waiter.resolve();
}

/**
 * Start keeping an addon running in the background. Resolves once its hello has
 * arrived (the frame registered the bridge and reported ready); rejects after
 * 15 s with "The addon did not start." and removes the entry. Calling it for an
 * already-running addon just refreshes the stored AddonInfo and waits for ready.
 */
export function startBackgroundAddon(addon: AddonInfo): Promise<void> {
  const existing = running.get(addon.id);
  if (existing) {
    existing.addon = addon;
    if (existing.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      existing.waiters.push({ resolve, reject });
    });
  }
  const entry: BackgroundEntry = {
    addon,
    bridge: null,
    ready: false,
    waiters: [],
    lastUsed: Date.now(),
    chatId: null,
    inFlight: 0,
  };
  running.set(addon.id, entry);
  notifyListeners();
  const promise = new Promise<void>((resolve, reject) => {
    entry.waiters.push({ resolve, reject });
  });
  const timer = setTimeout(() => {
    if (running.get(addon.id) === entry && !entry.ready) {
      running.delete(addon.id);
      notifyListeners();
      const error = new Error('The addon did not start.');
      for (const waiter of entry.waiters.splice(0)) waiter.reject(error);
    }
  }, START_TIMEOUT_MS);
  // Node tests would otherwise wait for this timer at exit; browsers have no unref.
  (timer as unknown as { unref?: () => void }).unref?.();
  return promise;
}

/** Stop keeping an addon running: dispose its bridge and reject pending waiters. */
export function stopBackgroundAddon(id: string): void {
  const entry = running.get(id);
  if (!entry) return;
  running.delete(id);
  entry.bridge?.dispose();
  const error = new Error('The addon was stopped.');
  for (const waiter of entry.waiters.splice(0)) waiter.reject(error);
  notifyListeners();
}

/**
 * Call one of the addon's pipeline slots, starting it first when needed. The
 * input's chatId (when a string) is remembered as the chat the addon works on,
 * so the frame's getOpenChat follows it. Tracks in-flight calls for the idle
 * sweep and refreshes lastUsed.
 */
export async function callAddonSlot(
  addon: AddonInfo,
  slot: string,
  input: unknown,
  timeoutMs: number,
): Promise<unknown> {
  await startBackgroundAddon(addon);
  const entry = running.get(addon.id);
  if (!entry || !entry.bridge) throw new Error('The addon is not running.');
  const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  entry.chatId = typeof record.chatId === 'string' ? record.chatId : null;
  entry.lastUsed = Date.now();
  entry.inFlight += 1;
  try {
    return await entry.bridge.callSlot(slot, input, timeoutMs);
  } finally {
    entry.inFlight -= 1;
    entry.lastUsed = Date.now();
  }
}

/**
 * Emit an event to a background addon, but only when its manifest declares that
 * event. Fire and forget: starts the addon when needed and emits once ready;
 * failures are logged, never thrown.
 */
export function emitAddonEvent(addon: AddonInfo, name: string, data: unknown): void {
  if (!addon.manifest?.events?.includes(name)) return;
  void (async () => {
    try {
      await startBackgroundAddon(addon);
      const entry = running.get(addon.id);
      if (!entry) return;
      entry.lastUsed = Date.now();
      entry.bridge?.emit(name, data);
    } catch (err) {
      console.warn(`Could not emit "${name}" to ${addon.id}`, err);
    }
  })();
}

/**
 * Tell a running addon that its settings changed. This is a HOST event, not a
 * pipeline event: it goes to the bridge directly even when the manifest does not
 * declare "settings.changed", and only when the addon is running and ready.
 */
export function notifyAddonSettingsChanged(addonId: string, chatId: string | null): void {
  const entry = running.get(addonId);
  if (!entry || !entry.ready || !entry.bridge) return;
  entry.bridge.emit('settings.changed', { chatId });
}

/** Stop entries unused for 5 minutes that have no slot call in flight. */
export function sweepIdle(now = Date.now()): void {
  for (const [id, entry] of [...running.entries()]) {
    if (entry.inFlight === 0 && now - entry.lastUsed >= IDLE_MS) {
      stopBackgroundAddon(id);
    }
  }
}

/**
 * Reconcile the running set with the installed addon list: stop entries whose
 * addon is gone or no longer an extension; refresh the stored AddonInfo of the
 * rest (permissions and versions may have changed). A globally DISABLED addon is
 * left running on purpose: a per-chat override can switch it on for one chat,
 * and the idle sweep stops it once nothing calls it.
 */
export function syncBackgroundAddons(addons: AddonInfo[]): void {
  const byId = new Map(addons.map((addon) => [addon.id, addon]));
  let changed = false;
  for (const [id, entry] of [...running.entries()]) {
    const addon = byId.get(id);
    if (!addon || !isExtension(addon.manifest)) {
      stopBackgroundAddon(id);
      changed = true;
      continue;
    }
    if (entry.addon !== addon) {
      entry.addon = addon;
      changed = true;
    }
  }
  if (changed) notifyListeners();
}

/** Test-only: stop everything and clear subscribers. */
export function __resetBackgroundHost(): void {
  for (const id of [...running.keys()]) stopBackgroundAddon(id);
  running.clear();
  listeners.clear();
}
