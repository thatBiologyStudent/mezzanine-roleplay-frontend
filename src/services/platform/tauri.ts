import { registerPlatformFetch, isTauriRuntime } from './http';

/**
 * In the Tauri app (desktop/Android), send network requests through the native HTTP
 * plugin. It is not bound by browser CORS, so providers without CORS headers (Sogni,
 * cardex images, local LLM servers) work without the dev-server relay.
 */
export function installTauriFetch(): void {
  if (!isTauriRuntime()) return;
  let pluginFetch: typeof window.fetch | null = null;
  registerPlatformFetch(async (input, init) => {
    pluginFetch ??= (await import('@tauri-apps/plugin-http')).fetch as typeof window.fetch;
    return pluginFetch(input, init);
  });
}

/**
 * Web links (Cardex "Original on…", docs, provider sites) open in the system browser.
 * Inside the app webview they would replace the app itself, with no way back.
 */
export function installExternalLinkHandler(): void {
  if (!isTauriRuntime()) return;
  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const link = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link) return;
      const url = new URL(link.href, window.location.href);
      if (!/^https?:$/.test(url.protocol) || url.origin === window.location.origin) return;
      e.preventDefault();
      void import('@tauri-apps/plugin-opener')
        .then(({ openUrl }) => openUrl(url.toString()))
        .catch((err) => console.warn('Could not open link', err));
    },
    true
  );
}

/**
 * Android back gesture: close the innermost open thing (details view, dialog, drawer)
 * instead of leaving the app. Only exits from the main screen.
 */
export function installAndroidBackHandler(): void {
  if (!isTauriRuntime()) return;
  void (async () => {
    const { onBackButtonPress, exit } = await import('@tauri-apps/api/app');
    await onBackButtonPress(() => {
      // 1. Let in-app views handle it like Escape (they call preventDefault when they do).
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      window.dispatchEvent(esc);
      if (esc.defaultPrevented) return;

      // 2. Close the top-most dialog through its close button.
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
      const top = dialogs[dialogs.length - 1];
      if (top) {
        const close = top.querySelector<HTMLButtonElement>('button[data-dialog-cancel], button[aria-label^="Close" i]');
        if (close && isVisible(close)) {
          close.click();
          return;
        }
      }

      // 3. Close an open side drawer (its close button or backdrop, whichever is visible).
      const drawerClose = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          'button[aria-label^="Close library" i], button[aria-label^="Close inspector" i]'
        )
      ).find(isVisible);
      if (drawerClose) {
        drawerClose.click();
        return;
      }

      // 4. Main screen: require a second back press within 2 s to leave the app.
      const now = Date.now();
      if (now - lastBackAt < EXIT_WINDOW_MS) {
        void exit(0);
        return;
      }
      lastBackAt = now;
      showExitHint();
    });
  })().catch((err) => console.warn('Back button handler unavailable', err));
}

const EXIT_WINDOW_MS = 2000;
let lastBackAt = 0;

/** Small Android-style hint at the bottom of the screen. */
function showExitHint(): void {
  const id = 'foliorp-exit-hint';
  document.getElementById(id)?.remove();
  const el = document.createElement('div');
  el.id = id;
  el.setAttribute('role', 'status');
  el.textContent = 'Press back again to exit';
  Object.assign(el.style, {
    position: 'fixed',
    left: '50%',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 72px)',
    transform: 'translateX(-50%)',
    zIndex: '9999',
    padding: '8px 16px',
    borderRadius: '999px',
    background: 'rgba(20,20,25,0.95)',
    border: '1px solid #2C2C36',
    color: '#ECEAE4',
    fontSize: '13px',
    pointerEvents: 'none',
    transition: 'opacity 200ms',
  } satisfies Partial<CSSStyleDeclaration>);
  document.body.appendChild(el);
  window.setTimeout(() => {
    el.style.opacity = '0';
    window.setTimeout(() => el.remove(), 250);
  }, EXIT_WINDOW_MS - 200);
}

function isVisible(el: HTMLElement): boolean {
  // offsetParent is null for position:fixed elements, so check layout boxes instead.
  if (el.getClientRects().length === 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && style.pointerEvents !== 'none';
}
