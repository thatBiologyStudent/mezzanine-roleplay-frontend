/**
 * Per-device sync clock.
 *
 * - `deviceId`: a stable random id for this install.
 * - `hlc`: a hybrid logical clock stamp, `<ms base36>:<counter base36>:<deviceId>`, which sorts as
 *   a plain string. A record's `hlc` says when it was last written and by whom; the higher wins.
 * - `seq`: this device's local change counter (roughly ms). "What changed since cursor X" is
 *   `seq > X`. Records received from another device get a fresh local `seq` so they can be
 *   relayed on, but keep their original `hlc`.
 *
 * Dexie hooks are synchronous, so the state lives in memory and is mirrored to localStorage
 * (which is synchronous too) so the clock never runs backwards across restarts.
 */

export interface ClockStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function memoryStore(): ClockStore {
  const map = new Map<string, string>();
  return { get: (k) => map.get(k) ?? null, set: (k, v) => void map.set(k, v) };
}

export function defaultStore(): ClockStore {
  try {
    if (typeof localStorage !== 'undefined') {
      const probe = '__foliorp_probe';
      localStorage.setItem(probe, '1');
      localStorage.removeItem(probe);
      return {
        get: (k) => localStorage.getItem(k),
        set: (k, v) => localStorage.setItem(k, v),
      };
    }
  } catch {
    // Private mode or no storage: fall through.
  }
  return memoryStore();
}

function randomId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

const MS_WIDTH = 9; // base36 ms fits 9 chars until the year ~5188
const COUNTER_WIDTH = 4;

export interface ParsedHlc {
  ms: number;
  counter: number;
  device: string;
}

export function parseHlc(hlc: string): ParsedHlc | null {
  const [ms, counter, ...device] = hlc.split(':');
  if (!ms || !counter || device.length === 0) return null;
  const msN = parseInt(ms, 36);
  const cN = parseInt(counter, 36);
  if (!Number.isFinite(msN) || !Number.isFinite(cN)) return null;
  return { ms: msN, counter: cN, device: device.join(':') };
}

export function formatHlc(ms: number, counter: number, device: string): string {
  return `${ms.toString(36).padStart(MS_WIDTH, '0')}:${counter.toString(36).padStart(COUNTER_WIDTH, '0')}:${device}`;
}

/** An hlc for data written before sync existed, derived from its own timestamp. */
export function legacyHlc(ms: number, device: string): string {
  return formatHlc(Math.max(0, Math.floor(ms || 0)), 0, device);
}

export class SyncClock {
  readonly deviceId: string;
  private lastMs = 0;
  private counter = 0;
  private lastSeq = 0;
  private readonly keys: { device: string; hlc: string; seq: string };

  constructor(
    namespace: string,
    private readonly store: ClockStore = defaultStore(),
    private readonly now: () => number = () => Date.now()
  ) {
    this.keys = {
      device: `foliorp.sync.${namespace}.device`,
      hlc: `foliorp.sync.${namespace}.hlc`,
      seq: `foliorp.sync.${namespace}.seq`,
    };
    let id = store.get(this.keys.device);
    if (!id) {
      id = randomId();
      store.set(this.keys.device, id);
    }
    this.deviceId = id;
    const saved = parseHlc(store.get(this.keys.hlc) ?? '');
    if (saved) {
      this.lastMs = saved.ms;
      this.counter = saved.counter;
    }
    this.lastSeq = Number(store.get(this.keys.seq)) || 0;
  }

  /** A new stamp for a local write. */
  tick(): string {
    const wall = this.now();
    if (wall > this.lastMs) {
      this.lastMs = wall;
      this.counter = 0;
    } else {
      this.counter++;
    }
    const stamp = formatHlc(this.lastMs, this.counter, this.deviceId);
    this.store.set(this.keys.hlc, stamp);
    return stamp;
  }

  /** Move the clock past a stamp seen from another device, so later local edits sort after it. */
  observe(remote: string): void {
    const r = parseHlc(remote);
    if (!r) return;
    // Ignore stamps absurdly far in the future (a device with a broken clock).
    if (r.ms > this.now() + 24 * 3600_000) return;
    if (r.ms > this.lastMs) {
      this.lastMs = r.ms;
      this.counter = r.counter;
    } else if (r.ms === this.lastMs && r.counter > this.counter) {
      this.counter = r.counter;
    }
    this.store.set(this.keys.hlc, formatHlc(this.lastMs, this.counter, this.deviceId));
  }

  /** The last change number handed out. */
  currentSeq(): number {
    return this.lastSeq;
  }

  /** Next local change number. */
  nextSeq(): number {
    const wall = this.now();
    this.lastSeq = wall > this.lastSeq ? wall : this.lastSeq + 1;
    this.store.set(this.keys.seq, String(this.lastSeq));
    return this.lastSeq;
  }

  /**
   * A cursor that is safe to hand out after a pull: writes still in flight may have taken a
   * seq just below the newest one, so the cursor trails real time by a margin and the next pull
   * re-reads that window. Re-reading is harmless: equal stamps are skipped.
   */
  safeCursor(maxSeen: number, marginMs = 10_000): number {
    return Math.max(0, Math.min(maxSeen, this.now() - marginMs));
  }
}
