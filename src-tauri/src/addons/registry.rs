//! The addon registry: `<app_data_dir>/addons/registry.json`, a JSON array of
//! [`AddonRecord`]s. The protocol handler and the app commands read the same state,
//! guarded by a `Mutex` in [`super::AddonsState`].

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use super::manifest::{parse_semver, semver_cmp, Manifest};

/// Where an addon came from. Serialized as `{"kind":"file"}`,
/// `{"kind":"github","owner":"o","repo":"r","tag":"v1.0.0"}` or
/// `{"kind":"dev","url":"http://localhost:5173"}`.
/// `owner`/`tag` default so records written by earlier builds still load.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AddonSource {
    File,
    Github {
        #[serde(default)]
        owner: String,
        repo: String,
        #[serde(default)]
        tag: String,
    },
    Dev {
        url: String,
    },
}

/// An update waiting for the user's consent. Serialized with camelCase fields
/// (newPermissions/newNetwork) both in registry.json and over IPC, so the TS side
/// has one shape; the record around it keeps snake_case.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingUpdate {
    pub version: String,
    #[serde(default)]
    pub new_permissions: Vec<String>,
    #[serde(default)]
    pub new_network: Vec<String>,
    #[serde(default)]
    pub new_slots: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AddonRecord {
    pub id: String,
    pub active_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_version: Option<String>,
    pub source: AddonSource,
    pub enabled: bool,
    #[serde(default)]
    pub granted_permissions: Vec<String>,
    #[serde(default)]
    pub granted_network: Vec<String>,
    /// Unix milliseconds.
    pub installed_at: u64,
    /// Unix milliseconds.
    pub updated_at: u64,
    /// Default true (GitHub installs update automatically); file installs set false.
    #[serde(default = "default_auto_update")]
    pub auto_update: bool,
    /// Also offer pre-releases when checking for updates (GitHub installs only).
    #[serde(default)]
    pub beta: bool,
    /// Unix milliseconds of the last update check; 0 = never checked.
    #[serde(default)]
    pub last_checked: u64,
    /// An update that needs the user's consent, kept so the UI can show it after a restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_update: Option<PendingUpdate>,
    /// Developer-mode records carry their validated manifest here: they have no
    /// files on disk, so `record_to_info` cannot read it from a version dir.
    /// Registries written before this field existed still load (default None).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dev_manifest: Option<Manifest>,
}

fn default_auto_update() -> bool {
    true
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn registry_path(addons_dir: &Path) -> PathBuf {
    addons_dir.join("registry.json")
}

pub fn version_dir(addons_dir: &Path, id: &str, version: &str) -> PathBuf {
    addons_dir.join(id).join(version)
}

/// Load the registry. A missing file means no addons yet.
pub fn load(addons_dir: &Path) -> Result<Vec<AddonRecord>, String> {
    match fs::read(registry_path(addons_dir)) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|e| format!("registry.json is corrupt: {e}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Could not read the addon registry: {e}")),
    }
}

/// Save with a write-to-temp-then-rename, so a crash never leaves a half-written file.
pub fn save(addons_dir: &Path, records: &[AddonRecord]) -> Result<(), String> {
    fs::create_dir_all(addons_dir)
        .map_err(|e| format!("Could not create the addons folder: {e}"))?;
    let bytes =
        serde_json::to_vec_pretty(records).map_err(|e| format!("Could not serialize the registry: {e}"))?;
    let tmp = addons_dir.join(".registry.json.tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("Could not write the registry: {e}"))?;
    fs::rename(&tmp, registry_path(addons_dir))
        .map_err(|e| format!("Could not save the registry: {e}"))?;
    Ok(())
}

/// Same install identity: same kind and same repo (GitHub) or URL (dev). The
/// release tag may move without changing the identity.
fn same_source_identity(a: &AddonSource, b: &AddonSource) -> bool {
    match (a, b) {
        (AddonSource::File, AddonSource::File) => true,
        (
            AddonSource::Github { owner: o1, repo: r1, .. },
            AddonSource::Github { owner: o2, repo: r2, .. },
        ) => o1 == o2 && r1 == r2,
        (AddonSource::Dev { url: u1 }, AddonSource::Dev { url: u2 }) => u1 == u2,
        _ => false,
    }
}

/// Insert a new record or update an existing one after an install.
/// On update, the old active version becomes `previous_version` — except on a
/// same-version reinstall, where the existing previous_version is kept. After any
/// upsert the invariant holds: previous != active (re-installing the previous
/// version makes the old active the new previous).
/// `installed_at`, `enabled` and `last_checked` are preserved. `auto_update` follows
/// the source: a GitHub install updates automatically unless the same repo was
/// already installed (a rollback's pause survives a manual reinstall of that repo);
/// file and dev installs never auto-update. `beta` resets when the install identity
/// changes, otherwise the stored flag stays. A `pending_update` survives unless the
/// committed version is that or a later one.
pub fn upsert(records: &mut Vec<AddonRecord>, record: AddonRecord) {
    match records.iter_mut().find(|r| r.id == record.id) {
        Some(existing) => {
            let old_active = existing.active_version.clone();
            let mut updated = record;
            if updated.active_version == old_active {
                updated.previous_version = existing.previous_version.clone();
            } else {
                updated.previous_version = Some(old_active);
            }
            updated.installed_at = existing.installed_at;
            updated.enabled = existing.enabled;
            updated.auto_update = match (&updated.source, &existing.source) {
                (
                    AddonSource::Github { owner, repo, .. },
                    AddonSource::Github { owner: o, repo: r, .. },
                ) if owner == o && repo == r => existing.auto_update,
                (AddonSource::Github { .. }, _) => true,
                _ => false,
            };
            updated.beta = if same_source_identity(&existing.source, &updated.source) {
                existing.beta
            } else {
                false
            };
            updated.last_checked = existing.last_checked;
            if let Some(pending) = &existing.pending_update {
                let clears = match (
                    parse_semver(&updated.active_version),
                    parse_semver(&pending.version),
                ) {
                    (Some(a), Some(p)) => semver_cmp(&a, &p) != std::cmp::Ordering::Less,
                    _ => true,
                };
                if !clears {
                    updated.pending_update = Some(pending.clone());
                }
            }
            *existing = updated;
        }
        None => records.push(record),
    }
}

/// Swap active and previous version and pause automatic updates.
pub fn rollback_record(record: &mut AddonRecord) -> Result<(), String> {
    let previous = record
        .previous_version
        .take()
        .ok_or_else(|| "No previous version to roll back to.".to_string())?;
    let old_active = std::mem::replace(&mut record.active_version, previous);
    record.previous_version = Some(old_active);
    record.auto_update = false;
    Ok(())
}

/// Delete version folders that are neither the active nor the previous version.
pub fn prune_version_dirs(addons_dir: &Path, record: &AddonRecord) {
    let id_dir = addons_dir.join(&record.id);
    let Ok(entries) = fs::read_dir(&id_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let keep = name == record.active_version
            || record.previous_version.as_deref() == Some(name.as_ref());
        if !keep && entry.path().is_dir() {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, active: &str, previous: Option<&str>) -> AddonRecord {
        AddonRecord {
            id: id.to_string(),
            active_version: active.to_string(),
            previous_version: previous.map(str::to_string),
            source: AddonSource::Github {
                owner: "owner".to_string(),
                repo: "repo".to_string(),
                tag: format!("v{active}"),
            },
            enabled: true,
            granted_permissions: vec!["cards.read".to_string()],
            granted_network: vec!["api.example.com".to_string()],
            installed_at: 1000,
            updated_at: 1000,
            auto_update: true,
            beta: false,
            last_checked: 0,
            pending_update: None,
            dev_manifest: None,
        }
    }

    #[test]
    fn source_serializes_with_kind_tag() {
        let file = serde_json::to_value(AddonSource::File).unwrap();
        assert_eq!(file, serde_json::json!({ "kind": "file" }));
        let github = serde_json::to_value(AddonSource::Github {
            owner: "o".to_string(),
            repo: "r".to_string(),
            tag: "v1.0.0".to_string(),
        })
        .unwrap();
        assert_eq!(
            github,
            serde_json::json!({ "kind": "github", "owner": "o", "repo": "r", "tag": "v1.0.0" })
        );
        let dev = serde_json::to_value(AddonSource::Dev {
            url: "http://localhost:5173".to_string(),
        })
        .unwrap();
        assert_eq!(
            dev,
            serde_json::json!({ "kind": "dev", "url": "http://localhost:5173" })
        );
    }

    #[test]
    fn registry_json_without_dev_manifest_still_loads() {
        // Registries written before dev_manifest existed keep loading (default None),
        // and a record without it does not serialize the field back out.
        let json = r#"{
            "id": "com.example.dev",
            "active_version": "0.1.0",
            "source": { "kind": "dev", "url": "http://localhost:5173" },
            "enabled": true,
            "granted_permissions": ["cards.read"],
            "granted_network": [],
            "installed_at": 1,
            "updated_at": 1
        }"#;
        let record: AddonRecord = serde_json::from_str(json).unwrap();
        assert!(record.dev_manifest.is_none());
        assert!(record.auto_update); // serde default when the field is absent
        let value = serde_json::to_value(&record).unwrap();
        assert!(value.get("dev_manifest").is_none());
    }

    #[test]
    fn old_github_source_shape_still_loads() {
        // Records written before owner/tag existed keep loading (with empty owner/tag).
        let json = r#"{"kind":"github","repo":"o/r"}"#;
        let source: AddonSource = serde_json::from_str(json).unwrap();
        match source {
            AddonSource::Github { owner, repo, tag } => {
                assert_eq!(owner, "");
                assert_eq!(repo, "o/r");
                assert_eq!(tag, "");
            }
            other => panic!("expected github, got {other:?}"),
        }
    }

    #[test]
    fn upsert_rotates_previous_version() {
        let mut records = vec![record("com.example.a", "1.0.0", None)];
        let mut update = record("com.example.a", "1.1.0", None);
        update.installed_at = 9999;
        update.auto_update = false;
        upsert(&mut records, update);
        let r = &records[0];
        assert_eq!(r.active_version, "1.1.0");
        assert_eq!(r.previous_version.as_deref(), Some("1.0.0"));
        // installed_at and auto_update are preserved from the existing record.
        assert_eq!(r.installed_at, 1000);
        assert!(r.auto_update);
        assert_eq!(records.len(), 1);
    }

    #[test]
    fn rollback_swaps_and_pauses_updates() {
        let mut r = record("com.example.a", "1.1.0", Some("1.0.0"));
        rollback_record(&mut r).unwrap();
        assert_eq!(r.active_version, "1.0.0");
        assert_eq!(r.previous_version.as_deref(), Some("1.1.0"));
        assert!(!r.auto_update);
    }

    #[test]
    fn rollback_without_previous_is_an_error() {
        let mut r = record("com.example.a", "1.0.0", None);
        assert!(rollback_record(&mut r).is_err());
    }

    #[test]
    fn save_and_load_roundtrip() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mz-registry-test-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();

        // Missing file loads as empty.
        assert!(load(&dir).unwrap().is_empty());

        let records = vec![record("com.example.a", "1.0.0", None)];
        save(&dir, &records).unwrap();
        let loaded = load(&dir).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].id, "com.example.a");
        assert_eq!(loaded[0].active_version, "1.0.0");
        assert!(loaded[0].auto_update);
        // No temp file is left behind.
        assert!(!dir.join(".registry.json.tmp").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn auto_update_defaults_true_when_missing() {
        let json = r#"[{"id":"a.b","active_version":"1.0.0","source":{"kind":"file"},"enabled":true,"installed_at":1,"updated_at":1}]"#;
        let records: Vec<AddonRecord> = serde_json::from_str(json).unwrap();
        assert!(records[0].auto_update);
        assert!(records[0].previous_version.is_none());
    }

    #[test]
    fn prune_keeps_active_and_previous() {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mz-prune-test-{}-{nanos}", std::process::id()));
        let id_dir = dir.join("com.example.a");
        for v in ["0.9.0", "1.0.0", "1.1.0"] {
            fs::create_dir_all(id_dir.join(v)).unwrap();
        }
        let r = record("com.example.a", "1.1.0", Some("1.0.0"));
        prune_version_dirs(&dir, &r);
        assert!(!id_dir.join("0.9.0").exists());
        assert!(id_dir.join("1.0.0").exists());
        assert!(id_dir.join("1.1.0").exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn upsert_preserves_beta_and_last_checked() {
        let mut records = vec![record("com.example.a", "1.0.0", None)];
        records[0].beta = true;
        records[0].last_checked = 4242;
        let mut update = record("com.example.a", "1.1.0", None);
        update.beta = false;
        update.last_checked = 0;
        upsert(&mut records, update);
        assert!(records[0].beta);
        assert_eq!(records[0].last_checked, 4242);
    }

    #[test]
    fn pending_update_survives_older_commits_and_clears_on_that_or_later() {
        let pending = || {
            Some(PendingUpdate {
                version: "2.0.0".to_string(),
                new_permissions: vec!["llm.chat".to_string()],
                new_network: vec![],
                new_slots: vec![],
            })
        };
        // Committing an older version keeps the pending update.
        let mut records = vec![record("com.example.a", "1.0.0", None)];
        records[0].pending_update = pending();
        upsert(&mut records, record("com.example.a", "1.5.0", None));
        assert_eq!(records[0].pending_update.as_ref().unwrap().version, "2.0.0");
        // Committing that version clears it.
        upsert(&mut records, record("com.example.a", "2.0.0", None));
        assert!(records[0].pending_update.is_none());
        // And a later version clears it too.
        let mut records = vec![record("com.example.a", "1.0.0", None)];
        records[0].pending_update = pending();
        upsert(&mut records, record("com.example.a", "2.1.0", None));
        assert!(records[0].pending_update.is_none());
    }

    #[test]
    fn pending_update_without_new_slots_still_loads() {
        // Registries written before new_slots existed keep loading (default empty).
        let json = r#"{
            "version": "2.0.0",
            "newPermissions": ["llm.chat"],
            "newNetwork": []
        }"#;
        let pending: PendingUpdate = serde_json::from_str(json).unwrap();
        assert!(pending.new_slots.is_empty());
        let value = serde_json::to_value(&pending).unwrap();
        assert_eq!(value["newSlots"], serde_json::json!([]));
    }

}
