# Developer mode

Developer mode loads your addon straight from your local dev server instead of
from a packed file — no packing between edits.

## Loading

Settings → Addons → Developer section → enter your dev server URL → Load →
confirm the consent panel.

The URL must be `http://localhost:<port>` or `http://127.0.0.1:<port>`, with no
path (a trailing `/` is fine and normalized). Anything else is refused.

The app fetches `<url>/manifest.json` (5-second timeout, max 256 KB), validates
it like a package manifest, and shows the consent panel. Confirming grants
everything the manifest asks for. Re-loading the same id refreshes the record.
A dev record cannot replace a package install with the same id — remove the
package install first.

Dev addons appear in the sidebar, the New Card menu and the card editor like
installed ones, and get a small "dev" badge in the addon view.

## CORS: why your dev server must allow any origin

Mezzanine shows your page in a sandboxed iframe whose origin is `null`.
Module scripts are fetched with CORS, and a `null` origin only passes when the
server answers `Access-Control-Allow-Origin: *`. Without it the page loads but
its scripts fail with a CORS error.

The template's `vite.config.ts` already does this:

```ts
export default defineConfig({
  base: './',
  server: {
    port: 5173,
    cors: { origin: '*' },
  },
});
```

`base: './'` matters too: installed addons are served from a sub-path, so
asset URLs must be relative.

The manifest must be reachable at `<url>/manifest.json`. The template serves
its project-root `manifest.json` there with a tiny Vite plugin (and emits it
into `dist` on build), so there is one file to edit.

## What developer mode does not enforce

**The CSP does not apply to dev pages.** Installed addons get their files from
Mezzanine's own protocol, which attaches a Content Security Policy to every
response. A dev server's pages come with your server's headers instead — so a
remote image, font or fetch that would be blocked in the packed addon may work
fine in developer mode.

`net.fetch` limits **still apply**: the app checks the URL against the granted
sites either way.

So: develop in developer mode, but **test the packed build** (`npm run pack`,
then Install from file…) before you release. That is the configuration your
users will run.
