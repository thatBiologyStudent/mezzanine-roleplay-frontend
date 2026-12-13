import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../services/platform/http';

/**
 * The Windows desktop app has no system frame: its window buttons sit in the app's own top rows.
 * In a dev browser, add ?titlebar to the address to preview them.
 */
export function usesCustomTitleBar(): boolean {
  if (import.meta.env.DEV && typeof location !== 'undefined' && new URLSearchParams(location.search).has('titlebar')) {
    return true;
  }
  return isTauriRuntime() && typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
}

type AppWindow = Awaited<ReturnType<typeof loadWindow>>;
async function loadWindow() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow();
}

/** Spread on a header row to let it move the window (Windows app only); see useWindowDragging. */
export const windowDragRegion: { 'data-window-drag'?: '' } = usesCustomTitleBar() ? { 'data-window-drag': '' } : {};

const INTERACTIVE =
  'button, a, input, select, textarea, label, summary, [role="tab"], [role="button"], [role="link"], [role="menuitem"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * Drag the window by any part of a `data-window-drag` row that is not a control; double-click maximises / restores.
 *
 * The drag starts once the mouse moves with the button held, through our own `window_drag` command
 * (src-tauri/src/window_drag.rs), which asks Windows only while the button is really still down. Tauri's
 * `startDragging` keeps a "drag running" mark that a late request (page busy after launch or a chat switch,
 * button already released) left set for good, and every later drag was ignored.
 */
export function useWindowDragging(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) return;
    let win: AppWindow | null = null;
    void loadWindow().then((w) => (win = w));
    let start: { x: number; y: number } | null = null;

    const onMove = (e: MouseEvent) => {
      if (!start) return;
      if ((e.buttons & 1) === 0) {
        start = null;
        return;
      }
      if (Math.abs(e.screenX - start.x) + Math.abs(e.screenY - start.y) < 4) return;
      start = null;
      invoke('window_drag').catch(() => {});
    };
    const onUp = () => {
      start = null;
    };
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || !win) return;
      const target = e.target as Element | null;
      if (!target?.closest('[data-window-drag]') || target.closest(INTERACTIVE)) return;
      e.preventDefault(); // no text selection while dragging
      if (e.detail === 2) {
        start = null;
        void win.toggleMaximize();
        return;
      }
      start = { x: e.screenX, y: e.screenY };
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, [enabled]);
}

/** Minimise / maximise / close, sized to sit in a header row. */
export function WindowControls({ className = '' }: { className?: string }) {
  const [win, setWin] = useState<AppWindow | null>(null);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    void loadWindow().then(async (w) => {
      if (!alive) return;
      setWin(w);
      setMaximized(await w.isMaximized());
      unlisten = await w.onResized(async () => setMaximized(await w.isMaximized()));
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const btn =
    'flex h-8 w-7 items-center justify-center rounded-md text-[#9C988D] transition-colors hover:bg-white/10 hover:text-[#ECEAE4]';

  return (
    <div className={`flex shrink-0 items-center ${className}`}>
      <button type="button" aria-label="Minimize window" className={btn} onClick={() => void win?.minimize()}>
        <Minus className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={maximized ? 'Restore window' : 'Maximize window'}
        className={btn}
        onClick={() => void win?.toggleMaximize()}
      >
        {maximized ? <Copy className="h-3 w-3 -scale-x-100" /> : <Square className="h-3 w-3" />}
      </button>
      <button
        type="button"
        aria-label="Close window"
        className="flex h-8 w-7 items-center justify-center rounded-md text-[#9C988D] transition-colors hover:bg-[#C42B1C] hover:text-white"
        onClick={() => void win?.close()}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
