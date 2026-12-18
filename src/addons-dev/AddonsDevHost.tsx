// Debug-only host for end-to-end addon testing (VITE_ADDONS_DEV=1, see main.tsx).
// Lists installed addons, installs from a .mzaddon file, opens them in AddonFrame
// and collects the regression addon's dev.report results in a table.
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { AddonFrame } from '../components/addons/AddonFrame';
import { ToastProvider, useToast } from '../components/ui/ToastProvider';
import {
  commitAddon,
  discardAddon,
  inspectAddonFile,
  listAddons,
  removeAddon,
  rollbackAddon,
  setAddonEnabled,
} from '../services/addons/api';
import type { AddonInfo, InspectResult } from '../services/addons/types';

declare global {
  interface Window {
    __ADDON_TEST_RESULTS__?: unknown;
  }
}

interface TestResult {
  id: string;
  name: string;
  pass: boolean | string;
  detail: string;
}

function asResults(params: unknown): TestResult[] {
  if (!Array.isArray(params)) return [];
  return params
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      pass: (r.pass as boolean | string) ?? false,
      detail: String(r.detail ?? ''),
    }));
}

const btn =
  'rounded-lg border border-[#272731] bg-[#16161C] px-2.5 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#21212B] disabled:opacity-40';
const primaryBtn =
  'rounded-lg bg-[#D99B3E] px-3 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40';

function AddonsDevHost() {
  const { notify, confirm } = useToast();
  const [addons, setAddons] = useState<AddonInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [inspected, setInspected] = useState<InspectResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [results, setResults] = useState<TestResult[]>([]);
  const [addonTitle, setAddonTitle] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setAddons(await listAddons());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const installFromFile = async () => {
    setBusy(true);
    try {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [{ name: 'Mezzanine addon', extensions: ['mzaddon'] }],
      });
      if (typeof path !== 'string') return;
      setInspected(await inspectAddonFile(path));
    } catch (err) {
      notify({ type: 'error', title: 'Install failed', description: String(err instanceof Error ? err.message : err) });
    } finally {
      setBusy(false);
    }
  };

  const grantAll = async () => {
    if (!inspected) return;
    setBusy(true);
    try {
      await commitAddon(inspected.token, inspected.manifest.permissions, inspected.manifest.network);
      notify({ type: 'success', title: `${inspected.manifest.name} installed` });
      setInspected(null);
      await refresh();
    } catch (err) {
      notify({ type: 'error', title: 'Install failed', description: String(err instanceof Error ? err.message : err) });
    } finally {
      setBusy(false);
    }
  };

  const cancelInstall = async () => {
    if (!inspected) return;
    await discardAddon(inspected.token).catch(() => undefined);
    setInspected(null);
  };

  const remove = async (addon: AddonInfo) => {
    const ok = await confirm({
      title: `Remove ${addon.manifest?.name ?? addon.id}?`,
      description: 'Deletes the addon files and its granted permissions. Cards it made stay.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    try {
      await removeAddon(addon.id);
      if (openedId === addon.id) setOpenedId(null);
      await refresh();
    } catch (err) {
      notify({ type: 'error', title: 'Remove failed', description: String(err instanceof Error ? err.message : err) });
    }
  };

  const toggle = async (addon: AddonInfo) => {
    try {
      await setAddonEnabled(addon.id, !addon.enabled);
      await refresh();
    } catch (err) {
      notify({ type: 'error', title: 'Toggle failed', description: String(err instanceof Error ? err.message : err) });
    }
  };

  const rollback = async (addon: AddonInfo) => {
    try {
      await rollbackAddon(addon.id);
      await refresh();
    } catch (err) {
      notify({ type: 'error', title: 'Rollback failed', description: String(err instanceof Error ? err.message : err) });
    }
  };

  const opened = addons.find((a) => a.id === openedId) ?? null;

  return (
    <div className="flex h-screen flex-col bg-[#0B0B0D] text-[#ECEAE4]">
      <header className="flex h-[57px] shrink-0 items-center gap-3 border-b border-[#212129] bg-[#0F0F13] px-5">
        <h1 className="font-display text-lg font-semibold tracking-tight">Addons dev host</h1>
        <span className="text-[11px] text-[#706D64]">VITE_ADDONS_DEV=1 — debug only</span>
        <div className="ml-auto">
          <button className={primaryBtn} onClick={() => void installFromFile()} disabled={busy}>
            Install from file…
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="w-[276px] shrink-0 overflow-y-auto border-r border-[#23232B] bg-[#101014] p-3">
          <div className="mb-1.5 px-1.5 text-[11px] font-medium text-[#9C988D]">Installed</div>
          {error && <div className="px-1.5 py-2 text-xs text-[#C83E4D]">{error}</div>}
          {!error && addons.length === 0 && (
            <div className="px-1.5 py-2 text-xs text-[#706D64]">No addons installed yet.</div>
          )}
          <ul className="space-y-1">
            {addons.map((addon) => (
              <li key={addon.id} className="rounded-lg border border-[#23232B] bg-[#16161B] p-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{addon.manifest?.name ?? addon.id}</span>
                  <span className="font-mono text-[11px] text-[#706D64] tabular-nums">{addon.activeVersion}</span>
                  {!addon.enabled && <span className="text-[11px] text-[#C83E4D]">disabled</span>}
                </div>
                <div className="mt-0.5 text-[11px] text-[#9C988D]">
                  {addon.source.kind === 'github' ? `github: ${addon.source.repo}` : 'file'}
                  {addon.previousVersion ? ` · previous ${addon.previousVersion}` : ''}
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button
                    className={btn}
                    onClick={() => {
                      setAddonTitle(null);
                      setOpenedId(addon.id);
                    }}
                  >
                    Open
                  </button>
                  <button className={btn} onClick={() => void toggle(addon)}>
                    {addon.enabled ? 'Disable' : 'Enable'}
                  </button>
                  {addon.previousVersion && (
                    <button className={btn} onClick={() => void rollback(addon)}>
                      Roll back
                    </button>
                  )}
                  <button className={btn} onClick={() => void remove(addon)}>
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {results.length > 0 && (
            <div className="mt-4">
              <div className="mb-1.5 px-1.5 text-[11px] font-medium text-[#9C988D]">Test results</div>
              <table className="w-full text-left text-[11px]">
                <tbody>
                  {results.map((r, i) => (
                    <tr key={`${r.id}-${i}`} className="border-t border-[#23232B] align-top">
                      <td className="py-1 pr-2 font-mono text-[#706D64]">{r.id}</td>
                      <td className="py-1 pr-2">
                        <span className={r.pass === true ? 'text-[#D99B3E]' : r.pass === 'info' ? 'text-[#9C988D]' : 'text-[#C83E4D]'}>
                          {r.pass === true ? 'pass' : r.pass === 'info' ? 'info' : 'FAIL'}
                        </span>
                      </td>
                      <td className="py-1 text-[#9C988D]">{r.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <details className="mt-1 px-1.5 text-[11px] text-[#706D64]">
                <summary className="cursor-pointer">details</summary>
                {results.map((r, i) => (
                  <div key={`${r.id}-d-${i}`} className="mt-1">
                    <span className="font-mono">{r.id}</span> {r.detail}
                  </div>
                ))}
              </details>
            </div>
          )}
        </aside>

        <main className="flex min-w-0 flex-1 flex-col bg-[#0B0B0D]">
          {opened ? (
            <>
              {addonTitle && (
                <div className="shrink-0 border-b border-[#23232B] bg-[#101014] px-4 py-2 text-xs font-medium text-[#9C988D]">
                  {addonTitle}
                </div>
              )}
              <div className="min-h-0 flex-1">
                <AddonFrame
                  addon={opened}
                  onTitle={setAddonTitle}
                  getOpenChat={() => null}
                  extraMethods={{ 'dev.report': null }}
                  handlers={{
                    'dev.report': (params) => {
                      window.__ADDON_TEST_RESULTS__ = params;
                      setResults(asResults(params));
                      return { ok: true };
                    },
                  }}
                />
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-[#706D64]">
              Open an addon to run it here.
            </div>
          )}
        </main>
      </div>

      {inspected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6">
          <div className="w-full max-w-lg rounded-xl border border-[#23232B] bg-[#101014] p-5">
            <h2 className="font-display text-lg font-semibold">
              Install {inspected.manifest.name} {inspected.manifest.version}?
            </h2>
            <div className="mt-1 text-xs text-[#9C988D]">
              by {inspected.manifest.author}
              {inspected.existing ? ` · updates installed ${inspected.existing.activeVersion}` : ''}
            </div>
            {inspected.manifest.description && (
              <p className="mt-3 text-sm text-[#CFCBC0]">{inspected.manifest.description}</p>
            )}
            <div className="mt-4 text-[11px] font-medium text-[#9C988D]">Permissions</div>
            <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
              {inspected.manifest.permissions.length === 0 && <li>None beyond the always-allowed calls.</li>}
              {inspected.manifest.permissions.map((p) => (
                <li key={p} className="font-mono">
                  {p}
                </li>
              ))}
            </ul>
            <div className="mt-3 text-[11px] font-medium text-[#9C988D]">Sites</div>
            <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
              {inspected.manifest.network.length === 0 && <li>No external sites.</li>}
              {inspected.manifest.network.map((h) => (
                <li key={h} className="font-mono">
                  {h}
                </li>
              ))}
            </ul>
            {inspected.diff && (inspected.diff.addedPermissions.length > 0 || inspected.diff.addedNetwork.length > 0) && (
              <div className="mt-3 rounded-lg border border-[#D99B3E]/40 bg-[#D99B3E]/10 p-2 text-xs text-[#E5AB52]">
                New since the installed version:{' '}
                {[...inspected.diff.addedPermissions, ...inspected.diff.addedNetwork].join(', ')}
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button className={btn} onClick={() => void cancelInstall()} disabled={busy}>
                Cancel
              </button>
              <button className={primaryBtn} onClick={() => void grantAll()} disabled={busy}>
                Grant all &amp; install
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function mountAddonsDevHost(root: HTMLElement): void {
  createRoot(root).render(
    <ToastProvider>
      <AddonsDevHost />
    </ToastProvider>,
  );
}
