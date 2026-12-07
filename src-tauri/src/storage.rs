//! Where the app keeps its data (the WebView2 profile with IndexedDB) on desktop.
//!
//! The chosen folder lives in `<app config dir>/storage.json`. It has to be known before the
//! window is created, so a change is saved as a pending move and done on the next start,
//! before the webview opens and locks the files.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// The folder WebView2 creates inside the data directory.
const PROFILE: &str = "EBWebView";

#[derive(Default, Serialize, Deserialize)]
struct StorageConfig {
  /// Custom data folder; None = the default one.
  dir: Option<String>,
  /// Set by a change: move the data from the current folder to `dir` on the next start.
  pending_from: Option<String>,
  /// The last move's error, shown once in Settings.
  last_error: Option<String>,
}

#[derive(Serialize)]
pub struct StorageInfo {
  current: String,
  default_dir: String,
  custom: bool,
  supported: bool,
  size_bytes: u64,
  last_error: Option<String>,
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
  app.path().app_config_dir().ok().map(|d| d.join("storage.json"))
}

fn read_config(app: &AppHandle) -> StorageConfig {
  config_path(app)
    .and_then(|p| fs::read_to_string(p).ok())
    // A file saved by hand in an editor may start with a BOM, which serde_json rejects.
    .and_then(|s| serde_json::from_str(s.trim_start_matches('\u{feff}')).ok())
    .unwrap_or_default()
}

fn write_config(app: &AppHandle, cfg: &StorageConfig) -> Result<(), String> {
  let path = config_path(app).ok_or("No config folder")?;
  if let Some(parent) = path.parent() {
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  fs::write(&path, serde_json::to_string_pretty(cfg).unwrap()).map_err(|e| e.to_string())
}

fn default_dir(app: &AppHandle) -> PathBuf {
  app.path().app_local_data_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn current_dir(app: &AppHandle, cfg: &StorageConfig) -> PathBuf {
  cfg.dir.as_ref().map(PathBuf::from).unwrap_or_else(|| default_dir(app))
}

fn dir_stats(path: &Path) -> (u64, u64) {
  let mut files = 0;
  let mut bytes = 0;
  if let Ok(entries) = fs::read_dir(path) {
    for entry in entries.flatten() {
      let p = entry.path();
      match entry.metadata() {
        Ok(m) if m.is_dir() => {
          let (f, b) = dir_stats(&p);
          files += f;
          bytes += b;
        }
        Ok(m) => {
          files += 1;
          bytes += m.len();
        }
        Err(_) => {}
      }
    }
  }
  (files, bytes)
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
  fs::create_dir_all(to)?;
  for entry in fs::read_dir(from)? {
    let entry = entry?;
    let target = to.join(entry.file_name());
    if entry.file_type()?.is_dir() {
      copy_dir(&entry.path(), &target)?;
    } else {
      fs::copy(entry.path(), &target)?;
    }
  }
  Ok(())
}

/// Copy the profile, check it, then delete the old one. Retries while the previous
/// instance's webview is still letting go of its files.
fn move_profile(from: &Path, to: &Path) -> Result<(), String> {
  let src = from.join(PROFILE);
  let dst = to.join(PROFILE);
  if !src.exists() {
    return Ok(()); // nothing stored yet
  }
  if dst.exists() {
    return Err(format!("{} already holds Mezzanine data", to.display()));
  }
  let mut last = String::new();
  for _ in 0..20 {
    match copy_dir(&src, &dst) {
      Ok(()) => {
        if dir_stats(&src) == dir_stats(&dst) {
          // The copy is complete; the old profile can go. A failure here only costs space.
          let _ = fs::remove_dir_all(&src);
          return Ok(());
        }
        last = "the copy does not match the original".into();
      }
      Err(e) => last = e.to_string(),
    }
    let _ = fs::remove_dir_all(&dst);
    std::thread::sleep(std::time::Duration::from_millis(500));
  }
  Err(format!("Could not move the data: {last}"))
}

/// The app id before the rename. Its folders hold the data of installs from before then.
#[cfg(desktop)]
const OLD_IDENTIFIER: &str = "com.foliorp.app";

/// First start after the app id changed: bring over the storage setting and, when the data
/// lives in the default folder, the data itself. Done before anything else touches either.
#[cfg(desktop)]
fn migrate_from_old_identifier(app: &AppHandle) {
  let sibling = |dir: tauri::Result<PathBuf>| dir.ok().and_then(|d| d.parent().map(|p| p.join(OLD_IDENTIFIER)));
  if let (Some(new_cfg), Some(old_dir)) = (config_path(app), sibling(app.path().app_config_dir())) {
    let old_cfg = old_dir.join("storage.json");
    if !new_cfg.exists() && old_cfg.exists() {
      if let Some(parent) = new_cfg.parent() {
        let _ = fs::create_dir_all(parent);
      }
      let _ = fs::copy(&old_cfg, &new_cfg);
    }
  }
  let cfg = read_config(app);
  if cfg.dir.is_some() || cfg.pending_from.is_some() {
    return; // a chosen folder is an absolute path and keeps working
  }
  let new_default = default_dir(app);
  if new_default.join(PROFILE).exists() {
    return;
  }
  if let Some(old_local) = sibling(app.path().app_local_data_dir()) {
    if old_local.join(PROFILE).exists() {
      let _ = fs::create_dir_all(&new_default);
      if let Err(e) = move_profile(&old_local, &new_default) {
        let mut cfg = cfg;
        cfg.last_error = Some(format!("Could not bring over the data from {}: {e}", old_local.display()));
        let _ = write_config(app, &cfg);
      }
    }
  }
}

/// Called at startup before the window exists: finish a pending move. Returns the custom
/// data folder, or None for the default (left to Tauri).
pub fn prepare(app: &AppHandle) -> Option<PathBuf> {
  #[cfg(desktop)]
  migrate_from_old_identifier(app);
  let mut cfg = read_config(app);
  if let Some(from) = cfg.pending_from.clone() {
    let to_path = current_dir(app, &cfg);
    let result = fs::create_dir_all(&to_path)
      .map_err(|e| e.to_string())
      .and_then(|_| move_profile(Path::new(&from), &to_path));
    cfg.pending_from = None;
    if let Err(e) = result {
      // Stay with the old folder; the data there is untouched.
      cfg.dir = if Path::new(&from) == default_dir(app) { None } else { Some(from) };
      cfg.last_error = Some(e);
    }
    let _ = write_config(app, &cfg);
  }
  cfg.dir.map(PathBuf::from)
}

#[tauri::command]
pub fn storage_info(app: AppHandle) -> StorageInfo {
  let mut cfg = read_config(&app);
  let current = current_dir(&app, &cfg);
  let last_error = cfg.last_error.take();
  if last_error.is_some() {
    let _ = write_config(&app, &cfg);
  }
  StorageInfo {
    size_bytes: dir_stats(&current.join(PROFILE)).1,
    current: current.display().to_string(),
    default_dir: default_dir(&app).display().to_string(),
    custom: cfg.dir.is_some(),
    supported: cfg!(not(any(target_os = "android", target_os = "ios"))),
    last_error,
  }
}

/// Ask for a folder. Picking a non-empty folder that is not already a Mezzanine folder
/// puts the data in a "Mezzanine" subfolder, so D:\ does not fill up with profile files.
#[tauri::command]
pub async fn storage_pick(app: AppHandle) -> Result<Option<String>, String> {
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  {
    use tauri_plugin_dialog::DialogExt;
    let Some(picked) = app.dialog().file().set_title("Choose where Mezzanine keeps its data").blocking_pick_folder()
    else {
      return Ok(None);
    };
    let dir = picked.into_path().map_err(|e| e.to_string())?;
    let empty = fs::read_dir(&dir).map(|mut d| d.next().is_none()).unwrap_or(true);
    let ours = dir.join(PROFILE).exists();
    let dir = if empty || ours { dir } else { dir.join("Mezzanine") };
    Ok(Some(dir.display().to_string()))
  }
  #[cfg(any(target_os = "android", target_os = "ios"))]
  {
    let _ = app;
    Err("Not available on this platform".into())
  }
}

/// Switch to `dir` (None = default) and restart. With `use_existing`, a folder that already
/// holds Mezzanine data is used as it is; the current data stays where it is.
#[tauri::command]
pub fn storage_set(app: AppHandle, dir: Option<String>, use_existing: bool) -> Result<(), String> {
  let mut cfg = read_config(&app);
  let from = current_dir(&app, &cfg);
  let to = dir.as_ref().map(PathBuf::from).unwrap_or_else(|| default_dir(&app));
  if to == from {
    return Ok(());
  }
  if to.starts_with(from.join(PROFILE)) {
    return Err("Choose a folder outside the current data folder".into());
  }
  let has_data = to.join(PROFILE).exists();
  if has_data && !use_existing {
    return Err("EXISTING_DATA".into());
  }
  fs::create_dir_all(&to).map_err(|e| format!("Cannot use {}: {e}", to.display()))?;
  let probe = to.join(".mezzanine-write-test");
  fs::write(&probe, b"ok").map_err(|e| format!("Cannot write to {}: {e}", to.display()))?;
  let _ = fs::remove_file(probe);

  cfg.dir = if to == default_dir(&app) { None } else { Some(to.display().to_string()) };
  cfg.pending_from = if has_data { None } else { Some(from.display().to_string()) };
  cfg.last_error = None;
  write_config(&app, &cfg)?;
  app.restart();
}
