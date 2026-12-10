import { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { isTauriRuntime } from '../../services/platform/http';

/** The Windows desktop app draws its own title bar (the window has no system frame there). */
export function usesCustomTitleBar(): boolean {
  return isTauriRuntime() && typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
}

type AppWindow = Awaited<ReturnType<typeof loadWindow>>;
async function loadWindow() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow();
}

/**
 * Slim, draggable bar with minimise / maximise / close, in the app's own colours.
 * Double-click the bar to maximise; drag it to move the window.
 */
export function WindowTitleBar() {
  const [win, setWin] = useState<AppWindow | null>(null);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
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
    'flex h-full w-11 items-center justify-center text-[#9C988D] transition-colors hover:bg-white/10 hover:text-[#ECEAE4]';

  return (
    <div
      data-tauri-drag-region
      className="flex h-8 shrink-0 items-center justify-between border-b border-[#1A1A21] bg-[#0B0B0D] select-none"
    >
      <span data-tauri-drag-region className="pl-3 font-display text-[11px] font-semibold tracking-wide text-[#706D64]">
        Mezzanine
      </span>
      <div className="flex h-full">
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
          className="flex h-full w-11 items-center justify-center text-[#9C988D] transition-colors hover:bg-[#C42B1C] hover:text-white"
          onClick={() => void win?.close()}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
