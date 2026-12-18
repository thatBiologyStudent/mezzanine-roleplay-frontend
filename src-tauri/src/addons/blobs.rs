//! Per-addon blob store: `<app data>/addons/<id>/blobs/` — large binary data
//! (Phase 7c), next to the addon's `storage.json` and inside the `<id>/` folder,
//! so `remove_addon` deletes it together with everything else.
//!
//! Each blob is a file named by the SHA-256 hex of its key (keys never become
//! paths), with an `index.json` mapping key → file/mime/size/updatedAt. Writes
//! are atomic (temp file + rename, like storage.rs and registry.json) and
//! serialised through a static lock. Keys are validated here too: this is the
//! security boundary, the TS handler only pre-checks.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::State;

use super::registry::AddonRecord;
use super::{valid_id, AddonsState};

/// 2 GB per addon, summed over the index.
pub const BLOB_QUOTA_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 50 MB per blob.
pub const MAX_BLOB_BYTES: u64 = 50 * 1024 * 1024;

/// Serialises blob writes so concurrent commands cannot lose updates.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize, Deserialize)]
struct IndexEntry {
    file: String,
    mime: String,
    size: u64,
    updated_at: u64,
}

/// Public blob metadata (no file name crosses the bridge).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlobMeta {
    pub key: String,
    pub size: u64,
    pub mime: String,
    pub updated_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlobGetResult {
    pub mime: String,
    pub size: u64,
    pub updated_at: u64,
    pub data_base64: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlobUsage {
    pub used: u64,
    pub quota: u64,
}

fn blobs_dir(addons_dir: &Path, id: &str) -> PathBuf {
    addons_dir.join(id).join("blobs")
}

fn index_path(addons_dir: &Path, id: &str) -> PathBuf {
    blobs_dir(addons_dir, id).join("index.json")
}

/// Blob keys: 1–200 chars of [A-Za-z0-9._/-], no "..", no leading "/".
/// (Files are named by hash, so a key can never escape the directory; this
/// keeps the rules identical to the TS handler and the docs.)
pub fn check_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 200 {
        return Err("Invalid blob key.".to_string());
    }
    if key.starts_with('/') || key.contains("..") {
        return Err("Invalid blob key.".to_string());
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '/' || c == '-')
    {
        return Err("Invalid blob key.".to_string());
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

/// The file name for a key: the SHA-256 hex of the key (first 32 chars).
fn file_name_for(key: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(key.as_bytes());
    digest.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn load_index(addons_dir: &Path, id: &str) -> Result<BTreeMap<String, IndexEntry>, String> {
    match fs::read(index_path(addons_dir, id)) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "Addon blob index is corrupt.".to_string())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("Could not read the addon blob index: {e}")),
    }
}

/// Atomic write: temp file next to the target, then rename.
fn save_index(addons_dir: &Path, id: &str, index: &BTreeMap<String, IndexEntry>) -> Result<(), String> {
    let bytes = serde_json::to_vec(index).map_err(|e| e.to_string())?;
    let path = index_path(addons_dir, id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not write the addon blob index: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &bytes).map_err(|e| format!("Could not write the addon blob index: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Could not write the addon blob index: {e}"))
}

fn used_bytes(index: &BTreeMap<String, IndexEntry>) -> u64 {
    index.values().map(|e| e.size).sum()
}

pub fn blobs_put(
    addons_dir: &Path,
    records: &[AddonRecord],
    id: &str,
    key: &str,
    mime: &str,
    data_base64: &str,
) -> Result<u64, String> {
    ensure_installed(records, id)?;
    check_key(key)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64)
        .map_err(|_| "Invalid blob data.".to_string())?;
    let size = bytes.len() as u64;
    if size > MAX_BLOB_BYTES {
        return Err("That file is too large (max 50 MB per blob).".to_string());
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut index = load_index(addons_dir, id)?;
    let previous = index.get(key).map(|e| e.size).unwrap_or(0);
    if used_bytes(&index) - previous + size > BLOB_QUOTA_BYTES {
        return Err("Addon file storage is full (2 GB).".to_string());
    }
    let dir = blobs_dir(addons_dir, id);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not write the addon blob: {e}"))?;
    let file = file_name_for(key);
    let path = dir.join(&file);
    let tmp = dir.join(format!("{file}.tmp"));
    fs::write(&tmp, &bytes).map_err(|e| format!("Could not write the addon blob: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Could not write the addon blob: {e}"))?;
    index.insert(
        key.to_string(),
        IndexEntry {
            file,
            mime: mime.to_string(),
            size,
            updated_at: super::registry::now_ms(),
        },
    );
    save_index(addons_dir, id, &index)?;
    Ok(size)
}

pub fn blobs_get(
    addons_dir: &Path,
    records: &[AddonRecord],
    id: &str,
    key: &str,
) -> Result<Option<BlobGetResult>, String> {
    ensure_installed(records, id)?;
    check_key(key)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let index = load_index(addons_dir, id)?;
    let Some(entry) = index.get(key) else {
        return Ok(None);
    };
    let bytes = fs::read(blobs_dir(addons_dir, id).join(&entry.file))
        .map_err(|_| "Addon blob data is missing.".to_string())?;
    Ok(Some(BlobGetResult {
        mime: entry.mime.clone(),
        size: entry.size,
        updated_at: entry.updated_at,
        data_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
    }))
}

pub fn blobs_remove(addons_dir: &Path, records: &[AddonRecord], id: &str, key: &str) -> Result<(), String> {
    ensure_installed(records, id)?;
    check_key(key)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut index = load_index(addons_dir, id)?;
    if let Some(entry) = index.remove(key) {
        let _ = fs::remove_file(blobs_dir(addons_dir, id).join(&entry.file));
        save_index(addons_dir, id, &index)?;
    }
    Ok(())
}

pub fn blobs_list(
    addons_dir: &Path,
    records: &[AddonRecord],
    id: &str,
    prefix: Option<&str>,
) -> Result<Vec<BlobMeta>, String> {
    ensure_installed(records, id)?;
    if let Some(p) = prefix {
        check_key(p)?;
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let index = load_index(addons_dir, id)?;
    Ok(index
        .iter()
        .filter(|(k, _)| prefix.map(|p| k.starts_with(p)).unwrap_or(true))
        .map(|(k, e)| BlobMeta {
            key: k.clone(),
            size: e.size,
            mime: e.mime.clone(),
            updated_at: e.updated_at,
        })
        .collect())
}

pub fn blobs_usage(addons_dir: &Path, records: &[AddonRecord], id: &str) -> Result<BlobUsage, String> {
    ensure_installed(records, id)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let index = load_index(addons_dir, id)?;
    Ok(BlobUsage {
        used: used_bytes(&index),
        quota: BLOB_QUOTA_BYTES,
    })
}

/// Delete every blob of an addon (the index and the files). Used by Clear data.
pub fn blobs_clear(addons_dir: &Path, records: &[AddonRecord], id: &str) -> Result<(), String> {
    ensure_installed(records, id)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let dir = blobs_dir(addons_dir, id);
    if dir.is_dir() {
        fs::remove_dir_all(&dir).map_err(|e| format!("Could not clear the addon blobs: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn addons_blobs_put(
    id: String,
    key: String,
    mime: String,
    data_base64: String,
    state: State<'_, AddonsState>,
) -> Result<u64, String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    blobs_put(&state.dir, &records, &id, &key, &mime, &data_base64)
}

#[tauri::command]
pub fn addons_blobs_get(
    id: String,
    key: String,
    state: State<'_, AddonsState>,
) -> Result<Option<BlobGetResult>, String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    blobs_get(&state.dir, &records, &id, &key)
}

#[tauri::command]
pub fn addons_blobs_remove(id: String, key: String, state: State<'_, AddonsState>) -> Result<(), String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    blobs_remove(&state.dir, &records, &id, &key)
}

#[tauri::command]
pub fn addons_blobs_list(
    id: String,
    prefix: Option<String>,
    state: State<'_, AddonsState>,
) -> Result<Vec<BlobMeta>, String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    blobs_list(&state.dir, &records, &id, prefix.as_deref())
}

#[tauri::command]
pub fn addons_blobs_usage(id: String, state: State<'_, AddonsState>) -> Result<BlobUsage, String> {
    let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
    blobs_usage(&state.dir, &records, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::addons::registry::AddonSource;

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
        let dir = std::env::temp_dir().join(format!("mz-blobs-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    #[test]
    fn key_validation_rejects_traversal_and_bad_chars() {
        assert!(check_key("a").is_ok());
        assert!(check_key("dir/sub/file-1.png").is_ok());
        assert!(check_key("").is_err());
        assert!(check_key(&"a".repeat(201)).is_err());
        assert!(check_key("../evil").is_err());
        assert!(check_key("a/../../evil").is_err());
        assert!(check_key("/abs").is_err());
        assert!(check_key("a\\b").is_err());
        assert!(check_key("a b").is_err());
        assert!(check_key("a:b").is_err());
    }

    #[test]
    fn put_get_list_remove_round_trip() {
        let dir = temp_dir("roundtrip");
        let records = vec![record(ID)];
        let size = blobs_put(&dir, &records, ID, "img/one.png", "image/png", &b64(b"hello")).unwrap();
        assert_eq!(size, 5);
        blobs_put(&dir, &records, ID, "img/two.png", "image/png", &b64(b"world!")).unwrap();
        blobs_put(&dir, &records, ID, "other.txt", "text/plain", &b64(b"text")).unwrap();

        let got = blobs_get(&dir, &records, ID, "img/one.png").unwrap().unwrap();
        assert_eq!(got.mime, "image/png");
        assert_eq!(got.size, 5);
        assert_eq!(
            base64::engine::general_purpose::STANDARD.decode(&got.data_base64).unwrap(),
            b"hello"
        );
        assert!(blobs_get(&dir, &records, ID, "nope").unwrap().is_none());

        let all = blobs_list(&dir, &records, ID, None).unwrap();
        assert_eq!(all.len(), 3);
        let prefixed = blobs_list(&dir, &records, ID, Some("img/")).unwrap();
        assert_eq!(prefixed.len(), 2);
        assert!(prefixed.iter().all(|m| m.key.starts_with("img/")));

        let usage = blobs_usage(&dir, &records, ID).unwrap();
        assert_eq!(usage.used, 5 + 6 + 4);
        assert_eq!(usage.quota, BLOB_QUOTA_BYTES);

        blobs_remove(&dir, &records, ID, "img/one.png").unwrap();
        assert!(blobs_get(&dir, &records, ID, "img/one.png").unwrap().is_none());
        assert_eq!(blobs_list(&dir, &records, ID, None).unwrap().len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn index_persists_across_loads() {
        let dir = temp_dir("persist");
        let records = vec![record(ID)];
        blobs_put(&dir, &records, ID, "k", "text/plain", &b64(b"v")).unwrap();
        // A fresh load (no cache) sees the same entry.
        let index = load_index(&dir, ID).unwrap();
        assert_eq!(index.get("k").unwrap().size, 1);
        assert!(dir.join(ID).join("blobs").join("index.json").is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn per_blob_size_cap_is_enforced() {
        let dir = temp_dir("sizecap");
        let records = vec![record(ID)];
        let big = vec![0u8; (MAX_BLOB_BYTES + 1) as usize];
        let err = blobs_put(&dir, &records, ID, "big", "application/octet-stream", &b64(&big)).unwrap_err();
        assert!(err.contains("too large"), "unexpected error: {err}");
        assert!(blobs_list(&dir, &records, ID, None).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn quota_is_enforced() {
        let dir = temp_dir("quota");
        let records = vec![record(ID)];
        // Fill most of the quota with one blob just under the per-blob cap, then
        // check a second put that would cross 2 GB is refused. To keep the test
        // fast, craft an almost-full index instead of writing 2 GB.
        let near_quota = BLOB_QUOTA_BYTES - 512;
        // Simulate an almost-full index without writing 2 GB: craft the index.
        let dir_id = dir.join(ID).join("blobs");
        fs::create_dir_all(&dir_id).unwrap();
        let entry = IndexEntry {
            file: "x".to_string(),
            mime: "application/octet-stream".to_string(),
            size: near_quota,
            updated_at: 0,
        };
        let mut index = BTreeMap::new();
        index.insert("old".to_string(), entry);
        save_index(&dir, ID, &index).unwrap();

        let err = blobs_put(&dir, &records, ID, "new", "application/octet-stream", &b64(&vec![0u8; 1024])).unwrap_err();
        assert!(err.contains("full (2 GB)"), "unexpected error: {err}");
        // Replacing the big blob with a small one fits (old size is subtracted).
        blobs_put(&dir, &records, ID, "old", "application/octet-stream", &b64(b"small")).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_addon_deletes_blobs() {
        let dir = temp_dir("remove");
        let mut records = vec![record(ID)];
        blobs_put(&dir, &records, ID, "k", "text/plain", &b64(b"v")).unwrap();
        assert!(dir.join(ID).join("blobs").is_dir());
        // remove_addon deletes the whole <id>/ folder, blobs included.
        super::super::remove_addon(&dir, &mut records, ID).unwrap();
        assert!(!dir.join(ID).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_id_and_uninstalled_are_rejected() {
        let dir = temp_dir("invalid");
        let records = vec![record(ID)];
        assert!(blobs_get(&dir, &records, "../evil", "k").is_err());
        assert!(blobs_get(&dir, &records, "com.example.other", "k").is_err());
        assert!(blobs_put(&dir, &records, ID, "", "text/plain", &b64(b"v")).is_err());
        assert!(blobs_put(&dir, &records, ID, "../evil", "text/plain", &b64(b"v")).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_removes_everything() {
        let dir = temp_dir("clear");
        let records = vec![record(ID)];
        blobs_put(&dir, &records, ID, "k", "text/plain", &b64(b"v")).unwrap();
        blobs_clear(&dir, &records, ID).unwrap();
        assert!(!dir.join(ID).join("blobs").exists());
        assert_eq!(blobs_usage(&dir, &records, ID).unwrap().used, 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
