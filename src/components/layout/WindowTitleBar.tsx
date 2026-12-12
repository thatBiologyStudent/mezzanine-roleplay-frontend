import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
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

const INTERACTIVE = 'button, a, input, select, textarea, label, [role="tab"], [role="button"], [contenteditable="true"]';

/**
 * Lets the header rows marked `data-window-drag` move the window. Tauri's own drag attribute only reacts when
 * the pressed element carries it, so text, logos and padding inside a row did nothing; here any part of a
 * marked row that is not a control drags, and a double-click maximises / restores.
 */
export function useWindowDragging(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) return;
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const target = e.target as Element | null;
      if (!target?.closest('[data-window-drag]') || target.closest(INTERACTIVE)) return;
      e.preventDefault();
      void loadWindow().then((w) => (e.detail === 2 ? w.toggleMaximize() : w.startDragging()));
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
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
