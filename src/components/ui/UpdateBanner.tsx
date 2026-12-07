import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { isTauriRuntime } from '../../services/platform/http';
import { checkForUpdate, dismissUpdate, isUpdateDismissed, type ReleaseInfo } from '../../services/updates';

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

function isAndroid(): boolean {
  return /android/i.test(navigator.userAgent);
}

/**
 * Desktop only: a banner when a newer release is on GitHub. Android gets its updates
 * through Obtainium, which watches the same releases.
 */
export function UpdateBanner() {
  const [release, setRelease] = useState<ReleaseInfo | null>(null);

  useEffect(() => {
    if (!isTauriRuntime() || isAndroid()) return;
    let cancelled = false;
    const run = async () => {
      const { getVersion } = await import('@tauri-apps/api/app');
      const current = await getVersion();
      const found = await checkForUpdate(current);
      if (!cancelled && found && !isUpdateDismissed(found.tag)) setRelease(found);
    };
    void run().catch((err) => console.warn('Update check failed', err));
    const timer = window.setInterval(() => void run().catch(() => undefined), CHECK_EVERY_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  if (!release) return null;
  return (
    <div
      role="status"
      className="fixed left-1/2 top-3 z-[95] flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-[#D99B3E]/50 bg-[#1F1A12] px-4 py-2.5 text-sm text-[#F6E8CC] shadow-lg"
    >
      <span>
        <strong className="font-semibold">{release.name}</strong> is available.
      </span>
      <a
        href={release.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#1A140A] hover:bg-[#E5AA52]"
      >
        <Download className="h-3.5 w-3.5" />
        Download
      </a>
      <button
        type="button"
        onClick={() => {
          dismissUpdate(release.tag);
          setRelease(null);
        }}
        aria-label="Dismiss update notice"
        className="rounded-md p-1 text-[#CFCBC0] hover:bg-white/10 hover:text-[#ECEAE4]"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
