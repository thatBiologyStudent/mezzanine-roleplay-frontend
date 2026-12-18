//! Per-addon key-value storage: `<app data>/addons/<id>/storage.json`.
//!
//! The file lives inside the addon's `<id>/` folder, next to the version dirs, so
//! `remove_addon` deletes it together with the addon's files. The protocol only
//! serves `<id>/<version>/…`, so storage is never web-readable. Writes are atomic
//! (temp file + rename, like registry.json) and serialised through a static lock.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::Value;
use tauri::State;

use super::registry::AddonRecord;
use super::{valid_id, AddonsState};

/// 50 MB per addon, serialised size of the whole map.
pub const STORAGE_QUOTA_BYTES: usize = 50 * 1024 * 1024;

/// Serialises storage writes so concurrent commands cannot lose updates.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

fn storage_path(addons_dir: &Path, id: &str) -> PathBuf {
    addons_dir.join(id).join("storage.json")
}

fn check_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 200 {
        return Err("Invalid storage key.".to_string());
    }
    Ok(())
}

fn ensure_installed(records: &[AddonRecord], id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("Unknown addon.".to_string());
    }
    if !records.iter().any(|r| r.id == id) {
        return Err("That addon is not installed.".to_string());
    }
    Ok(())
}

fn load(addons_dir: &Path, id: &str) -> Result<BTreeMap<String, Value>, String> {
    match fs::read(storage_path(addons_dir, id)) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "Addon storage is corrupt.".to_string())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("Could not read addon storage: {e}")),
    }
}

/// Atomic write with the quota check: temp file next to the target, then rename.
fn save(addons_dir: &Path, id: &str, map: &BTreeMap<String, Value>) -> Result<(), String> {
    let bytes = serde_json::to_vec(map).map_err(|e| e.to_string())?;
    if bytes.len() > STORAGE_QUOTA_BYTES {
        return Err("Addon storage is full (50 MB).".to_string());
    }
    let path = storage_path(addons_dir, id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not write addon storage: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &bytes).map_err(|e| format!("Could not write addon storage: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Could not write addon storage: {e}"))
}

pub fn storage_get(
    addons_dir: &Path,
    records: &[AddonRecord],
    id: &str,
    key: &str,
) -> Result<Option<Value>, String> {
    ensure_installed(records, id)?;
    check_key(key)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    Ok(load(addons_dir, id)?.get(key).cloned())
}

pub fn storage_set(
    addons_dir: &Path,
    records: &[AddonRecord],
    id: &str,
    key: &str,
    value: Value,
) -> Result<(), String> {
    ensure_installed(records, id)?;
    check_key(key)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut map = load(addons_dir, id)?;
    map.insert(key.to_string(), value);
    save(addons_dir, id, &map)
}

pub fn storage_remove(
    addons_dir: &Path,
    records: &[AddonRecord],
    id: &str,
    key: &str,
) -> Result<(), String> {
    ensure_installed(records, id)?;
    check_key(key)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut map = load(addons_dir, id)?;
    map.remove(key);
    save(addons_dir, id, &map)
}

pub fn storage_keys(
    addons_dir: &Path,
    records: &[AddonRecord],
    id: &str,
) -> Result<Vec<String>, String> {
    ensure_installed(records, id)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    Ok(load(addons_dir, id)?.keys().cloned().collect())
}

#[tauri::command]
pub fn addons_storage_get(
    id: String,
    key: String,
    state: State<'_, AddonsState>,
) -> Result<Option<Value>, String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    storage_get(&state.dir, &records, &id, &key)
}

#[tauri::command]
pub fn addons_storage_set(
    id: String,
    key: String,
    value: Value,
    state: State<'_, AddonsState>,
) -> Result<(), String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    storage_set(&state.dir, &records, &id, &key, value)
}

#[tauri::command]
pub fn addons_storage_remove(
    id: String,
    key: String,
    state: State<'_, AddonsState>,
) -> Result<(), String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    storage_remove(&state.dir, &records, &id, &key)
}

#[tauri::command]
pub fn addons_storage_keys(id: String, state: State<'_, AddonsState>) -> Result<Vec<String>, String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    storage_keys(&state.dir, &records, &id)
}

/// The serialised size of an addon's key-value storage (0 when absent).
pub fn storage_bytes(addons_dir: &Path, records: &[AddonRecord], id: &str) -> Result<u64, String> {
    ensure_installed(records, id)?;
    Ok(fs::metadata(storage_path(addons_dir, id)).map(|m| m.len()).unwrap_or(0))
}

/// Delete an addon's key-value storage file (Settings → Addons → Clear data).
pub fn storage_clear(addons_dir: &Path, records: &[AddonRecord], id: &str) -> Result<(), String> {
    ensure_installed(records, id)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = storage_path(addons_dir, id);
    if path.is_file() {
        fs::remove_file(&path).map_err(|e| format!("Could not clear addon storage: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::addons::registry::AddonSource;
    use serde_json::json;

    const ID: &str = "com.example.test";

    fn record(id: &str) -> AddonRecord {
        AddonRecord {
            id: id.to_string(),
            active_version: "1.0.0".to_string(),
            previous_version: None,
            source: AddonSource::File,
            enabled: true,
            granted_permissions: vec![],
            granted_network: vec![],
            installed_at: 0,
            updated_at: 0,
            auto_update: false,
            beta: false,
            last_checked: 0,
            pending_update: None,
            dev_manifest: None,
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mz-storage-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn round_trip_get_set_keys_remove() {
        let dir = temp_dir("roundtrip");
        let records = vec![record(ID)];
        assert_eq!(storage_get(&dir, &records, ID, "a").unwrap(), None);
        storage_set(&dir, &records, ID, "a", json!({"n": 1})).unwrap();
        storage_set(&dir, &records, ID, "b", json!("text")).unwrap();
        assert_eq!(storage_get(&dir, &records, ID, "a").unwrap(), Some(json!({"n": 1})));
        assert_eq!(storage_keys(&dir, &records, ID).unwrap(), vec!["a".to_string(), "b".to_string()]);
        storage_remove(&dir, &records, ID, "a").unwrap();
        assert_eq!(storage_get(&dir, &records, ID, "a").unwrap(), None);
        assert_eq!(storage_keys(&dir, &records, ID).unwrap(), vec!["b".to_string()]);
        // The file lives inside the addon's folder.
        assert!(dir.join(ID).join("storage.json").is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn quota_is_enforced() {
        let dir = temp_dir("quota");
        let records = vec![record(ID)];
        let big = Value::String("a".repeat(STORAGE_QUOTA_BYTES));
        let err = storage_set(&dir, &records, ID, "big", big).unwrap_err();
        assert!(err.contains("full"), "unexpected error: {err}");
        // Nothing was written.
        assert!(!dir.join(ID).join("storage.json").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_addon_deletes_storage() {
        let dir = temp_dir("remove");
        let mut records = vec![record(ID)];
        storage_set(&dir, &records, ID, "k", json!(1)).unwrap();
        assert!(dir.join(ID).join("storage.json").is_file());
        // remove_addon deletes the whole <id>/ folder, storage included.
        super::super::remove_addon(&dir, &mut records, ID).unwrap();
        assert!(!dir.join(ID).exists());
        assert!(records.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_id_and_uninstalled_are_rejected() {
        let dir = temp_dir("invalid");
        let records = vec![record(ID)];
        assert!(storage_get(&dir, &records, "../evil", "k").is_err());
        assert!(storage_get(&dir, &records, "com.example.other", "k").is_err());
        assert!(storage_set(&dir, &records, ID, "", json!(1)).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
