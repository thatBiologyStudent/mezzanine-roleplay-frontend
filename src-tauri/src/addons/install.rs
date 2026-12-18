//! Reading and unpacking `.mzaddon` files (zip archives with a `manifest.json`).
//!
//! All structural checks happen before a single byte is written: entry names are
//! validated, the size and entry-count limits are enforced, the manifest must exist and
//! the manifest's entry file must be present.

use std::fs;
use std::io::{Cursor, Read};
use std::path::Path;

use zip::ZipArchive;

use super::manifest::Manifest;

/// Largest total unpacked size (50 MB).
pub const MAX_UNPACKED_BYTES: u64 = 50 * 1024 * 1024;
/// Most entries in one package.
pub const MAX_ENTRIES: usize = 2000;
/// Largest `.mzaddon` file read from disk.
pub const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;

/// A package that passed every structural check, ready to unpack.
struct PreparedAddon {
    manifest: Manifest,
    /// (original name, name after stripping the wrapping prefix, is_dir) in archive order.
    entries: Vec<(String, String, bool)>,
}

/// Read and parse the manifest of an addon package without unpacking it.
/// Structural checks (names, limits, entry file) run here too.
pub fn inspect(bytes: &[u8]) -> Result<Manifest, String> {
    Ok(prepare(bytes)?.manifest)
}

/// Unpack an addon package into `dest_dir`, enforcing every limit.
/// Returns the parsed manifest. Nothing is written if any check fails.
pub fn unpack_to(bytes: &[u8], dest_dir: &Path) -> Result<Manifest, String> {
    let prepared = prepare(bytes)?;
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Could not create the addon folder: {e}"))?;

    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "This file is not a valid addon package.".to_string())?;
    let mut written: u64 = 0;
    for (original, stripped, is_dir) in &prepared.entries {
        if stripped.is_empty() {
            continue; // the wrapping folder's own directory entry
        }
        let out = dest_dir.join(stripped);
        // Defense in depth: the output must stay inside dest_dir.
        if !out.starts_with(dest_dir) {
            return Err(format!("\"{stripped}\" points outside the addon folder."));
        }
        if *is_dir {
            fs::create_dir_all(&out)
                .map_err(|e| format!("Could not create a folder in the addon: {e}"))?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create a folder in the addon: {e}"))?;
        }
        let entry = archive
            .by_name(original)
            .map_err(|_| format!("Could not read \"{original}\" from the package."))?;
        // Guard against lying size headers: never read past the remaining budget + 1.
        let remaining = MAX_UNPACKED_BYTES.saturating_sub(written);
        let mut buf = Vec::new();
        entry
            .take(remaining + 1)
            .read_to_end(&mut buf)
            .map_err(|e| format!("Could not read \"{original}\" from the package: {e}"))?;
        written += buf.len() as u64;
        if written > MAX_UNPACKED_BYTES {
            return Err("The addon is too large when unpacked (max 50 MB).".to_string());
        }
        fs::write(&out, &buf)
            .map_err(|e| format!("Could not write \"{stripped}\" into the addon folder: {e}"))?;
    }
    Ok(prepared.manifest)
}

/// Run every structural check and collect what unpacking needs.
fn prepare(bytes: &[u8]) -> Result<PreparedAddon, String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "This file is not a valid addon package.".to_string())?;
    if archive.len() > MAX_ENTRIES {
        return Err(format!("The addon has too many files (max {MAX_ENTRIES})."));
    }

    let mut raw: Vec<(String, bool)> = Vec::new();
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|_| "Could not read the addon package.".to_string())?;
        let name = file.name().to_string();
        validate_entry_name(&name)?;
        if entry_is_symlink(file.unix_mode()) {
            return Err(format!("\"{name}\" is a link; links are not allowed in addons."));
        }
        let is_dir = file.is_dir();
        if !is_dir {
            total = total.saturating_add(file.size());
            if total > MAX_UNPACKED_BYTES {
                return Err("The addon is too large when unpacked (max 50 MB).".to_string());
            }
        }
        raw.push((name, is_dir));
    }
    if raw.is_empty() {
        return Err("The addon package is empty.".to_string());
    }

    let names: Vec<&str> = raw.iter().map(|(n, _)| n.as_str()).collect();
    let prefix = find_prefix(&names)?;
    let manifest_name = format!("{prefix}manifest.json");
    let manifest_bytes = read_entry(&mut archive, &manifest_name)?;
    let manifest: Manifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|e| format!("manifest.json is not valid JSON: {e}"))?;

    // The manifest's entry file must exist in the package.
    let entry_name = format!("{prefix}{}", manifest.entry);
    if !names.contains(&entry_name.as_str()) {
        return Err(format!(
            "The entry file \"{}\" is missing from the addon.",
            manifest.entry
        ));
    }

    let entries = raw
        .into_iter()
        .map(|(name, is_dir)| {
            let stripped = name[prefix.len()..].to_string();
            (name, stripped, is_dir)
        })
        .collect();
    Ok(PreparedAddon { manifest, entries })
}

/// `manifest.json` must be at the root, or everything may sit in one wrapping
/// top-level folder (then that prefix is stripped).
fn find_prefix(names: &[&str]) -> Result<String, String> {
    const ROOT_ERR: &str = "manifest.json must be at the root of the addon.";
    if names.contains(&"manifest.json") {
        return Ok(String::new());
    }
    let first = names.first().ok_or(ROOT_ERR)?;
    let seg_end = first.find('/').ok_or(ROOT_ERR)?;
    let seg = &first[..seg_end + 1]; // includes the trailing '/'
    if !names.iter().all(|n| n.starts_with(seg)) {
        return Err(ROOT_ERR.to_string());
    }
    if !names.contains(&format!("{seg}manifest.json").as_str()) {
        return Err(ROOT_ERR.to_string());
    }
    Ok(seg.to_string())
}

fn read_entry(archive: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Result<Vec<u8>, String> {
    let mut file = archive
        .by_name(name)
        .map_err(|_| format!("\"{name}\" is missing from the package."))?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)
        .map_err(|e| format!("Could not read \"{name}\": {e}"))?;
    Ok(buf)
}

/// Entry names must be relative, safe paths: no absolutes, drive letters,
/// backslashes, NUL or `..` segments.
fn validate_entry_name(name: &str) -> Result<(), String> {
    let err = || format!("\"{name}\" is not a safe file name in an addon.");
    if name.is_empty() || name.contains('\0') || name.contains('\\') {
        return Err(err());
    }
    if name.starts_with('/') {
        return Err(err());
    }
    let bytes = name.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return Err(err());
    }
    if name.split('/').any(|seg| seg == "..") {
        return Err(err());
    }
    Ok(())
}

/// Symlinks in a zip carry the S_IFLNK file type in their unix mode.
/// (The zip writer used in tests cannot emit them, so this is tested directly.)
fn entry_is_symlink(unix_mode: Option<u32>) -> bool {
    matches!(unix_mode, Some(mode) if mode & 0o170000 == 0o120000)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    const MANIFEST: &str = r#"{"id":"com.example.test","name":"Test","version":"1.0.0","apiVersion":1,"author":"t","entry":"index.html"}"#;

    fn build_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(content.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn good_zip() -> Vec<u8> {
        build_zip(&[
            ("manifest.json", MANIFEST),
            ("index.html", "<h1>hi</h1>"),
            ("main.js", "console.log(1)"),
        ])
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("mz-addon-test-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn inspect_reads_manifest() {
        let manifest = inspect(&good_zip()).unwrap();
        assert_eq!(manifest.id, "com.example.test");
        assert_eq!(manifest.entry, "index.html");
    }

    #[test]
    fn not_a_zip_is_rejected() {
        assert!(inspect(b"this is not a zip").is_err());
    }

    #[test]
    fn missing_manifest_is_rejected() {
        let bytes = build_zip(&[("index.html", "<h1>hi</h1>")]);
        assert!(inspect(&bytes).unwrap_err().contains("manifest.json"));
    }

    #[test]
    fn wrapped_folder_is_accepted_and_stripped() {
        let bytes = build_zip(&[
            ("pkg/manifest.json", MANIFEST),
            ("pkg/index.html", "<h1>hi</h1>"),
            ("pkg/main.js", "console.log(1)"),
        ]);
        let manifest = inspect(&bytes).unwrap();
        assert_eq!(manifest.id, "com.example.test");

        let dir = temp_dir("wrapped");
        let dest = dir.join("out");
        unpack_to(&bytes, &dest).unwrap();
        assert_eq!(
            fs::read_to_string(dest.join("index.html")).unwrap(),
            "<h1>hi</h1>"
        );
        assert!(!dest.join("pkg").exists(), "the wrapping folder is stripped");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn zip_slip_is_rejected() {
        let bytes = build_zip(&[
            ("manifest.json", MANIFEST),
            ("index.html", "<h1>hi</h1>"),
            ("../evil.txt", "pwned"),
        ]);
        assert!(inspect(&bytes).is_err());
        let bytes = build_zip(&[
            ("manifest.json", MANIFEST),
            ("index.html", "<h1>hi</h1>"),
            ("a/../../evil.txt", "pwned"),
        ]);
        assert!(inspect(&bytes).is_err());
    }

    #[test]
    fn absolute_paths_are_rejected() {
        for name in ["/etc/passwd", "C:/evil.txt", "C:\\evil.txt", "a\\b.txt"] {
            let bytes = build_zip(&[
                ("manifest.json", MANIFEST),
                ("index.html", "<h1>hi</h1>"),
                (name, "x"),
            ]);
            assert!(inspect(&bytes).is_err(), "entry {name:?} should fail");
        }
    }

    #[test]
    fn too_many_entries_is_rejected() {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for i in 0..MAX_ENTRIES + 1 {
            writer
                .start_file(format!("f{i}.txt"), SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"x").unwrap();
        }
        let bytes = writer.finish().unwrap().into_inner();
        assert!(inspect(&bytes).unwrap_err().contains("too many files"));
    }

    #[test]
    fn missing_entry_file_is_rejected() {
        let bytes = build_zip(&[("manifest.json", MANIFEST), ("other.js", "x")]);
        assert!(inspect(&bytes).unwrap_err().contains("entry file"));
    }

    #[test]
    fn symlink_modes_are_detected() {
        // The zip writer masks file-type bits, so test the check directly.
        assert!(entry_is_symlink(Some(0o120777))); // S_IFLNK
        assert!(!entry_is_symlink(Some(0o100644))); // S_IFREG
        assert!(!entry_is_symlink(Some(0o040755))); // S_IFDIR
        assert!(!entry_is_symlink(None));
    }

    #[test]
    fn unpack_writes_files() {
        let dir = temp_dir("unpack");
        let dest = dir.join("out");
        let manifest = unpack_to(&good_zip(), &dest).unwrap();
        assert_eq!(manifest.id, "com.example.test");
        assert_eq!(
            fs::read_to_string(dest.join("index.html")).unwrap(),
            "<h1>hi</h1>"
        );
        assert_eq!(
            fs::read_to_string(dest.join("main.js")).unwrap(),
            "console.log(1)"
        );
        fs::remove_dir_all(&dir).ok();
    }
}
