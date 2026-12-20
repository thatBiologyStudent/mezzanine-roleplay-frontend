# Mezzanine addons

Addons are small web apps that run inside Mezzanine, the AI roleplay app for
Windows and Android. They show up as a page in the app, can add entries to the
"New Card" menu and the card editor, and talk to Mezzanine through a small,
typed API.

This documentation is for web developers who want to build one. It describes
the addon API exactly as the app implements it today.

## What an addon is

An addon is a folder of static files — HTML, JavaScript, CSS, images — with a
`manifest.json` at the root. Mezzanine serves those files to a sandboxed
iframe and your code talks to the app through `postMessage`, wrapped by the
SDK in the [template](https://github.com/thatBiologyStudent/mezzanine-addon-template).

Addons are only available in the desktop and Android apps. The web version of
Mezzanine has no addons.

## What an addon can do

- Use your text AI connection to generate text (`llm.chat`), with streaming.
- API v2: call tools (`llm.chat` with `tools`), see images, and pick the
  user's text connection (`llm.connections`, `llm.models`).
- Use your image connection to generate images (`images.generate`).
- API v2: the full image engine — edit/inpaint/reference (`images.edit`),
  upscale, caption (`images.interrogate`), and list models, samplers and
  capabilities (`images.connections`, `images.models`, …).
- Read your character and world cards, and create or update them.
- Read your personas and the chat you currently have open.
- Keep its own small key-value storage, plus large binary blobs
  (`mz.blobs`, API v2).
- Show toasts, set its page title, read the app's theme.
- Open file pickers and save files (always through your dialogs).
- Fetch https URLs on the sites it declared in its manifest (`net.fetch`).

## What an addon cannot do

- Read or change anything in the app outside the API above. There is no
  supported way to reach the app's internals from an addon.
- Access another addon's storage or pages.
- Run with access to the app's own origin: the frame is sandboxed, so
  `window.parent.document` throws and `localStorage` is unavailable inside it.
  Use `mz.storage` instead.
- Load scripts, styles or fonts from anywhere except itself. Remote images and
  media only load from sites declared in the manifest.
- Navigate the app window or open new app windows.

## The security model, in plain words

- **Sandboxed frame.** Your page runs in an iframe with
  `sandbox="allow-scripts allow-forms allow-popups"` — deliberately without
  `allow-same-origin`. Your origin is `null`, so the browser's same-origin
  rules keep you away from the app and from other addons. Every file Mezzanine
  serves also carries a CSP with the same `sandbox` directive, so this holds
  even if a page is opened outside the app's frame.
- **Every call is checked.** Each API call is checked against the permissions
  the user granted. Messages are only accepted from your own frame window;
  the app never trusts `event.origin` (it is `"null"` for every addon).
- **Network only to declared sites.** For installed addons, a Content Security
  Policy limits what your page can load and fetch: scripts, styles and fonts
  only from your own files; images, media and `fetch`/`XHR` only from yourself
  plus the sites declared in `manifest.json`. `net.fetch` is checked again by
  the app against the same list, and redirects are not followed, so a declared
  site cannot bounce a request to an undeclared one.
- **The user approves rights.** Installing shows a consent panel listing every
  permission and site. Version 1 is all-or-nothing: you cannot install with
  only some permissions. When an update asks for new permissions or sites, the
  user is asked again before it installs.

## Docs

- [Getting started](getting-started.md) — from template to installed addon.
- [Example: a card-action addon](example-card-action.md) — a complete small
  addon, end to end.
- [The manifest](manifest.md) — every field and its rules.
- [The API](api.md) — every call, with params, results and errors.
- [Permissions](permissions.md) — what each permission allows and what the user sees.
- [Publishing](publishing.md) — releases, updates and rollback.
- [Design](design.md) — making your addon look and feel at home.
- [Developer mode](developer-mode.md) — loading from your dev server.
- [The catalog](catalog.md) — getting listed in Discover.
- [Troubleshooting](troubleshooting.md) — common errors and fixes.
- [Porting from SillyTavern](porting-from-sillytavern.md) — step-by-step guide
  for porting a SillyTavern extension, with the World Info Drawer port as a
  working reference implementation (in the template repo's
  `examples/world-info-drawer/`).

Worked examples: coming with the Dramatis and Alembic addons.
