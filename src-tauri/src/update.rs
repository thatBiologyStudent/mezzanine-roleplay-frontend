//! One-click Windows updates: download the release installer and run it in update mode.
//!
//! Run by hand, Tauri's installer suggests uninstalling an older version first. With
//! `/UPDATE` it installs over it instead, `/P` shows only a progress bar, and `/R` starts
//! Mezzanine again afterwards.

/// Only installers attached to this project's GitHub releases are accepted.
const RELEASE_PREFIX: &str =
  "https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases/download/";

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle, url: String) -> Result<(), String> {
  if !url.starts_with(RELEASE_PREFIX) || !url.ends_with("-setup.exe") {
    return Err("Not a Mezzanine release installer.".into());
  }
  #[cfg(windows)]
  {
    let bytes = tauri_plugin_http::reqwest::get(&url)
      .await
      .and_then(|r| r.error_for_status())
      .map_err(|e| format!("Download failed: {e}"))?
      .bytes()
      .await
      .map_err(|e| format!("Download failed: {e}"))?;
    let name = url.rsplit('/').next().unwrap_or("Mezzanine-setup.exe");
    let path = std::env::temp_dir().join(name);
    std::fs::write(&path, &bytes).map_err(|e| format!("Could not save the installer: {e}"))?;
    std::process::Command::new(&path)
      .args(["/UPDATE", "/P", "/R"])
      .spawn()
      .map_err(|e| format!("Could not start the installer: {e}"))?;
    // The installer replaces the running app's files, so get out of its way.
    app.exit(0);
    Ok(())
  }
  #[cfg(not(windows))]
  {
    let _ = app;
    Err("Updates on this platform come through the app store or Obtainium.".into())
  }
}
