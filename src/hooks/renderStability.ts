import { useCallback, useLayoutEffect, useRef } from 'react';

/** Two values hold the same data: plain values by ===, small objects (story time, images) by their JSON. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Same keys with the same data, one level deep. */
export function sameRecord(a: object, b: object): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  const rb = b as Record<string, unknown>;
  const ra = a as Record<string, unknown>;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && sameValue(ra[k], rb[k]));
}

/**
 * `next` with every item that hasn't changed since `prev` replaced by its old object, so React sees
 * unchanged messages as unchanged. The database hands back fresh objects on every update; without
 * this, one streamed word redraws every message in the chat. Returns `prev` itself when nothing changed.
 */
export function reuseUnchanged<T extends { id: string }>(prev: readonly T[], next: readonly T[]): T[] {
  const byId = new Map(prev.map((p) => [p.id, p]));
  let changed = prev.length !== next.length;
  const out = next.map((item, i) => {
    const old = byId.get(item.id);
    if (old && sameRecord(old, item)) {
      if (prev[i] !== old) changed = true;
      return old;
    }
    changed = true;
    return item;
  });
  return changed ? out : (prev as T[]);
}

/** A list whose unchanged items keep their object identity between renders (see reuseUnchanged). */
export function useStableList<T extends { id: string }>(list: T[]): T[] {
  const ref = useRef<T[]>(list);
  if (ref.current !== list) ref.current = reuseUnchanged(ref.current, list);
  return ref.current;
}

/** `value`, but held at its last value while `frozen` is true (e.g. while a reply streams in). */
export function useFrozenWhile<T>(frozen: boolean, value: T): T {
  const ref = useRef(value);
  if (!frozen) ref.current = value;
  return ref.current;
}

/**
 * A function whose identity never changes but always calls the latest `fn`, so memoized children
 * don't redraw just because a parent re-created its handler.
 */
export function useLatestCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => {
    ref.current = fn;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
