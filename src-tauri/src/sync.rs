//! Local sync host.
//!
//! The app's data lives in the webview's IndexedDB, so this server does no sync logic itself:
//! each HTTP request is handed to the webview as a `foliorp-sync-request` event, and the
//! webview answers through the `sync_respond` command. Bodies are already encrypted by the
//! JavaScript side, so they pass through here as opaque bytes (base64 over the IPC bridge).
//!
//! Hosting is desktop-only; on Android the commands report that hosting is unavailable, and
//! the phone acts purely as a client (over the HTTP plugin).

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};

#[derive(Deserialize)]
pub struct SyncReply {
  status: u16,
  content_type: String,
  /// base64 body
  body: String,
}

#[derive(Serialize, Clone)]
struct SyncRequestEvent {
  id: u64,
  method: String,
  path: String,
  device: String,
  /// base64 body
  body: String,
}

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<SyncReply>>>>;

#[derive(Default)]
pub struct SyncServerState {
  pending: Pending,
  next_id: Arc<AtomicU64>,
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  server: Mutex<Option<(Arc<tiny_http::Server>, u16)>>,
}

/// Start listening on all interfaces. Returns the port actually in use.
#[tauri::command]
pub fn sync_server_start(
  app: tauri::AppHandle,
  state: tauri::State<'_, SyncServerState>,
  port: u16,
) -> Result<u16, String> {
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  {
    desktop::start(app, &state, port)
  }
  #[cfg(any(target_os = "android", target_os = "ios"))]
  {
    let _ = (app, state, port);
    Err("Hosting sync is only available in the desktop app.".into())
  }
}

#[tauri::command]
pub fn sync_server_stop(state: tauri::State<'_, SyncServerState>) {
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  desktop::stop(&state);
  #[cfg(any(target_os = "android", target_os = "ios"))]
  let _ = state;
}

/// The port the server is listening on, if it runs.
#[tauri::command]
pub fn sync_server_port(state: tauri::State<'_, SyncServerState>) -> Option<u16> {
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  {
    state.server.lock().ok()?.as_ref().map(|(_, port)| *port)
  }
  #[cfg(any(target_os = "android", target_os = "ios"))]
  {
    let _ = state;
    None
  }
}

/// The webview's answer to one forwarded request.
#[tauri::command]
pub fn sync_respond(state: tauri::State<'_, SyncServerState>, id: u64, reply: SyncReply) {
  if let Some(tx) = state.pending.lock().ok().and_then(|mut p| p.remove(&id)) {
    let _ = tx.send(reply);
  }
}

/// This device's LAN IPv4 address(es), for showing on the host and for scanning on clients.
#[tauri::command]
pub fn sync_local_addresses() -> Vec<String> {
  // Connecting a UDP socket sends nothing; it only makes the OS pick the outgoing interface.
  let mut out = Vec::new();
  for probe in ["192.168.0.1:9", "10.0.0.1:9", "172.16.0.1:9", "8.8.8.8:9"] {
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
      if sock.connect(probe).is_ok() {
        if let Ok(addr) = sock.local_addr() {
          let ip = addr.ip();
          if ip.is_ipv4() && !ip.is_loopback() && !ip.is_unspecified() {
            let s = ip.to_string();
            if !out.contains(&s) {
              out.push(s);
            }
          }
        }
      }
    }
  }
  out
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop {
  use super::*;
  use std::io::Read;
  use std::time::Duration;
  use tauri::Emitter;

  const MAX_BODY: u64 = 64 * 1024 * 1024;

  pub fn start(app: tauri::AppHandle, state: &SyncServerState, port: u16) -> Result<u16, String> {
    let mut guard = state.server.lock().map_err(|e| e.to_string())?;
    if let Some((_, running)) = guard.as_ref() {
      if *running == port {
        return Ok(port);
      }
    }
    if let Some((old, _)) = guard.take() {
      old.unblock();
    }
    let server = Arc::new(
      tiny_http::Server::http(("0.0.0.0", port))
        .map_err(|e| format!("Could not listen on port {port}: {e}"))?,
    );
    let listener = server.clone();
    let pending = state.pending.clone();
    let next_id = state.next_id.clone();
    std::thread::spawn(move || {
      for request in listener.incoming_requests() {
        let app = app.clone();
        let pending = pending.clone();
        let next_id = next_id.clone();
        std::thread::spawn(move || handle(app, pending, next_id, request));
      }
    });
    *guard = Some((server, port));
    Ok(port)
  }

  pub fn stop(state: &SyncServerState) {
    if let Ok(mut guard) = state.server.lock() {
      if let Some((server, _)) = guard.take() {
        server.unblock();
      }
    }
  }

  fn respond(request: tiny_http::Request, status: u16, content_type: &str, body: Vec<u8>) {
    let mut response = tiny_http::Response::from_data(body).with_status_code(status);
    if let Ok(header) = tiny_http::Header::from_bytes(&b"Content-Type"[..], content_type.as_bytes()) {
      response.add_header(header);
    }
    let _ = request.respond(response);
  }

  fn handle(app: tauri::AppHandle, pending: Pending, next_id: Arc<AtomicU64>, mut request: tiny_http::Request) {
    let mut body = Vec::new();
    if request.as_reader().take(MAX_BODY).read_to_end(&mut body).is_err() {
      return respond(request, 400, "text/plain", b"Bad request body".to_vec());
    }
    let device = request
      .headers()
      .iter()
      .find(|h| h.field.equiv("x-foliorp-device"))
      .map(|h| h.value.as_str().to_string())
      .unwrap_or_default();
    let path = request.url().split('?').next().unwrap_or("/").to_string();
    let id = next_id.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    if let Ok(mut p) = pending.lock() {
      p.insert(id, tx);
    }
    let event = SyncRequestEvent {
      id,
      method: request.method().as_str().to_string(),
      path,
      device,
      body: B64.encode(&body),
    };
    if app.emit("foliorp-sync-request", event).is_err() {
      if let Ok(mut p) = pending.lock() {
        p.remove(&id);
      }
      return respond(request, 503, "application/json", br#"{"error":"App not ready"}"#.to_vec());
    }
    let reply = rx.recv_timeout(Duration::from_secs(120));
    if let Ok(mut p) = pending.lock() {
      p.remove(&id);
    }
    match reply {
      Ok(r) => {
        let bytes = B64.decode(r.body.as_bytes()).unwrap_or_default();
        respond(request, r.status, &r.content_type, bytes)
      }
      Err(_) => respond(
        request,
        504,
        "application/json",
        br#"{"error":"The app did not answer in time. Is Mezzanine open on the PC?"}"#.to_vec(),
      ),
    }
  }
}
