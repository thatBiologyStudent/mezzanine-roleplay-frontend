# Publishing

## Releases

The template ships a GitHub workflow (`.github/workflows/release.yml`) that
runs on any tag starting with `v`:

1. checks out, installs with `npm ci`, builds;
2. fails if the tag is not `v` + the `version` in `manifest.json` — so bump the
   manifest first, then tag;
3. runs `npm run pack` (which re-runs all checks) and attaches
   `release/<id>-<version>.mzaddon` to a GitHub release via
   `softprops/action-gh-release`.

Tags with a `-` in them (like `v1.0.0-beta.1`) are marked as **pre-releases**.
Tag prefixes are fine on the Mezzanine side: `v1.2.0`, `addon-v1.2.0` and bare
`1.2.0` are all recognised when checking whether a release is newer (a prefix
ending in `v` before the version is stripped). The template's own workflow
expects `v` + the manifest version; a repo with its own workflow (like
Dramatis's `addon-v*` tags) just has to attach exactly one `.mzaddon` asset.

To publish manually instead: `npm run pack`, then create a GitHub release and
attach the `.mzaddon` file yourself. Either way, the release must carry
exactly one asset whose name ends in `.mzaddon` — zero or several is an error
on the installing side.

## How users install

- **From GitHub:** Settings → Addons → Add an addon, with `owner/repo` or the
  repo URL. Mezzanine scans the ten most recent releases (drafts skipped) and
  takes the first one that carries a `.mzaddon` asset — for stable users the
  first **non-pre-release** one, for users who enabled **Beta** on that addon
  the first one including pre-releases. Releases without an addon file (web
  releases, source-only tags) are skipped, so a repo can publish other things
  alongside the addon. Mezzanine then downloads the `.mzaddon` asset and shows
  the consent panel.
- **From a file:** Settings → Addons → Install from file… with the `.mzaddon`.

## How updates reach users

The app checks for updates about 15 seconds after start and then every 6 hours
(addons checked less than 6 hours ago are skipped; "Check for update" in
Settings forces a check). Only addons installed from GitHub, enabled, and with
auto-update on are checked — one at a time.

For each addon:

- If the release tag looks like a version not newer than the installed one,
  the app skips the download entirely. Tags may carry a prefix ending in `v`
  before the version — `v1.2.0`, `addon-v1.2.0` and bare `1.2.0` all count.
- Otherwise it downloads and inspects the new package. The manifest id must
  match, and the manifest must pass validation against the running app version
  (otherwise the user sees an "incompatible" note).
- **No new permissions or sites** compared to what the user granted: the
  update installs **silently**. The previous version is kept, so the user can
  roll back.
- **New permissions or sites:** nothing installs yet. The user gets a toast
  with a Review action, and the update waits in Settings → Addons ("Updates
  waiting") until they approve — approving commits with the old grants plus
  the new items. The pending update survives a restart.
- Errors (network down, rate limited) are logged, not nagged about, and one
  addon's failure never blocks the others.

GitHub downloads are checked against the release's `sha256:` digest when
GitHub provides one; a mismatch refuses the install with "The download doesn't
match GitHub's checksum." Older releases without a digest are accepted — the
download is HTTPS straight from GitHub. Release signing (e.g. minisign) is
planned but not built yet.

Size limits on install: the `.mzaddon` file at most 50 MB (refused before
downloading when the release says so), unpacked at most 50 MB and 2000 files.

## Rollback and pausing

Every update keeps the previous version. **Roll back** in Settings → Addons
swaps back to it — and turns **auto-update off**, so the app stops offering
the version the user just moved away from. Re-installing manually from the
same GitHub repo keeps that paused state; installing from a different repo (or
fresh) turns auto-update back on. File and developer installs never
auto-update.

The **Beta** toggle on a GitHub install makes update checks consider
pre-releases. It resets when the install's source changes.

## Version compatibility

- `apiVersion` must be `1` — anything else means the addon needs a newer
  Mezzanine, and the install is refused with that message.
- `minMezzanine` (optional) declares the oldest app version that can run the
  addon; older apps refuse the install.
- `version` is plain semver `x.y.z` with an optional `-pre` suffix; a
  pre-release sorts before the same release (`1.0.0-beta.1` < `1.0.0`), which
  is what makes the Beta channel work.
