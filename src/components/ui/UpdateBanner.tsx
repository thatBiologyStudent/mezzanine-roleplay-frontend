import { useEffect, useState } from 'react';
import { Download, Loader2, X } from 'lucide-react';
import { isTauriRuntime } from '../../services/platform/http';
import { checkForUpdate, dismissUpdate, isUpdateDismissed, type ReleaseInfo } from '../../services/updates';

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

function isAndroid(): boolean {
  return /android/i.test(navigator.userAgent);
}

function isWindows(): boolean {
  return /Windows/i.test(navigator.userAgent);
}

/**
 * Desktop only: a banner when a newer release is on GitHub. One-click update on
 * Windows; other desktops get a Download link to the release page. Android gets
 * its updates through Obtainium, which watches the same releases.
 */
export function UpdateBanner() {
  const [release, setRelease] = useState<ReleaseInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Download the installer and run it in update mode: it installs over this version
  // (no "uninstall first" page) and restarts Mezzanine when done.
  const updateNow = async (url: string) => {
    setInstalling(true);
    setError(null);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('install_update', { url });
    } catch (err) {
      setError(String(err));
      setInstalling(false);
    }
  };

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
  // One-click update only works on Windows (the Rust install_update command is
  // Windows-only); other desktops get the Download link to the release page.
  const installerUrl = isWindows() ? release.installerUrl : undefined;
  return (
    <div
      role="status"
      className="fixed left-1/2 top-3 z-[95] flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-[#D99B3E]/50 bg-[#1F1A12] px-4 py-2.5 text-sm text-[#F6E8CC] shadow-lg"
    >
      <span>
        {installing ? (
          <>Downloading <strong className="font-semibold">{release.name}</strong>. Mezzanine restarts when it&apos;s installed.</>
        ) : error ? (
          <span className="text-[#F0A3AC]">{error}</span>
        ) : (
          <>
            <strong className="font-semibold">{release.name}</strong> is available.
          </>
        )}
      </span>
      {installerUrl && (
        <button
          type="button"
          disabled={installing}
          onClick={() => void updateNow(installerUrl!)}
          className="inline-flex items-center gap-1 rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#1A140A] hover:bg-[#E5AA52] disabled:opacity-60"
        >
          {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {installing ? 'Updating…' : 'Update now'}
        </button>
      )}
      <a
        href={release.url}
        target="_blank"
        rel="noreferrer"
        className={
          installerUrl
            ? 'text-xs font-medium text-[#F6E8CC] underline-offset-2 hover:underline'
            : 'inline-flex items-center gap-1 rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#1A140A] hover:bg-[#E5AA52]'
        }
      >
        {installerUrl ? "What's new" : (
          <>
            <Download className="h-3.5 w-3.5" />
            Download
          </>
        )}
      </a>
      <button
        type="button"
        disabled={installing}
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
