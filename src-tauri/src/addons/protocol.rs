//! The `mzaddon` custom protocol: serves installed, **enabled** addons from disk,
//! only their **active** version, GET and HEAD only.
//!
//! Every response carries a CSP built from the record's granted network sites. The
//! `sandbox` directive (no `allow-same-origin`) is the important part: it keeps an addon
//! page at origin `null` even when loaded outside our sandboxed iframe, because Tauri
//! treats every registered custom protocol as a trusted local origin (PLAN 7a).

use std::path::PathBuf;

use tauri::http::{header, Method, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime};

use super::manifest::Manifest;
use super::registry::AddonSource;
use super::AddonsState;

/// How the addon's own origin looks on each platform (Windows/Android use
/// `http://mzaddon.localhost`; `use_https_scheme` or other platforms differ).
const SELF_SOURCES: &str = "mzaddon: http://mzaddon.localhost https://mzaddon.localhost";

/// What a request path maps to inside an addon's version folder.
#[derive(Debug, PartialEq, Eq)]
pub enum MappedPath {
    /// `/<id>` or `/<id>/` — serve the manifest's entry file.
    Entry,
    /// `/<id>/<file...>` — serve this relative file.
    File(String),
}

/// True when a relative path is safe to join onto a version folder.
pub fn safe_relative(path: &str) -> bool {
    if path.is_empty() || path.contains('\0') || path.contains('\\') || path.starts_with('/') {
        return false;
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return false; // drive letter
    }
    !path.split('/').any(|seg| seg.is_empty() || seg == "..")
}

/// Split and validate a **percent-decoded** request path into addon id and target.
/// Pure and unit-tested; the handler percent-decodes first.
pub fn map_path(decoded_path: &str) -> Result<(String, MappedPath), String> {
    let trimmed = decoded_path.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains('\\') {
        return Err("unsafe path".to_string());
    }
    let (id, rest) = match trimmed.split_once('/') {
        Some((id, rest)) => (id, rest),
        None => (trimmed, ""),
    };
    // The id cannot contain '/' (we split on the first one); restrict its characters
    // so it can never become a path trick.
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err("bad addon id".to_string());
    }
    if rest.is_empty() {
        return Ok((id.to_string(), MappedPath::Entry));
    }
    if !safe_relative(rest) {
        return Err("unsafe path".to_string());
    }
    Ok((id.to_string(), MappedPath::File(rest.to_string())))
}

/// One granted network host as a CSP source expression.
fn host_source(host: &str) -> String {
    if host == "localhost" {
        // Dev servers may listen on any port.
        "http://localhost:* https://localhost:*".to_string()
    } else if let Some(rest) = host.strip_prefix("*.") {
        format!("https://*.{rest}")
    } else {
        format!("https://{host}")
    }
}

/// The CSP header carried by **every** addon response, built from the granted sites.
pub fn build_csp(granted_network: &[String]) -> String {
    let hosts = granted_network
        .iter()
        .map(|h| host_source(h))
        .collect::<Vec<_>>()
        .join(" ");
    let with_hosts = |base: &str| -> String {
        if hosts.is_empty() {
            base.to_string()
        } else {
            format!("{base} {hosts}")
        }
    };
    format!(
        concat!(
            "sandbox allow-scripts allow-forms allow-popups; ",
            "default-src 'none'; ",
            "script-src {self}; ",
            "style-src {self} 'unsafe-inline'; ",
            "img-src {img}; ",
            "font-src {self} data:; ",
            "media-src {media}; ",
            "connect-src {connect}; ",
            "frame-src 'none'; form-action 'none'; base-uri 'none'"
        ),
        self = SELF_SOURCES,
        img = with_hosts(&format!("{SELF_SOURCES} data: blob:")),
        media = with_hosts(&format!("{SELF_SOURCES} data: blob:")),
        connect = with_hosts(SELF_SOURCES),
    )
}

/// Content-Type by extension.
pub fn content_type(ext: &str) -> &'static str {
    match ext {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Module scripts are fetched in CORS mode from the sandboxed frame's opaque origin, so
/// code/data/font responses get `Access-Control-Allow-Origin: *` — but never HTML.
/// Images and other tag-loaded subresources do not need CORS.
pub fn needs_cors(ext: &str) -> bool {
    matches!(ext, "js" | "mjs" | "css" | "json" | "wasm" | "woff" | "woff2" | "ttf")
}

fn extension_of_owned(path: &str) -> String {
    match path.rsplit_once('.') {
        Some((_, ext)) if !ext.contains('/') => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn handle_request<R: Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let method = request.method().clone();
    let raw_path = request.uri().path().to_string();
    std::thread::spawn(move || {
        responder.respond(build_response(&app, &method, &raw_path));
    });
}

fn build_response<R: Runtime>(app: &AppHandle<R>, method: &Method, raw_path: &str) -> Response<Vec<u8>> {
    // The protocol is read-only: Android's WebView does not pass request bodies to
    // custom protocols (PLAN 7a), so all data goes through postMessage.
    if method != Method::GET && method != Method::HEAD {
        return text_response(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
    }

    // try_state, not state: a request must never panic the handler thread.
    let Some(state) = app.try_state::<AddonsState>() else {
        return not_found();
    };
    let decoded = percent_decode(raw_path);
    let (id, mapped) = match map_path(&decoded) {
        Ok(v) => v,
        Err(_) => return not_found(),
    };

    // Only the active version of an enabled addon is served. Dev records have no
    // files on disk (their URL is a local dev server), so they are never served here.
    let (version, granted_network) = {
        let records = state.registry.lock().unwrap_or_else(|p| p.into_inner());
        match records
            .iter()
            .find(|r| r.id == id && r.enabled && !matches!(r.source, AddonSource::Dev { .. }))
        {
            Some(r) => (r.active_version.clone(), r.granted_network.clone()),
            None => return not_found(),
        }
    };
    let version_dir = state.dir.join(&id).join(&version);

    let rel = match mapped {
        MappedPath::Entry => match read_entry_name(&version_dir) {
            Some(entry) => entry,
            None => return not_found(),
        },
        MappedPath::File(f) => f,
    };
    if !safe_relative(&rel) {
        return not_found();
    }
    let full: PathBuf = version_dir.join(&rel);
    if !full.starts_with(&version_dir) {
        return not_found();
    }
    let bytes = match std::fs::read(&full) {
        Ok(b) => b,
        Err(_) => return not_found(),
    };

    let ext = extension_of_owned(&rel);
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type(&ext))
        .header("X-Content-Type-Options", "nosniff")
        .header(header::CACHE_CONTROL, "no-cache")
        .header("Content-Security-Policy", build_csp(&granted_network));
    if method == Method::GET && needs_cors(&ext) {
        builder = builder.header("Access-Control-Allow-Origin", "*");
    }
    let body = if method == Method::HEAD { Vec::new() } else { bytes };
    builder.body(body).expect("valid response")
}

/// The manifest's entry file name, read from the active version's manifest.json.
fn read_entry_name(version_dir: &std::path::Path) -> Option<String> {
    let bytes = std::fs::read(version_dir.join("manifest.json")).ok()?;
    let manifest: Manifest = serde_json::from_slice(&bytes).ok()?;
    Some(manifest.entry)
}

fn not_found() -> Response<Vec<u8>> {
    text_response(StatusCode::NOT_FOUND, "not found")
}

fn text_response(status: StatusCode, text: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(text.as_bytes().to_vec())
        .expect("valid response")
}

/// Minimal percent-decoding: request paths may arrive encoded (slashes as `%2F`).
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csp_with_no_hosts() {
        let csp = build_csp(&[]);
        assert!(csp.starts_with("sandbox allow-scripts allow-forms allow-popups;"));
        assert!(csp.contains("default-src 'none'"));
        assert!(csp.contains("script-src mzaddon: http://mzaddon.localhost https://mzaddon.localhost;"));
        assert!(csp.contains("connect-src mzaddon: http://mzaddon.localhost https://mzaddon.localhost;"));
        assert!(!csp.contains("connect-src mzaddon: http://mzaddon.localhost https://mzaddon.localhost "));
        assert!(csp.contains("frame-src 'none'"));
        assert!(!csp.contains("allow-same-origin"));
    }

    #[test]
    fn csp_with_wildcard_host() {
        let csp = build_csp(&["*.cdn.example.com".to_string()]);
        assert!(csp.contains("https://*.cdn.example.com"));
        assert!(csp.contains("connect-src mzaddon: http://mzaddon.localhost https://mzaddon.localhost https://*.cdn.example.com;"));
    }

    #[test]
    fn csp_with_localhost() {
        let csp = build_csp(&["localhost".to_string()]);
        assert!(csp.contains("http://localhost:* https://localhost:*"));
    }

    #[test]
    fn csp_with_plain_host() {
        let csp = build_csp(&["api.example.com".to_string()]);
        assert!(csp.contains("img-src mzaddon: http://mzaddon.localhost https://mzaddon.localhost data: blob: https://api.example.com;"));
        assert!(csp.contains("font-src mzaddon: http://mzaddon.localhost https://mzaddon.localhost data:;"));
    }

    #[test]
    fn path_mapping() {
        assert_eq!(
            map_path("/com.example.app/index.html").unwrap(),
            ("com.example.app".to_string(), MappedPath::File("index.html".to_string()))
        );
        assert_eq!(
            map_path("/com.example.app/").unwrap(),
            ("com.example.app".to_string(), MappedPath::Entry)
        );
        assert_eq!(
            map_path("/com.example.app").unwrap(),
            ("com.example.app".to_string(), MappedPath::Entry)
        );
        assert_eq!(
            map_path("/com.example.app/sub/deep.js").unwrap(),
            ("com.example.app".to_string(), MappedPath::File("sub/deep.js".to_string()))
        );
    }

    #[test]
    fn path_traversal_is_rejected() {
        for bad in [
            "/com.example.app/../secret",
            "/com.example.app/a/../../secret",
            "/com.example.app/..%2fsecret", // encoded traversal, decoded below
            "/com.example.app\\..\\secret",
            "/com.example.app/%00x",
            "/com.example.app//x",
            "/com.example.app/C:/x",
            "/",
            "",
        ] {
            let decoded = percent_decode(bad);
            assert!(map_path(&decoded).is_err(), "path {bad:?} should fail");
        }
        // Encoded traversal is caught after decoding.
        let decoded = percent_decode("/com.example.app/%2e%2e/secret");
        assert!(map_path(&decoded).is_err());
    }

    #[test]
    fn percent_decoding_roundtrip() {
        assert_eq!(percent_decode("/a%2Fb/c%20d"), "/a/b/c d");
        assert_eq!(percent_decode("/plain"), "/plain");
        assert_eq!(percent_decode("/100%25"), "/100%");
    }

    #[test]
    fn content_types_and_cors() {
        assert_eq!(content_type("html"), "text/html; charset=utf-8");
        assert_eq!(content_type("js"), "text/javascript; charset=utf-8");
        assert_eq!(content_type("wasm"), "application/wasm");
        assert_eq!(content_type("woff2"), "font/woff2");
        assert_eq!(content_type("map"), "application/json");
        assert_eq!(content_type("unknownext"), "application/octet-stream");
        assert!(needs_cors("js"));
        assert!(needs_cors("mjs"));
        assert!(needs_cors("css"));
        assert!(needs_cors("json"));
        assert!(needs_cors("wasm"));
        assert!(needs_cors("woff2"));
        assert!(!needs_cors("html"));
        assert!(!needs_cors("png"));
    }

    #[test]
    fn extension_extraction() {
        assert_eq!(extension_of_owned("index.html"), "html");
        assert_eq!(extension_of_owned("sub/app.JS"), "js");
        assert_eq!(extension_of_owned("noext"), "");
        assert_eq!(extension_of_owned("dir.with.dot/file"), "");
    }
}
