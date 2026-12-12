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

/** Bridge the Android app adds to its web view (MainActivity.kt); absent everywhere else. */
interface AndroidBridge {
  isFullscreen(): boolean;
  setFullscreen(enabled: boolean): void;
  topCutoutCentered?(): boolean;
}

function androidBridge(): AndroidBridge | undefined {
  return typeof window === 'undefined' ? undefined : (window as { MezzanineAndroid?: AndroidBridge }).MezzanineAndroid;
}

/** Whether this is the Android app, which can hide the status and navigation bars. */
export function canToggleFullscreen(): boolean {
  return androidBridge() !== undefined;
}

/** Android fullscreen (system bars hidden; swipe from an edge shows them briefly). On by default. */
export function getAndroidFullscreen(): boolean {
  try {
    return androidBridge()?.isFullscreen() ?? false;
  } catch {
    return false;
  }
}

export function setAndroidFullscreen(enabled: boolean): void {
  try {
    androidBridge()?.setFullscreen(enabled);
  } catch {
    // The bars just stay as they are.
  }
  applyAndroidFullscreenLayout();
}

/**
 * In fullscreen the top safe-area inset is only the camera cutout. When that is a small hole in the middle
 * of the top edge, let the chat header use the strip beside it (the drawers keep the gap) (class read by .safe-pt in index.css).
 */
export function applyAndroidFullscreenLayout(): void {
  const bridge = androidBridge();
  if (!bridge || typeof document === 'undefined') return;
  let useTop = false;
  try {
    useTop = bridge.isFullscreen() && bridge.topCutoutCentered?.() === true;
  } catch {
    useTop = false;
  }
  document.documentElement.classList.toggle('android-fullscreen-top', useTop);
}

/** Keeps the fullscreen layout right across rotations; call once at startup. */
export function watchAndroidFullscreenLayout(): void {
  if (!androidBridge() || typeof window === 'undefined') return;
  applyAndroidFullscreenLayout();
  // The cutout moves to a side in landscape; re-check after Android settles the new size.
  window.addEventListener('resize', () => window.setTimeout(applyAndroidFullscreenLayout, 150));
}
