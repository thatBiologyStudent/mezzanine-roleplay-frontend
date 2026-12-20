#!/bin/bash
# build-mac.command -- add the macOS (Apple silicon) dmg to an existing release.
#
# Double-click to run, or: bash build-mac.command
# Rehearse without changing anything:  DRY_RUN=1 bash build-mac.command
#
# Run this from scripts/ inside your normal clone of
# thatBiologyStudent/mezzanine-roleplay-frontend, AFTER the Windows/Android
# builds and the GitHub release vX.Y.Z have been made on the Windows PC.
# The script builds the version found in src-tauri/tauri.conf.json with tauri
# (aarch64-apple-darwin, dmg bundle, ad-hoc signature -- there is no paid
# Apple developer account), copies the dmg to the Desktop and offers to
# upload it to the existing GitHub release. It never creates releases or
# tags, never commits or pushes. Build output (src-tauri/target, node_modules,
# dist) is deleted afterwards; the clone itself is kept.
#
# Environment: MEZZ_OUT_DIR (default ~/Desktop), CARGO_TARGET_DIR (build
# output location, default the cargo default src-tauri/target), KEEP_BUILD=1
# (keep the build output), DRY_RUN=1 (rehearsal).

set -eo pipefail

DRY_RUN="${DRY_RUN:-0}"

# Finder double-click gives a minimal PATH; add the usual install locations.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.cargo/bin:$HOME/.bun/bin"
if [ -f "$HOME/.cargo/env" ]; then
  . "$HOME/.cargo/env"
fi

is_dry() { [ "$DRY_RUN" = "1" ]; }

say() { echo "$*"; }

DIED=0
die() {
  DIED=1
  echo "ERROR: $*" >&2
  read -r -p "Press Enter to close this window..." || true
  exit 1
}

# Run a state-changing command, or just print it in a dry run.
run() {
  if is_dry; then
    say "+ $*"
  else
    eval "$*"
  fi
}

# y/n question; "(y/n)" is appended to the prompt.
confirm() {
  local answer=""
  read -r -p "$1 (y/n) " answer || true
  [ "$answer" = "y" ] || [ "$answer" = "Y" ]
}

BUILT=0
CLEANED=0
CHECKED_OUT_TAG=0
UPLOAD_OK=0
TARGET_DIR_FROM_ENV=0

# Remove build output (the clone itself is kept). Also called from the EXIT
# trap when the script stops after BUILT=1, unless KEEP_BUILD=1. Switches back
# to the branch we started on if we checked out the tag.
cleanup() {
  [ "$CLEANED" = "1" ] && return 0
  CLEANED=1
  if [ "$BUILT" = "1" ] && [ "${KEEP_BUILD:-0}" != "1" ]; then
    say "Cleaning up build output (the clone itself is kept) ..."
    if [ "$TARGET_DIR_FROM_ENV" = "1" ]; then
      say "Note: CARGO_TARGET_DIR ($CARGO_TARGET_DIR) came from your environment and was left in place."
    else
      run "rm -rf \"$PWD/src-tauri/target\""
    fi
    run "rm -rf node_modules dist"
    if is_dry; then
      say "(DRY RUN: would now ask about deleting the download caches ~/.cargo/registry and ~/.bun/install/cache)"
    elif confirm "Also delete the download caches (Rust packages in ~/.cargo/registry and bun packages in ~/.bun/install/cache, about 1-2 GB; they are downloaded again next time)?"; then
      run "rm -rf \"$HOME/.cargo/registry/cache\" \"$HOME/.cargo/registry/src\" \"$HOME/.bun/install/cache\""
    fi
  elif [ "$BUILT" = "1" ]; then
    say "KEEP_BUILD=1: keeping the build output (src-tauri/target, node_modules, dist)."
  fi
  if [ "$CHECKED_OUT_TAG" = "1" ]; then
    say "Switching back to $START_REF ..."
    run "git checkout --quiet \"$START_REF\""
    CHECKED_OUT_TAG=0
  fi
}

# Report unexpected non-zero exits, and clean up if we stop after the build
# started or after checking out the tag.
on_exit() {
  code=$?
  if [ "$code" -ne 0 ] && [ "$DIED" != "1" ]; then
    say "ERROR: script stopped unexpectedly (exit code $code)."
    read -r -p "Press Enter to close this window..." || true
  fi
  if [ "$BUILT" = "1" ] || [ "$CHECKED_OUT_TAG" = "1" ]; then
    cleanup || true
  fi
}
trap on_exit EXIT

main() {
  # 1. Work in the clone this script lives in (it lives in scripts/).
  cd "$(dirname "$0")/.." || die "Cannot change to the repository root."
  if [ ! -f src-tauri/tauri.conf.json ] || ! grep -q '"identifier"[[:space:]]*:[[:space:]]*"app.mezzanine.client"' src-tauri/tauri.conf.json; then
    die "This is not a clone of https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend.git. Run this script from scripts/ inside such a clone."
  fi

  # 2. macOS on Apple silicon only, plus prerequisites. Missing tools are
  # offered for install, never silently installed.
  [ "$(uname -s)" = "Darwin" ] || die "This script only runs on macOS (found $(uname -s))."
  [ "$(uname -m)" = "arm64" ] || die "This script builds for Apple silicon; this Mac is $(uname -m)."

  if ! xcode-select -p >/dev/null 2>&1; then
    say "Xcode Command Line Tools are not installed (full Xcode is not needed)."
    if confirm "Run xcode-select --install now?"; then
      run "xcode-select --install"
    fi
    die "finish the installer, then run this script again"
  fi

  command -v git >/dev/null 2>&1 || die "git not found; it comes with the Xcode Command Line Tools (xcode-select --install)."

  if ! command -v cargo >/dev/null 2>&1; then
    say "Rust (cargo) is not installed."
    if confirm "Install Rust with rustup (minimal profile)?"; then
      run "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal"
      [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
      export PATH="$HOME/.cargo/bin:$PATH"
    else
      die "Rust is required to build the app."
    fi
  fi
  if command -v rustup >/dev/null 2>&1; then
    run "rustup target add aarch64-apple-darwin"
  fi

  if ! command -v bun >/dev/null 2>&1; then
    say "bun is not installed."
    if confirm "Install bun?"; then
      run "curl -fsSL https://bun.sh/install | bash"
      export PATH="$HOME/.bun/bin:$PATH"
    else
      die "bun is required to build the app."
    fi
  fi

  # 3. gh: only needed for the upload step.
  REPO_SLUG="thatBiologyStudent/mezzanine-roleplay-frontend"
  if ! command -v gh >/dev/null 2>&1; then
    say "gh not found: the upload step will be skipped. (brew install gh to enable it.)"
  elif ! gh auth status >/dev/null 2>&1; then
    say "gh is installed but not logged in."
    if confirm "Log in now (gh auth login --web --git-protocol https)?"; then
      run "gh auth login --web --git-protocol https" || say "Login failed; continuing without upload."
      if gh auth status >/dev/null 2>&1; then
        UPLOAD_OK=1
      else
        say "Not logged in; continuing without upload."
      fi
    else
      say "Continuing without upload."
    fi
  else
    UPLOAD_OK=1
  fi

  # 4. The working tree must be clean.
  [ -z "$(git status --porcelain)" ] || die "Uncommitted or untracked changes in this clone. Commit, stash or delete them first ('git status' shows what)."

  # 5. Remember where we are, then update.
  if BRANCH=$(git symbolic-ref -q --short HEAD); then
    START_REF="$BRANCH"
    say "Updating $BRANCH ..."
    run "git pull --ff-only" || die "git pull --ff-only failed."
  else
    START_REF=$(git rev-parse HEAD)
  fi
  run "git fetch --tags --quiet" || die "git fetch --tags failed (network issue?)."

  # 6. Version comes from tauri.conf.json (no node needed).
  VERSION=$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([0-9][0-9.]*\)".*/\1/p' src-tauri/tauri.conf.json | head -n 1)
  [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Could not read an X.Y.Z version from src-tauri/tauri.conf.json."
  TAG="v$VERSION"
  say "Building Mezzanine $VERSION"

  # 7. The tag -- and, if uploading, the release -- must already exist.
  git rev-parse -q --verify "refs/tags/$TAG" >/dev/null || die "Tag $TAG not found. Make the Windows/Android release first (release.ps1), then run this again."
  if [ "$UPLOAD_OK" = "1" ]; then
    gh release view "$TAG" --repo "$REPO_SLUG" >/dev/null 2>&1 || die "GitHub release $TAG not found. Make the Windows/Android release first (release.ps1), then run this again."
  fi

  # 8. If HEAD has moved on since the tag, offer to build exactly the tag.
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse "$TAG^{commit}")" ]; then
    say "HEAD has moved on since $TAG; the dmg should contain exactly the released code."
    if confirm "Build the code of $TAG (recommended)?"; then
      run "git checkout --quiet $TAG"
      CHECKED_OUT_TAG=1
    else
      die "Aborted. Nothing was built."
    fi
  fi

  # 9. Show the plan and ask before doing anything.
  OUT="${MEZZ_OUT_DIR:-$HOME/Desktop}"
  if [ "$UPLOAD_OK" = "1" ]; then
    UPLOAD_TEXT="yes, to the GitHub release $TAG"
  else
    UPLOAD_TEXT="no (gh missing or not logged in)"
  fi
  cat <<EOF
Plan:
  version:  $VERSION (tag $TAG)
  build:    bun x tauri build --target aarch64-apple-darwin --bundles dmg
  dmg to:   $OUT
  upload:   $UPLOAD_TEXT
  cleanup:  deletes src-tauri/target, node_modules and dist afterwards
            (the clone itself is kept)

Disk: about 1 GB of downloads the first time (Rust crates + node modules) and
3-4 GB of build output, which is deleted at the end.
EOF
  confirm "Continue?" || { say "Aborted."; exit 0; }

  # 10. Node modules. BUILT=1 arms the cleanup trap from here on.
  BUILT=1
  say "Installing node modules ..."
  run "bun install --frozen-lockfile"

  # 11. Build the dmg. Ad-hoc signature, so Apple silicon does not call the
  # app damaged (there is no paid Apple developer account). CARGO_TARGET_DIR
  # from the environment is respected; otherwise cargo's default
  # (src-tauri/target) is used. Nothing new is exported.
  TARGET_DIR_FROM_ENV=0
  if [ -z "${CARGO_TARGET_DIR:-}" ]; then
    TARGET_DIR="$PWD/src-tauri/target"
  else
    TARGET_DIR="$CARGO_TARGET_DIR"
    TARGET_DIR_FROM_ENV=1
  fi
  export CARGO_INCREMENTAL=0
  export CARGO_PROFILE_RELEASE_DEBUG=0
  export APPLE_SIGNING_IDENTITY="-"
  say "Building (this takes a while) ..."
  run "bun x tauri build --target aarch64-apple-darwin --bundles dmg"
  unset CARGO_INCREMENTAL CARGO_PROFILE_RELEASE_DEBUG APPLE_SIGNING_IDENTITY

  # 12. Find the dmg and copy it to the output directory.
  DMG_DIR="$TARGET_DIR/aarch64-apple-darwin/release/bundle/dmg"
  DMG_NAME="Mezzanine_${VERSION}_aarch64.dmg"
  if is_dry; then
    say "(DRY RUN: would now look for the dmg $DMG_NAME in $DMG_DIR)"
    DMG_PATH="$DMG_DIR/$DMG_NAME"
  else
    DMG_PATH="$DMG_DIR/$DMG_NAME"
    [ -f "$DMG_PATH" ] || die "No dmg found at $DMG_PATH after the build."
  fi
  run "mkdir -p \"$OUT\""
  run "cp \"$DMG_PATH\" \"$OUT/\""
  say "dmg: $OUT/$DMG_NAME"
  if ! is_dry; then
    ls -lh "$OUT/$DMG_NAME"
  fi

  # 13. Optional upload to the existing GitHub release (never creates one,
  # never commits or pushes).
  if [ "$UPLOAD_OK" = "1" ]; then
    if confirm "Upload $DMG_NAME to the GitHub release $TAG?"; then
      run "gh release upload \"$TAG\" \"$OUT/$DMG_NAME\" --repo \"$REPO_SLUG\" --clobber"
    fi
  else
    say "Upload skipped (gh missing or not logged in)."
  fi

  # 14. Cleanup (also runs from the EXIT trap if we stop after BUILT=1).
  cleanup

  # 15. Done.
  say ""
  say "Done. dmg: $OUT/$DMG_NAME"
  say "Note for testers: the app is unsigned (ad-hoc signature), so the first launch needs"
  say "a right-click > Open, or System Settings > Privacy & Security > Open Anyway."
  read -r -p "Press Enter to close this window..." || true
}

main "$@"
