/**
 * Settings → Addons. Acts immediately (no draft/save), like the Sync panel.
 * All logic lives in src/services/addons/; this component only renders and calls.
 * Rendered only in the Tauri runtime (the web build has no addons).
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { open } from '@tauri-apps/plugin-dialog';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eraser,
  Loader2,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useToast } from '../ui/ToastProvider';
import { DISCORD_INVITE } from '../layout/CommunityLinks';
import { ConsentPanel, consentViewFromDev, consentViewFromInspect, type ConsentView } from '../addons/ConsentPanel';
import { AddonIcon } from '../addons/AddonIcon';
import { AddonSettingsForm } from '../addons/AddonSettingsForm';
import { PipelineOverview } from '../addons/PipelineOverview';
import { useAddons, notifyAddonsChanged } from '../../hooks/useAddons';
import { db, normalizeSettings } from '../../db';
import type { AppSettings } from '../../types';
import {
  addDevAddon,
  addonClearData,
  addonDataUsage,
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
} from '../../services/addons/api';
import { fetchCatalog, type CatalogEntry } from '../../services/addons/catalog';
import { inspectDevAddon } from '../../services/addons/dev';
import { notifyAddonSettingsChanged } from '../../services/addons/backgroundHost';
import { contestedSlots, effectiveSettings, isExtension, resolveSlotProvider } from '../../services/addons/extensions';
import { addonSourceLabel, eventLabel, permissionIsRisky, permissionLabel, slotLabel } from '../../services/addons/labels';
import { lastPipelineError, onPipelineLog, type PipelineEntry } from '../../services/addons/slots';
import { checkNow, updateGrants } from '../../services/addons/updates';
import type { AddonInfo, UpdateOutcome } from '../../services/addons/types';

const card = 'rounded-lg border border-[#262630] bg-[#15151B] p-4';
const h3 = 'text-sm font-semibold text-[#ECEAE4]';
const sectionTitle = 'text-xs font-semibold text-[#ECEAE4]';
const hint = 'mt-1 text-xs leading-relaxed text-[#9C988D]';
const input =
  'w-full rounded-lg border border-[#282832] bg-[#0E0E12] px-2.5 py-2 text-xs text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none';
const primary =
  'inline-flex items-center gap-2 rounded-lg bg-[#D99B3E] px-3.5 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-50';
const secondary =
  'inline-flex items-center gap-2 rounded-lg border border-[#2E2E38] bg-[#1C1C23] px-3 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#252530] disabled:opacity-50';

interface PendingConsent {
  view: ConsentView;
  confirmLabel?: string;
  /** The staging token to discard when the user cancels (absent for dev loads). */
  token?: string;
  onConfirm: () => Promise<void>;
}

interface DataUsage {
  storageBytes: number;
  blobsUsed: number;
  blobsQuota: number;
}

/** Inline conflict prompt state: an extension about to be enabled, and the slots another addon provides. */
interface SlotConflict {
  addon: AddonInfo;
  contested: Array<{ slot: string; ownerId: string }>;
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** "2 min ago" for the pipeline log's last-problem lines. */
function relativeTime(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function outcomeLine(outcome: UpdateOutcome): string {
  switch (outcome.outcome) {
    case 'upToDate':
      return 'Up to date.';
    case 'updated':
      return `Updated ${outcome.from} → ${outcome.to}.`;
    case 'needsConsent':
      return `${outcome.version} wants new permissions — review below.`;
    case 'incompatible':
      return outcome.message;
    case 'error':
      return outcome.message;
  }
}

export function AddonsPanel({ onOpenAddon }: { onOpenAddon?: (id: string) => void }) {
  const { notify, confirm } = useToast();
  const { addons, refresh } = useAddons();
  const [busy, setBusy] = useState<string | null>(null);
  const [consent, setConsent] = useState<PendingConsent | null>(null);
  const [expandedPermissions, setExpandedPermissions] = useState<string | null>(null);
  const [settingsOpenFor, setSettingsOpenFor] = useState<string | null>(null);
  const [conflict, setConflict] = useState<SlotConflict | null>(null);
  const [checkResults, setCheckResults] = useState<Record<string, UpdateOutcome>>({});
  const [usage, setUsage] = useState<Record<string, DataUsage>>({});

  // App settings: extension values, slot owner picks and the connection lists.
  const settingsRec = useLiveQuery(() => db.settings.get('app_settings'), []);
  const settings: AppSettings = useMemo(() => normalizeSettings(settingsRec), [settingsRec]);

  // Re-render when the pipeline log changes so the rows' last-problem lines update live.
  const [, setLogTick] = useState(0);
  useEffect(() => onPipelineLog(() => setLogTick((t) => t + 1)), []);

  // Add-an-addon fields
  const [githubRepo, setGithubRepo] = useState('');
  const [githubBeta, setGithubBeta] = useState(false);
  // Developer fields
  const [devUrl, setDevUrl] = useState('http://localhost:5173');
  // Discover
  const [catalog, setCatalog] = useState<{ addons: CatalogEntry[] } | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);

  const changed = useCallback(async () => {
    await refresh();
    notifyAddonsChanged();
  }, [refresh]);

  const fail = useCallback(
    (title: string, err: unknown) =>
      notify({ type: 'error', title, description: err instanceof Error ? err.message : String(err) }),
    [notify]
  );

  const loadCatalog = useCallback(async (force = false) => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      setCatalog(await fetchCatalog({ force }));
    } catch (err) {
      // Users get a plain line; the detail (HTTP status, network error) goes to the console.
      console.warn('Could not load the addon catalog', err);
      setCatalogError("The addon list isn't available right now.");
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // Per-addon storage use (key-value storage + blobs), reloaded when the list changes.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<string, DataUsage> = {};
      for (const a of addons) {
        try {
          next[a.id] = await addonDataUsage(a.id);
        } catch {
          // A dev record or a removed addon may not answer; just skip it.
        }
      }
      if (!cancelled) setUsage(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [addons]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      fail(label, err);
    } finally {
      setBusy(null);
    }
  };

  // --- Extension settings & slot owners (written straight to the app settings) ---

  /** Store one global setting value for an addon (undefined clears it) and tell the addon. */
  const setGlobalSettingValue = async (addonId: string, settingId: string, value: unknown | undefined) => {
    const perAddon = { ...(settings.addon_extensions?.values?.[addonId] ?? {}) };
    if (value === undefined) delete perAddon[settingId];
    else perAddon[settingId] = value;
    await db.settings.put({
      ...settings,
      addon_extensions: {
        ...settings.addon_extensions,
        values: { ...settings.addon_extensions?.values, [addonId]: perAddon },
      },
    });
    notifyAddonSettingsChanged(addonId, null);
  };

  /** Pick the provider of a slot when several extensions claim it. */
  const setSlotOwner = async (slot: string, addonId: string) => {
    await db.settings.put({
      ...settings,
      addon_extensions: {
        ...settings.addon_extensions,
        slot_owners: { ...settings.addon_extensions?.slot_owners, [slot]: addonId },
      },
    });
  };

  /** Set the contribution order for an extend slot. */
  const setSlotOrder = async (slot: string, addonIds: string[]) => {
    const slotOrder = { ...settings.addon_extensions?.slot_order };
    if (addonIds.length === 0) delete slotOrder[slot];
    else slotOrder[slot] = addonIds;
    await db.settings.put({
      ...settings,
      addon_extensions: { ...settings.addon_extensions, slot_order: slotOrder },
    });
  };

  /** Allow (or disallow) an extension in spicy chats; off by default, like the other extension state. */
  const setSpicyAllowed = async (addonId: string, allowed: boolean) => {
    const allowedMap = { ...(settings.addon_extensions?.spicy_allowed ?? {}) };
    if (allowed) allowedMap[addonId] = true;
    else delete allowedMap[addonId];
    await db.settings.put({
      ...settings,
      addon_extensions: { ...settings.addon_extensions, spicy_allowed: allowedMap },
    });
  };

  /** After a fresh install that landed enabled: ask about slots another extension provides. */
  const checkInstallConflict = async (addonId: string) => {
    try {
      const fresh = await listAddons();
      const installed = fresh.find((a) => a.id === addonId);
      if (!installed?.enabled || !isExtension(installed.manifest)) return;
      const contested = contestedSlots(installed, fresh, settings);
      if (contested.length > 0) setConflict({ addon: installed, contested });
    } catch {
      // A background check; the list refresh surfaces any real problem.
    }
  };

  /** Inline conflict resolution: "Use X" takes the contested slots, "Keep Y" leaves them. */
  const resolveConflict = async (takeOver: boolean) => {
    if (!conflict) return;
    const { addon, contested } = conflict;
    await run('Saving', async () => {
      const slotOwners = { ...settings.addon_extensions?.slot_owners };
      for (const c of contested) slotOwners[c.slot] = takeOver ? addon.id : c.ownerId;
      await db.settings.put({
        ...settings,
        addon_extensions: { ...settings.addon_extensions, slot_owners: slotOwners },
      });
      await setAddonEnabled(addon.id, true);
      setConflict(null);
      await changed();
    });
  };

  /** Stage a GitHub release and show the consent panel for it. */
  const inspectGithub = (repo: string, beta: boolean, confirmLabel?: string) =>
    run('Fetching', async () => {
      const result = await inspectAddonGithub(repo, beta);
      const installed = addons.find((a) => a.id === result.manifest.id);
      setConsent({
        view: consentViewFromInspect(result),
        confirmLabel,
        token: result.token,
        onConfirm: async () => {
          if (installed) {
            // Update: existing grants plus the new items (never outside the manifest).
            const grants = updateGrants(
              installed.grantedPermissions,
              installed.grantedNetwork,
              result
            );
            await commitAddon(result.token, grants.permissions, grants.network);
          } else {
            await commitAddon(result.token, result.manifest.permissions, result.manifest.network);
          }
          setConsent(null);
          notify({ type: 'success', title: `${result.manifest.name} installed` });
          await changed();
          await checkInstallConflict(result.manifest.id);
        },
      });
    });

  const installFromFile = () =>
    run('Opening', async () => {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [{ name: 'Mezzanine addon', extensions: ['mzaddon'] }],
      });
      if (typeof path !== 'string') return;
      const result = await inspectAddonFile(path);
      const installed = addons.find((a) => a.id === result.manifest.id);
      setConsent({
        view: consentViewFromInspect(result),
        token: result.token,
        onConfirm: async () => {
          if (installed) {
            const grants = updateGrants(installed.grantedPermissions, installed.grantedNetwork, result);
            await commitAddon(result.token, grants.permissions, grants.network);
          } else {
            await commitAddon(result.token, result.manifest.permissions, result.manifest.network);
          }
          setConsent(null);
          notify({ type: 'success', title: `${result.manifest.name} installed` });
          await changed();
          await checkInstallConflict(result.manifest.id);
        },
      });
    });

  const cancelConsent = async () => {
    const token = consent?.token;
    setConsent(null);
    if (token) await discardAddon(token).catch(() => undefined);
  };

  const reviewPending = (addon: AddonInfo) => {
    if (addon.source.kind !== 'github') return;
    void inspectGithub(`${addon.source.owner}/${addon.source.repo}`, addon.beta, 'Update');
  };

  const checkAddon = (addon: AddonInfo) =>
    run('Checking', async () => {
      const outcomes = await checkNow();
      const next: Record<string, UpdateOutcome> = {};
      for (const o of outcomes) next[o.id] = o;
      setCheckResults(next);
      await changed();
    });

  const toggleEnabled = (addon: AddonInfo) =>
    run('Saving', async () => {
      // Turning an extension on may contest slots another extension provides:
      // ask inline before enabling instead of silently fighting over the pipeline.
      if (!addon.enabled && isExtension(addon.manifest)) {
        const contested = contestedSlots(addon, addons, settings);
        if (contested.length > 0) {
          setConflict({ addon, contested });
          return;
        }
      }
      await setAddonEnabled(addon.id, !addon.enabled);
      await changed();
    });

  const toggleAutoUpdate = (addon: AddonInfo) =>
    run('Saving', async () => {
      await setAddonAutoUpdate(addon.id, !addon.autoUpdate);
      await changed();
    });

  const toggleBeta = (addon: AddonInfo) =>
    run('Saving', async () => {
      await setAddonBeta(addon.id, !addon.beta);
      await changed();
    });

  const askRollback = async (addon: AddonInfo) => {
    const to = addon.previousVersion;
    if (!to) return;
    const ok = await confirm({
      title: `Roll back to ${to}?`,
      description: 'Automatic updates will pause. You can turn them on again here.',
      confirmLabel: 'Roll back',
    });
    if (!ok) return;
    await run('Rolling back', async () => {
      await rollbackAddon(addon.id);
      await changed();
    });
  };

  const askRemove = async (addon: AddonInfo) => {
    const name = addon.manifest?.name ?? addon.id;
    const ok = await confirm({
      title: `Remove ${name}?`,
      description: 'Deletes the addon, its saved data and its granted permissions. Cards it made stay.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    await run('Removing', async () => {
      await removeAddon(addon.id);
      await changed();
    });
  };

  const askClearData = async (addon: AddonInfo) => {
    const name = addon.manifest?.name ?? addon.id;
    const ok = await confirm({
      title: `Clear data for ${name}?`,
      description: 'Deletes the addon’s saved storage and files. The addon stays installed; cards it made stay.',
      confirmLabel: 'Clear data',
      destructive: true,
    });
    if (!ok) return;
    await run('Clearing', async () => {
      await addonClearData(addon.id);
      notify({ type: 'success', title: `${name} data cleared` });
      const refreshed = await addonDataUsage(addon.id).catch(() => null);
      if (refreshed) setUsage((prev) => ({ ...prev, [addon.id]: refreshed }));
    });
  };

  const loadDev = () =>
    run('Loading', async () => {
      const inspected = await inspectDevAddon(devUrl);
      const existing = addons.find((a) => a.id === inspected.manifest.id) ?? null;
      setConsent({
        // A re-load of an installed id says "Reload"; the button matches the title.
        view: consentViewFromDev(inspected.url, inspected.manifest, existing),
        onConfirm: async () => {
          await addDevAddon(inspected.url, inspected.manifestText);
          setConsent(null);
          notify({ type: 'success', title: `${inspected.manifest.name} loaded` });
          await changed();
          await checkInstallConflict(inspected.manifest.id);
        },
      });
    });

  const pending = addons.filter((a) => a.pendingUpdate);
  const installedIds = new Set(addons.map((a) => a.id));
  const apps = addons.filter((a) => !isExtension(a.manifest));
  const extensions = addons.filter((a) => isExtension(a.manifest));

  /** One installed-addon row; extension rows get the handles/events/error/settings extras. */
  const addonRow = (addon: AddonInfo): ReactNode => {
    const isGithub = addon.source.kind === 'github';
    const hasPage = addon.manifest?.contributes.page != null;
    const isExt = isExtension(addon.manifest);
    const check = checkResults[addon.id];
    const permissionsOpen = expandedPermissions === addon.id;
    const addonSettingsOpen = settingsOpenFor === addon.id;
    const name = addon.manifest?.name ?? addon.id;

    // The addon's newest failed pipeline run, when the latest run of one of its
    // slots failed in this addon.
    const lastError = (addon.manifest?.slots ?? [])
      .map((slot) => lastPipelineError(slot))
      .filter((e): e is PipelineEntry => e !== undefined && e.addonId === addon.id)
      .sort((a, b) => b.at - a.at)[0];

    const handles = (addon.manifest?.slots ?? []).map((slot, i) => {
      const provider = resolveSlotProvider(slot, addons, settings, null);
      const other = provider && provider.addon.id !== addon.id ? provider.addon : null;
      return (
        <span key={slot}>
          {i > 0 ? ', ' : ''}
          <span className={other ? 'text-[#706D64]' : undefined}>
            {slotLabel(slot)}
            {other ? ` (${other.manifest?.name ?? other.id} is in charge)` : ''}
          </span>
        </span>
      );
    });

    const events = addon.manifest?.events ?? [];

    return (
      <li key={addon.id} className="rounded-lg border border-[#23232B] bg-[#101014] p-3">
        <div className="flex items-start gap-3">
          <AddonIcon addon={addon} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-[#ECEAE4]">{name}</span>
              <span className="font-mono text-[11px] text-[#706D64] tabular-nums">{addon.activeVersion}</span>
              {!addon.enabled && <span className="text-[11px] text-[#C83E4D]">disabled</span>}
              {addon.source.kind === 'dev' && (
                <span className="rounded border border-[#D99B3E]/40 px-1 text-[10px] text-[#E5AB52]">dev</span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-[#9C988D]">{addonSourceLabel(addon)}</p>
            {usage[addon.id] && (
              <p className="mt-0.5 text-[11px] text-[#9C988D]">
                Storage: {formatBytes(usage[addon.id].storageBytes + usage[addon.id].blobsUsed)}
              </p>
            )}
            {addon.manifest?.description && (
              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#9C988D]">{addon.manifest.description}</p>
            )}
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CFCBC0]">
            <input
              type="checkbox"
              checked={addon.enabled}
              disabled={busy !== null}
              onChange={() => void toggleEnabled(addon)}
              className="h-3.5 w-3.5 accent-[#D99B3E]"
            />
            Enabled
          </label>
          {isExt && (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CFCBC0]">
              <input
                type="checkbox"
                checked={settings.addon_extensions?.spicy_allowed?.[addon.id] === true}
                disabled={busy !== null}
                onChange={(e) => void setSpicyAllowed(addon.id, e.target.checked)}
                className="h-3.5 w-3.5 accent-[#D99B3E]"
              />
              Allow in spicy chats
            </label>
          )}
          {isGithub && (
            <>
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CFCBC0]">
                <input
                  type="checkbox"
                  checked={addon.autoUpdate}
                  disabled={busy !== null}
                  onChange={() => void toggleAutoUpdate(addon)}
                  className="h-3.5 w-3.5 accent-[#D99B3E]"
                />
                Auto-update
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CFCBC0]">
                <input
                  type="checkbox"
                  checked={addon.beta}
                  disabled={busy !== null}
                  onChange={() => void toggleBeta(addon)}
                  className="h-3.5 w-3.5 accent-[#D99B3E]"
                />
                Beta
              </label>
            </>
          )}
        </div>
        {isExt && (
          <p className="mt-1 text-[11px] text-[#706D64]">Off: this addon is switched off in chats where Spicy Mode is on.</p>
        )}

        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {hasPage && onOpenAddon && (
            <button type="button" className={secondary} onClick={() => onOpenAddon(addon.id)}>
              Open
            </button>
          )}
          {isGithub && (
            <button type="button" className={secondary} disabled={busy !== null} onClick={() => void checkAddon(addon)}>
              {busy === 'Checking' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Check for update
            </button>
          )}
          {addon.previousVersion && (
            <button type="button" className={secondary} disabled={busy !== null} onClick={() => void askRollback(addon)}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Roll back
            </button>
          )}
          <button
            type="button"
            className={secondary}
            onClick={() => setExpandedPermissions(permissionsOpen ? null : addon.id)}
          >
            {permissionsOpen ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Permissions
          </button>
          {isExt && (addon.manifest?.settings?.length ?? 0) > 0 && (
            <button
              type="button"
              className={secondary}
              onClick={() => setSettingsOpenFor(addonSettingsOpen ? null : addon.id)}
            >
              {addonSettingsOpen ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              Settings
            </button>
          )}
          <button type="button" className={secondary} disabled={busy !== null} onClick={() => void askClearData(addon)}>
            <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
            Clear data
          </button>
          <button type="button" className={secondary} disabled={busy !== null} onClick={() => void askRemove(addon)}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Remove
          </button>
        </div>

        {/* Extension extras: what this addon handles, hears and last got wrong. */}
        {isExt && (
          <div className="mt-2 space-y-1">
            {handles.length > 0 && <p className="text-[11px] text-[#9C988D]">Handles: {handles}</p>}
            {events.length > 0 && (
              <p className="text-[11px] text-[#706D64]">Listens to: {events.map(eventLabel).join(', ')}</p>
            )}
            {lastError && (
              <p className="text-[11px] text-[#C83E4D]">
                Last problem: {slotLabel(lastError.slot)}: {lastError.error} · {relativeTime(lastError.at)}
              </p>
            )}
          </div>
        )}

        {/* Inline slot conflict prompt when enabling this extension. */}
        {conflict?.addon.id === addon.id && (
          <div className="mt-2 rounded-lg border border-[#D99B3E]/40 bg-[#1B160E] p-2.5">
            <p className="text-xs leading-relaxed text-[#ECEAE4]">
              {conflict.contested.map((c) => slotLabel(c.slot)).join(' and ')} handled by{' '}
              {[...new Set(conflict.contested.map((c) => addons.find((a) => a.id === c.ownerId)?.manifest?.name ?? c.ownerId))].join(' and ')}
              . Let {name} take over?
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button type="button" className={primary} onClick={() => void resolveConflict(true)}>
                Use {name}
              </button>
              <button type="button" className={secondary} onClick={() => void resolveConflict(false)}>
                Keep{' '}
                {[...new Set(conflict.contested.map((c) => addons.find((a) => a.id === c.ownerId)?.manifest?.name ?? c.ownerId))].join(' and ')}
              </button>
              <button
                type="button"
                className="text-[11px] text-[#9C988D] hover:underline"
                onClick={() => setConflict(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {check && (
          <p
            className={`mt-2 text-[11px] ${
              check.outcome === 'error' || check.outcome === 'incompatible'
                ? 'text-[#E36574]'
                : check.outcome === 'needsConsent'
                  ? 'text-[#E5AB52]'
                  : 'text-[#9C988D]'
            }`}
          >
            {outcomeLine(check)}
            {check.outcome === 'needsConsent' && isGithub && (
              <button
                type="button"
                className="ml-2 font-medium text-[#D99B3E] hover:underline"
                onClick={() => reviewPending(addon)}
              >
                Review
              </button>
            )}
          </p>
        )}

        {permissionsOpen && (
          <div className="mt-2 rounded-lg border border-[#23232B] bg-[#0D0D11] p-2.5">
            <div className="text-[11px] font-medium text-[#9C988D]">Granted permissions</div>
            <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
              {addon.grantedPermissions.length === 0 && <li>None.</li>}
              {addon.grantedPermissions.map((p) => (
                <li key={p}>
                  <span className={permissionIsRisky(p) ? 'text-[#E5AB52]' : undefined}>{permissionLabel(p)}</span>{' '}
                  <span className="font-mono text-[10px] text-[#706D64]">{p}</span>
                </li>
              ))}
            </ul>
            <div className="mt-2 text-[11px] font-medium text-[#9C988D]">Granted sites</div>
            <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
              {addon.grantedNetwork.length === 0 && <li>None.</li>}
              {addon.grantedNetwork.map((h) => (
                <li key={h} className="font-mono">
                  {h}
                </li>
              ))}
            </ul>
          </div>
        )}

        {addonSettingsOpen && isExt && addon.manifest?.settings && (
          <div className="mt-2 rounded-lg border border-[#23232B] bg-[#0D0D11] p-2.5">
            <AddonSettingsForm
              decls={addon.manifest.settings}
              values={settings.addon_extensions?.values?.[addon.id] ?? {}}
              defaults={effectiveSettings(addon.manifest, settings.addon_extensions?.values?.[addon.id])}
              onChange={(id, value) => void setGlobalSettingValue(addon.id, id, value)}
            />
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      {consent && (
        <ConsentPanel
          view={consent.view}
          busy={busy !== null}
          confirmLabel={consent.confirmLabel}
          onConfirm={() => void run('Installing', consent.onConfirm)}
          onCancel={() => void cancelConsent()}
        />
      )}

      {/* Updates waiting */}
      {pending.length > 0 && (
        <div className={card}>
          <h3 className={h3}>Updates waiting</h3>
          <ul className="mt-2 space-y-2">
            {pending.map((addon) => (
              <li
                key={addon.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-[#D99B3E]/40 bg-[#1B160E] px-3 py-2"
              >
                <p className="text-xs text-[#ECEAE4]">
                  {addon.manifest?.name ?? addon.id} {addon.pendingUpdate!.version} wants new permissions
                </p>
                <button type="button" className={secondary} disabled={busy !== null} onClick={() => reviewPending(addon)}>
                  Review
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Installed: apps (own page) and extensions (background pipeline addons) */}
      <div className={card}>
        <h3 className={h3}>Installed</h3>
        {addons.length === 0 ? (
          <p className={hint}>No addons yet. Add one below or pick one from Discover.</p>
        ) : (
          <div className="mt-2 space-y-4">
            {apps.length > 0 && (
              <section>
                <h4 className={sectionTitle}>Apps</h4>
                <p className={hint}>Tools with their own page or card buttons.</p>
                <ul className="mt-2 space-y-2">{apps.map(addonRow)}</ul>
              </section>
            )}
            {extensions.length > 0 && (
              <section>
                <h4 className={sectionTitle}>Extensions</h4>
                <p className={hint}>Run in the background and take over parts of the story pipeline.</p>
                <PipelineOverview
                  addons={addons}
                  settings={settings}
                  onSlotOwner={(slot, id) => void setSlotOwner(slot, id)}
                  onSlotOrder={(slot, ids) => void setSlotOrder(slot, ids)}
                />
                <ul className="mt-2 space-y-2">{extensions.map(addonRow)}</ul>
              </section>
            )}
          </div>
        )}
      </div>

      {/* Discover */}
      <div className={card}>
        <div className="flex items-center justify-between">
          <h3 className={h3}>Discover</h3>
          <button
            type="button"
            className="text-[11px] text-[#9C988D] hover:text-[#ECEAE4]"
            onClick={() => void loadCatalog(true)}
            disabled={catalogLoading}
          >
            {catalogLoading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        {catalogError ? (
          <p className={`${hint} mt-2`}>
            {catalogError}{' '}
            <button
              type="button"
              className="font-medium text-[#D99B3E] hover:underline"
              onClick={() => void loadCatalog(true)}
            >
              Retry
            </button>
          </p>
        ) : catalog && catalog.addons.length === 0 ? (
          <p className={hint}>No addons listed yet.</p>
        ) : catalog ? (
          <ul className="mt-2 space-y-2">
            {catalog.addons.map((entry) => {
              const installed = installedIds.has(entry.id);
              return (
                <li key={entry.id} className="flex items-start gap-3 rounded-lg border border-[#23232B] bg-[#101014] p-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#2A2A34] bg-[#17171D]">
                    {entry.icon ? (
                      <img src={entry.icon} alt="" aria-hidden="true" className="h-9 w-9 rounded-lg object-cover" />
                    ) : (
                      <Puzzle className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-[#ECEAE4]">{entry.name}</span>
                      {entry.verified && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#D99B3E]/40 px-1 text-[10px] text-[#E5AB52]">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          Verified
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#9C988D]">by {entry.author}</p>
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[#9C988D]">{entry.description}</p>
                  </div>
                  {installed ? (
                    <span className="shrink-0 text-[11px] text-[#706D64]">Installed</span>
                  ) : (
                    <button
                      type="button"
                      className={secondary}
                      disabled={busy !== null}
                      onClick={() => void inspectGithub(entry.repo, false)}
                    >
                      Install
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={`${hint} mt-2 inline-flex items-center gap-1.5`}>
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading…
          </p>
        )}
        <p className={`${hint} mt-3`}>
          Made an addon?{' '}
          <a href={DISCORD_INVITE} target="_blank" rel="noopener noreferrer" className="font-medium text-[#D99B3E] hover:underline">
            Apply for verification
          </a>{' '}
          in #addon-verification on our Discord, or start from the{' '}
          <a href="https://github.com/thatBiologyStudent/mezzanine-addon-template" target="_blank" rel="noopener noreferrer" className="font-medium text-[#D99B3E] hover:underline">
            addon template
          </a>
          .
        </p>
      </div>

      {/* Add an addon */}
      <div className={card}>
        <h3 className={h3}>Add an addon</h3>
        <p className={hint}>From a GitHub repo with a release carrying a .mzaddon file, or from a file.</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="block flex-1">
            <span className="text-[11px] text-[#9C988D]">GitHub repo</span>
            <input
              className={`${input} mt-1`}
              value={githubRepo}
              onChange={(e) => setGithubRepo(e.target.value)}
              placeholder="owner/repo or https://github.com/owner/repo"
            />
          </label>
          <label className="flex items-center gap-1.5 pb-2 text-[11px] text-[#CFCBC0]">
            <input
              type="checkbox"
              checked={githubBeta}
              onChange={(e) => setGithubBeta(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#D99B3E]"
            />
            Beta
          </label>
          <button
            type="button"
            className={primary}
            disabled={busy !== null || !githubRepo.trim()}
            onClick={() => void inspectGithub(githubRepo.trim(), githubBeta)}
          >
            {busy === 'Fetching' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Add
          </button>
        </div>
        <button type="button" className={`${secondary} mt-3`} disabled={busy !== null} onClick={() => void installFromFile()}>
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          Install from file…
        </button>
      </div>

      {/* Developer */}
      <details className={card}>
        <summary className="cursor-pointer text-sm font-semibold text-[#ECEAE4]">Developer</summary>
        <p className={hint}>
          Load an addon straight from your dev server. Network limits are not enforced for pages from your dev
          server; net.fetch still is.
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="block flex-1">
            <span className="text-[11px] text-[#9C988D]">Dev server URL</span>
            <input
              className={`${input} mt-1 font-mono`}
              value={devUrl}
              onChange={(e) => setDevUrl(e.target.value)}
              placeholder="http://localhost:5173"
            />
          </label>
          <button
            type="button"
            className={secondary}
            disabled={busy !== null || !devUrl.trim()}
            onClick={() => void loadDev()}
          >
            {busy === 'Loading' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
            Load
          </button>
        </div>
      </details>
    </div>
  );
}
