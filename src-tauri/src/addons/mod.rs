//! The addon system: manifest, install, registry, protocol and the Tauri commands.
//!
//! Layout on disk (all under `<app_data_dir>/addons/`):
//! - `<id>/<version>/` — an installed version's files (manifest.json at its root)
//! - `registry.json` — the list of installed addons
//! - `.staging/<token>/` — a file awaiting the user's consent: `addon.mzaddon`
//!   plus `source.json` (written by Rust only, never by the frontend)
//! - `.tmp-*` — a temporary unpack target during install
//!
//! The Tauri commands at the bottom are thin wrappers; the real work lives in plain
//! functions (`stage_package`, `commit_staged`, …) so it is testable without a runtime.

pub mod github;
pub mod install;
pub mod manifest;
pub mod protocol;
pub mod registry;
pub mod storage;
pub mod blobs;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};

use manifest::{Manifest, PermissionDiff};
use registry::{AddonRecord, AddonSource, PendingUpdate};

/// Managed state: the addons directory and the registry behind a mutex.
pub struct AddonsState {
    /// `<app_data_dir>/addons`
    pub dir: PathBuf,
    pub registry: Mutex<Vec<AddonRecord>>,
}

impl AddonsState {
    pub fn new(dir: PathBuf, records: Vec<AddonRecord>) -> Self {
        Self {
            dir,
            registry: Mutex::new(records),
        }
    }
}

/// Called once at startup: load the registry and clean the staging area.
/// The caller manages the returned state.
pub fn startup<R: Runtime>(app: &AppHandle<R>) -> Result<AddonsState, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("addons");
    let records = registry::load(&dir).unwrap_or_else(|e| {
        log::warn!("addons: {e}");
        Vec::new()
    });
    clean_staging(&dir);
    Ok(AddonsState::new(dir, records))
}

/// Remove the whole staging area (interrupted installs never linger).
pub fn clean_staging(dir: &Path) {
    let staging = dir.join(".staging");
    if staging.is_dir() {
        let _ = fs::remove_dir_all(&staging);
    }
}

/// The record plus the parsed manifest of the active version, for the frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddonInfo {
    pub id: String,
    pub active_version: String,
    pub previous_version: Option<String>,
    pub source: AddonSource,
    pub enabled: bool,
    pub granted_permissions: Vec<String>,
    pub granted_network: Vec<String>,
    pub installed_at: u64,
    pub updated_at: u64,
    pub auto_update: bool,
    pub beta: bool,
    /// An update waiting for the user's consent (fields are camelCase inside).
    pub pending_update: Option<PendingUpdate>,
    /// None when the active version's manifest cannot be read.
    pub manifest: Option<Manifest>,
}

/// Where a staged package came from, for the consent dialog.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum InspectSource {
    File,
    Github { owner: String, repo: String, tag: String },
}

/// The installed version's grants, when the addon is already installed.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledGrant {
    pub version: String,
    pub granted_permissions: Vec<String>,
    pub granted_network: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResult {
    pub token: String,
    pub manifest: Manifest,
    pub existing: Option<AddonInfo>,
    pub diff: Option<PermissionDiff>,
    pub source: InspectSource,
    pub installed: Option<InstalledGrant>,
    /// Requested permissions minus the installed grants (all of them when new).
    pub new_permissions: Vec<String>,
    pub new_network: Vec<String>,
    /// Slots the new manifest declares that the installed manifest did not.
    pub new_slots: Vec<String>,
}

/// The outcome of an update check for one addon.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum UpdateOutcome {
    UpToDate { id: String, name: String },
    Updated { id: String, name: String, from: String, to: String },
    NeedsConsent {
        id: String,
        name: String,
        version: String,
        new_permissions: Vec<String>,
        new_network: Vec<String>,
        new_slots: Vec<String>,
        token: String,
    },
    Incompatible { id: String, name: String, message: String },
    Error { id: String, name: String, message: String },
}

/// What staging produced: the token to commit with and the parsed manifest.
pub struct StagedInspect {
    pub token: String,
    pub manifest: Manifest,
}

fn lock_records(state: &AddonsState) -> std::sync::MutexGuard<'_, Vec<AddonRecord>> {
    state.registry.lock().unwrap_or_else(|p| p.into_inner())
}

fn read_manifest(version_dir: &Path) -> Option<Manifest> {
    let bytes = fs::read(version_dir.join("manifest.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn record_to_info(dir: &Path, record: &AddonRecord) -> AddonInfo {
    // Dev records have no files on disk; their validated manifest lives on the record.
    let manifest = match &record.source {
        AddonSource::Dev { .. } => record.dev_manifest.clone(),
        _ => read_manifest(&registry::version_dir(dir, &record.id, &record.active_version)),
    };
    AddonInfo {
        id: record.id.clone(),
        active_version: record.active_version.clone(),
        previous_version: record.previous_version.clone(),
        source: record.source.clone(),
        enabled: record.enabled,
        granted_permissions: record.granted_permissions.clone(),
        granted_network: record.granted_network.clone(),
        installed_at: record.installed_at,
        updated_at: record.updated_at,
        auto_update: record.auto_update,
        beta: record.beta,
        pending_update: record.pending_update.clone(),
        manifest,
    }
}

/// Ids come from the frontend and end up in paths — keep them to safe characters.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// Staging tokens are generated here; keep them to safe characters too.
fn valid_token(token: &str) -> bool {
    !token.is_empty()
        && token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn new_token() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let n = COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
    format!("{:x}-{:x}-{:x}", nanos, std::process::id(), n)
}

// ---------------------------------------------------------------------------
// Plain functions: no Tauri types, fully testable.
// ---------------------------------------------------------------------------

/// Validate a package and stage it under `.staging/<token>/` together with a
/// `source.json` recording where it came from. Only Rust code writes that file,
/// so a file install can never claim a GitHub source (and its auto-updates).
pub fn stage_package(
    addons_dir: &Path,
    bytes: &[u8],
    app_version: &str,
) -> Result<StagedInspect, String> {
    stage_package_with_source(addons_dir, bytes, app_version, &AddonSource::File)
}

/// Like [`stage_package`], but records the given source (a GitHub install writes
/// `Github { owner, repo, tag }` there).
pub fn stage_package_with_source(
    addons_dir: &Path,
    bytes: &[u8],
    app_version: &str,
    source: &AddonSource,
) -> Result<StagedInspect, String> {
    let manifest = install::inspect(bytes)?;
    manifest.validate(app_version)?;

    let token = new_token();
    let staging = addons_dir.join(".staging").join(&token);
    fs::create_dir_all(&staging).map_err(|e| format!("Could not stage the addon: {e}"))?;
    fs::write(staging.join("addon.mzaddon"), bytes)
        .map_err(|e| format!("Could not stage the addon: {e}"))?;
    let source_json = serde_json::to_string(source).map_err(|e| e.to_string())?;
    fs::write(staging.join("source.json"), source_json)
        .map_err(|e| format!("Could not stage the addon: {e}"))?;
    Ok(StagedInspect { token, manifest })
}

/// The installed-version extras every inspect result carries: the existing addon,
/// the manifest diff, its grants, and what the staged manifest requests beyond
/// those grants (all of it when the addon is new).
#[allow(clippy::type_complexity)]
fn inspect_extras(
    dir: &Path,
    records: &[AddonRecord],
    manifest: &Manifest,
) -> (
    Option<AddonInfo>,
    Option<PermissionDiff>,
    Option<InstalledGrant>,
    Vec<String>,
    Vec<String>,
    Vec<String>,
) {
    let existing_record = records.iter().find(|r| r.id == manifest.id);
    let existing = existing_record.map(|r| record_to_info(dir, r));
    let old_manifest = existing_record
        .and_then(|r| read_manifest(&registry::version_dir(dir, &r.id, &r.active_version)));
    let diff = old_manifest
        .as_ref()
        .map(|old| manifest::permission_diff(old, manifest));
    let installed = existing_record.map(|r| InstalledGrant {
        version: r.active_version.clone(),
        granted_permissions: r.granted_permissions.clone(),
        granted_network: r.granted_network.clone(),
    });
    let new_permissions: Vec<String> = manifest
        .permissions
        .iter()
        .filter(|p| !existing_record.map(|r| r.granted_permissions.contains(p)).unwrap_or(false))
        .cloned()
        .collect();
    let new_network: Vec<String> = manifest
        .network
        .iter()
        .filter(|h| !existing_record.map(|r| r.granted_network.contains(h)).unwrap_or(false))
        .cloned()
        .collect();
    // Slots the installed manifest did not declare (all of them when new).
    let new_slots: Vec<String> = manifest
        .slots
        .iter()
        .filter(|s| match &old_manifest {
            Some(old) => !old.slots.contains(s),
            None => true,
        })
        .cloned()
        .collect();
    (existing, diff, installed, new_permissions, new_network, new_slots)
}

/// Commit a staged package: read it back, validate again, check the granted
/// lists, unpack into `<id>/<version>/`, update the registry and prune old
/// version folders. Saves the registry. Returns the stored record.
pub fn commit_staged(
    addons_dir: &Path,
    records: &mut Vec<AddonRecord>,
    token: &str,
    granted_permissions: &[String],
    granted_network: &[String],
    app_version: &str,
) -> Result<AddonRecord, String> {
    if !valid_token(token) {
        return Err("This install has expired. Pick the file again.".to_string());
    }
    let staging = addons_dir.join(".staging").join(token);
    let bytes = fs::read(staging.join("addon.mzaddon"))
        .map_err(|_| "This install has expired. Pick the file again.".to_string())?;
    // The source was recorded at staging time by Rust code, never by the frontend.
    let source: AddonSource = fs::read_to_string(staging.join("source.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .ok_or_else(|| "This install has expired. Pick the file again.".to_string())?;

    let manifest = install::inspect(&bytes)?;
    manifest.validate(app_version)?;

    if granted_permissions
        .iter()
        .any(|p| !manifest.permissions.contains(p))
    {
        return Err("Granted permissions must come from the addon's manifest.".to_string());
    }
    if granted_network.iter().any(|h| !manifest.network.contains(h)) {
        return Err("Granted sites must come from the addon's manifest.".to_string());
    }

    // Unpack to a temp dir inside addons/ first, then rename into place.
    let tmp = addons_dir.join(format!(".tmp-{token}"));
    let target = registry::version_dir(addons_dir, &manifest.id, &manifest.version);
    let unpack_result = (|| -> Result<(), String> {
        if tmp.exists() {
            fs::remove_dir_all(&tmp).map_err(|e| e.to_string())?;
        }
        install::unpack_to(&bytes, &tmp)?;
        // The rename target's parent (`<id>/`) does not exist yet on a first
        // install — create it or the rename fails.
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create the addon folder: {e}"))?;
        }
        if target.exists() {
            fs::remove_dir_all(&target)
                .map_err(|e| format!("Could not replace the existing version: {e}"))?;
        }
        fs::rename(&tmp, &target)
            .map_err(|e| format!("Could not move the addon into place: {e}"))?;
        Ok(())
    })();
    if let Err(e) = unpack_result {
        let _ = fs::remove_dir_all(&tmp);
        return Err(e);
    }

    let now = registry::now_ms();
    let auto_update = matches!(source, AddonSource::Github { .. });
    let record = AddonRecord {
        id: manifest.id.clone(),
        active_version: manifest.version.clone(),
        previous_version: None,
        source,
        enabled: true,
        granted_permissions: granted_permissions.to_vec(),
        granted_network: granted_network.to_vec(),
        installed_at: now,
        updated_at: now,
        auto_update,
        beta: false,
        last_checked: 0,
        pending_update: None,
        dev_manifest: None,
    };
    // upsert preserves enabled/installed_at/auto_update and rotates
    // previous_version on updates (keeping it on same-version reinstalls).
    registry::upsert(records, record);
    let record = records
        .iter()
        .find(|r| r.id == manifest.id)
        .cloned()
        .ok_or_else(|| "Could not update the registry.".to_string())?;
    registry::prune_version_dirs(addons_dir, &record);
    registry::save(addons_dir, records)?;
    let _ = fs::remove_dir_all(&staging);
    Ok(record)
}

/// Throw away a staged addon (the user cancelled the consent dialog).
pub fn discard_staged(addons_dir: &Path, token: &str) -> Result<(), String> {
    if !valid_token(token) {
        return Err("Unknown staging token.".to_string());
    }
    let staging = addons_dir.join(".staging").join(token);
    if staging.is_dir() {
        fs::remove_dir_all(&staging)
            .map_err(|e| format!("Could not discard the staged addon: {e}"))?;
    }
    Ok(())
}

/// Delete an addon's files and its registry record. Saves the registry.
pub fn remove_addon(
    addons_dir: &Path,
    records: &mut Vec<AddonRecord>,
    id: &str,
) -> Result<(), String> {
    if !valid_id(id) {
        return Err("Unknown addon.".to_string());
    }
    let before = records.len();
    records.retain(|r| r.id != id);
    if records.len() == before {
        return Err("That addon is not installed.".to_string());
    }
    let id_dir = addons_dir.join(id);
    if id_dir.is_dir() {
        fs::remove_dir_all(&id_dir)
            .map_err(|e| format!("Could not delete the addon files: {e}"))?;
    }
    registry::save(addons_dir, records)
}

/// Enable or disable an addon. Disabled addons are not served by the protocol.
/// Saves the registry.
pub fn set_enabled_addon(
    addons_dir: &Path,
    records: &mut Vec<AddonRecord>,
    id: &str,
    enabled: bool,
) -> Result<(), String> {
    if !valid_id(id) {
        return Err("Unknown addon.".to_string());
    }
    let record = records
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| "That addon is not installed.".to_string())?;
    record.enabled = enabled;
    record.updated_at = registry::now_ms();
    registry::save(addons_dir, records)
}

/// Swap active and previous version and pause automatic updates.
/// Saves the registry. Returns the updated record.
pub fn rollback_addon(
    addons_dir: &Path,
    records: &mut Vec<AddonRecord>,
    id: &str,
) -> Result<AddonRecord, String> {
    if !valid_id(id) {
        return Err("Unknown addon.".to_string());
    }
    let record = records
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| "That addon is not installed.".to_string())?;
    registry::rollback_record(record)?;
    record.updated_at = registry::now_ms();
    let record = record.clone();
    registry::save(addons_dir, records)?;
    Ok(record)
}

/// Turn automatic updates on or off. Only GitHub installs can have them on.
/// Saves the registry.
pub fn set_auto_update_addon(
    addons_dir: &Path,
    records: &mut Vec<AddonRecord>,
    id: &str,
    on: bool,
) -> Result<(), String> {
    if !valid_id(id) {
        return Err("Unknown addon.".to_string());
    }
    let record = records
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| "That addon is not installed.".to_string())?;
    if on && !matches!(record.source, AddonSource::Github { .. }) {
        return Err(
            "Automatic updates are only available for addons installed from GitHub.".to_string(),
        );
    }
    record.auto_update = on;
    record.updated_at = registry::now_ms();
    registry::save(addons_dir, records)
}

/// Turn beta (pre-release) updates on or off. Saves the registry.
pub fn set_beta_addon(
    addons_dir: &Path,
    records: &mut Vec<AddonRecord>,
    id: &str,
    on: bool,
) -> Result<(), String> {
    if !valid_id(id) {
        return Err("Unknown addon.".to_string());
    }
    let record = records
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| "That addon is not installed.".to_string())?;
    record.beta = on;
    record.updated_at = registry::now_ms();
    registry::save(addons_dir, records)
}

// ---------------------------------------------------------------------------
// Update checks.
// ---------------------------------------------------------------------------

/// The update decision for one addon, as a pure function of the record and the
/// downloaded manifest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    UpToDate,
    /// Newer version, no new permissions, sites or slots: installs silently.
    Silent,
    NeedsConsent {
        new_permissions: Vec<String>,
        new_network: Vec<String>,
        new_slots: Vec<String>,
    },
    Incompatible(String),
    WrongId,
}

/// `installed_slots` are the slots the installed manifest declares; the record
/// stores grants, not manifests, so the caller reads the installed manifest.
pub fn decide_update(
    record: &AddonRecord,
    installed_slots: &[String],
    new_manifest: &Manifest,
    app_version: &str,
) -> Decision {
    if new_manifest.id != record.id {
        return Decision::WrongId;
    }
    if let Err(msg) = new_manifest.validate(app_version) {
        return Decision::Incompatible(msg);
    }
    let greater = match (
        manifest::parse_semver(&new_manifest.version),
        manifest::parse_semver(&record.active_version),
    ) {
        (Some(new), Some(current)) => {
            manifest::semver_cmp(&new, &current) == std::cmp::Ordering::Greater
        }
        // Unparseable versions: fall back to a plain string comparison.
        _ => new_manifest.version != record.active_version,
    };
    if !greater {
        return Decision::UpToDate;
    }
    let new_permissions: Vec<String> = new_manifest
        .permissions
        .iter()
        .filter(|p| !record.granted_permissions.contains(p))
        .cloned()
        .collect();
    let new_network: Vec<String> = new_manifest
        .network
        .iter()
        .filter(|h| !record.granted_network.contains(h))
        .cloned()
        .collect();
    let new_slots: Vec<String> = new_manifest
        .slots
        .iter()
        .filter(|s| !installed_slots.contains(s))
        .cloned()
        .collect();
    if new_permissions.is_empty() && new_network.is_empty() && new_slots.is_empty() {
        Decision::Silent
    } else {
        Decision::NeedsConsent {
            new_permissions,
            new_network,
            new_slots,
        }
    }
}

/// The 6-hour skip: a check is due when forced, never checked, or last checked
/// 6 hours ago or more. Pure: unit-tested.
pub fn check_due(record: &AddonRecord, now_ms: u64, force: bool) -> bool {
    const SIX_HOURS_MS: u64 = 6 * 60 * 60 * 1000;
    force || now_ms.saturating_sub(record.last_checked) >= SIX_HOURS_MS
}

/// Run the update check for one addon. Network errors become an `Error` outcome;
/// one addon's failure never fails the whole call.
async fn check_one_addon(
    state: &AddonsState,
    record: &AddonRecord,
    app_version: &str,
) -> UpdateOutcome {
    let (owner, repo) = match &record.source {
        AddonSource::Github { owner, repo, .. } => (owner.clone(), repo.clone()),
        _ => {
            return UpdateOutcome::Error {
                id: record.id.clone(),
                name: record.id.clone(),
                message: "Not a GitHub install.".to_string(),
            }
        }
    };
    let installed =
        read_manifest(&registry::version_dir(&state.dir, &record.id, &record.active_version));
    let name = installed
        .as_ref()
        .map(|m| m.name.clone())
        .unwrap_or_else(|| record.id.clone());
    let installed_slots: Vec<String> = installed.map(|m| m.slots).unwrap_or_default();
    let err = |message: String| UpdateOutcome::Error {
        id: record.id.clone(),
        name: name.clone(),
        message,
    };

    let release = match github::latest_release(&owner, &repo, record.beta).await {
        Ok(r) => r,
        Err(e) => return err(e),
    };
    // The tag is only a hint; the downloaded manifest's version decides.
    if github::tag_says_up_to_date(&release.tag, &record.active_version) {
        return UpdateOutcome::UpToDate {
            id: record.id.clone(),
            name,
        };
    }
    let bytes = match github::download_asset(&release.asset).await {
        Ok(b) => b,
        Err(e) => return err(e),
    };
    let new_manifest = match install::inspect(&bytes) {
        Ok(m) => m,
        Err(e) => return err(e),
    };
    let source = AddonSource::Github {
        owner,
        repo,
        tag: release.tag.clone(),
    };
    match decide_update(record, &installed_slots, &new_manifest, app_version) {
        Decision::UpToDate => UpdateOutcome::UpToDate {
            id: record.id.clone(),
            name,
        },
        Decision::WrongId => err("This update has a different id.".to_string()),
        Decision::Incompatible(message) => UpdateOutcome::Incompatible {
            id: record.id.clone(),
            name,
            message,
        },
        Decision::Silent => {
            // No new permissions, sites or slots: install now, keeping the old version as
            // previous (the same rotation a manual update does). Grants stay as they
            // were, minus anything the new manifest dropped.
            let staged = match stage_package_with_source(&state.dir, &bytes, app_version, &source) {
                Ok(s) => s,
                Err(e) => return err(e),
            };
            let granted_p: Vec<String> = record
                .granted_permissions
                .iter()
                .filter(|p| new_manifest.permissions.contains(p))
                .cloned()
                .collect();
            let granted_n: Vec<String> = record
                .granted_network
                .iter()
                .filter(|h| new_manifest.network.contains(h))
                .cloned()
                .collect();
            let committed = {
                let mut records = lock_records(state);
                commit_staged(
                    &state.dir,
                    &mut records,
                    &staged.token,
                    &granted_p,
                    &granted_n,
                    app_version,
                )
            };
            match committed {
                Ok(_) => UpdateOutcome::Updated {
                    id: record.id.clone(),
                    name,
                    from: record.active_version.clone(),
                    to: new_manifest.version.clone(),
                },
                Err(e) => err(e),
            }
        }
        Decision::NeedsConsent {
            new_permissions,
            new_network,
            new_slots,
        } => {
            // Stage it and remember the pending update so the UI can show the
            // consent card after a restart. Committing the token is the consent.
            let staged = match stage_package_with_source(&state.dir, &bytes, app_version, &source) {
                Ok(s) => s,
                Err(e) => return err(e),
            };
            {
                let mut records = lock_records(state);
                if let Some(r) = records.iter_mut().find(|r| r.id == record.id) {
                    r.pending_update = Some(PendingUpdate {
                        version: new_manifest.version.clone(),
                        new_permissions: new_permissions.clone(),
                        new_network: new_network.clone(),
                        new_slots: new_slots.clone(),
                    });
                    r.updated_at = registry::now_ms();
                }
                let _ = registry::save(&state.dir, &records);
            }
            UpdateOutcome::NeedsConsent {
                id: record.id.clone(),
                name,
                version: new_manifest.version.clone(),
                new_permissions,
                new_network,
                new_slots,
                token: staged.token,
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Developer-mode records.
// ---------------------------------------------------------------------------

/// Normalise and validate a developer-mode URL: `http://localhost:<port>` or
/// `http://127.0.0.1:<port>`, no path; a trailing slash is dropped. Pure: unit-tested.
pub fn valid_dev_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim().trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("http://localhost:")
        .or_else(|| trimmed.strip_prefix("http://127.0.0.1:"))
        .ok_or_else(|| "Use a local dev server URL like http://localhost:5173.".to_string())?;
    if rest.is_empty() || rest.contains('/') || !rest.chars().all(|c| c.is_ascii_digit()) {
        return Err("The dev URL must be just http://localhost:<port>, no path.".to_string());
    }
    match rest.parse::<u32>() {
        Ok(port) if port > 0 && port <= 65535 => Ok(trimmed.to_string()),
        _ => Err("That port is not valid.".to_string()),
    }
}

/// Add or update a developer-mode record. The manifest is validated exactly like a
/// package's (file existence is a package-only check); everything it requests is
/// granted — the dev confirmation happens in the UI. A dev record may not replace a
/// package install with the same id, but re-adding the same dev id updates it.
/// Saves the registry.
pub fn add_dev_record(
    addons_dir: &Path,
    records: &mut Vec<AddonRecord>,
    url: &str,
    manifest_json: &str,
    app_version: &str,
) -> Result<AddonRecord, String> {
    let url = valid_dev_url(url)?;
    let manifest: Manifest = serde_json::from_str(manifest_json)
        .map_err(|_| "That manifest is not valid JSON.".to_string())?;
    manifest.validate(app_version)?;
    if let Some(existing) = records.iter().find(|r| r.id == manifest.id) {
        if !matches!(existing.source, AddonSource::Dev { .. }) {
            return Err("That id is already installed from a package. Remove it first.".to_string());
        }
    }
    let now = registry::now_ms();
    let installed_at = records
        .iter()
        .find(|r| r.id == manifest.id)
        .map(|r| r.installed_at)
        .unwrap_or(now);
    let record = AddonRecord {
        id: manifest.id.clone(),
        active_version: manifest.version.clone(),
        previous_version: None,
        source: AddonSource::Dev { url },
        enabled: true,
        granted_permissions: manifest.permissions.clone(),
        granted_network: manifest.network.clone(),
        installed_at,
        updated_at: now,
        auto_update: false,
        beta: false,
        last_checked: 0,
        pending_update: None,
        // Re-adding the same dev id replaces the record, refreshing this manifest.
        dev_manifest: Some(manifest.clone()),
    };
    records.retain(|r| r.id != manifest.id);
    records.push(record.clone());
    registry::save(addons_dir, records)?;
    Ok(record)
}

// ---------------------------------------------------------------------------
// Tauri commands: thin wrappers around the plain functions above.
// ---------------------------------------------------------------------------

/// All installed addons with their active manifest.
#[tauri::command]
pub fn addons_list(state: State<'_, AddonsState>) -> Result<Vec<AddonInfo>, String> {
    let records = lock_records(&state);
    Ok(records.iter().map(|r| record_to_info(&state.dir, r)).collect())
}

/// Validate a downloaded `.mzaddon`/`.zip` and stage it for the consent dialog.
/// The frontend gets `path` from the dialog plugin.
#[tauri::command]
pub fn addons_inspect_file(
    app: AppHandle,
    path: String,
    state: State<'_, AddonsState>,
) -> Result<InspectResult, String> {
    let lower = path.to_ascii_lowercase();
    if !lower.ends_with(".mzaddon") && !lower.ends_with(".zip") {
        return Err("Choose an .mzaddon file.".to_string());
    }
    let meta = fs::metadata(&path).map_err(|_| "Could not read that file.".to_string())?;
    if meta.len() > install::MAX_FILE_BYTES {
        return Err("That file is too large (max 50 MB).".to_string());
    }
    let bytes = fs::read(&path).map_err(|_| "Could not read that file.".to_string())?;
    let app_version = app.package_info().version.to_string();
    let staged = stage_package(&state.dir, &bytes, &app_version)?;

    let (existing, diff, installed, new_permissions, new_network, new_slots) = {
        let records = lock_records(&state);
        inspect_extras(&state.dir, &records, &staged.manifest)
    };
    Ok(InspectResult {
        token: staged.token,
        manifest: staged.manifest,
        existing,
        diff,
        source: InspectSource::File,
        installed,
        new_permissions,
        new_network,
        new_slots,
    })
}

/// Fetch the latest GitHub release of `repo`, download its .mzaddon asset and stage
/// it like a file install. `beta` includes pre-releases.
#[tauri::command]
pub async fn addons_inspect_github(
    app: AppHandle,
    repo: String,
    beta: bool,
    state: State<'_, AddonsState>,
) -> Result<InspectResult, String> {
    let (owner, repo) = github::parse_repo(&repo)?;
    let app_version = app.package_info().version.to_string();
    let release = github::latest_release(&owner, &repo, beta).await?;
    let bytes = github::download_asset(&release.asset).await?;
    let source = AddonSource::Github {
        owner: owner.clone(),
        repo: repo.clone(),
        tag: release.tag.clone(),
    };
    let staged = stage_package_with_source(&state.dir, &bytes, &app_version, &source)?;
    let (existing, diff, installed, new_permissions, new_network, new_slots) = {
        let records = lock_records(&state);
        inspect_extras(&state.dir, &records, &staged.manifest)
    };
    Ok(InspectResult {
        token: staged.token,
        manifest: staged.manifest,
        existing,
        diff,
        source: InspectSource::Github {
            owner,
            repo,
            tag: release.tag,
        },
        installed,
        new_permissions,
        new_network,
        new_slots,
    })
}

/// Move a staged addon into place and update the registry.
/// The granted lists must be subsets of the manifest, otherwise error.
/// The source comes from the staging directory (written by Rust at staging
/// time), never from the frontend.
#[tauri::command]
pub fn addons_commit(
    app: AppHandle,
    token: String,
    granted_permissions: Vec<String>,
    granted_network: Vec<String>,
    state: State<'_, AddonsState>,
) -> Result<AddonInfo, String> {
    let app_version = app.package_info().version.to_string();
    let mut records = lock_records(&state);
    let record = commit_staged(
        &state.dir,
        &mut records,
        &token,
        &granted_permissions,
        &granted_network,
        &app_version,
    )?;
    Ok(record_to_info(&state.dir, &record))
}

/// Throw away a staged addon (the user cancelled the consent dialog).
#[tauri::command]
pub fn addons_discard(token: String, state: State<'_, AddonsState>) -> Result<(), String> {
    discard_staged(&state.dir, &token)
}

/// Delete an addon's files and its registry record.
#[tauri::command]
pub fn addons_remove(id: String, state: State<'_, AddonsState>) -> Result<(), String> {
    let mut records = lock_records(&state);
    remove_addon(&state.dir, &mut records, &id)
}

/// Enable or disable an addon. Disabled addons are not served by the protocol.
#[tauri::command]
pub fn addons_set_enabled(
    id: String,
    enabled: bool,
    state: State<'_, AddonsState>,
) -> Result<(), String> {
    let mut records = lock_records(&state);
    set_enabled_addon(&state.dir, &mut records, &id, enabled)
}

/// Swap active and previous version and pause automatic updates.
#[tauri::command]
pub fn addons_rollback(id: String, state: State<'_, AddonsState>) -> Result<AddonInfo, String> {
    let mut records = lock_records(&state);
    let record = rollback_addon(&state.dir, &mut records, &id)?;
    Ok(record_to_info(&state.dir, &record))
}

/// Check every GitHub install with auto_update on for a newer release. Addons
/// checked less than 6 hours ago are skipped unless `force`. One addon at a time;
/// one addon's failure never fails the whole call.
#[tauri::command]
pub async fn addons_check_updates(
    app: AppHandle,
    force: bool,
    state: State<'_, AddonsState>,
) -> Result<Vec<UpdateOutcome>, String> {
    let app_version = app.package_info().version.to_string();
    let now = registry::now_ms();
    let candidates: Vec<AddonRecord> = {
        let records = lock_records(&state);
        records
            .iter()
            .filter(|r| {
                matches!(r.source, AddonSource::Github { .. }) && r.enabled && r.auto_update
            })
            .cloned()
            .collect()
    };
    let mut outcomes = Vec::new();
    for record in candidates {
        if !check_due(&record, now, force) {
            continue;
        }
        // last_checked is set even when the check fails, and persisted.
        {
            let mut records = lock_records(&state);
            if let Some(r) = records.iter_mut().find(|r| r.id == record.id) {
                r.last_checked = now;
            }
            let _ = registry::save(&state.dir, &records);
        }
        outcomes.push(check_one_addon(state.inner(), &record, &app_version).await);
    }
    Ok(outcomes)
}

/// Turn automatic updates on or off (GitHub installs only).
#[tauri::command]
pub fn addons_set_auto_update(
    id: String,
    on: bool,
    state: State<'_, AddonsState>,
) -> Result<(), String> {
    let mut records = lock_records(&state);
    set_auto_update_addon(&state.dir, &mut records, &id, on)
}

/// Turn beta (pre-release) updates on or off.
#[tauri::command]
pub fn addons_set_beta(id: String, on: bool, state: State<'_, AddonsState>) -> Result<(), String> {
    let mut records = lock_records(&state);
    set_beta_addon(&state.dir, &mut records, &id, on)
}

/// Add or update a developer-mode record pointing at a local dev server.
#[tauri::command]
pub fn addons_add_dev(
    app: AppHandle,
    url: String,
    manifest_json: String,
    state: State<'_, AddonsState>,
) -> Result<AddonInfo, String> {
    let app_version = app.package_info().version.to_string();
    let mut records = lock_records(&state);
    let record = add_dev_record(&state.dir, &mut records, &url, &manifest_json, &app_version)?;
    // record_to_info attaches the manifest stored on the dev record.
    Ok(record_to_info(&state.dir, &record))
}

/// Storage + blob usage of one addon (Settings → Addons).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataUsage {
    pub storage_bytes: u64,
    pub blobs_used: u64,
    pub blobs_quota: u64,
}

#[tauri::command]
pub fn addons_data_usage(id: String, state: State<'_, AddonsState>) -> Result<DataUsage, String> {
    let records = lock_records(&state);
    let storage_bytes = storage::storage_bytes(&state.dir, &records, &id)?;
    let blobs = blobs::blobs_usage(&state.dir, &records, &id)?;
    Ok(DataUsage {
        storage_bytes,
        blobs_used: blobs.used,
        blobs_quota: blobs.quota,
    })
}

/// Clear an addon's key-value storage and all its blobs (the addon stays installed).
#[tauri::command]
pub fn addons_clear_data(id: String, state: State<'_, AddonsState>) -> Result<(), String> {
    let records = lock_records(&state);
    storage::storage_clear(&state.dir, &records, &id)?;
    blobs::blobs_clear(&state.dir, &records, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    const APP_VERSION: &str = "0.3.2";
    const ID: &str = "com.example.test";

    fn build_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, content) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(content.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn json_array(items: &[&str]) -> String {
        let inner: Vec<String> = items.iter().map(|i| format!("\"{i}\"")).collect();
        format!("[{}]", inner.join(","))
    }

    /// A valid package for `id`/`version` declaring the given permissions/hosts.
    fn pkg(id: &str, version: &str, permissions: &[&str], network: &[&str]) -> Vec<u8> {
        let manifest = format!(
            "{{\"id\":\"{id}\",\"name\":\"Test\",\"version\":\"{version}\",\"apiVersion\":1,\"author\":\"t\",\"entry\":\"index.html\",\"permissions\":{},\"network\":{}}}",
            json_array(permissions),
            json_array(network)
        );
        build_zip(&[
            ("manifest.json", &manifest),
            ("index.html", "<h1>hi</h1>"),
        ])
    }

    fn strs(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "mz-addon-flow-{tag}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Stage + commit a package of `version` with full grants. Returns the record.
    fn install(dir: &Path, records: &mut Vec<AddonRecord>, version: &str) -> AddonRecord {
        let staged =
            stage_package(dir, &pkg(ID, version, &["cards.read"], &["api.example.com"]), APP_VERSION)
                .unwrap();
        commit_staged(
            dir,
            records,
            &staged.token,
            &strs(&["cards.read"]),
            &strs(&["api.example.com"]),
            APP_VERSION,
        )
        .unwrap()
    }

    fn get_record<'a>(records: &'a [AddonRecord], id: &str) -> &'a AddonRecord {
        records.iter().find(|r| r.id == id).unwrap()
    }

    #[test]
    fn first_install_creates_files_and_record() {
        let dir = temp_dir("first");
        let mut records = Vec::new();
        let staged = stage_package(
            &dir,
            &pkg(ID, "1.0.0", &["cards.read"], &["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        // Staging holds the package plus a Rust-written source.json.
        let staging = dir.join(".staging").join(&staged.token);
        assert!(staging.join("addon.mzaddon").is_file());
        assert!(staging.join("source.json").is_file());

        let record = commit_staged(
            &dir,
            &mut records,
            &staged.token,
            &strs(&["cards.read"]),
            &strs(&["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();

        assert_eq!(record.id, ID);
        assert_eq!(record.active_version, "1.0.0");
        assert_eq!(record.previous_version, None);
        assert_eq!(record.source, AddonSource::File);
        assert!(record.enabled);
        assert!(!record.auto_update);
        assert_eq!(record.granted_permissions, strs(&["cards.read"]));
        // Files landed in <id>/<version>/ (the parent dir did not exist before).
        assert!(dir.join(ID).join("1.0.0").join("index.html").is_file());
        assert!(dir.join(ID).join("1.0.0").join("manifest.json").is_file());
        // Staging is cleaned up and the registry is saved to disk.
        assert!(!staging.exists());
        let loaded = registry::load(&dir).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].active_version, "1.0.0");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_moves_old_active_to_previous() {
        let dir = temp_dir("update");
        let mut records = Vec::new();
        install(&dir, &mut records, "1.0.0");
        install(&dir, &mut records, "1.1.0");

        let record = get_record(&records, ID);
        assert_eq!(record.active_version, "1.1.0");
        assert_eq!(record.previous_version.as_deref(), Some("1.0.0"));
        assert!(dir.join(ID).join("1.0.0").is_dir());
        assert!(dir.join(ID).join("1.1.0").is_dir());
        let loaded = registry::load(&dir).unwrap();
        assert_eq!(loaded[0].previous_version.as_deref(), Some("1.0.0"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_version_reinstall_keeps_previous() {
        let dir = temp_dir("reinstall");
        let mut records = Vec::new();
        install(&dir, &mut records, "1.0.0");
        install(&dir, &mut records, "1.1.0"); // previous = 1.0.0

        // Reinstalling the active version must not set previous = active.
        install(&dir, &mut records, "1.1.0");
        let record = get_record(&records, ID);
        assert_eq!(record.active_version, "1.1.0");
        assert_eq!(record.previous_version.as_deref(), Some("1.0.0"));

        // Reinstalling the previous version: the old active becomes previous,
        // so previous != active still holds.
        install(&dir, &mut records, "1.0.0");
        let record = get_record(&records, ID);
        assert_eq!(record.active_version, "1.0.0");
        assert_eq!(record.previous_version.as_deref(), Some("1.1.0"));
        assert_ne!(
            record.active_version,
            record.previous_version.clone().unwrap()
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn granted_lists_must_be_subsets_of_the_manifest() {
        let dir = temp_dir("grants");
        let mut records = Vec::new();

        // A permission outside the manifest is rejected.
        let staged = stage_package(&dir, &pkg(ID, "1.0.0", &["cards.read"], &[]), APP_VERSION).unwrap();
        let err = commit_staged(
            &dir,
            &mut records,
            &staged.token,
            &strs(&["llm.chat"]),
            &[],
            APP_VERSION,
        )
        .unwrap_err();
        assert!(err.contains("manifest"));
        assert!(records.is_empty());

        // A host outside the manifest is rejected.
        let staged = stage_package(
            &dir,
            &pkg(ID, "1.0.0", &["cards.read"], &["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        let err = commit_staged(
            &dir,
            &mut records,
            &staged.token,
            &strs(&["cards.read"]),
            &strs(&["evil.example.com"]),
            APP_VERSION,
        )
        .unwrap_err();
        assert!(err.contains("manifest"));
        assert!(records.is_empty());

        // Exact subsets pass.
        let staged = stage_package(
            &dir,
            &pkg(ID, "1.0.0", &["cards.read"], &["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        commit_staged(
            &dir,
            &mut records,
            &staged.token,
            &strs(&["cards.read"]),
            &strs(&["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        assert_eq!(records.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn commit_without_source_json_is_rejected() {
        let dir = temp_dir("nosource");
        let mut records = Vec::new();
        let staged = stage_package(&dir, &pkg(ID, "1.0.0", &[], &[]), APP_VERSION).unwrap();
        fs::remove_file(dir.join(".staging").join(&staged.token).join("source.json")).unwrap();
        let err = commit_staged(&dir, &mut records, &staged.token, &[], &[], APP_VERSION)
            .unwrap_err();
        assert!(err.contains("expired"));
        assert!(records.is_empty());
        assert!(!dir.join(ID).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rollback_swaps_versions_and_pauses_auto_update() {
        let dir = temp_dir("rollback");
        let mut records = Vec::new();
        install(&dir, &mut records, "1.0.0");
        install(&dir, &mut records, "1.1.0");
        // Simulate a GitHub install (auto_update on) so the pause is observable.
        get_record_mut(&mut records, ID).auto_update = true;
        registry::save(&dir, &records).unwrap();

        let record = rollback_addon(&dir, &mut records, ID).unwrap();
        assert_eq!(record.active_version, "1.0.0");
        assert_eq!(record.previous_version.as_deref(), Some("1.1.0"));
        assert!(!record.auto_update);

        let loaded = registry::load(&dir).unwrap();
        assert_eq!(loaded[0].active_version, "1.0.0");
        assert!(!loaded[0].auto_update);

        // Rolling back with no previous version errors.
        let dir2 = temp_dir("rollback-none");
        let mut records2 = Vec::new();
        install(&dir2, &mut records2, "1.0.0");
        assert!(rollback_addon(&dir2, &mut records2, ID).is_err());
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&dir2);
    }

    fn get_record_mut<'a>(records: &'a mut [AddonRecord], id: &str) -> &'a mut AddonRecord {
        records.iter_mut().find(|r| r.id == id).unwrap()
    }

    #[test]
    fn remove_deletes_folder_and_record() {
        let dir = temp_dir("remove");
        let mut records = Vec::new();
        install(&dir, &mut records, "1.0.0");
        install(&dir, &mut records, "1.1.0");

        remove_addon(&dir, &mut records, ID).unwrap();
        assert!(records.is_empty());
        assert!(!dir.join(ID).exists());
        assert!(registry::load(&dir).unwrap().is_empty());

        // Removing again errors.
        assert!(remove_addon(&dir, &mut records, ID).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_leaves_only_active_and_previous() {
        let dir = temp_dir("prune");
        let mut records = Vec::new();
        install(&dir, &mut records, "1.0.0");
        install(&dir, &mut records, "1.1.0");
        install(&dir, &mut records, "1.2.0");

        let record = get_record(&records, ID);
        assert_eq!(record.active_version, "1.2.0");
        assert_eq!(record.previous_version.as_deref(), Some("1.1.0"));
        assert!(dir.join(ID).join("1.2.0").is_dir());
        assert!(dir.join(ID).join("1.1.0").is_dir());
        assert!(!dir.join(ID).join("1.0.0").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    // ----- Phase 3a: update decisions, flags, dev records -----

    fn record_with(id: &str, version: &str, permissions: &[&str], network: &[&str]) -> AddonRecord {
        AddonRecord {
            id: id.to_string(),
            active_version: version.to_string(),
            previous_version: None,
            source: AddonSource::Github {
                owner: "o".to_string(),
                repo: "r".to_string(),
                tag: format!("v{version}"),
            },
            enabled: true,
            granted_permissions: strs(permissions),
            granted_network: strs(network),
            installed_at: 1,
            updated_at: 1,
            auto_update: true,
            beta: false,
            last_checked: 0,
            pending_update: None,
            dev_manifest: None,
        }
    }

    fn manifest_for(id: &str, version: &str, permissions: &[&str], network: &[&str]) -> Manifest {
        Manifest {
            id: id.to_string(),
            name: "Test".to_string(),
            version: version.to_string(),
            api_version: 1,
            min_mezzanine: None,
            author: "t".to_string(),
            description: String::new(),
            icon: None,
            entry: "index.html".to_string(),
            permissions: strs(permissions),
            network: strs(network),
            contributes: Default::default(),
            repository: None,
            background: false,
            slots: vec![],
            events: vec![],
            settings: vec![],
        }
    }

    #[test]
    fn decide_update_cases() {
        let record = record_with(ID, "1.0.0", &["cards.read"], &["api.example.com"]);
        // Same or older version: up to date.
        assert_eq!(
            decide_update(&record, &[], &manifest_for(ID, "1.0.0", &["cards.read"], &[]), APP_VERSION),
            Decision::UpToDate
        );
        assert_eq!(
            decide_update(&record, &[], &manifest_for(ID, "0.9.0", &["cards.read"], &[]), APP_VERSION),
            Decision::UpToDate
        );
        // Newer, nothing new requested: silent.
        assert_eq!(
            decide_update(&record, &[], &manifest_for(ID, "1.1.0", &["cards.read"], &["api.example.com"]), APP_VERSION),
            Decision::Silent
        );
        // Newer but requesting less than granted: still silent.
        assert_eq!(
            decide_update(&record, &[], &manifest_for(ID, "1.1.0", &[], &[]), APP_VERSION),
            Decision::Silent
        );
        // New permission or site: needs consent.
        assert_eq!(
            decide_update(&record, &[], &manifest_for(ID, "1.1.0", &["cards.read", "llm.chat"], &["api.example.com"]), APP_VERSION),
            Decision::NeedsConsent {
                new_permissions: strs(&["llm.chat"]),
                new_network: vec![],
                new_slots: vec![],
            }
        );
        assert_eq!(
            decide_update(&record, &[], &manifest_for(ID, "1.1.0", &["cards.read"], &["api.example.com", "cdn.example.com"]), APP_VERSION),
            Decision::NeedsConsent {
                new_permissions: vec![],
                new_network: strs(&["cdn.example.com"]),
                new_slots: vec![],
            }
        );
        // A slot the installed manifest did not declare: needs consent, even with
        // no new permissions or sites. Slots the installed manifest already had
        // (installed_slots) do not trigger consent.
        let mut with_slot = manifest_for(ID, "1.1.0", &["cards.read"], &["api.example.com"]);
        with_slot.api_version = 2;
        with_slot.background = true;
        with_slot.slots = vec!["summary".to_string()];
        with_slot.permissions = strs(&["cards.read", "pipeline.provide", "chat.read", "memory.write"]);
        assert_eq!(
            decide_update(&record, &[], &with_slot, APP_VERSION),
            Decision::NeedsConsent {
                new_permissions: strs(&["pipeline.provide", "chat.read", "memory.write"]),
                new_network: vec![],
                new_slots: vec!["summary".to_string()],
            }
        );
        // Same slot already declared by the installed manifest: not new, but the
        // new permissions still need consent.
        let installed = vec!["summary".to_string()];
        assert_eq!(
            decide_update(&record, &installed, &with_slot, APP_VERSION),
            Decision::NeedsConsent {
                new_permissions: strs(&["pipeline.provide", "chat.read", "memory.write"]),
                new_network: vec![],
                new_slots: vec![],
            }
        );
        // A different id is refused.
        assert_eq!(
            decide_update(&record, &[], &manifest_for("com.example.other", "1.1.0", &[], &[]), APP_VERSION),
            Decision::WrongId
        );
        // A manifest this app cannot run: incompatible with the validation message.
        let mut too_new = manifest_for(ID, "1.1.0", &[], &[]);
        too_new.api_version = 3;
        match decide_update(&record, &[], &too_new, APP_VERSION) {
            Decision::Incompatible(msg) => assert!(msg.contains("newer Mezzanine")),
            other => panic!("expected Incompatible, got {other:?}"),
        }
    }

    #[test]
    fn check_due_skips_recent_checks_unless_forced() {
        let hour = 60 * 60 * 1000u64;
        let mut record = record_with(ID, "1.0.0", &[], &[]);
        let now = 100 * hour;
        record.last_checked = now - hour; // 1 h ago
        assert!(!check_due(&record, now, false));
        assert!(check_due(&record, now, true), "force overrides the skip");
        record.last_checked = now - 7 * hour; // 7 h ago
        assert!(check_due(&record, now, false));
        record.last_checked = 0; // never checked
        assert!(check_due(&record, now, false));
        // Exactly 6 h is due.
        record.last_checked = now - 6 * hour;
        assert!(check_due(&record, now, false));
    }

    #[test]
    fn dev_url_validation() {
        assert_eq!(
            valid_dev_url("http://localhost:5173").unwrap(),
            "http://localhost:5173"
        );
        assert_eq!(
            valid_dev_url("http://localhost:5173/").unwrap(),
            "http://localhost:5173",
            "a trailing slash is normalised"
        );
        assert_eq!(
            valid_dev_url("http://127.0.0.1:3000").unwrap(),
            "http://127.0.0.1:3000"
        );
        assert!(valid_dev_url("https://localhost:5173").is_err());
        assert!(valid_dev_url("http://localhost:5173/path").is_err());
        assert!(valid_dev_url("http://localhost:").is_err());
        assert!(valid_dev_url("http://localhost:0").is_err());
        assert!(valid_dev_url("http://localhost:99999").is_err());
        assert!(valid_dev_url("http://example.com:5173").is_err());
        assert!(valid_dev_url("localhost:5173").is_err());
    }

    fn dev_manifest_json(id: &str, version: &str) -> String {
        format!(
            "{{\"id\":\"{id}\",\"name\":\"Dev\",\"version\":\"{version}\",\"apiVersion\":1,\"author\":\"t\",\"permissions\":[\"cards.read\"],\"network\":[\"api.example.com\"]}}"
        )
    }

    #[test]
    fn dev_record_create_readd_and_clash() {
        let dir = temp_dir("dev");
        let mut records = Vec::new();
        let record = add_dev_record(
            &dir,
            &mut records,
            "http://localhost:5173/",
            &dev_manifest_json(ID, "0.1.0"),
            APP_VERSION,
        )
        .unwrap();
        assert_eq!(record.source, AddonSource::Dev { url: "http://localhost:5173".to_string() });
        assert_eq!(record.granted_permissions, strs(&["cards.read"]));
        assert_eq!(record.granted_network, strs(&["api.example.com"]));
        assert!(!record.auto_update);
        assert!(record.enabled);

        // Re-adding the same dev id updates it and keeps installed_at.
        let first_installed = record.installed_at;
        let updated = add_dev_record(
            &dir,
            &mut records,
            "http://127.0.0.1:3000",
            &dev_manifest_json(ID, "0.2.0"),
            APP_VERSION,
        )
        .unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(updated.active_version, "0.2.0");
        assert_eq!(updated.installed_at, first_installed);
        assert_eq!(
            updated.source,
            AddonSource::Dev { url: "http://127.0.0.1:3000".to_string() }
        );

        // A dev record may not replace a package install with the same id.
        let dir2 = temp_dir("dev-clash");
        let mut records2 = Vec::new();
        install(&dir2, &mut records2, "1.0.0");
        let err = add_dev_record(&dir2, &mut records2, "http://localhost:5173", &dev_manifest_json(ID, "0.1.0"), APP_VERSION)
            .unwrap_err();
        assert!(err.contains("already installed"));

        // Bad URL and bad JSON are refused.
        let mut records3 = Vec::new();
        assert!(add_dev_record(&dir, &mut records3, "https://localhost:5173", &dev_manifest_json(ID, "0.1.0"), APP_VERSION).is_err());
        assert!(add_dev_record(&dir, &mut records3, "http://localhost:5173", "not json", APP_VERSION).is_err());
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&dir2);
    }

    #[test]
    fn dev_record_list_returns_the_stored_manifest() {
        let dir = temp_dir("dev-manifest");
        let mut records = Vec::new();
        let record = add_dev_record(
            &dir,
            &mut records,
            "http://localhost:5173",
            &dev_manifest_json(ID, "0.1.0"),
            APP_VERSION,
        )
        .unwrap();

        // addons_list's record_to_info attaches the manifest stored on the record.
        let info = record_to_info(&dir, &record);
        let manifest = info.manifest.expect("dev record should carry its manifest");
        assert_eq!(manifest.name, "Dev");
        assert_eq!(manifest.version, "0.1.0");

        // The manifest survives a registry save/load round trip.
        let loaded = registry::load(&dir).unwrap();
        assert_eq!(loaded.len(), 1);
        let info = record_to_info(&dir, &loaded[0]);
        assert_eq!(info.manifest.unwrap().version, "0.1.0");

        // Re-adding the same dev id refreshes the stored manifest.
        let updated = add_dev_record(
            &dir,
            &mut records,
            "http://localhost:5173",
            &dev_manifest_json(ID, "0.2.0"),
            APP_VERSION,
        )
        .unwrap();
        let info = record_to_info(&dir, &updated);
        assert_eq!(info.manifest.unwrap().version, "0.2.0");

        // Package records still read their manifest from the version dir.
        let dir2 = temp_dir("dev-manifest-pkg");
        let mut records2 = Vec::new();
        let pkg_record = install(&dir2, &mut records2, "1.0.0");
        assert!(pkg_record.dev_manifest.is_none());
        assert!(record_to_info(&dir2, &pkg_record).manifest.is_some());

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&dir2);
    }

    #[test]
    fn update_outcome_serializes_as_the_ts_types_expect() {
        let outcome = UpdateOutcome::NeedsConsent {
            id: "com.example.a".to_string(),
            name: "A".to_string(),
            version: "2.0.0".to_string(),
            new_permissions: strs(&["llm.chat"]),
            new_network: vec![],
            new_slots: vec![],
            token: "t-1".to_string(),
        };
        assert_eq!(
            serde_json::to_value(&outcome).unwrap(),
            serde_json::json!({
                "outcome": "needsConsent",
                "id": "com.example.a",
                "name": "A",
                "version": "2.0.0",
                "newPermissions": ["llm.chat"],
                "newNetwork": [],
                "newSlots": [],
                "token": "t-1",
            })
        );
        let up = UpdateOutcome::UpToDate {
            id: "x".to_string(),
            name: "X".to_string(),
        };
        assert_eq!(
            serde_json::to_value(&up).unwrap(),
            serde_json::json!({ "outcome": "upToDate", "id": "x", "name": "X" })
        );
        let updated = UpdateOutcome::Updated {
            id: "x".to_string(),
            name: "X".to_string(),
            from: "1.0.0".to_string(),
            to: "1.1.0".to_string(),
        };
        assert_eq!(
            serde_json::to_value(&updated).unwrap(),
            serde_json::json!({ "outcome": "updated", "id": "x", "name": "X", "from": "1.0.0", "to": "1.1.0" })
        );
    }

    #[test]
    fn inspect_result_serializes_with_the_new_fields() {
        let result = InspectResult {
            token: "t".to_string(),
            manifest: manifest_for(ID, "1.0.0", &["cards.read"], &[]),
            existing: None,
            diff: None,
            source: InspectSource::Github {
                owner: "o".to_string(),
                repo: "r".to_string(),
                tag: "v1.0.0".to_string(),
            },
            installed: None,
            new_permissions: strs(&["cards.read"]),
            new_network: vec![],
            new_slots: vec![],
        };
        let v = serde_json::to_value(&result).unwrap();
        assert_eq!(
            v["source"],
            serde_json::json!({ "kind": "github", "owner": "o", "repo": "r", "tag": "v1.0.0" })
        );
        assert_eq!(v["newPermissions"], serde_json::json!(["cards.read"]));
        assert_eq!(v["newNetwork"], serde_json::json!([]));
        assert_eq!(v["newSlots"], serde_json::json!([]));
        assert!(v["installed"].is_null());
        assert!(v["existing"].is_null());
    }

    #[test]
    fn auto_update_follows_the_source_on_commit() {
        let dir = temp_dir("autoupdate");
        let mut records = Vec::new();

        // Fresh GitHub install: auto_update on.
        let r = install_github(&dir, &mut records, "1.0.0", "o", "r");
        assert!(r.auto_update);

        // Paused (a rollback) -> reinstalling the same repo keeps the pause.
        set_auto_update_addon(&dir, &mut records, ID, false).unwrap();
        let r = install_github(&dir, &mut records, "1.1.0", "o", "r");
        assert!(!r.auto_update, "same repo keeps the stored flag");

        // A different repo turns auto_update back on.
        let r = install_github(&dir, &mut records, "1.2.0", "o", "other");
        assert!(r.auto_update, "a different repo resets the pause");

        // GitHub -> file: off.
        let staged = stage_package(
            &dir,
            &pkg(ID, "1.3.0", &["cards.read"], &["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        let r = commit_staged(
            &dir,
            &mut records,
            &staged.token,
            &strs(&["cards.read"]),
            &strs(&["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        assert!(!r.auto_update);
        assert_eq!(r.source, AddonSource::File);

        // File -> GitHub: on (the reported bug).
        let r = install_github(&dir, &mut records, "1.4.0", "o", "r");
        assert!(r.auto_update, "file -> github turns auto_update on");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn beta_resets_when_the_source_changes() {
        let dir = temp_dir("beta");
        let mut records = Vec::new();
        install_github(&dir, &mut records, "1.0.0", "o", "r");
        set_beta_addon(&dir, &mut records, ID, true).unwrap();

        // Same repo, new version (the tag moves): beta is kept.
        let r = install_github(&dir, &mut records, "1.1.0", "o", "r");
        assert!(r.beta, "same repo keeps beta");

        // A different repo resets beta.
        let r = install_github(&dir, &mut records, "1.2.0", "o", "other");
        assert!(!r.beta, "a different repo resets beta");

        // GitHub -> file also resets it.
        set_beta_addon(&dir, &mut records, ID, true).unwrap();
        let staged = stage_package(
            &dir,
            &pkg(ID, "1.3.0", &["cards.read"], &["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        let r = commit_staged(
            &dir,
            &mut records,
            &staged.token,
            &strs(&["cards.read"]),
            &strs(&["api.example.com"]),
            APP_VERSION,
        )
        .unwrap();
        assert!(!r.beta);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Stage + commit a package as a GitHub install of `owner`/`repo`.
    fn install_github(
        dir: &Path,
        records: &mut Vec<AddonRecord>,
        version: &str,
        owner: &str,
        repo: &str,
    ) -> AddonRecord {
        let source = AddonSource::Github {
            owner: owner.to_string(),
            repo: repo.to_string(),
            tag: format!("v{version}"),
        };
        let staged = stage_package_with_source(
            dir,
            &pkg(ID, version, &["cards.read"], &["api.example.com"]),
            APP_VERSION,
            &source,
        )
        .unwrap();
        commit_staged(
            dir,
            records,
            &staged.token,
            &strs(&["cards.read"]),
            &strs(&["api.example.com"]),
            APP_VERSION,
        )
        .unwrap()
    }

    #[test]
    fn auto_update_flag_rules() {
        let dir = temp_dir("flags");
        // A file install cannot turn auto_update on.
        let mut records = Vec::new();
        install(&dir, &mut records, "1.0.0");
        assert!(set_auto_update_addon(&dir, &mut records, ID, true).is_err());
        assert!(!get_record(&records, ID).auto_update);
        assert!(set_auto_update_addon(&dir, &mut records, ID, false).is_ok());

        // A GitHub install can.
        let mut records = vec![record_with(ID, "1.0.0", &[], &[])];
        records[0].auto_update = false;
        assert!(set_auto_update_addon(&dir, &mut records, ID, true).is_ok());
        assert!(get_record(&records, ID).auto_update);
        assert!(set_beta_addon(&dir, &mut records, ID, true).is_ok());
        assert!(get_record(&records, ID).beta);
        // Unknown ids error.
        assert!(set_auto_update_addon(&dir, &mut records, "com.example.nope", true).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
