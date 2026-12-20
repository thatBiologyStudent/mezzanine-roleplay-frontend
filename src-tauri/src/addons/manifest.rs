//! The addon manifest: the `manifest.json` at the root of every `.mzaddon` file.
//!
//! Unknown fields are tolerated on purpose (no `deny_unknown_fields`), so a manifest
//! written by a newer Mezzanine still parses here and only the known rules are checked.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

/// The addon API version this Mezzanine implements.
pub const API_VERSION: u32 = 2;

/// Permissions that exist in API version 1 and 2. Anything else is an error.
pub const KNOWN_PERMISSIONS: [&str; 12] = [
    "llm.chat",
    "images.generate",
    "cards.read",
    "cards.write",
    "personas.read",
    "chat.read",
    "memory.read",
    "memory.write",
    "pipeline.provide",
    "prompt.write",
    "lorebooks.read",
    "lorebooks.write",
];

/// Slots a background addon can provide (API v2). Each needs `pipeline.provide`
/// plus the permissions from [`slot_permissions`].
pub const KNOWN_SLOTS: [&str; 24] = [
    "summary",
    "memory.extract",
    "memory.recall",
    "memory.embed",
    "memory.keywords",
    "relations",
    "scene.prompt",
    "threads",
    "storyPlan.create",
    "storyPlan.check",
    "clock",
    "discovery",
    "presence",
    "prompt.block",
    "lorebook.match",
    "speaker.pick",
    "impersonate",
    "scene.trigger",
    "backdrop.prompt",
    "reply.post",
    "prompt.final",
    "card.assist",
    "world.convert",
    "import.format",
];

/// Events a background addon can subscribe to (API v2).
pub const KNOWN_EVENTS: [&str; 8] = [
    "chat.opened",
    "message.added",
    "reply.finished",
    "message.edited",
    "message.deleted",
    "chat.rewound",
    "summary.updated",
    "memories.changed",
];

/// The permissions a slot needs besides `pipeline.provide`.
pub fn slot_permissions(slot: &str) -> &'static [&'static str] {
    match slot {
        "summary" | "memory.extract" => &["chat.read", "memory.write"],
        "memory.recall" | "memory.embed" => &["memory.read"],
        "memory.keywords" => &["memory.read", "memory.write"],
        "relations" => &["chat.read", "memory.write"],
        "scene.prompt" => &["chat.read"],
        "threads" | "storyPlan.create" | "storyPlan.check" | "clock" | "discovery" | "presence" => {
            &["chat.read", "memory.write"]
        }
        "prompt.block" | "lorebook.match" => &["chat.read", "prompt.write"],
        "speaker.pick" | "impersonate" | "scene.trigger" | "backdrop.prompt" => &["chat.read"],
        "reply.post" | "prompt.final" => &["chat.read", "prompt.write"],
        "card.assist" => &["cards.read"],
        "world.convert" => &["chat.read", "memory.read", "cards.read"],
        "import.format" => &[],
        _ => &[],
    }
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn default_entry() -> String {
    "index.html".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(rename = "apiVersion")]
    pub api_version: u32,
    #[serde(rename = "minMezzanine", default, skip_serializing_if = "Option::is_none")]
    pub min_mezzanine: Option<String>,
    pub author: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub network: Vec<String>,
    #[serde(default)]
    pub contributes: Contributes,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    /// API v2: a background addon the host can call slots on and send events to.
    #[serde(default, skip_serializing_if = "is_false")]
    pub background: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slots: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<String>,
    /// Settings Mezzanine renders itself (API v2).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings: Vec<SettingDecl>,
}

/// One setting an extension declares; Mezzanine renders the control itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingDecl {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<SettingOption>,
    #[serde(rename = "maxLength", default, skip_serializing_if = "Option::is_none")]
    pub max_length: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connection: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingOption {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Contributes {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<PageContribution>,
    #[serde(default, rename = "newCard")]
    pub new_card: Vec<NewCardContribution>,
    #[serde(default, rename = "cardActions")]
    pub card_actions: Vec<CardActionContribution>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageContribution {
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewCardContribution {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CardActionContribution {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub kinds: Vec<String>,
}

/// What an update adds over the installed version. An empty diff installs silently.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionDiff {
    pub added_permissions: Vec<String>,
    pub added_network: Vec<String>,
    pub added_slots: Vec<String>,
}

pub fn permission_diff(old: &Manifest, new: &Manifest) -> PermissionDiff {
    PermissionDiff {
        added_permissions: new
            .permissions
            .iter()
            .filter(|p| !old.permissions.contains(p))
            .cloned()
            .collect(),
        added_network: new
            .network
            .iter()
            .filter(|h| !old.network.contains(h))
            .cloned()
            .collect(),
        added_slots: new
            .slots
            .iter()
            .filter(|s| !old.slots.contains(s))
            .cloned()
            .collect(),
    }
}

/// A parsed semantic version: major, minor, patch and an optional pre-release suffix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Semver {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    /// The suffix after `-` (e.g. "pre" in "1.2.3-pre"), if any.
    pub pre: Option<String>,
}

/// Parse `x.y.z` with an optional `-suffix` (e.g. `1.2.3-pre`). No crate for this.
pub fn parse_semver(s: &str) -> Option<Semver> {
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (s, None),
    };
    if let Some(p) = pre {
        if p.is_empty()
            || !p
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        {
            return None;
        }
    }
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(Semver {
        major,
        minor,
        patch,
        pre: pre.map(str::to_string),
    })
}

/// Compare two parsed versions. A pre-release sorts before the same release
/// (`1.0.0-pre < 1.0.0`), per semver.
pub fn semver_cmp(a: &Semver, b: &Semver) -> Ordering {
    (a.major, a.minor, a.patch)
        .cmp(&(b.major, b.minor, b.patch))
        .then_with(|| match (&a.pre, &b.pre) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(x), Some(y)) => x.cmp(y),
        })
}

impl Manifest {
    /// Check every rule. Errors are short and plain — they are shown to the user.
    pub fn validate(&self, app_version: &str) -> Result<(), String> {
        validate_id(&self.id)?;
        if parse_semver(&self.version).is_none() {
            return Err(format!(
                "version \"{}\" must look like 1.2.3 (an optional -pre suffix is allowed)",
                self.version
            ));
        }
        if !(1..=API_VERSION).contains(&self.api_version) {
            return Err("This addon needs a newer Mezzanine.".to_string());
        }
        if let Some(min) = &self.min_mezzanine {
            let min_v = parse_semver(min)
                .ok_or_else(|| format!("minMezzanine \"{min}\" is not a valid version"))?;
            if let Some(app_v) = parse_semver(app_version) {
                if semver_cmp(&min_v, &app_v) == Ordering::Greater {
                    return Err(format!("This addon needs Mezzanine {min} or newer."));
                }
            }
        }
        for permission in &self.permissions {
            if !KNOWN_PERMISSIONS.contains(&permission.as_str()) {
                return Err(format!("Unknown permission \"{permission}\"."));
            }
        }
        for host in &self.network {
            validate_network_host(host)?;
        }
        validate_relative_path(&self.entry, "entry")?;
        if let Some(icon) = &self.icon {
            validate_relative_path(icon, "icon")?;
        }
        self.validate_extensions()?;
        Ok(())
    }

    /// API v2 extension rules: background addons, slots, events and settings.
    fn validate_extensions(&self) -> Result<(), String> {
        if (self.background
            || !self.slots.is_empty()
            || !self.events.is_empty()
            || !self.settings.is_empty())
            && self.api_version < 2
        {
            return Err(
                "Set apiVersion to 2 to use background, slots, events or settings.".to_string(),
            );
        }
        if (!self.slots.is_empty() || !self.events.is_empty()) && !self.background {
            return Err("Slots and events need \"background\": true.".to_string());
        }
        self.validate_slots()?;
        self.validate_events()?;
        self.validate_settings()
    }

    fn validate_slots(&self) -> Result<(), String> {
        let mut seen = std::collections::HashSet::new();
        for slot in &self.slots {
            if !KNOWN_SLOTS.contains(&slot.as_str()) {
                return Err(format!("Unknown slot \"{slot}\"."));
            }
            if !seen.insert(slot) {
                return Err(format!("Duplicate slot \"{slot}\"."));
            }
            let needed = std::iter::once("pipeline.provide")
                .chain(slot_permissions(slot).iter().copied());
            for permission in needed {
                if !self.permissions.iter().any(|p| p == permission) {
                    return Err(format!(
                        "The slot \"{slot}\" needs the permission \"{permission}\"."
                    ));
                }
            }
        }
        Ok(())
    }

    fn validate_events(&self) -> Result<(), String> {
        for event in &self.events {
            if !KNOWN_EVENTS.contains(&event.as_str()) {
                return Err(format!("Unknown event \"{event}\"."));
            }
            let mut needed = vec!["chat.read"];
            if matches!(event.as_str(), "summary.updated" | "memories.changed") {
                needed.push("memory.read");
            }
            for permission in needed {
                if !self.permissions.iter().any(|p| p == permission) {
                    return Err(format!(
                        "The event \"{event}\" needs the permission \"{permission}\"."
                    ));
                }
            }
        }
        Ok(())
    }

    fn validate_settings(&self) -> Result<(), String> {
        if self.settings.len() > 50 {
            return Err("Too many settings (max 50).".to_string());
        }
        let mut seen = std::collections::HashSet::new();
        for decl in &self.settings {
            if !seen.insert(&decl.id) {
                return Err(format!("Duplicate setting id \"{}\".", decl.id));
            }
            validate_setting(decl, &self.slots)?;
        }
        Ok(())
    }
}

/// One setting declaration: id/label shape, known kind, and kind-specific rules.
fn validate_setting(decl: &SettingDecl, slots: &[String]) -> Result<(), String> {
    let id = &decl.id;
    if id.is_empty()
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
    {
        return Err(format!(
            "Invalid setting id \"{id}\" (1-64 characters: letters, digits, . _ -)."
        ));
    }
    if decl.label.is_empty() || decl.label.chars().count() > 80 {
        return Err(format!(
            "Setting \"{id}\" needs a label of at most 80 characters."
        ));
    }
    const KINDS: [&str; 6] = [
        "boolean",
        "number",
        "select",
        "text",
        "textarea",
        "connection",
    ];
    if !KINDS.contains(&decl.kind.as_str()) {
        return Err(format!(
            "Setting \"{id}\" has unknown type \"{}\".",
            decl.kind
        ));
    }
    // A default must have the JSON type matching the kind.
    if let Some(default) = &decl.default {
        let (ok, expected) = match decl.kind.as_str() {
            "boolean" => (default.is_boolean(), "boolean"),
            "number" => (default.is_number(), "number"),
            _ => (default.is_string(), "string"),
        };
        if !ok {
            return Err(format!("Setting \"{id}\" default must be a {expected}."));
        }
    }
    if let Some(scope) = &decl.scope {
        if scope != "global" && scope != "chat" {
            return Err(format!(
                "Setting \"{id}\" scope must be \"global\" or \"chat\"."
            ));
        }
    }
    if let Some(slot) = &decl.slot {
        if !slots.contains(slot) {
            return Err(format!(
                "Setting \"{id}\" refers to unknown slot \"{slot}\"."
            ));
        }
    }
    match decl.kind.as_str() {
        "number" => {
            if let (Some(min), Some(max)) = (decl.min, decl.max) {
                if min > max {
                    return Err(format!("Setting \"{id}\" min must not exceed max."));
                }
            }
            if let Some(n) = decl.default.as_ref().and_then(|d| d.as_f64()) {
                if decl.min.is_some_and(|min| n < min) || decl.max.is_some_and(|max| n > max) {
                    return Err(format!("Setting \"{id}\" default is outside min..max."));
                }
            }
        }
        "select" => {
            if decl.options.is_empty() {
                return Err(format!(
                    "Setting \"{id}\" of type select needs at least one option."
                ));
            }
            if let Some(default) = decl.default.as_ref().and_then(|d| d.as_str()) {
                if !decl.options.iter().any(|o| o.value == default) {
                    return Err(format!(
                        "Setting \"{id}\" default must be one of the option values."
                    ));
                }
            }
        }
        "text" | "textarea" => {
            if let Some(max_length) = decl.max_length {
                if !(1..=10000).contains(&max_length) {
                    return Err(format!(
                        "Setting \"{id}\" maxLength must be between 1 and 10000."
                    ));
                }
            }
        }
        "connection" => {
            if !matches!(decl.connection.as_deref(), Some("text") | Some("image")) {
                return Err(format!(
                    "Setting \"{id}\" of type connection needs connection \"text\" or \"image\"."
                ));
            }
        }
        _ => {}
    }
    Ok(())
}

/// `^[a-z0-9]+(\.[a-z0-9-]+)+$`, at most 100 characters.
fn validate_id(id: &str) -> Result<(), String> {
    let err = || {
        format!("id \"{id}\" must be a lowercase reverse-domain like com.example.addon (max 100 characters)")
    };
    if id.is_empty() || id.len() > 100 {
        return Err(err());
    }
    let mut parts = id.split('.');
    let first = parts.next().unwrap_or("");
    if first.is_empty()
        || !first
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    {
        return Err(err());
    }
    let rest: Vec<&str> = parts.collect();
    if rest.is_empty() {
        return Err(err());
    }
    for part in rest {
        if part.is_empty()
            || !part
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        {
            return Err(err());
        }
    }
    Ok(())
}

/// A bare hostname, optionally with a leading `*.`. No scheme, path or port; no IPs
/// except `localhost`; never `*` or anything under `.localhost` (except plain `localhost`).
fn validate_network_host(host: &str) -> Result<(), String> {
    if host == "*" {
        return Err("network: \"*\" is not allowed; declare specific hosts.".to_string());
    }
    let bare = host.strip_prefix("*.").unwrap_or(host);
    if bare.is_empty() || bare.contains('*') {
        return Err(format!("network: \"{host}\" is not a valid hostname."));
    }
    // Only hostname characters: this rejects schemes (`://`), paths (`/`) and ports (`:`).
    if !bare
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    {
        return Err(format!(
            "network: \"{host}\" must be a bare hostname (no scheme, path or port)"
        ));
    }
    // IP addresses (IPv4 shape; IPv6 contains ':', rejected above) except localhost.
    if bare != "localhost" && bare.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return Err(format!(
            "network: \"{host}\" is an IP address; only localhost is allowed"
        ));
    }
    // Reserved Mezzanine addresses: anything under .localhost except plain localhost.
    if host != "localhost" && host.ends_with(".localhost") {
        return Err(format!(
            "network: \"{host}\" is a reserved Mezzanine address"
        ));
    }
    Ok(())
}

/// A relative path inside the addon folder: no absoluteness, drive letters,
/// backslashes, NUL or `..` segments.
fn validate_relative_path(path: &str, what: &str) -> Result<(), String> {
    let err = || format!("{what} \"{path}\" must be a relative path inside the addon");
    if path.is_empty() || path.contains('\0') || path.contains('\\') {
        return Err(err());
    }
    if path.starts_with('/') {
        return Err(err());
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return Err(err());
    }
    if path.split('/').any(|seg| seg == ".." || seg.is_empty()) {
        return Err(err());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> Manifest {
        serde_json::from_str(
            r#"{
                "id": "com.example.test",
                "name": "Test",
                "version": "1.2.3",
                "apiVersion": 1,
                "minMezzanine": "0.3.0",
                "author": "thatBio",
                "description": "A test addon.",
                "icon": "icon.png",
                "entry": "index.html",
                "permissions": ["llm.chat", "cards.read"],
                "network": ["api.example.com", "*.cdn.example.com", "localhost"],
                "contributes": {
                    "page": { "title": "Test" },
                    "newCard": [{ "id": "new", "label": "Create with Test" }],
                    "cardActions": [{ "id": "edit", "label": "Open in Test", "kinds": ["character"] }]
                },
                "repository": "https://github.com/example/test"
            }"#,
        )
        .unwrap()
    }

    fn expect_err(manifest: &Manifest, app_version: &str) -> String {
        manifest.validate(app_version).unwrap_err()
    }

    #[test]
    fn good_manifest_passes() {
        assert!(good().validate("0.3.2").is_ok());
    }

    #[test]
    fn unknown_fields_are_tolerated() {
        let mut value = serde_json::to_value(good()).unwrap();
        value["futureField"] = serde_json::json!({ "anything": true });
        let parsed: Manifest = serde_json::from_value(value).unwrap();
        assert!(parsed.validate("0.3.2").is_ok());
    }

    #[test]
    fn id_rules() {
        let mut m = good();
        for bad in ["", "NoCaps.com", "nodots", "a..b", "a.b_c", "-a.b"] {
            m.id = bad.to_string();
            assert!(m.validate("0.3.2").is_err(), "id {bad:?} should fail");
        }
        m.id = format!("{}.b", "a".repeat(101));
        assert!(m.validate("0.3.2").is_err(), "a 103-char id should fail");
        for ok in ["a.b", "com.example-add.on2", "x.y"] {
            m.id = ok.to_string();
            assert!(m.validate("0.3.2").is_ok(), "id {ok:?} should pass");
        }
    }

    #[test]
    fn version_rules() {
        let mut m = good();
        for bad in ["1.2", "1.2.3.4", "v1.2.3", "1.2.x", "1.2.3-", ""] {
            m.version = bad.to_string();
            assert!(m.validate("0.3.2").is_err(), "version {bad:?} should fail");
        }
        for ok in ["1.2.3", "0.0.1", "1.2.3-pre", "1.2.3-beta.1"] {
            m.version = ok.to_string();
            assert!(m.validate("0.3.2").is_ok(), "version {ok:?} should pass");
        }
    }

    #[test]
    fn api_version_rules() {
        let mut m = good();
        for bad in [0, 3, 99] {
            m.api_version = bad;
            assert!(
                expect_err(&m, "0.3.2").contains("newer Mezzanine"),
                "apiVersion {bad} should fail"
            );
        }
        for ok in [1, 2] {
            m.api_version = ok;
            assert!(m.validate("0.3.2").is_ok(), "apiVersion {ok} should pass");
        }
    }

    #[test]
    fn min_mezzanine_rules() {
        let mut m = good();
        m.min_mezzanine = Some("9.9.9".to_string());
        assert!(expect_err(&m, "0.3.2").contains("or newer"));
        m.min_mezzanine = Some("0.3.2".to_string());
        assert!(m.validate("0.3.2").is_ok());
        m.min_mezzanine = Some("0.3.1".to_string());
        assert!(m.validate("0.3.2").is_ok());
        // A pre-release of the same version is older than the release.
        m.min_mezzanine = Some("0.3.2-pre".to_string());
        assert!(m.validate("0.3.2").is_ok());
        m.min_mezzanine = Some("not-a-version".to_string());
        assert!(m.validate("0.3.2").is_err());
        m.min_mezzanine = None;
        assert!(m.validate("0.3.2").is_ok());
    }

    #[test]
    fn permission_rules() {
        let mut m = good();
        m.permissions = vec!["chat.write".to_string()];
        assert!(expect_err(&m, "0.3.2").contains("Unknown permission"));
        m.permissions = KNOWN_PERMISSIONS.iter().map(|p| p.to_string()).collect();
        assert!(m.validate("0.3.2").is_ok());
    }

    #[test]
    fn network_rules() {
        let mut m = good();
        for bad in [
            "https://api.example.com",
            "api.example.com:8080",
            "api.example.com/path",
            "127.0.0.1",
            "*",
            "*.localhost",
            "tauri.localhost",
            "ipc.localhost",
            "mzaddon.localhost",
            "foo.localhost",
            "a*b.example.com",
            "*.",
            "",
        ] {
            m.network = vec![bad.to_string()];
            assert!(m.validate("0.3.2").is_err(), "host {bad:?} should fail");
        }
        for ok in [
            "api.example.com",
            "*.cdn.example.com",
            "localhost",
            "example-site.dev",
        ] {
            m.network = vec![ok.to_string()];
            assert!(m.validate("0.3.2").is_ok(), "host {ok:?} should pass");
        }
    }

    #[test]
    fn entry_and_icon_path_rules() {
        let mut m = good();
        for bad in ["../secret", "/absolute", "C:/drive", "a\\b", "a//b", ""] {
            m.entry = bad.to_string();
            assert!(m.validate("0.3.2").is_err(), "entry {bad:?} should fail");
        }
        m.entry = "pages/index.html".to_string();
        assert!(m.validate("0.3.2").is_ok());
        m.icon = Some("../icon.png".to_string());
        assert!(m.validate("0.3.2").is_err());
        m.icon = Some("icons/icon.png".to_string());
        assert!(m.validate("0.3.2").is_ok());
    }

    #[test]
    fn entry_defaults_to_index_html() {
        let parsed: Manifest = serde_json::from_str(
            r#"{"id":"a.b","name":"T","version":"1.0.0","apiVersion":1,"author":"t"}"#,
        )
        .unwrap();
        assert_eq!(parsed.entry, "index.html");
    }

    #[test]
    fn semver_compare() {
        let v = |s: &str| parse_semver(s).unwrap();
        assert_eq!(semver_cmp(&v("1.2.3"), &v("1.2.10")), Ordering::Less);
        assert_eq!(semver_cmp(&v("2.0.0"), &v("1.9.9")), Ordering::Greater);
        assert_eq!(semver_cmp(&v("1.2.3"), &v("1.2.3")), Ordering::Equal);
        assert_eq!(semver_cmp(&v("1.0.0-pre"), &v("1.0.0")), Ordering::Less);
        assert_eq!(semver_cmp(&v("1.0.0"), &v("1.0.0-pre")), Ordering::Greater);
        assert_eq!(semver_cmp(&v("1.0.0-alpha"), &v("1.0.0-beta")), Ordering::Less);
        assert!(parse_semver("1.2").is_none());
        assert!(parse_semver("1.2.3.4").is_none());
    }

    #[test]
    fn permission_diff_lists_only_additions() {
        let old = good();
        let mut new = good();
        new.permissions = vec!["llm.chat".to_string(), "cards.write".to_string()];
        new.network = vec!["api.example.com".to_string(), "new.example.com".to_string()];
        new.api_version = 2;
        new.background = true;
        new.slots = vec!["summary".to_string()];
        let diff = permission_diff(&old, &new);
        assert_eq!(diff.added_permissions, vec!["cards.write".to_string()]);
        assert_eq!(diff.added_network, vec!["new.example.com".to_string()]);
        assert_eq!(diff.added_slots, vec!["summary".to_string()]);
        // Same rights: empty diff (installs silently).
        let same = permission_diff(&old, &old.clone());
        assert!(
            same.added_permissions.is_empty()
                && same.added_network.is_empty()
                && same.added_slots.is_empty()
        );
    }

    /// A valid API v2 extension manifest: background addon with one slot,
    /// one event and a couple of settings.
    fn extension() -> Manifest {
        serde_json::from_str(
            r#"{
                "id": "com.example.ext",
                "name": "Ext",
                "version": "1.0.0",
                "apiVersion": 2,
                "author": "thatBio",
                "background": true,
                "permissions": ["chat.read", "memory.read", "memory.write", "pipeline.provide"],
                "slots": ["summary", "memory.recall"],
                "events": ["chat.opened", "summary.updated"],
                "settings": [
                    {
                        "id": "mode",
                        "label": "Mode",
                        "type": "select",
                        "default": "fast",
                        "options": [
                            { "value": "fast", "label": "Fast" },
                            { "value": "thin", "label": "Thin" }
                        ]
                    },
                    {
                        "id": "temperature",
                        "label": "Temperature",
                        "type": "number",
                        "min": 0,
                        "max": 2,
                        "step": 0.1,
                        "default": 1.5
                    },
                    { "id": "notes", "label": "Notes", "type": "textarea", "maxLength": 2000 },
                    { "id": "enabled", "label": "Enabled", "type": "boolean", "default": true },
                    {
                        "id": "avatar",
                        "label": "Avatar",
                        "type": "connection",
                        "connection": "image"
                    }
                ]
            }"#,
        )
        .unwrap()
    }

    #[test]
    fn extension_manifest_passes() {
        assert!(extension().validate("0.3.2").is_ok());
        // Old manifests serialize unchanged: no extension fields when empty.
        let value = serde_json::to_value(good()).unwrap();
        for key in ["background", "slots", "events", "settings"] {
            assert!(value.get(key).is_none(), "{key} should be skipped");
        }
    }

    #[test]
    fn extensions_require_api_version_2() {
        let mut m = extension();
        m.api_version = 1;
        assert!(
            expect_err(&m, "0.3.2")
                .contains("Set apiVersion to 2 to use background, slots, events or settings.")
        );
    }

    #[test]
    fn slots_need_background() {
        let mut m = extension();
        m.background = false;
        assert!(expect_err(&m, "0.3.2").contains("Slots and events need \"background\": true."));
        // Events alone need it too.
        let mut m = extension();
        m.background = false;
        m.slots = vec![];
        assert!(expect_err(&m, "0.3.2").contains("Slots and events need \"background\": true."));
    }

    #[test]
    fn slot_needs_pipeline_provide() {
        let mut m = extension();
        m.permissions = m
            .permissions
            .iter()
            .filter(|p| p.as_str() != "pipeline.provide")
            .cloned()
            .collect();
        assert!(
            expect_err(&m, "0.3.2")
                .contains("The slot \"summary\" needs the permission \"pipeline.provide\".")
        );
    }

    #[test]
    fn slot_needs_its_permissions() {
        let mut m = extension();
        m.permissions = m
            .permissions
            .iter()
            .filter(|p| p.as_str() != "memory.write")
            .cloned()
            .collect();
        assert!(
            expect_err(&m, "0.3.2")
                .contains("The slot \"summary\" needs the permission \"memory.write\".")
        );
    }

    #[test]
    fn phase_two_slots_validate_their_permissions() {
        let mut m = extension();
        m.slots = vec![
            "threads".to_string(),
            "storyPlan.create".to_string(),
            "storyPlan.check".to_string(),
            "clock".to_string(),
            "discovery".to_string(),
            "presence".to_string(),
            "prompt.block".to_string(),
            "lorebook.match".to_string(),
        ];
        m.permissions = vec![
            "chat.read".to_string(),
            "memory.read".to_string(),
            "memory.write".to_string(),
            "pipeline.provide".to_string(),
            "prompt.write".to_string(),
        ];
        assert!(m.validate("0.3.2").is_ok());

        m.permissions.retain(|p| p != "memory.write");
        assert!(
            expect_err(&m, "0.3.2")
                .contains("The slot \"threads\" needs the permission \"memory.write\".")
        );

        let mut prompt = extension();
        prompt.slots = vec!["prompt.block".to_string()];
        prompt.permissions.retain(|p| p != "prompt.write");
        assert!(
            expect_err(&prompt, "0.3.2")
                .contains("The slot \"prompt.block\" needs the permission \"prompt.write\".")
        );
    }

    #[test]
    fn phase_three_slots_validate_their_permissions() {
        for slot in ["speaker.pick", "impersonate", "scene.trigger", "backdrop.prompt"] {
            let mut m = extension();
            m.slots = vec![slot.to_string()];
            m.events.clear();
            m.permissions = vec![
                "chat.read".to_string(),
                "pipeline.provide".to_string(),
                "prompt.write".to_string(),
            ];
            assert!(m.validate("0.3.2").is_ok(), "{slot} should validate");
            m.permissions.retain(|p| p != "chat.read");
            assert!(
                expect_err(&m, "0.3.2").contains(&format!("The slot \"{slot}\" needs the permission \"chat.read\"."))
            );
        }

        for slot in ["reply.post", "prompt.final"] {
            let mut m = extension();
            m.slots = vec![slot.to_string()];
            m.events.clear();
            m.permissions = vec![
                "chat.read".to_string(),
                "pipeline.provide".to_string(),
                "prompt.write".to_string(),
            ];
            assert!(m.validate("0.3.2").is_ok(), "{slot} should validate");
            m.permissions.retain(|p| p != "prompt.write");
            assert!(
                expect_err(&m, "0.3.2").contains(&format!("The slot \"{slot}\" needs the permission \"prompt.write\"."))
            );
        }
    }

    #[test]
    fn phase_four_slots_validate_their_permissions() {
        let mut card = extension();
        card.slots = vec!["card.assist".to_string()];
        card.events.clear();
        card.permissions = vec![
            "cards.read".to_string(),
            "pipeline.provide".to_string(),
        ];
        assert!(card.validate("0.3.2").is_ok());
        card.permissions.retain(|p| p != "cards.read");
        assert!(
            expect_err(&card, "0.3.2")
                .contains("The slot \"card.assist\" needs the permission \"cards.read\".")
        );

        let mut world = extension();
        world.slots = vec!["world.convert".to_string()];
        world.events.clear();
        world.permissions = vec![
            "cards.read".to_string(),
            "chat.read".to_string(),
            "memory.read".to_string(),
            "pipeline.provide".to_string(),
        ];
        assert!(world.validate("0.3.2").is_ok());
        world.permissions.retain(|p| p != "memory.read");
        assert!(
            expect_err(&world, "0.3.2")
                .contains("The slot \"world.convert\" needs the permission \"memory.read\".")
        );

        let mut import = extension();
        import.slots = vec!["import.format".to_string()];
        import.events.clear();
        import.permissions = vec!["pipeline.provide".to_string()];
        assert!(import.validate("0.3.2").is_ok());
        import.permissions.clear();
        assert!(
            expect_err(&import, "0.3.2")
                .contains("The slot \"import.format\" needs the permission \"pipeline.provide\".")
        );
    }

    #[test]
    fn unknown_and_duplicate_slots_are_rejected() {
        let mut m = extension();
        m.slots = vec!["nonsense".to_string()];
        assert!(expect_err(&m, "0.3.2").contains("Unknown slot \"nonsense\"."));
        let mut m = extension();
        m.slots = vec!["summary".to_string(), "summary".to_string()];
        assert!(expect_err(&m, "0.3.2").contains("Duplicate slot \"summary\"."));
    }

    #[test]
    fn events_need_background_and_permissions() {
        let mut m = extension();
        m.background = false;
        m.slots = vec![];
        assert!(expect_err(&m, "0.3.2").contains("Slots and events need \"background\": true."));

        let mut m = extension();
        m.events = vec!["nonsense".to_string()];
        assert!(expect_err(&m, "0.3.2").contains("Unknown event \"nonsense\"."));

        // Every event needs chat.read (drop the slots first: summary needs it too).
        let mut m = extension();
        m.permissions = m
            .permissions
            .iter()
            .filter(|p| p.as_str() != "chat.read")
            .cloned()
            .collect();
        m.slots = vec![];
        assert!(
            expect_err(&m, "0.3.2")
                .contains("The event \"chat.opened\" needs the permission \"chat.read\".")
        );

        // summary.updated also needs memory.read.
        let mut m = extension();
        m.permissions = m
            .permissions
            .iter()
            .filter(|p| p.as_str() != "memory.read")
            .cloned()
            .collect();
        // memory.recall slot needs memory.read first; drop the slots to isolate the event rule.
        m.slots = vec![];
        assert!(
            expect_err(&m, "0.3.2")
                .contains("The event \"summary.updated\" needs the permission \"memory.read\".")
        );
    }

    #[test]
    fn setting_rules() {
        // Duplicate id.
        let mut m = extension();
        m.settings = vec![
            serde_json::from_str(r#"{"id":"a","label":"A","type":"boolean"}"#).unwrap(),
            serde_json::from_str(r#"{"id":"a","label":"B","type":"boolean"}"#).unwrap(),
        ];
        assert!(expect_err(&m, "0.3.2").contains("Duplicate setting id \"a\"."));

        // Select default not among the options.
        let mut m = extension();
        m.settings = vec![serde_json::from_str(
            r#"{"id":"s","label":"S","type":"select","default":"c",
                "options":[{"value":"a","label":"A"},{"value":"b","label":"B"}]}"#,
        )
        .unwrap()];
        assert!(
            expect_err(&m, "0.3.2")
                .contains("Setting \"s\" default must be one of the option values.")
        );

        // Select without options.
        let mut m = extension();
        m.settings = vec![serde_json::from_str(r#"{"id":"s","label":"S","type":"select"}"#).unwrap()];
        assert!(
            expect_err(&m, "0.3.2").contains("Setting \"s\" of type select needs at least one option.")
        );

        // Number default out of range.
        let mut m = extension();
        m.settings = vec![serde_json::from_str(
            r#"{"id":"n","label":"N","type":"number","min":0,"max":1,"default":5}"#,
        )
        .unwrap()];
        assert!(
            expect_err(&m, "0.3.2").contains("Setting \"n\" default is outside min..max.")
        );

        // min > max.
        let mut m = extension();
        m.settings = vec![serde_json::from_str(
            r#"{"id":"n","label":"N","type":"number","min":5,"max":1}"#,
        )
        .unwrap()];
        assert!(expect_err(&m, "0.3.2").contains("Setting \"n\" min must not exceed max."));

        // Default with the wrong JSON type.
        let mut m = extension();
        m.settings = vec![serde_json::from_str(
            r#"{"id":"b","label":"B","type":"boolean","default":"yes"}"#,
        )
        .unwrap()];
        assert!(expect_err(&m, "0.3.2").contains("Setting \"b\" default must be a boolean."));

        // Bad id, empty label, unknown kind, bad scope, unknown slot ref.
        for bad in [
            r#"{"id":"no spaces","label":"A","type":"boolean"}"#,
            r#"{"id":"a","label":"","type":"boolean"}"#,
            r#"{"id":"a","label":"A","type":"color"}"#,
            r#"{"id":"a","label":"A","type":"boolean","scope":"world"}"#,
            r#"{"id":"a","label":"A","type":"boolean","slot":"summary"}"#,
        ] {
            let mut m = extension();
            m.slots = vec![];
            m.settings = vec![serde_json::from_str(bad).unwrap()];
            assert!(m.validate("0.3.2").is_err(), "setting {bad} should fail");
        }

        // text maxLength out of range; connection must name text or image.
        let mut m = extension();
        m.settings = vec![serde_json::from_str(
            r#"{"id":"t","label":"T","type":"text","maxLength":0}"#,
        )
        .unwrap()];
        assert!(m.validate("0.3.2").is_err());
        let mut m = extension();
        m.settings = vec![serde_json::from_str(
            r#"{"id":"c","label":"C","type":"connection"}"#,
        )
        .unwrap()];
        assert!(m.validate("0.3.2").is_err());

        // Too many settings.
        let mut m = extension();
        m.settings = (0..51)
            .map(|i| SettingDecl {
                id: format!("s{i}"),
                label: "S".to_string(),
                help: None,
                kind: "boolean".to_string(),
                default: None,
                min: None,
                max: None,
                step: None,
                options: vec![],
                max_length: None,
                scope: None,
                section: None,
                slot: None,
                connection: None,
            })
            .collect();
        assert!(expect_err(&m, "0.3.2").contains("Too many settings (max 50)."));
    }
}
