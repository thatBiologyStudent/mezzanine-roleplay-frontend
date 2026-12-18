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

pub mod install;
pub mod manifest;
pub mod protocol;
pub mod registry;
pub mod storage;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State};

use manifest::{Manifest, PermissionDiff};
use registry::{AddonRecord, AddonSource};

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
    /// None when the active version's manifest cannot be read.
    pub manifest: Option<Manifest>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResult {
    pub token: String,
    pub manifest: Manifest,
    pub existing: Option<AddonInfo>,
    pub diff: Option<PermissionDiff>,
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
    let manifest = read_manifest(&registry::version_dir(dir, &record.id, &record.active_version));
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
/// A future GitHub staging command writes `Github { repo }` there instead.
pub fn stage_package(
    addons_dir: &Path,
    bytes: &[u8],
    app_version: &str,
) -> Result<StagedInspect, String> {
    let manifest = install::inspect(bytes)?;
    manifest.validate(app_version)?;

    let token = new_token();
    let staging = addons_dir.join(".staging").join(&token);
    fs::create_dir_all(&staging).map_err(|e| format!("Could not stage the addon: {e}"))?;
    fs::write(staging.join("addon.mzaddon"), bytes)
        .map_err(|e| format!("Could not stage the addon: {e}"))?;
    let source = serde_json::to_string(&AddonSource::File).map_err(|e| e.to_string())?;
    fs::write(staging.join("source.json"), source)
        .map_err(|e| format!("Could not stage the addon: {e}"))?;
    Ok(StagedInspect { token, manifest })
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

    let records = lock_records(&state);
    let existing_record = records
        .iter()
        .find(|r| r.id == staged.manifest.id)
        .cloned();
    let existing = existing_record
        .as_ref()
        .map(|r| record_to_info(&state.dir, r));
    let diff = existing_record
        .as_ref()
        .and_then(|r| {
            read_manifest(&registry::version_dir(&state.dir, &r.id, &r.active_version))
        })
        .map(|old| manifest::permission_diff(&old, &staged.manifest));
    Ok(InspectResult {
        token: staged.token,
        manifest: staged.manifest,
        existing,
        diff,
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
}
