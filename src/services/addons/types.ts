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
}

/** {"kind":"file"} or {"kind":"github","repo":"owner/name"}. */
export type AddonSource = { kind: 'file' } | { kind: 'github'; repo: string };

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
  /** Null when the active version's manifest cannot be read. */
  manifest: Manifest | null;
}

export interface PermissionDiff {
  addedPermissions: string[];
  addedNetwork: string[];
}

export interface InspectResult {
  token: string;
  manifest: Manifest;
  existing: AddonInfo | null;
  diff: PermissionDiff | null;
}
