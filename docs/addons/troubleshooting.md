# Troubleshooting

## "My addon runs standalone but nothing happens in Mezzanine" / no welcome

`connect()` waits 5 seconds for the host's `welcome`. If none arrives — you
opened the page in a normal browser tab, or the frame is not hosted by
Mezzanine — the SDK falls back to the mock host and sets `isStandalone = true`.
That is expected outside the app, not an error. Inside Mezzanine, check that
you opened the addon through the app (sidebar row, Open button, New Card menu
or card editor action), not by browsing to the file directly.

## `permission_denied`

The call needs a permission the user did not grant, or — for `net.fetch` — a
site that is not in the manifest's `network` list. Fixes:

- add the permission (or host) to `manifest.json` and reinstall / re-load the
  addon — the user will be asked again;
- for `net.fetch`, remember https is required (http only for `localhost`), IP
  literals are refused, `*.example.com` does not match the bare
  `example.com`, and redirects are not followed — a declared site that
  redirects to another host will not work.

## CORS errors in developer mode

The page loads but its module scripts fail with a CORS error: the dev server
does not send `Access-Control-Allow-Origin: *`. Mezzanine's addon frames have
origin `null`, which only passes with that header. Add `server: { cors: {
origin: '*' } }` to your Vite config (the template already has it).

Also check that `<url>/manifest.json` answers — the app fetches it when you
load the dev addon.

## A remote image, font or script does not load

Installed addons run under a CSP: scripts, styles and fonts come only from
your own files; images and media only from yourself plus the sites declared in
`network` (`data:` and `blob:` URLs always work). A blocked request shows a
CSP violation in the browser console. Fixes: bundle the asset in the addon, or
declare the host in `network` (which the user must approve).

Remember developer mode does **not** apply the CSP — something that works in
dev mode can still be blocked in the packed addon. Test the packed build.

## "That id is already installed from a package. Remove it first."

You are loading a developer-mode addon whose id matches an installed package.
Dev records may not replace package installs. Remove the installed addon in
Settings → Addons first, or change the dev manifest's id.

## "The download doesn't match GitHub's checksum."

The release asset's `sha256:` digest does not match the downloaded file — the
asset changed after the release was published, or the wrong file was attached.
Re-upload the `.mzaddon` to the release (re-running the release workflow is
the cleanest fix).

## The manifest is rejected

`npm run check` (or `scripts/check.mjs`) prints the same plain-language errors
the app shows. Common ones:

- `id "..." must be a lowercase reverse-domain like com.example.addon` — use
  e.g. `com.example.myaddon`; no capitals, no underscores, at least one dot.
- `version "..." must look like 1.2.3` — three numeric parts, optional `-pre`.
- `Unknown permission "..."` — only six permissions exist in API v1:
  `llm.chat`, `images.generate`, `cards.read`, `cards.write`, `personas.read`,
  `chat.read` (see [Permissions](permissions.md)). The error message lists them.
- `network: "..." must be a bare hostname (no scheme, path or port)` — drop
  the `https://`, the path and the `:port`.
- `network: "..." is an IP address; only localhost is allowed` /
  `is a reserved Mezzanine address` — see the host rules in
  [Permissions](permissions.md).
- `entry "..." must be a relative path inside the addon` — no leading `/`, no
  `..`, no backslashes.
- `entry "index.html" does not exist in dist/` — run `npm run build` before
  `npm run pack`.
- `dist/ is missing or older than manifest.json` / `dist/manifest.json differs
  from the project-root manifest.json` — you edited `manifest.json` (or
  deleted `dist/`) after the last build. Run `npm run build`, then pack again.

## Installs fail with size errors

The `.mzaddon` file is at most 50 MB; unpacked, at most 50 MB and 2000 files.
Check for accidentally committed `node_modules`, large images or source maps
in `dist/`.

## Updates do not arrive

- The addon must be installed **from GitHub** (file and dev installs never
  auto-update), be **enabled**, and have **auto-update on** (roll-back turns
  it off — that is deliberate).
- Checks run about every 6 hours; use "Check for update" in Settings → Addons
  to force one.
- Pre-releases only appear for addons with **Beta** on.
- GitHub's hourly API limit can be exhausted ("GitHub's hourly limit was
  reached; try again later.") — wait and retry.

## "X cannot edit images (img2img is not supported)" / other capability errors (API v2)

The user's image connection uses a backend that cannot do what you asked:
`images.edit` needs `capabilities.img2img` (a `mask` needs `inpaint`),
`images.upscale` needs `upscale`, `images.interrogate` needs `interrogate`,
and `images.generate` with `pose` needs `pose`. Call `mz.images.connections()`
first and check `capabilities` before offering the feature; the error message
names the connection. Fine-grained params (`steps`, `cfg`, `sampler`, `seed`,
`negativePrompt`) are passed through and simply ignored by backends that do
not support them — only the operations above are hard errors.

## "Addon file storage is full (2 GB)." (API v2)

The addon's blob store (`mz.blobs`) reached its 2 GB per-addon quota. Delete
old blobs with `mz.blobs.remove` (list them with `mz.blobs.list()`), or ask
the user to use **Clear data** in Settings → Addons. A single blob over 50 MB
fails with "That file is too large (max 50 MB per blob)." instead.

## `too_large` on a call with big images (API v2)

Params may be 10 MB, or 80 MB for `llm.chat` (with image parts),
`images.generate`, `images.edit`, `images.upscale`, `images.interrogate` and
`blobs.put`. Base64 inflates binary data by about 33%, so a 60 MB image is
already ~80 MB of params. Resize or re-encode images before sending them;
each individual image is also capped at 20 MB decoded (`bad_request`).
