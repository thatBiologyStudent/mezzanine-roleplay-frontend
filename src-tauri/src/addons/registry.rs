//! The addon registry: `<app_data_dir>/addons/registry.json`, a JSON array of
//! [`AddonRecord`]s. The protocol handler and the app commands read the same state,
//! guarded by a `Mutex` in [`super::AddonsState`].

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Where an addon came from. Serialized as `{"kind":"file"}` or
/// `{"kind":"github","repo":"owner/name"}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AddonSource {
    File,
    Github { repo: String },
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

/// Insert a new record or update an existing one after an install.
/// On update, the old active version becomes `previous_version` — except on a
/// same-version reinstall, where the existing previous_version is kept. After any
/// upsert the invariant holds: previous != active (re-installing the previous
/// version makes the old active the new previous).
/// `installed_at`, `enabled` and `auto_update` are preserved (a rollback's pause stays
/// paused).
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
            updated.auto_update = existing.auto_update;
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
                repo: "owner/repo".to_string(),
            },
            enabled: true,
            granted_permissions: vec!["cards.read".to_string()],
            granted_network: vec!["api.example.com".to_string()],
            installed_at: 1000,
            updated_at: 1000,
            auto_update: true,
        }
    }

    #[test]
    fn source_serializes_with_kind_tag() {
        let file = serde_json::to_value(AddonSource::File).unwrap();
        assert_eq!(file, serde_json::json!({ "kind": "file" }));
        let github = serde_json::to_value(AddonSource::Github {
            repo: "o/r".to_string(),
        })
        .unwrap();
        assert_eq!(github, serde_json::json!({ "kind": "github", "repo": "o/r" }));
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
}
