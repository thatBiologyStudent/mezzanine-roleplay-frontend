/** True on phones/tablets where the primary pointer is a finger (no hover, coarse pointer). */
export function isTouchPrimary(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;
}

const ENTER_TO_SEND_KEY = 'foliorp.enterToSend';

/**
 * Whether Enter sends a chat message (Shift+Enter for a new line). A per-device choice, kept in
 * localStorage so it never syncs: off by default on touch devices, where Enter must make new
 * lines, and on by default with a keyboard.
 */
export function getEnterToSend(): boolean {
  try {
    const saved = localStorage.getItem(ENTER_TO_SEND_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    // No storage: fall back to the default.
  }
  return !isTouchPrimary();
}

export function setEnterToSend(value: boolean): void {
  try {
    localStorage.setItem(ENTER_TO_SEND_KEY, value ? '1' : '0');
  } catch {
    // Ignore: the choice just won't persist.
  }
}
