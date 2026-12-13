mod storage;
mod sync;
mod update;
mod window_drag;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .manage(sync::SyncServerState::default())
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
      window_drag::window_drag
    ])
    .setup(|app| {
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
