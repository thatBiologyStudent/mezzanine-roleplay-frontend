import { useEffect, useState } from 'react';
import { FolderOpen, Loader2, RotateCcw } from 'lucide-react';
import { isTauriRuntime } from '../../services/platform/http';
import { useToast } from '../ui/ToastProvider';

interface StorageInfo {
  current: string;
  default_dir: string;
  custom: boolean;
  supported: boolean;
  size_bytes: number;
  last_error: string | null;
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(0.1, bytes / 1024 ** 2).toFixed(1)} MB`;
}

/** Desktop only: where the app keeps its database. Changing it restarts the app and moves the data. */
export function StorageLocationPanel() {
  const { notify, confirm } = useToast();
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    call<StorageInfo>('storage_info')
      .then((i) => {
        setInfo(i);
        if (i.last_error) {
          notify({ type: 'error', title: 'The data could not be moved', description: `${i.last_error}. It is still in the old folder.` });
        }
      })
      .catch(() => setInfo(null));
  }, [notify]);

  if (!info?.supported) return null;

  const switchTo = async (dir: string | null) => {
    const target = dir ?? info.default_dir;
    const ok = await confirm({
      title: 'Move your data?',
      description: `Mezzanine restarts and moves its data (${formatSize(info.size_bytes)}) to ${target}. The old copy is removed once the move has been checked. Make a backup first if you want to be safe.`,
      confirmLabel: 'Move and restart',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await call('storage_set', { dir, useExisting: false });
    } catch (err) {
      const message = String(err);
      if (message.includes('EXISTING_DATA')) {
        const useIt = await confirm({
          title: 'This folder already has Mezzanine data',
          description:
            'Use the data that is already there? Your current data is not moved; it stays in the current folder, and you can switch back to it later.',
          confirmLabel: 'Use that data and restart',
        });
        if (useIt) {
          await call('storage_set', { dir, useExisting: true }).catch((e) =>
            notify({ type: 'error', title: 'Could not switch folders', description: String(e) })
          );
        }
      } else {
        notify({ type: 'error', title: 'Could not use that folder', description: message });
      }
    } finally {
      setBusy(false);
    }
  };

  const pick = async () => {
    try {
      const dir = await call<string | null>('storage_pick');
      if (dir) await switchTo(dir);
    } catch (err) {
      notify({ type: 'error', title: 'Could not open the folder picker', description: String(err) });
    }
  };

  return (
    <div className="rounded-lg border border-[#262630] bg-[#15151B] p-4">
      <h3 className="text-sm font-semibold text-[#ECEAE4]">Storage Location</h3>
      <p className="mt-1 text-xs leading-relaxed text-[#9C988D]">
        Where this computer keeps your cards, chats, settings and images ({formatSize(info.size_bytes)}).
        Changing it restarts the app and moves everything there.
      </p>
      <p className="mt-3 break-all rounded-md border border-[#23232B] bg-[#0E0E12] px-2.5 py-2 font-mono text-[11px] text-[#CFCBC0]">
        {info.current}
        {!info.custom && <span className="ml-2 font-sans text-[#706D64]">(default)</span>}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void pick()}
          className="inline-flex items-center gap-2 rounded-lg border border-[#2E2E38] bg-[#1C1C23] px-4 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#252530] disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5 text-[#D99B3E]" />}
          Change…
        </button>
        {info.custom && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void switchTo(null)}
            className="inline-flex items-center gap-1.5 text-xs text-[#9C988D] hover:text-[#D99B3E] disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" /> Back to default
          </button>
        )}
      </div>
    </div>
  );
}
