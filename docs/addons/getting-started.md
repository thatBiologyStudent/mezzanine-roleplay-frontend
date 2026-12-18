# Getting started

The fastest way to build an addon is the template:
[thatBiologyStudent/mezzanine-addon-template](https://github.com/thatBiologyStudent/mezzanine-addon-template).
It is a small Vite + TypeScript project with the SDK, a mock host for
standalone development, and an example addon (a name generator).

You need Node 20 or newer. Addons run in the Mezzanine desktop or Android app;
the web version has no addons.

## 1. Create your project

Fork the template, or use GitHub's "Use this template" button to create your
own repository from it. (Until the template repository is public, that link may
404 — can't use the GitHub button? Download the repo as a ZIP and run
`npm install` in the extracted folder.) Then:

```sh
npm install
npm run dev
```

## 2. Try it standalone

Open http://localhost:5173 in a normal browser tab. There is no Mezzanine
around, so the SDK falls back to a **mock host**: `connect()` resolves with
`isStandalone === true` and every call is answered by in-memory fakes (two demo
cards, a canned chat reply, localStorage-backed storage, and — since API v2 —
fake text/image connections, tool calls, generated canvas images and an
in-memory blob store). Each mock call logs `[mock] method params` to the
console. This is for developing your UI; the real behaviour only shows inside
the app.

The mock does not fake everything — file dialogs, toasts and `net.fetch` hit
the real browser. Launch contexts can be simulated with the URL query:

- `http://localhost:5173/?action=cardAction&cardId=demo-mira` — as if the user
  clicked your card action on the demo character "Mira Vale" (`demo-harbour` is
  the demo world card). Add `&contributionId=…` if your addon has several
  entries.
- `http://localhost:5173/?action=newCard&contributionId=…` — as if the user
  picked your entry in the New Card menu.

Your `mz.context()` then returns the same object the app would send.

## 3. Load it in Mezzanine

1. Open Mezzanine and go to **Settings → Addons**.
2. Open the **Developer** section, enter `http://localhost:5173` and click
   **Load**.
3. Read the consent panel — it lists everything the manifest asks for — and
   confirm.

Your addon now appears in the sidebar (if it declares a page) and can be
opened. The dev server must allow CORS from any origin; the template's
`vite.config.ts` already does this. See
[Developer mode](developer-mode.md) for why and for the details.

## 4. Change something and reload

Edit `src/main.ts`. Vite reloads the page; reopen the addon in Mezzanine (close
and open it again) to pick up the change. To change the manifest itself —
permissions, name, contributions — edit `manifest.json` and load the dev addon
again; re-adding the same id refreshes it.

## 5. Pack and install the real thing

```sh
npm run build
npm run pack
```

`npm run pack` runs the checks (`tsc --noEmit` plus `scripts/check.mjs`, which
validates the manifest against the same rules as the app) and zips `dist/` into
`release/<id>-<version>.mzaddon`. It does not build for you: if `dist/` is
missing or older than `manifest.json`, it stops with "Run `npm run build`
first". Packing also removes older `.mzaddon` files of the same id from
`release/`, so the folder holds one package per addon. In Mezzanine, go to
**Settings → Addons → Install from file…** and pick that file. You get the same
consent panel as any user would.

Test the packed build before publishing: developer mode does not enforce the
CSP that installed addons get (see [Developer mode](developer-mode.md)).

## 6. Publish a release

1. Bump `version` in `manifest.json`.
2. Commit and push, then tag the commit with `v` plus the version:
   `git tag v0.2.0 && git push origin v0.2.0`.
3. The template's GitHub workflow builds, packs and attaches the `.mzaddon` to
   a GitHub release. The tag must match the manifest version or the workflow
   fails. Tags with a `-` (like `v1.0.0-beta.1`) become pre-releases.

See [Publishing](publishing.md) for how updates reach your users.

## 7. Users add it from GitHub

In **Settings → Addons → Add an addon**, a user enters your `owner/repo` (or
the GitHub URL) and clicks **Add**. Mezzanine fetches the latest release,
downloads the `.mzaddon` asset and shows the consent panel. Users on the Beta
channel get pre-releases instead.
