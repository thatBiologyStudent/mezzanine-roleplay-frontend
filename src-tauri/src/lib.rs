mod addons;
mod storage;
mod sync;
mod update;
mod window_drag;

use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .manage(sync::SyncServerState::default())
    // Addons are served from disk through this custom protocol (permanent, not a flag).
    .register_asynchronous_uri_scheme_protocol("mzaddon", addons::protocol::handle_request)
    .invoke_handler(tauri::generate_handler![
      sync::sync_server_start,
      sync::sync_server_stop,
      sync::sync_server_port,
      sync::sync_respond,
      sync::sync_local_addresses,
      storage::storage_info,
      storage::storage_pick,
      storage::storage_set,
      update::install_update,
      window_drag::window_drag,
      addons::addons_list,
      addons::addons_inspect_file,
      addons::addons_inspect_github,
      addons::addons_commit,
      addons::addons_discard,
      addons::addons_remove,
      addons::addons_set_enabled,
      addons::addons_rollback,
      addons::addons_check_updates,
      addons::addons_set_auto_update,
      addons::addons_set_beta,
      addons::addons_add_dev,
      addons::storage::addons_storage_get,
      addons::storage::addons_storage_set,
      addons::storage::addons_storage_remove,
      addons::storage::addons_storage_keys,
      addons::blobs::addons_blobs_put,
      addons::blobs::addons_blobs_get,
      addons::blobs::addons_blobs_remove,
      addons::blobs::addons_blobs_list,
      addons::blobs::addons_blobs_usage,
      addons::addons_data_usage,
      addons::addons_clear_data
    ])
    .setup(|app| {
      // Addons: load the registry into managed state and clean the staging area.
      let addons_state = addons::startup(app.handle())?;
      app.handle().manage(addons_state);

      // The window is created here, not from the config, so a chosen data folder
      // (Settings -> Backup & Data) applies before the webview opens its database.
      let data_dir = storage::prepare(app.handle());
      let window_config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .ok_or("no window in tauri.conf.json")?;
      let builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?;
      #[cfg(desktop)]
      let builder = match data_dir {
        Some(dir) => builder.data_directory(dir),
        None => builder,
      };
      #[cfg(mobile)]
      let _ = data_dir;
      // Windows: the app draws its own title bar with window buttons (WindowTitleBar.tsx).
      #[cfg(target_os = "windows")]
      let builder = builder.decorations(false);
      // Addon hardening (PLAN 7a): addon pages must only ever run inside the sandboxed
      // iframe. Refuse top-level navigation to mzaddon URLs, deny addon new windows, and
      // open other http(s) links in the system browser instead of a new app window.
      // (wry hooks the main frame's NavigationStarting only, so addon iframes are
      // unaffected; Android's shouldOverrideUrlLoading is main-frame only too.)
      let builder = builder.on_navigation(|url| {
        url.scheme() != "mzaddon" && url.host_str() != Some("mzaddon.localhost")
      });
      let app_handle = app.handle().clone();
      let builder = builder.on_new_window(move |url, _features| {
        use tauri::webview::NewWindowResponse;
        if url.scheme() == "mzaddon" || url.host_str() == Some("mzaddon.localhost") {
          return NewWindowResponse::Deny;
        }
        if url.scheme() == "http" || url.scheme() == "https" {
          if let Err(e) = app_handle.opener().open_url(url.as_str(), None::<&str>) {
            log::warn!("could not open {url} in the system browser: {e}");
          }
        }
        NewWindowResponse::Deny
      });
      builder.build()?;

      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
