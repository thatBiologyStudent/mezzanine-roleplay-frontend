# Design

Your addon runs inside Mezzanine, so it should look like it belongs there.

## Use the tokens and helpers

The template's `ui/tokens.css` is the full list of Mezzanine's design tokens as
CSS variables — open it for the complete set. The ones you will reach for most:

- surfaces: `--mz-bg` (page), `--mz-surface`, `--mz-surface-2`, `--mz-border`;
- text: `--mz-text`, `--mz-text-2`, `--mz-text-3` (muted), `--mz-text-4` (faint);
- accents: `--mz-accent` (`#D99B3E`, the amber) and `--mz-accent-hover`,
  `--mz-danger` for errors;
- `--mz-radius` / `--mz-radius-lg` for corners, `--mz-font-sans` /
  `--mz-font-display` for type.

`ui/components.ts` has small DOM helpers (`button`, `field`, `inputElement`,
`card`, `tabs`) styled from those variables. Use them, or copy the values into
your own styles.

The app also applies its live theme tokens as CSS variables on `<html>` when
your addon connects, so prefer variables over hard-coded colours.

Dark surfaces, thin borders, amber for primary actions, muted greys for
secondary text — that is the house style. See `ui/README.md` in the template.

## Phones

On a phone the addon view is full screen; on desktop it sits in the centre
column and can be narrow. Design for narrow widths first:

- single-column layouts, wrapping rows;
- touch targets at least ~40 px tall;
- no hover-only affordances (phones have no hover);
- test at ~360 px width.

## What the sandbox blocks

Your page runs in a sandboxed frame without `allow-same-origin`, and the CSP
allows no inline scripts and no remote code. In practice:

- **No `alert()`, `confirm()` or `window.open()`** — the sandbox blocks them
  (and `allow-popups` only permits popups the user could open themselves; do
  not rely on it). Use `mz.ui.toast` for notifications and in-page dialogs
  (an overlay `<div>` in your own page) for decisions.
- **No inline `<script>`** in your HTML — put code in module files.
- **No remote scripts, styles or fonts.** `script-src`, `style-src` and
  `font-src` allow only your own files (styles also allow inline `style`
  attributes). Bundle fonts as woff2 files in the addon if you need them;
  otherwise use system font stacks.
- **Remote images and media** load only from sites declared in `network` (plus
  `data:` and `blob:` URLs, which always work). An undeclared remote image
  simply does not load — check the browser console for the CSP violation if
  one goes missing.
- **No top navigation** — you cannot navigate the app window or your parent.

## Keep the bundle small

Install limits are 50 MB unpacked and 2000 files, but small is polite: users
download updates over their connection, and the app re-downloads on updates.
Tree-shake, avoid heavy frameworks for small tools, and compress images. The
template's example builds to a few kilobytes.
