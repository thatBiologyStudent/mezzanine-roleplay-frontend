// TS mirrors of the Rust serde output in src-tauri/src/addons/.
// Field casing matches what serde emits on the wire (see the rename rules on each
// Rust struct): Manifest uses explicit renames, AddonInfo/InspectResult/PermissionDiff
// use rename_all = "camelCase", AddonRecord (registry.json only, never sent over IPC)
// keeps snake_case.

export interface PageContribution {
  title: string;
}

export interface NewCardContribution {
  id: string;
  label: string;
}

export interface CardActionContribution {
  id: string;
  label: string;
  kinds: string[];
}

export interface Contributes {
  page?: PageContribution;
  newCard: NewCardContribution[];
  cardActions: CardActionContribution[];
}

/** One option of a select setting. */
export interface SettingOption {
  value: string;
  label: string;
}

/**
 * A setting an extension declares; Mezzanine renders the control itself.
 * Field names match the Rust SettingDecl wire shape (`type`, `maxLength`).
 * Optional because serde skips them when empty/absent.
 */
export interface SettingDecl {
  id: string;
  label: string;
  help?: string;
  type: string;
  default?: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: SettingOption[];
  maxLength?: number;
  scope?: string;
  section?: string;
  slot?: string;
  connection?: string;
}

/** manifest.json at the root of every .mzaddon file. */
export interface Manifest {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  minMezzanine?: string;
  author: string;
  description: string;
  icon?: string;
  entry: string;
  permissions: string[];
  network: string[];
  contributes: Contributes;
  repository?: string;
  /** API v2 extension fields; optional because serde skips them when empty. */
  background?: boolean;
  slots?: string[];
  events?: string[];
  settings?: SettingDecl[];
}

/**
 * {"kind":"file"} | {"kind":"github","owner","repo","tag"} | {"kind":"dev","url"}.
 * owner/tag may be empty on records written by builds before they existed.
 */
export type AddonSource =
  | { kind: 'file' }
  | { kind: 'github'; owner: string; repo: string; tag: string }
  | { kind: 'dev'; url: string };

/**
 * An update waiting for the user's consent. Fields are camelCase both in
 * registry.json (inside the snake_case record) and over IPC.
 */
export interface PendingUpdate {
  version: string;
  newPermissions: string[];
  newNetwork: string[];
  /** Optional: registry.json written before newSlots existed lacks it. */
  newSlots?: string[];
}

/** registry.json row (snake_case, as serde emits it). Not sent over IPC. */
export interface AddonRecord {
  id: string;
  active_version: string;
  previous_version?: string;
  source: AddonSource;
  enabled: boolean;
  granted_permissions: string[];
  granted_network: string[];
  installed_at: number;
  updated_at: number;
  auto_update: boolean;
  beta: boolean;
  /** Unix ms of the last update check; 0 = never. */
  last_checked: number;
  pending_update?: PendingUpdate;
}

/** What the addons_* commands return (camelCase). */
export interface AddonInfo {
  id: string;
  activeVersion: string;
  previousVersion: string | null;
  source: AddonSource;
  enabled: boolean;
  grantedPermissions: string[];
  grantedNetwork: string[];
  installedAt: number;
  updatedAt: number;
  autoUpdate: boolean;
  beta: boolean;
  pendingUpdate: PendingUpdate | null;
  /** Null when the active version's manifest cannot be read. */
  manifest: Manifest | null;
}

export interface PermissionDiff {
  addedPermissions: string[];
  addedNetwork: string[];
  addedSlots: string[];
}

/** Where a staged package came from, for the consent dialog. */
export type InspectSource =
  | { kind: 'file' }
  | { kind: 'github'; owner: string; repo: string; tag: string };

/** The installed version's grants, when the addon is already installed. */
export interface InstalledGrant {
  version: string;
  grantedPermissions: string[];
  grantedNetwork: string[];
}

export interface InspectResult {
  token: string;
  manifest: Manifest;
  existing: AddonInfo | null;
  diff: PermissionDiff | null;
  source: InspectSource;
  installed: InstalledGrant | null;
  /** Requested permissions minus the installed grants (all of them when new). */
  newPermissions: string[];
  newNetwork: string[];
  /** Slots the new manifest declares that the installed manifest did not. */
  newSlots: string[];
}

/** The outcome of an update check for one addon (serde tag: "outcome"). */
export type UpdateOutcome =
  | { outcome: 'upToDate'; id: string; name: string }
  | { outcome: 'updated'; id: string; name: string; from: string; to: string }
  | {
      outcome: 'needsConsent';
      id: string;
      name: string;
      version: string;
      newPermissions: string[];
      newNetwork: string[];
      newSlots: string[];
      token: string;
    }
  | { outcome: 'incompatible'; id: string; name: string; message: string }
  | { outcome: 'error'; id: string; name: string; message: string };
