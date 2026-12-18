// Debug-only host for end-to-end addon testing (VITE_ADDONS_DEV=1, see main.tsx).
// Lists installed addons, installs from a .mzaddon file or GitHub, checks for
// updates, loads developer-mode addons, opens them in AddonFrame and collects the
// regression addon's dev.report results in a table.
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { AddonFrame } from '../components/addons/AddonFrame';
import { ToastProvider, useToast } from '../components/ui/ToastProvider';
import {
  commitAddon,
  discardAddon,
  inspectAddonFile,
  inspectAddonGithub,
  listAddons,
  removeAddon,
  rollbackAddon,
  setAddonAutoUpdate,
  setAddonBeta,
  setAddonEnabled,
} from '../services/addons/api';
import { loadDevAddon } from '../services/addons/dev';
import { checkNow, startAddonUpdateChecks } from '../services/addons/updates';
import type { AddonInfo, InspectResult, UpdateOutcome } from '../services/addons/types';

declare global {
  interface Window {
    __ADDON_TEST_RESULTS__?: unknown;
    __ADDON_DEV__?: Record<string, (...args: never[]) => unknown>;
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
const input =
  'rounded-lg border border-[#272731] bg-[#0B0B0D] px-2.5 py-1.5 text-xs text-[#ECEAE4] placeholder:text-[#706D64] focus:border-[#D99B3E] focus:outline-none';

function sourceLabel(addon: AddonInfo): string {
  switch (addon.source.kind) {
    case 'github':
      return `github: ${addon.source.owner}/${addon.source.repo} @ ${addon.source.tag || '?'}`;
    case 'dev':
      return `dev: ${addon.source.url}`;
    case 'file':
      return 'file';
  }
}

function AddonsDevHost() {
  const { notify, confirm } = useToast();
  const [addons, setAddons] = useState<AddonInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [inspected, setInspected] = useState<InspectResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [results, setResults] = useState<TestResult[]>([]);
  const [addonTitle, setAddonTitle] = useState<string | null>(null);
  const [githubRepo, setGithubRepo] = useState('');
  const [githubBeta, setGithubBeta] = useState(false);
  const [updateOutcomes, setUpdateOutcomes] = useState<UpdateOutcome[] | null>(null);
  const [devUrl, setDevUrl] = useState('http://localhost:5173');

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

  // Periodic update checks, like the main app; refresh the list when something changes.
  useEffect(() => {
    return startAddonUpdateChecks({ notify, onChange: () => void refresh() });
  }, [notify, refresh]);

  // Test hooks for CDP-driven tests (dev host only).
  useEffect(() => {
    window.__ADDON_DEV__ = {
      inspectGithub: (repo: string, beta: boolean) => inspectAddonGithub(repo, beta),
      commit: (token: string, permissions: string[], network: string[]) =>
        commitAddon(token, permissions, network),
      checkNow: () => checkNow(),
      list: () => listAddons(),
      loadDev: (url: string) => loadDevAddon(url),
      rollback: (id: string) => rollbackAddon(id),
      setAutoUpdate: (id: string, on: boolean) => setAddonAutoUpdate(id, on),
    } as unknown as Record<string, (...args: never[]) => unknown>;
    return () => {
      delete window.__ADDON_DEV__;
    };
  }, []);

  const fail = (title: string, err: unknown) =>
    notify({ type: 'error', title, description: String(err instanceof Error ? err.message : err) });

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
      fail('Install failed', err);
    } finally {
      setBusy(false);
    }
  };

  const fetchGithub = async () => {
    if (!githubRepo.trim()) return;
    setBusy(true);
    try {
      setInspected(await inspectAddonGithub(githubRepo.trim(), githubBeta));
    } catch (err) {
      fail('Fetch failed', err);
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
      fail('Install failed', err);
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
      fail('Remove failed', err);
    }
  };

  const toggle = async (addon: AddonInfo) => {
    try {
      await setAddonEnabled(addon.id, !addon.enabled);
      await refresh();
    } catch (err) {
      fail('Toggle failed', err);
    }
  };

  const rollback = async (addon: AddonInfo) => {
    try {
      await rollbackAddon(addon.id);
      await refresh();
    } catch (err) {
      fail('Rollback failed', err);
    }
  };

  const toggleAutoUpdate = async (addon: AddonInfo) => {
    try {
      await setAddonAutoUpdate(addon.id, !addon.autoUpdate);
      await refresh();
    } catch (err) {
      fail('Auto-update failed', err);
    }
  };

  const toggleBeta = async (addon: AddonInfo) => {
    try {
      await setAddonBeta(addon.id, !addon.beta);
      await refresh();
    } catch (err) {
      fail('Beta failed', err);
    }
  };

  const runUpdateCheck = async () => {
    setBusy(true);
    try {
      setUpdateOutcomes(await checkNow());
      await refresh();
    } catch (err) {
      fail('Update check failed', err);
    } finally {
      setBusy(false);
    }
  };

  const approveUpdate = async (outcome: Extract<UpdateOutcome, { outcome: 'needsConsent' }>) => {
    const record = addons.find((a) => a.id === outcome.id);
    if (!record) return;
    setBusy(true);
    try {
      await commitAddon(
        outcome.token,
        [...record.grantedPermissions, ...outcome.newPermissions],
        [...record.grantedNetwork, ...outcome.newNetwork]
      );
      notify({ type: 'success', title: `${outcome.name} updated to ${outcome.version}` });
      setUpdateOutcomes((prev) => prev?.filter((o) => o !== outcome) ?? null);
      await refresh();
    } catch (err) {
      fail('Update failed', err);
    } finally {
      setBusy(false);
    }
  };

  // Staged tokens don't survive a restart, so reviewing a pending update re-fetches.
  const reviewPending = async (addon: AddonInfo) => {
    if (addon.source.kind !== 'github') return;
    setBusy(true);
    try {
      setInspected(
        await inspectAddonGithub(`${addon.source.owner}/${addon.source.repo}`, addon.beta)
      );
    } catch (err) {
      fail('Fetch failed', err);
    } finally {
      setBusy(false);
    }
  };

  const loadDev = async () => {
    if (!devUrl.trim()) return;
    const ok = window.confirm('Grant this dev addon everything its manifest asks for?');
    if (!ok) return;
    setBusy(true);
    try {
      await loadDevAddon(devUrl.trim());
      notify({ type: 'success', title: 'Dev addon loaded' });
      await refresh();
    } catch (err) {
      fail('Load failed', err);
    } finally {
      setBusy(false);
    }
  };

  const opened = addons.find((a) => a.id === openedId) ?? null;
  const openedIsDev = opened?.source.kind === 'dev';

  return (
    <div className="flex h-screen flex-col bg-[#0B0B0D] text-[#ECEAE4]">
      <header className="flex h-[57px] shrink-0 items-center gap-3 border-b border-[#212129] bg-[#0F0F13] px-5">
        <h1 className="font-display text-lg font-semibold tracking-tight">Addons dev host</h1>
        <span className="text-[11px] text-[#706D64]">VITE_ADDONS_DEV=1 — debug only</span>
        <div className="ml-auto flex items-center gap-2">
          <button className={btn} onClick={() => void runUpdateCheck()} disabled={busy}>
            Check updates now
          </button>
          <button className={primaryBtn} onClick={() => void installFromFile()} disabled={busy}>
            Install from file…
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="w-[300px] shrink-0 overflow-y-auto border-r border-[#23232B] bg-[#101014] p-3">
          {/* Add from GitHub */}
          <div className="mb-1.5 px-1.5 text-[11px] font-medium text-[#9C988D]">Add from GitHub</div>
          <div className="mb-3 flex flex-col gap-1.5 px-1.5">
            <input
              className={input}
              value={githubRepo}
              onChange={(e) => setGithubRepo(e.target.value)}
              placeholder="owner/repo or github.com URL"
            />
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-[#9C988D]">
                <input
                  type="checkbox"
                  checked={githubBeta}
                  onChange={(e) => setGithubBeta(e.target.checked)}
                />
                Beta
              </label>
              <button className={btn} onClick={() => void fetchGithub()} disabled={busy || !githubRepo.trim()}>
                Fetch
              </button>
            </div>
          </div>

          {/* Developer mode */}
          <div className="mb-1.5 px-1.5 text-[11px] font-medium text-[#9C988D]">Developer</div>
          <div className="mb-3 flex flex-col gap-1.5 px-1.5">
            <input
              className={input}
              value={devUrl}
              onChange={(e) => setDevUrl(e.target.value)}
              placeholder="http://localhost:5173"
            />
            <button className={btn} onClick={() => void loadDev()} disabled={busy || !devUrl.trim()}>
              Load
            </button>
            <div className="text-[10px] leading-relaxed text-[#706D64]">
              Developer mode: network limits are not enforced for pages from your dev server;
              net.fetch still is.
            </div>
          </div>

          <div className="mb-1.5 px-1.5 text-[11px] font-medium text-[#9C988D]">Installed</div>
          {error && <div className="px-1.5 py-2 text-xs text-[#C83E4D]">{error}</div>}
          {!error && addons.length === 0 && (
            <div className="px-1.5 py-2 text-xs text-[#706D64]">No addons installed yet.</div>
          )}
          <ul className="space-y-1">
            {addons.map((addon) => {
              const isGithub = addon.source.kind === 'github';
              return (
                <li key={addon.id} className="rounded-lg border border-[#23232B] bg-[#16161B] p-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{addon.manifest?.name ?? addon.id}</span>
                    <span className="font-mono text-[11px] text-[#706D64] tabular-nums">{addon.activeVersion}</span>
                    {!addon.enabled && <span className="text-[11px] text-[#C83E4D]">disabled</span>}
                    {addon.source.kind === 'dev' && (
                      <span className="rounded border border-[#D99B3E]/40 px-1 text-[10px] text-[#E5AB52]">dev</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#9C988D]">{sourceLabel(addon)}</div>
                  <div className="mt-0.5 text-[11px] text-[#706D64]">
                    auto-update {addon.autoUpdate ? 'on' : 'off'} · beta {addon.beta ? 'on' : 'off'}
                    {addon.previousVersion ? ` · previous ${addon.previousVersion}` : ''}
                  </div>
                  {addon.pendingUpdate && (
                    <div className="mt-1.5 rounded border border-[#D99B3E]/40 bg-[#D99B3E]/10 p-1.5 text-[11px] text-[#E5AB52]">
                      Update {addon.pendingUpdate.version} waiting for your OK
                      {isGithub && (
                        <button className={`${btn} ml-2`} onClick={() => void reviewPending(addon)} disabled={busy}>
                          Review
                        </button>
                      )}
                    </div>
                  )}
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
                    <button
                      className={btn}
                      onClick={() => void toggleAutoUpdate(addon)}
                      disabled={!isGithub}
                      title={isGithub ? undefined : 'Only GitHub installs auto-update'}
                    >
                      {addon.autoUpdate ? 'Auto-update on' : 'Auto-update off'}
                    </button>
                    <button
                      className={btn}
                      onClick={() => void toggleBeta(addon)}
                      disabled={!isGithub}
                      title={isGithub ? undefined : 'Only GitHub installs have beta updates'}
                    >
                      {addon.beta ? 'Beta on' : 'Beta off'}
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
              );
            })}
          </ul>

          {/* Update check outcomes */}
          {updateOutcomes && (
            <div className="mt-4">
              <div className="mb-1.5 px-1.5 text-[11px] font-medium text-[#9C988D]">Update check</div>
              {updateOutcomes.length === 0 && (
                <div className="px-1.5 py-1 text-[11px] text-[#706D64]">Nothing to check.</div>
              )}
              <ul className="space-y-1">
                {updateOutcomes.map((o, i) => (
                  <li key={`${o.id}-${i}`} className="rounded-lg border border-[#23232B] bg-[#16161B] p-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          o.outcome === 'error' || o.outcome === 'incompatible'
                            ? 'text-[#C83E4D]'
                            : o.outcome === 'needsConsent'
                              ? 'text-[#E5AB52]'
                              : 'text-[#9C988D]'
                        }
                      >
                        {o.outcome}
                      </span>
                      <span className="text-[#ECEAE4]">{o.name}</span>
                    </div>
                    {'message' in o && <div className="mt-0.5 text-[#9C988D]">{o.message}</div>}
                    {o.outcome === 'updated' && (
                      <div className="mt-0.5 text-[#9C988D]">
                        {o.from} → {o.to}
                      </div>
                    )}
                    {o.outcome === 'needsConsent' && (
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <span className="text-[#9C988D]">
                          new: {[...o.newPermissions, ...o.newNetwork].join(', ') || '—'}
                        </span>
                        <button className={btn} onClick={() => void approveUpdate(o)} disabled={busy}>
                          Approve
                        </button>
                        <button
                          className={btn}
                          onClick={() =>
                            setUpdateOutcomes((prev) => prev?.filter((x) => x !== o) ?? null)
                          }
                        >
                          Later
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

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
              {(addonTitle || openedIsDev) && (
                <div className="flex shrink-0 items-center gap-2 border-b border-[#23232B] bg-[#101014] px-4 py-2 text-xs font-medium text-[#9C988D]">
                  {addonTitle}
                  {openedIsDev && (
                    <span className="rounded border border-[#D99B3E]/40 px-1.5 py-0.5 text-[10px] text-[#E5AB52]">
                      dev — network limits are not enforced for pages from your dev server; net.fetch still is
                    </span>
                  )}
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
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-xl border border-[#23232B] bg-[#101014] p-5">
            <h2 className="font-display text-lg font-semibold">
              Install {inspected.manifest.name} {inspected.manifest.version}?
            </h2>
            <div className="mt-1 text-xs text-[#9C988D]">
              by {inspected.manifest.author}
              {inspected.source.kind === 'github'
                ? ` · github ${inspected.source.owner}/${inspected.source.repo} @ ${inspected.source.tag}`
                : ' · from a file'}
              {inspected.installed
                ? ` · installed ${inspected.installed.version}`
                : ' · new install'}
            </div>
            {inspected.manifest.description && (
              <p className="mt-3 text-sm leading-relaxed text-[#CFCBC0]">{inspected.manifest.description}</p>
            )}
            <div className="mt-4 text-[11px] font-medium text-[#9C988D]">Permissions</div>
            <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
              {inspected.manifest.permissions.length === 0 && <li>None beyond the always-allowed calls.</li>}
              {inspected.manifest.permissions.map((p) => (
                <li key={p} className="font-mono">
                  {p}
                  {inspected.newPermissions.includes(p) && (
                    <span className="ml-2 rounded border border-[#D99B3E]/40 px-1 text-[10px] text-[#E5AB52]">new</span>
                  )}
                </li>
              ))}
            </ul>
            <div className="mt-3 text-[11px] font-medium text-[#9C988D]">Sites</div>
            <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
              {inspected.manifest.network.length === 0 && <li>No external sites.</li>}
              {inspected.manifest.network.map((h) => (
                <li key={h} className="font-mono">
                  {h}
                  {inspected.newNetwork.includes(h) && (
                    <span className="ml-2 rounded border border-[#D99B3E]/40 px-1 text-[10px] text-[#E5AB52]">new</span>
                  )}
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
