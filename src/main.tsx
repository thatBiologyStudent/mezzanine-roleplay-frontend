import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { installAndroidBackHandler, installExternalLinkHandler, installTauriFetch } from './services/platform/tauri';
import { db } from './db';
import { sweepUnusedImages } from './services/media/imageCleanup';
import { watchAndroidFullscreenLayout } from './utils/device';

if (import.meta.env.VITE_ADDONS_DEV !== '1') {
  installTauriFetch();
  installAndroidBackHandler();
  installExternalLinkHandler();
  watchAndroidFullscreenLayout();
  // No browser context menu (Refresh, Back, Print…) in the app. It stays in text fields for
  // cut/copy/paste and on selected text for copy. App components can still handle onContextMenu.
  document.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    const editable = target?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]');
    const selected = (window.getSelection()?.toString() ?? '').trim().length > 0;
    if (!editable && !selected) e.preventDefault();
  });

  createRoot(document.getElementById('root')!).render(<App />);
  // Images nothing uses any more (replaced or deleted before cleanup existed): sweep once settled.
  setTimeout(() => void sweepUnusedImages(db).catch(() => undefined), 20_000);
} else {
  // Addon dev host (debug only). Vite replaces the env value at build time, so this
  // branch is dead code in normal builds. App/db still load here — that is fine.
  // installTauriFetch too: the dev host exercises net.fetch, which needs the native
  // fetch (no CORS, maxRedirections honored) to behave like it does in the real app.
  installTauriFetch();
  void import('./addons-dev/AddonsDevHost.tsx').then((m) =>
    m.mountAddonsDevHost(document.getElementById('root')!),
  );
}
