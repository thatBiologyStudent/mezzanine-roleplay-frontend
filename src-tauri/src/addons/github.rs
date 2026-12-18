//! GitHub releases client for addon installs and update checks.
//!
//! Uses `tauri_plugin_http::reqwest` — re-exported by the http plugin the app already
//! depends on, so no separate reqwest dependency. Responses are read as text and parsed
//! with serde_json, and downloads are read chunk by chunk (`Response::chunk`), so no
//! extra reqwest features are needed.

use std::time::Duration;

use tauri_plugin_http::reqwest;

use super::install::MAX_FILE_BYTES;
use super::manifest::{parse_semver, semver_cmp};

/// The single .mzaddon asset of a release.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseAsset {
    pub name: String,
    /// browser_download_url
    pub url: String,
    pub size: u64,
    /// GitHub's "digest" field, e.g. "sha256:<hex>"; None on older releases.
    pub digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub tag: String,
    pub prerelease: bool,
    pub asset: ReleaseAsset,
}

/// The API base URL. Overridable in debug builds only (MEZZANINE_GITHUB_API) so a
/// local fake server works in tests and development; release builds always use GitHub.
fn api_base() -> String {
    if cfg!(debug_assertions) {
        if let Ok(base) = std::env::var("MEZZANINE_GITHUB_API") {
            let base = base.trim().trim_end_matches('/');
            if !base.is_empty() {
                return base.to_string();
            }
        }
    }
    "https://api.github.com".to_string()
}

/// True when the debug override is active: any asset URL and redirect host is allowed
/// then, so a local fake server works.
fn allow_any_host() -> bool {
    cfg!(debug_assertions)
        && std::env::var("MEZZANINE_GITHUB_API")
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
}

fn api_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mezzanine-Addons")
        .timeout(Duration::from_secs(30))
        // API calls never redirect; only the asset download may (see download_client).
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Could not start the HTTP client: {e}"))
}

fn download_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mezzanine-Addons")
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            // GitHub redirects asset downloads to objects.githubusercontent.com /
            // release-assets.githubusercontent.com; only GitHub hosts may be followed.
            if allow_any_host() || github_host(attempt.url().host_str().unwrap_or("")) {
                attempt.follow()
            } else {
                attempt.error("refusing a redirect to a host outside GitHub")
            }
        }))
        .build()
        .map_err(|e| format!("Could not start the HTTP client: {e}"))
}

/// github.com and its asset hosts (objects.githubusercontent.com, …).
fn github_host(host: &str) -> bool {
    host == "github.com" || host == "githubusercontent.com" || host.ends_with(".githubusercontent.com")
}

fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s != "."
        && s != ".."
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

/// Parse `owner/repo` or `https://github.com/owner/repo` (trailing `/`, `.git` and
/// extra path segments like `/releases` are tolerated) into (owner, repo).
pub fn parse_repo(input: &str) -> Result<(String, String), String> {
    let trimmed = input.trim();
    let path = if let Some(rest) = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))
    {
        rest
    } else if trimmed.contains("://") {
        return Err("Use a github.com link or owner/repo.".to_string());
    } else {
        trimmed
    };
    let mut segments = path.trim_start_matches('/').split('/');
    let owner = segments.next().unwrap_or("");
    let repo = segments.next().unwrap_or("");
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    if !valid_name(owner) || !valid_name(repo) {
        return Err("Use owner/repo, for example thatBio/dramatis-addons.".to_string());
    }
    Ok((owner.to_string(), repo.to_string()))
}

fn rate_limited(res: &reqwest::Response) -> bool {
    (res.status() == reqwest::StatusCode::FORBIDDEN
        || res.status() == reqwest::StatusCode::TOO_MANY_REQUESTS)
        && res
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            == Some("0")
}

/// The latest release carrying exactly one .mzaddon asset. With `include_prerelease`,
/// the first non-draft of the ten most recent releases (pre-releases included);
/// otherwise GitHub's latest stable release.
pub async fn latest_release(
    owner: &str,
    repo: &str,
    include_prerelease: bool,
) -> Result<Release, String> {
    let base = api_base();
    let url = if include_prerelease {
        format!("{base}/repos/{owner}/{repo}/releases?per_page=10")
    } else {
        format!("{base}/repos/{owner}/{repo}/releases/latest")
    };
    let res = api_client()?
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    let status = res.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(format!("No release found for {owner}/{repo}."));
    }
    if rate_limited(&res) {
        return Err("GitHub's hourly limit was reached; try again later.".to_string());
    }
    if !status.is_success() {
        return Err(format!("GitHub returned HTTP {}.", status.as_u16()));
    }
    let text = res
        .text()
        .await
        .map_err(|e| format!("Could not read GitHub's answer: {e}"))?;
    let json: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "GitHub's answer was not valid JSON.".to_string())?;
    parse_release(&json, include_prerelease)
}

/// Pick the release out of the API answer. Pure: unit-tested without network.
fn parse_release(json: &serde_json::Value, include_prerelease: bool) -> Result<Release, String> {
    let release = if include_prerelease {
        let arr = json
            .as_array()
            .ok_or_else(|| "GitHub's answer had an unexpected shape.".to_string())?;
        arr.iter()
            .find(|r| r.get("draft").and_then(|d| d.as_bool()) == Some(false))
            .ok_or_else(|| "No release found.".to_string())?
    } else {
        json
    };
    let tag = release
        .get("tag_name")
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string();
    let prerelease = release
        .get("prerelease")
        .and_then(|p| p.as_bool())
        .unwrap_or(false);
    let asset = pick_asset(release)?;
    Ok(Release {
        tag,
        prerelease,
        asset,
    })
}

/// The single asset whose name ends in .mzaddon; zero or several is an error.
/// The size cap is enforced here, before anything is downloaded. Pure: unit-tested.
fn pick_asset(release: &serde_json::Value) -> Result<ReleaseAsset, String> {
    let empty = Vec::new();
    let assets = release
        .get("assets")
        .and_then(|a| a.as_array())
        .unwrap_or(&empty);
    let matching: Vec<&serde_json::Value> = assets
        .iter()
        .filter(|a| {
            a.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.ends_with(".mzaddon"))
                .unwrap_or(false)
        })
        .collect();
    if matching.is_empty() {
        return Err("The release has no .mzaddon file.".to_string());
    }
    if matching.len() > 1 {
        return Err("The release has several .mzaddon files; expected exactly one.".to_string());
    }
    let a = matching[0];
    let name = a
        .get("name")
        .and_then(|n| n.as_str())
        .unwrap_or("")
        .to_string();
    let url = a
        .get("browser_download_url")
        .and_then(|u| u.as_str())
        .unwrap_or("")
        .to_string();
    if url.is_empty() {
        return Err("The release asset has no download URL.".to_string());
    }
    let size = a.get("size").and_then(|s| s.as_u64()).unwrap_or(0);
    if size > MAX_FILE_BYTES {
        return Err("That addon file is too large (max 50 MB).".to_string());
    }
    let digest = a
        .get("digest")
        .and_then(|d| d.as_str())
        .map(str::to_string);
    Ok(ReleaseAsset {
        name,
        url,
        size,
        digest,
    })
}

/// Download a release asset, enforcing the size cap while reading, and verify
/// GitHub's digest when the release carries one.
pub async fn download_asset(asset: &ReleaseAsset) -> Result<Vec<u8>, String> {
    if asset.size > MAX_FILE_BYTES {
        return Err("That addon file is too large (max 50 MB).".to_string());
    }
    let mut res = download_client()?
        .get(&asset.url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not download the addon: {e}"))?;
    if !res.status().is_success() {
        return Err(format!(
            "The download failed (HTTP {}).",
            res.status().as_u16()
        ));
    }
    if let Some(len) = res.content_length() {
        if len > MAX_FILE_BYTES {
            return Err("That addon file is too large (max 50 MB).".to_string());
        }
    }
    // Read chunk by chunk so the cap is enforced while reading, not after.
    let mut bytes: Vec<u8> = Vec::new();
    loop {
        match res.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len() + chunk.len() > MAX_FILE_BYTES as usize {
                    return Err("That addon file is too large (max 50 MB).".to_string());
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => return Err(format!("The download was interrupted: {e}")),
        }
    }
    verify_digest(&bytes, asset.digest.as_deref())?;
    Ok(bytes)
}

/// Check GitHub's sha256 digest when the release carries one. Releases without a
/// digest are accepted: the download is HTTPS straight from GitHub, and older
/// releases predate the digest field. Unknown digest formats are accepted too —
/// only sha256 can be verified here. Pure: unit-tested.
pub fn verify_digest(bytes: &[u8], digest: Option<&str>) -> Result<(), String> {
    use sha2::Digest;
    let Some(d) = digest else {
        return Ok(());
    };
    let Some(hex) = d.strip_prefix("sha256:") else {
        return Ok(());
    };
    let actual = sha2::Sha256::digest(bytes);
    let actual_hex: String = actual.iter().map(|b| format!("{b:02x}")).collect();
    if !actual_hex.eq_ignore_ascii_case(hex) {
        return Err("The download doesn't match GitHub's checksum.".to_string());
    }
    Ok(())
}

/// The release tag as a hint only: a tag that parses as a semver (a leading `v` is
/// stripped) not greater than the active version means "up to date" without
/// downloading. An unparseable tag gives no hint — the downloaded manifest's
/// version decides then.
pub fn tag_says_up_to_date(tag: &str, active_version: &str) -> bool {
    let tag = tag.trim().trim_start_matches('v');
    match (
        parse_semver(tag),
        parse_semver(active_version),
    ) {
        (Some(t), Some(a)) => semver_cmp(&t, &a) != std::cmp::Ordering::Greater,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parse_repo_accepts_common_forms() {
        assert_eq!(
            parse_repo("owner/repo").unwrap(),
            ("owner".to_string(), "repo".to_string())
        );
        assert_eq!(
            parse_repo("https://github.com/owner/repo").unwrap(),
            ("owner".to_string(), "repo".to_string())
        );
        assert_eq!(
            parse_repo("https://github.com/owner/repo/").unwrap(),
            ("owner".to_string(), "repo".to_string())
        );
        assert_eq!(
            parse_repo("https://github.com/owner/repo.git").unwrap(),
            ("owner".to_string(), "repo".to_string())
        );
        assert_eq!(
            parse_repo("https://github.com/owner/repo/releases").unwrap(),
            ("owner".to_string(), "repo".to_string())
        );
        assert_eq!(
            parse_repo("  owner/repo  ").unwrap(),
            ("owner".to_string(), "repo".to_string())
        );
        assert_eq!(
            parse_repo("my-owner_1/repo.name-2").unwrap(),
            ("my-owner_1".to_string(), "repo.name-2".to_string())
        );
    }

    #[test]
    fn parse_repo_rejects_bad_input() {
        assert!(parse_repo("owner").is_err());
        assert!(parse_repo("").is_err());
        assert!(parse_repo("https://evil.com/owner/repo").is_err());
        assert!(parse_repo("owner/re po").is_err());
        assert!(parse_repo("./repo").is_err());
        assert!(parse_repo("owner/..").is_err());
        assert!(parse_repo(&format!("{}/repo", "a".repeat(101))).is_err());
        assert!(parse_repo("/repo").is_err());
    }

    fn release_json(assets: serde_json::Value) -> serde_json::Value {
        json!({
            "tag_name": "v1.2.0",
            "prerelease": false,
            "draft": false,
            "assets": assets,
        })
    }

    fn asset(name: &str, size: u64) -> serde_json::Value {
        json!({
            "name": name,
            "browser_download_url": format!("https://github.com/o/r/releases/download/v1/{name}"),
            "size": size,
            "digest": null,
        })
    }

    #[test]
    fn pick_asset_takes_the_single_mzaddon() {
        let release = release_json(json!([
            asset("addon.mzaddon", 1024),
            asset("source.zip", 2048),
        ]));
        let parsed = parse_release(&release, false).unwrap();
        assert_eq!(parsed.tag, "v1.2.0");
        assert_eq!(parsed.asset.name, "addon.mzaddon");
        assert_eq!(parsed.asset.size, 1024);
        assert!(parsed.asset.digest.is_none());
    }

    #[test]
    fn pick_asset_rejects_zero_or_several() {
        let none = release_json(json!([asset("source.zip", 1)]));
        assert!(parse_release(&none, false).unwrap_err().contains("no .mzaddon"));
        let two = release_json(json!([asset("a.mzaddon", 1), asset("b.mzaddon", 1)]));
        assert!(parse_release(&two, false).unwrap_err().contains("several"));
    }

    #[test]
    fn pick_asset_enforces_the_size_cap() {
        let big = release_json(json!([asset("addon.mzaddon", MAX_FILE_BYTES + 1)]));
        assert!(parse_release(&big, false).unwrap_err().contains("too large"));
    }

    #[test]
    fn prerelease_list_skips_drafts() {
        let list = json!([
            { "tag_name": "v2.0.0-rc1", "prerelease": true, "draft": true,
              "assets": [asset("a.mzaddon", 1)] },
            { "tag_name": "v2.0.0-rc1", "prerelease": true, "draft": false,
              "assets": [asset("a.mzaddon", 1)] },
        ]);
        let parsed = parse_release(&list, true).unwrap();
        assert!(parsed.prerelease);
        assert_eq!(parsed.tag, "v2.0.0-rc1");
        // A list of only drafts is an error.
        let drafts = json!([
            { "tag_name": "v1", "draft": true, "assets": [asset("a.mzaddon", 1)] }
        ]);
        assert!(parse_release(&drafts, true).is_err());
    }

    #[test]
    fn digest_match_mismatch_and_absent() {
        // sha256("hello"), the well-known test vector.
        let hello_hex = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        assert!(verify_digest(b"hello", Some(&format!("sha256:{hello_hex}"))).is_ok());
        let upper = format!("sha256:{}", hello_hex.to_uppercase());
        assert!(verify_digest(b"hello", Some(&upper)).is_ok());
        let err = verify_digest(b"hello", Some("sha256:00")).unwrap_err();
        assert!(err.contains("checksum"));
        assert!(verify_digest(b"goodbye", Some(&format!("sha256:{hello_hex}"))).is_err());
        // No digest: accepted (HTTPS from GitHub; older releases have none).
        assert!(verify_digest(b"hello", None).is_ok());
        // Unknown format: accepted (only sha256 can be verified).
        assert!(verify_digest(b"hello", Some("md5:abc")).is_ok());
    }

    #[test]
    fn tag_hint_compares_semver() {
        assert!(tag_says_up_to_date("v1.0.0", "1.0.0"));
        assert!(tag_says_up_to_date("1.0.0", "1.0.0"));
        assert!(tag_says_up_to_date("v0.9.0", "1.0.0"));
        assert!(!tag_says_up_to_date("v1.1.0", "1.0.0"));
        assert!(!tag_says_up_to_date("v1.0.1", "1.0.0"));
        // Unparseable tags give no hint — the download decides.
        assert!(!tag_says_up_to_date("release-2024", "1.0.0"));
        assert!(!tag_says_up_to_date("v2", "1.0.0"));
    }
}
