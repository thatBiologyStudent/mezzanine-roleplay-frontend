/**
 * The consent panel for installing or updating an addon, shared by Settings →
 * Addons and the dev host so both stay identical. v1 is all-or-nothing: the user
 * can't untick individual permissions.
 *
 * The panel renders a normalized ConsentView; builders turn an InspectResult
 * (file/GitHub install or a re-inspected update) or a dev manifest into one.
 * A needsConsent update outcome is reviewed by re-running inspectAddonGithub,
 * which produces an InspectResult — so the panel never needs the outcome shape.
 */
import { Loader2, Puzzle } from 'lucide-react';
import type { AddonInfo, InspectResult, Manifest } from '../../services/addons/types';
import { eventLabel, permissionIsRisky, permissionLabel, slotLabel, sourceLabel } from '../../services/addons/labels';

export interface ConsentView {
  name: string;
  author?: string;
  version: string;
  description?: string;
  /** "GitHub · owner/repo @ tag", "File", "Developer · url". */
  sourceLine: string;
  installedVersion?: string | null;
  /** install = nothing installed yet; update = new version of an install; reload = dev re-load. */
  mode: 'install' | 'update' | 'reload';
  permissions: string[];
  network: string[];
  newPermissions: string[];
  newNetwork: string[];
  /** Pipeline slots this extension takes over (API v2/v3 extension fields). */
  slots: string[];
  newSlots: string[];
  /** Pipeline events this extension listens to. */
  events: string[];
  /** The manifest runs as a background addon. */
  background: boolean;
}

/** The consent view for a staged package (file or GitHub install/update). */
export function consentViewFromInspect(result: InspectResult): ConsentView {
  const sourceLine =
    result.source.kind === 'github'
      ? `${sourceLabel(result.source)} @ ${result.source.tag}`
      : sourceLabel(result.source);
  return {
    name: result.manifest.name,
    author: result.manifest.author,
    version: result.manifest.version,
    description: result.manifest.description,
    sourceLine,
    installedVersion: result.installed?.version ?? null,
    mode: result.installed ? 'update' : 'install',
    permissions: result.manifest.permissions,
    network: result.manifest.network,
    newPermissions: result.newPermissions,
    newNetwork: result.newNetwork,
    slots: result.manifest.slots ?? [],
    newSlots: result.newSlots,
    events: result.manifest.events ?? [],
    background: result.manifest.background === true,
  };
}

/**
 * The consent view for a developer-mode load. `existing` is the installed record
 * with the same id, when there is one: a re-load then says "Reload" and only what
 * the previous record did not grant is tagged "new".
 */
export function consentViewFromDev(
  url: string,
  manifest: Manifest,
  existing: AddonInfo | null = null
): ConsentView {
  const reloading = existing !== null;
  return {
    name: manifest.name,
    author: manifest.author,
    version: manifest.version,
    description: manifest.description,
    sourceLine: sourceLabel({ kind: 'dev', url }),
    installedVersion: existing?.activeVersion ?? null,
    mode: reloading ? 'reload' : 'install',
    permissions: manifest.permissions,
    network: manifest.network,
    newPermissions: reloading
      ? manifest.permissions.filter((p) => !existing.grantedPermissions.includes(p))
      : [],
    newNetwork: reloading
      ? manifest.network.filter((h) => !existing.grantedNetwork.includes(h))
      : [],
    slots: manifest.slots ?? [],
    newSlots: reloading
      ? (manifest.slots ?? []).filter((s) => !(existing.manifest?.slots ?? []).includes(s))
      : [],
    events: manifest.events ?? [],
    background: manifest.background === true,
  };
}

const panel = 'rounded-lg border border-[#23232B] bg-[#101014] p-4';
const h3 = 'text-sm font-semibold text-[#ECEAE4]';
const hint = 'mt-1 text-xs leading-relaxed text-[#9C988D]';
const primary =
  'inline-flex items-center gap-2 rounded-lg bg-[#D99B3E] px-3.5 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-50';
const secondary =
  'inline-flex items-center gap-2 rounded-lg border border-[#2E2E38] bg-[#1C1C23] px-3.5 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#252530] disabled:opacity-50';

function NewTag() {
  return (
    <span className="ml-2 rounded border border-[#D99B3E]/40 px-1 text-[10px] text-[#E5AB52]">new</span>
  );
}

export function ConsentPanel({
  view,
  busy = false,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  view: ConsentView;
  busy?: boolean;
  /** Defaults to "Install", or "Update" when an installed version is shown. */
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const verb = view.mode === 'update' ? 'Update' : view.mode === 'reload' ? 'Reload' : 'Install';
  // "new" tags only mean something against an existing install.
  const showNew = view.mode !== 'install';
  return (
    <div className={panel}>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#2A2A34] bg-[#17171D]">
          <Puzzle className="h-4.5 w-4.5 text-[#D99B3E]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className={h3}>
            {verb} {view.name} {view.version}?
          </h3>
          <p className="mt-0.5 text-[11px] text-[#9C988D]">
            {view.author ? `by ${view.author} · ` : ''}
            {view.sourceLine}
            {view.installedVersion ? ` · installed ${view.installedVersion}` : ' · new install'}
          </p>
        </div>
      </div>
      {view.description && <p className={`${hint} mt-2`}>{view.description}</p>}

      <div className="mt-3 text-[11px] font-medium text-[#9C988D]">Permissions</div>
      <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
        {view.permissions.length === 0 && <li>None beyond the always-allowed calls.</li>}
        {view.permissions.map((p) => (
          <li key={p}>
            <span className={permissionIsRisky(p) ? 'text-[#E5AB52]' : undefined}>{permissionLabel(p)}</span>
            <span className="ml-1.5 font-mono text-[10px] text-[#706D64]">{p}</span>
            {showNew && view.newPermissions.includes(p) && <NewTag />}
          </li>
        ))}
      </ul>

      <div className="mt-3 text-[11px] font-medium text-[#9C988D]">Sites</div>
      <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
        {view.network.length === 0 && <li>No external sites.</li>}
        {view.network.map((h) => (
          <li key={h} className="font-mono">
            {h}
            {showNew && view.newNetwork.includes(h) && <NewTag />}
          </li>
        ))}
      </ul>

      {view.slots.length > 0 && (
        <>
          <div className="mt-3 text-[11px] font-medium text-[#9C988D]">Takes over</div>
          <ul className="mt-1 space-y-0.5 text-xs text-[#CFCBC0]">
            {view.slots.map((s) => (
              <li key={s}>
                {slotLabel(s)}
                <span className="ml-1.5 font-mono text-[10px] text-[#706D64]">{s}</span>
                {showNew && view.newSlots.includes(s) && <NewTag />}
              </li>
            ))}
          </ul>
        </>
      )}
      {view.events.length > 0 && (
        <p className="mt-2 text-xs text-[#CFCBC0]">Notified when: {view.events.map(eventLabel).join(', ')}</p>
      )}
      {view.background && (
        <p className="mt-1 text-xs text-[#CFCBC0]">Runs in the background while Mezzanine is open.</p>
      )}

      <p className="mt-3 text-[11px] leading-relaxed text-[#706D64]">
        All or nothing: v1 addons can&apos;t be installed with only some permissions.
      </p>

      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={secondary} onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className={primary} onClick={onConfirm} disabled={busy}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {confirmLabel ?? verb}
        </button>
      </div>
    </div>
  );
}
