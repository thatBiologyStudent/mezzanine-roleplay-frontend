# Porting a SillyTavern extension to a Mezzanine addon

A step-by-step guide for developers who have an extension for
[SillyTavern](https://github.com/SillyTavern/SillyTavern) and want it to run
inside [Mezzanine](https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend)
as an addon. Every step uses a real extension as the running example:
[World Info Drawer](https://github.com/lazuli-s/SillyTavern-WorldInfoDrawer)
(v2.3.4, "WID" below), a full-screen lorebook editor that replaces
SillyTavern's native World Info panel.

The guide assumes you know how to build, pack and dev-load an addon (see
[Getting started](getting-started.md)) and have the
[addon template](https://github.com/thatBiologyStudent/mezzanine-addon-template).

## The reference port

This guide has a working reference implementation in the template repo:
[`examples/world-info-drawer/`](https://github.com/thatBiologyStudent/mezzanine-addon-template/tree/main/examples/world-info-drawer)
— a proof-of-concept port of World Info Drawer built by following exactly the
steps below. It implements the book browser (all cards plus the
standalone lorebooks, search, folders), the entry editor (name, keys,
content, enabled, constant, priority), multi-select move/copy, the
entry-manager table with bulk editing, entry tags, sorting, a persisted
splitter, manifest settings, and card-action launch with `mz.context()`. It passes `npm run build && npm run pack` when
swapped into the template root (commands in its README), and a ready-built
`.mzaddon` is attached to the template repo's `wid-v0.2.0` release. Where the
guide says "drop", the example's README lists what was actually dropped and
why. Appendix B maps each WID feature to what the reference port does with it.

---

## 0. The mental model shift

The most important thing to understand before writing any code: **a
SillyTavern extension and a Mezzanine addon are not the same kind of thing.**

| | SillyTavern extension | Mezzanine addon |
|---|---|---|
| What it is | JS/CSS injected into the host's own page, sharing its DOM and globals | A separate web app (HTML/JS/CSS) running in a sandboxed `<iframe>` |
| Host contact | Direct: `import` from `/scripts/*.js`, `SillyTavern.getContext()`, `eventSource`, jQuery, host CSS classes | Indirect only: `postMessage` through the SDK (`sdk/mezzanine.ts`), every call checked against granted permissions |
| UI | Injects into host DOM (`#extensions_settings`, `#WorldInfo`, …), reuses host controls and styles | Its own page; appears in the host only through declared `contributes` (sidebar page, New Card menu, card-action buttons) |
| Data | Reads/writes host state directly (`world_info`, `extension_settings`, chat metadata) | Asks the host: `mz.cards.*`, `mz.chat.*`, `mz.memory.*`, or keeps its own data in `mz.storage` / `mz.blobs` |
| Settings | `settings.html` rendered into the host's settings panel + `extension_settings` | Declared in `manifest.json` (`settings` array), rendered by Mezzanine itself; runtime values via `mz.settings.get()` |
| Events | `eventSource.on(event_types.X, …)` — dozens of host lifecycle events | `mz.events.on(...)` — a small set of chat-pipeline events, for **background extensions** only |
| AI / images | Extension calls the API itself, handles keys | `mz.llm.chat` / `mz.images.*` — the host runs the request with the user's connections; keys never reach the addon |
| Network | `fetch('/api/...')` against the host backend, anything goes | CSP + `net.fetch` limited to hosts declared in `manifest.json` `network` |
| Lifecycle | Loaded once at startup, always resident | An **app** addon lives only while its view is open; a **background extension** (`"background": true`) stays resident to answer slots/events |

Consequence: a port is usually not a translation but a **re-hosting**. The
extension's *logic* (sorting, filtering, diffing, tag handling) often survives
untouched; everything that touches the host — DOM, events, settings, storage,
data access — is rewritten against the SDK.

---

## Step 1 — Inventory the extension

Before porting, catalog everything the extension takes from its host. WID is a
good model of what to look for; its author had already funneled most host
contact through two chokepoints (`src/shared/st-host.js` for module imports and
`SillyTavern.getContext()` for runtime services), which made this inventory
mechanical.

Create a list with one row per host dependency:

1. **Module imports** — every `import … from '/scripts/…'`. WID imports
   `loadWorldInfo`, `saveWorldInfo`, `createNewWorldInfo`,
   `createWorldInfoEntry`, `deleteWorldInfoEntry`, `getWorldEntry`,
   `originalWIDataKeyMap`, `METADATA_KEY`, live state (`world_info`,
   `world_names`, `selected_world_info`) from `world-info.js`, plus helpers
   (`debounce`, `download`, `uuidv4`…) from `utils.js`/`constants.js`.
2. **`getContext()` services** — WID uses `eventSource`/`event_types`,
   `extensionSettings`, `saveSettingsDebounced`, `renderExtensionTemplateAsync`,
   `getRequestHeaders`, `Popup`/`POPUP_RESULT`, `SlashCommandParser`, `toastr`,
   `hljs`, `$`.
3. **Events** — WID subscribes to `WORLDINFO_UPDATED`,
   `WORLDINFO_SETTINGS_UPDATED`, `CHAT_CHANGED`, `GROUP_UPDATED`,
   `CHARACTER_EDITED`, `SETTINGS_UPDATED`.
4. **Settings/storage keys** — `extension_settings.worldInfoDrawer` (sort
   logic, hidden tabs, entry tags…), `localStorage['stwid--splitter-size']`,
   and per-book metadata under `metadata.stwid` inside each lorebook file.
5. **DOM injection points** — WID mounts into `#extensions_settings` and
   `#WorldInfo`, clones the host's `#entry_edit_template` editor controls, and
   drives host buttons by clicking them (`#world_duplicate`,
   `#world_popup_delete`, …).
6. **Host CSS/classes** — `inline-drawer*`, `menu_button`, `openDrawer`,
   FontAwesome icons, theme-specific hacks (a Moonlit Echoes detector).
7. **Network calls** — WID itself makes one direct call
   (`POST /api/plugins/wiee/editor`, an optional third-party plugin); all
   lorebook I/O goes through the host's `loadWorldInfo`/`saveWorldInfo`.
8. **Data model** — what host data structures it reads/writes and their shape
   (WID: lorebook files with `entries` keyed by uid, `originalData` shadow
   copies, `metadata`).
9. **Third-party integrations** — WID optionally drives other extensions
   (Bulk Edit, External Editor, STLO) via DOM triggers and slash commands.

Write this inventory down. It becomes your porting backlog — every row is
either *portable*, *reimplementable*, or *droppable* (next step).

---

## Step 2 — Triage: portable, reimplement, drop

Sort each inventory row into three buckets:

**Portable as-is (pure logic, no host contact).** WID examples:
`shared/sort-helpers.js` (comparators), `shared/constants.js`,
`shared/entry-tags*.js` (tag normalization and filter predicates),
`drawer.splitter.js` (pointer-drag layout math), most of `shared/utils.js`.
These files typically move over with only import-path changes. In TypeScript
you get type-checking for free.

**Reimplement against the SDK (host contact).** Everything in buckets 1–8
above. The pattern that works best — and that WID's own architecture already
hints at — is a **host-adapter module** (Step 5): keep the portable code
calling the same interface, and swap the implementation behind it.

**Drop (no Mezzanine equivalent).** Be honest here; trying to reproduce these
usually costs more than it is worth:

- **DOM injection and host-control reuse.** WID clones
  `#entry_edit_template` and clicks host buttons. Mezzanine addons cannot
  touch host DOM at all — rebuild these as your own UI (Step 7).
- **Host event bus.** `WORLDINFO_UPDATED` and friends have no equivalent
  (Step 8).
- **Slash commands.** No equivalent; replace with in-addon UI.
- **Third-party extension integrations.** Other SillyTavern extensions do not
  exist inside Mezzanine. Drop them, or reimplement the *feature* (e.g. WID's
  external-editor button could become "export book JSON" via `mz.files.save`).
- **Host-specific data concepts.** WID's `originalData` mirroring exists to
  keep SillyTavern's v2-card shadow copy consistent — a SillyTavern-only
  concept. Drop it; Mezzanine parses the card format itself on save
  (Step 9).
- **Theme-compat hacks.** Host CSS classes and theme detectors are
  meaningless in a sandboxed frame; use the UI kit tokens instead (Step 7).

---

## Step 3 — Scaffold the addon project

1. Create a new repo from the
   [addon template](https://github.com/thatBiologyStudent/mezzanine-addon-template)
   ("Use this template" on GitHub, or download and `npm install`).
2. Keep `sdk/mezzanine.ts` (the SDK — one dependency-free file) and, if you
   want Mezzanine's look, `ui/tokens.css` + `ui/components.ts`.
3. Replace `src/main.ts` with your ported code. A layout that mirrors the
   triage from Step 2 works well:

```
src/
├── main.ts            — entry: connect(), build UI, wire adapter
├── host.ts            — THE ADAPTER: every host call in one place (Step 5)
├── model.ts           — your data shapes (ported entry/book types)
├── logic/             — portable pure logic from Step 2 (sorting, filters…)
└── ui/                — your pages/panels, built with ui/components.ts
```

4. Delete the example's manifest fields you don't need and rewrite
   `manifest.json` (Step 4).

Develop standalone first: `npm run dev` and open `http://localhost:5173` —
the SDK falls back to a mock host (`mz.isStandalone === true`) with demo
cards, so most of your UI works before Mezzanine is even involved.

---

## Step 4 — Translate the manifest

SillyTavern's `manifest.json` and Mezzanine's serve different purposes. Map
them field by field:

| SillyTavern | Mezzanine | Notes |
|---|---|---|
| `display_name` | `name` | |
| `version` | `version` | Same semver idea; Mezzanine also wants `apiVersion` (use `2` if you declare `settings`, slots or events) |
| `author` | `author` | |
| `homePage` | `repository` | Used for GitHub installs and updates |
| `js` / `css` | `entry` + your build | Mezzanine packs a built app; entry defaults to `index.html` |
| `loading_order` | — | No equivalent; addons load on demand |
| `requires` / `optional` | `permissions` + `minMezzanine` | Declare what you need; the user consents at install |
| — (new) | `id` | **Required and permanent.** Lowercase reverse-domain, e.g. `com.example.worldinfodrawer`. Mezzanine keys installs, storage and updates on it — choose carefully, it can never change. |
| — (new) | `contributes` | Where your UI appears in Mezzanine (Step 7) |
| — (new) | `network` | Any external hosts you call via `net.fetch` |

For WID, the translated manifest looks like this:

```json
{
  "$schema": "./manifest.schema.json",
  "id": "com.example.worldinfodrawer",
  "name": "World Info Drawer",
  "version": "1.0.0",
  "apiVersion": 2,
  "author": "Your name (port of Lazuli's SillyTavern extension)",
  "description": "A full-screen lorebook editor for character and world cards.",
  "icon": "icon.png",
  "entry": "index.html",
  "permissions": ["cards.read", "cards.write"],
  "network": [],
  "contributes": {
    "page": { "title": "World Info Drawer" },
    "cardActions": [
      { "id": "edit-lorebook", "label": "Edit lorebook", "kinds": ["character", "world"] }
    ]
  },
  "settings": [
    { "id": "folderGrouping", "label": "Group books into folders", "type": "boolean", "default": true },
    { "id": "sortLogic", "label": "Entry sort order", "type": "select", "default": "order",
      "options": [
        { "value": "order", "label": "Display order" },
        { "value": "name", "label": "Name" },
        { "value": "updated", "label": "Recently updated" }
      ] }
  ],
  "repository": "https://github.com/you/world-info-drawer-mezzanine"
}
```

Notes on the choices above:

- **Permissions are the port's declaration of host access.** WID reads and
  writes lorebooks, which in Mezzanine live on cards — so `cards.read` +
  `cards.write` (the standalone Lorebook Manager books, exposed since
  Mezzanine 0.10.1, would add `lorebooks.read` / `lorebooks.write`). It needs
  no `llm.chat` (it never calls AI), no `network`
  (the wiee plugin call is dropped), and no `chat.read` unless you want
  chat-scoped data. Only declare what you use: every permission is a line on
  the user's consent panel, and adding permissions later forces re-consent on
  update.
- **`contributes.cardActions` with `kinds` is the natural home for a
  lorebook editor**: the user gets an "Edit lorebook" button on every card,
  and your addon opens with `mz.context()` returning
  `{ action: 'cardAction', cardId, contributionId }` — the card to edit is
  handed to you. `kinds` is not validated by the app; list the types
  explicitly or the action never matches.
- **`settings` replaces `settings.html`.** Mezzanine renders these controls
  itself in Settings → Addons (and in the chat's Addons tab for
  `scope: "chat"` settings). Types: `boolean`, `number`, `select`, `text`,
  `textarea`, `connection`. Complex state that doesn't fit these controls
  (WID's entry-tag definitions, folder registry) does not belong here — keep
  it in `mz.storage` (Step 6).
- Credit the original author in `author`/`description` and check the original
  license before publishing a port.

Run `npm run check` — it validates the manifest against the same rules as the
app.

---

## Step 5 — Build the host-adapter layer

This is the single most important pattern in a port. WID already funnels host
imports through `src/shared/st-host.js`; keep that shape and re-implement the
interface against the SDK. Everything portable (Step 2) keeps calling the old
interface; only `host.ts` changes.

```ts
// src/host.ts — the only file that talks to Mezzanine.
import { connect, type Mezzanine } from '../sdk/mezzanine';

export interface LorebookEntry {
  id: string;
  name: string;
  keys: string[];
  content: string;
  enabled: boolean;
  constant: boolean;
  priority: number;
}

export interface Book {
  cardId: string;
  name: string;
  kind: 'character' | 'world';
  entries: LorebookEntry[];
}

let mz: Mezzanine;

export async function initHost(): Promise<Mezzanine> {
  mz = await connect();
  return mz;
}

// SillyTavern: world_names + loadWorldInfo(name)
// Mezzanine:   mz.cards.list() + mz.cards.get(id) — a "book" is a card's
//              character_book (CCv3: card.data.character_book.entries).
export async function listBooks(): Promise<Book[]> {
  const cards = await mz.cards.list();          // needs cards.read
  const books: Book[] = [];
  for (const c of cards) {
    const { card } = await mz.cards.get(c.id);
    books.push({
      cardId: c.id,
      name: c.name,
      kind: c.kind,
      entries: readEntries(card),
    });
  }
  return books;
}

function readEntries(card: unknown): LorebookEntry[] {
  const data = (card as { data?: Record<string, unknown> }).data ?? {};
  const book = data.character_book as { entries?: unknown } | undefined;
  const raw = Array.isArray(book?.entries)
    ? book.entries
    : Object.values((book?.entries as Record<string, unknown>) ?? {});
  return (raw as Record<string, unknown>[]).map((e, i) => ({
    id: String(e.id ?? `e${i}`),
    name: String(e.name ?? e.comment ?? ''),
    keys: (e.keys as string[]) ?? (e.key as string[]) ?? [],
    content: String(e.content ?? ''),
    enabled: e.enabled !== false && e.disable !== true,
    constant: e.constant === true,
    priority: typeof e.priority === 'number' ? e.priority : 10,
  }));
}

// SillyTavern: saveWorldInfo(name, payload, true)
// Mezzanine:   mz.cards.save({ id, card }) — write the whole card back with
//              an updated character_book. The host shows an Undo toast.
export async function saveBook(book: Book, originalCard: unknown): Promise<void> {
  const card = structuredClone(originalCard) as { data: Record<string, unknown> };
  card.data.character_book = {
    entries: book.entries.map((e) => ({
      id: e.id, name: e.name, keys: e.keys, content: e.content,
      enabled: e.enabled, constant: e.constant, priority: e.priority,
    })),
  };
  await mz.cards.save({ id: book.cardId, card });   // needs cards.write
}
```

Design rules for the adapter:

- **One file, one direction.** No SDK imports anywhere else in the ported
  code. When Mezzanine adds an API or you find a bug, you fix one file.
- **Expose your model, not the host's.** `Book`/`LorebookEntry` above are
  *your* shapes; the CCv3 `character_book` details stay inside the adapter.
  (WID's portable code thinks in terms of its own entry model too.)
- **Read-modify-write whole objects.** Mezzanine's card API has no
  per-entry patch method: you `cards.get`, edit the `character_book` in
  memory, and `cards.save` the whole card. Serialize saves per card (WID
  already has a per-book save queue — keep it) so concurrent edits don't
  clobber each other.
- **Feature-detect.** `mz.supports(2)` / `mz.supports(3)` and
  `mz.slots.available(slot)` tell you what the host knows; degrade gracefully
  on older hosts.

---

## Step 6 — Port settings and storage

Three SillyTavern storage mechanisms map to three Mezzanine ones:

| SillyTavern | Mezzanine | When to use |
|---|---|---|
| `settings.html` + `extension_settings` (simple toggles) | `manifest.json` `settings` array + `mz.settings.get()` / `mz.settings.onChange()` | Simple typed preferences the user should find in Settings → Addons |
| `extension_settings` (complex objects) | `mz.storage.get/set` (JSON, 5 MB per value, 50 MB per addon, no permission) | Anything that doesn't fit the manifest's control types: tag definitions, folder registries, sort state |
| `localStorage` | `mz.storage` — **not** `localStorage` | The addon frame is sandboxed without `allow-same-origin`; `localStorage` and `IndexedDB` throw. WID's `localStorage['stwid--splitter-size']` becomes `mz.storage.set('splitterSize', …)`. |
| Per-book `metadata.stwid` inside the lorebook file | `mz.storage` keyed by card id + entry id, or fields your model carries in memory | Mezzanine's card parser keeps only a fixed entry field set (Step 9), so per-entry extras live addon-side |

```ts
// Simple preference — declared in the manifest, rendered by the host:
const settings = await mz.settings.get();       // { folderGrouping: true, sortLogic: 'order' }
mz.settings.onChange(({ chatId }) => { /* re-read and re-render */ });

// Complex state — your own storage:
await mz.storage.set('entryTags', { tags: [...], seeded: true });
const splitter = await mz.storage.get('splitterSize');
```

Note what you give up: `extension_settings` is shared mutable host state that
even other extensions can read; `mz.storage` is private to your addon and
deleted on uninstall. That is usually what you want, but it means ported
"share settings between extensions" features have no equivalent.

---

## Step 7 — Port the UI

**The hard rule: your addon cannot inject into, read, or style the host's
DOM.** The iframe is sandboxed (`allow-scripts allow-forms allow-popups`, no
`allow-same-origin`); `window.parent.document` throws. Everything WID does
with `#WorldInfo`, `#entry_edit_template`, `#extensions_settings` and host
button clicks must be rebuilt as your own page.

1. **Choose your contribution points** (manifest `contributes`, Step 4).
   For WID: a `page` (the drawer becomes a full addon page in the sidebar)
   plus `cardActions` so each card gets an "Edit lorebook" button that opens
   the addon with that card's id in `mz.context()`.
2. **Rebuild injected UI as your own components.** WID's book browser, entry
   manager table, editor panel and tag manager were already mostly
   self-contained DOM builders — they port well once the host-supplied pieces
   (the cloned `#entry_edit_template` editor, `Popup` dialogs, `toastr`) are
   replaced:
   - `Popup`/`POPUP_RESULT` → your own in-page overlay dialog
     (`alert`/`confirm` are blocked by the sandbox).
   - `toastr` → `mz.ui.toast({ type: 'success', title: 'Saved' })`.
   - jQuery `$` → vanilla DOM (or bundle a library — remote scripts are
     blocked by CSP, but bundled ones are fine).
   - FontAwesome `fa-*` icons → inline SVG or a bundled icon font (remote
     fonts are blocked; bundle woff2 with `@font-face` if you need one).
3. **Restyle with the UI kit.** Host CSS classes (`inline-drawer`,
   `menu_button`, `openDrawer`…) don't exist in your frame. Import
   `ui/tokens.css` and use the `--mz-*` variables; the SDK applies the app's
   live theme tokens to your `<html>` at connect time, so token-based styles
   follow the user's theme automatically. `ui/components.ts` gives you
   `button`, `field`, `inputElement`, `card` and `tabs` helpers. WID's
   130 KB of `style.css` mostly shrinks: delete every rule that targets host
   classes, keep the layout rules, re-color via tokens.
4. **Respect the frame.** Mobile-first (full-screen on phones, narrow centre
   column on desktop), ≥40 px touch targets, no hover-only affordances, small
   bundle. See [Design](design.md).
5. **Launch context.** On open, read `mz.context()`: `null` (plain page open),
   `{ action: 'newCard' }`, or `{ action: 'cardAction', cardId }`. WID's port
   uses the `cardId` to jump straight into that book. When done,
   `mz.done({ cardId })` closes the view and selects the card.

---

## Step 8 — Port events and background behavior

SillyTavern's `eventSource` has no general equivalent, and this is where many
ports need a design change rather than a translation:

- **App addons are only alive while open.** WID reconciles its cache on
  `WORLDINFO_UPDATED` so it stays in sync while resident. A Mezzanine app
  addon cannot observe card edits made elsewhere in the app. Practical
  replacements: re-read data when the view gains focus
  (`visibilitychange`/`focus`), after your own saves, and on a manual refresh
  button. If your extension's core value *is* reacting to host events while
  closed, it must become a **background extension** (below) — but note the
  available events are chat-pipeline events, not card-edit events.
- **Background extensions** (`"background": true`, `apiVersion: 2`, plus
  `slots` and/or `events` in the manifest) stay resident and receive:
  - `mz.events.on(name, fn)` — `chat.opened`, `message.added`,
    `reply.finished`, `message.edited`, `message.deleted`, `chat.rewound`,
    `summary.updated`, `memories.changed`, `settings.changed`. All need
    `chat.read`; never put message text in event handlers — call
    `mz.chat.get` when you need it.
  - `mz.slots.handle(slot, handler)` — take over pipeline stages
    (`summary`, `lorebook.match`, `prompt.block`, `memory.*`, …). Relevant to
    a lorebook tool: the **`lorebook.match`** slot receives the turn's
    candidate entries (`{ id, keys, content, enabled, name?, priority?,
    constant? }`) plus the recent text, and returns the matching entry ids —
    i.e. Mezzanine's built-in keyword matching can be *replaced* by your
    extension's logic. That is the Mezzanine-native way to port "smart
    lorebook activation" features, not a UI port.
- **Slash commands** (WID executes `/stlo` for a third-party extension) have
  no equivalent. Drop them or move the feature into your UI.

For WID specifically: its event usage is cache reconciliation, not core
function — the port re-reads on focus and after saves, and stays an app
addon. A "WID-style matching engine" would be a separate background
extension using the `lorebook.match` slot.

---

## Step 9 — Port the data model

This step decides what your port can and cannot do, so do it early.

**SillyTavern:** lorebooks are standalone files (`world_info`), attachable to
characters, chats and personas; entries are rich objects (`key`,
`keysecondary`, `comment`, `content`, `position`, `depth`, `order`, `sticky`,
`cooldown`, `delay`, `automationId`, `characterFilter`, recursion flags,
`extensions.display_index`, …) plus an `originalData` v2-shadow copy.

**Mezzanine:** lorebooks live **on cards**. Every card (character or world)
carries a `lorebook` list, exported/imported as CCv3
`data.character_book.entries`. The app also has standalone lorebooks (the
Lorebook Manager) and chat-linked ones. Since Mezzanine 0.10.1 the addon API
exposes the standalone ones via `mz.lorebooks.list/get/save` (permissions
`lorebooks.read` / `lorebooks.write`); card-attached lorebooks stay on
`mz.cards.list/get/save`. Chat- and persona-linked lorebooks are still not
exposed.

The entry fields that survive a `cards.get` → `cards.save` round-trip
(verified against Mezzanine's card parser, `src/utils/pngCard.ts`) — the same
seven fields are the whitelist `mz.lorebooks.save` accepts for standalone
books (0.10.1+):

| SillyTavern entry field | Mezzanine `LorebookEntry` | Port note |
|---|---|---|
| `uid` | `id` (string) | Keep stable across saves |
| `key[]` | `keys[]` | |
| `keysecondary[]` | — | **Dropped.** Keep addon-side in `mz.storage` if your UI needs it |
| `comment` | `name` | Parser maps `comment` → `name` on import |
| `content` | `content` | |
| `disable` | `enabled` (inverted) | `disable !== true` becomes `enabled` |
| `constant` | `constant` | |
| `priority` | `priority` (default 10) | |
| `position`, `depth`, `order`, `sticky`, `cooldown`, `delay`, `automationId`, `trigger`, `characterFilter`, recursion flags, `vectorized`, `extensions.*` | — | **Dropped on save.** Mezzanine's matching model is keywords + constant + priority only |

Consequences for a WID port:

- The **entry manager's** columns for position/recursion/cooldown/automation
  id have no host-side meaning. Either drop those columns, or keep the values
  addon-side (keyed by card id + entry id in `mz.storage`) purely as
  display/state — they will not affect Mezzanine's prompt building.
- **Sorting** still works: order entries in the `character_book.entries`
  array you write back; array order is preserved.
- **`originalData` mirroring: drop it.** It exists to keep SillyTavern's
  shadow copy consistent; Mezzanine parses `character_book` itself on save.
- **Book-level metadata** (`metadata.stwid` folders/sort): keep in
  `mz.storage` keyed by card id.
- **Chat- and persona-attached books** (WID's source icons): still no
  addon-API equivalent. Your book browser lists cards (`mz.cards.list()`),
  each card's own `character_book`, and — since 0.10.1 — the standalone
  Lorebook Manager books (`mz.lorebooks.list()`); chat-scoped lorebooks
  remain invisible to you.
- **Import/export:** users move lorebooks between apps as card JSON
  (CCv2/V3 `character_book`). WID's import buttons become "import card JSON"
  via `mz.files.open` + `mz.cards.save`, and export via `mz.files.save`.
  Field loss on round-trip (table above) also applies to files coming from
  SillyTavern — warn users in your UI.

---

## Step 10 — Replace host-UI bridges and backend calls

Inventory rows 5–7 from Step 1 usually dissolve here:

- **Clicking host buttons** (`#world_duplicate`, `#world_popup_delete`, …) →
  call the API directly: duplicate = `cards.get` + `cards.save` (new card, no
  `id`); delete has **no addon API** — mezzanine deliberately exposes no
  card-delete; implement delete as a feature request to the Mezzanine repo or
  drop it. Rename = `cards.save` with a new `data.name`.
- **`fetch('/api/…')` against the SillyTavern backend** → usually drop (the
  host API replaces it) or `mz.net.fetch` to a declared `network` host.
  `net.fetch` is https-only, no redirects, host must be declared in the
  manifest, and the CSP blocks undeclared hosts at browser level too.
- **CSRF headers / `getRequestHeaders`** → meaningless; the SDK authenticates
  to the host for you.
- **Third-party plugin calls** (WID's `POST /api/plugins/wiee/editor`) →
  drop, or reimplement the feature with `mz.files.save` (export the book as
  JSON the user edits externally).

---

## Step 11 — Test in three stages

1. **Standalone (mock host).** `npm run dev`, open `http://localhost:5173`.
   The mock host provides demo cards (a character and a world with
   NPCs/locations), fake storage and canned AI replies, and logs every call
   as `[mock] method params`. Simulate launch contexts with URL query:
   `?action=cardAction&cardId=demo-harbour`. Build most of your UI here.
   The mock does not fake everything — file dialogs, toasts and `net.fetch`
   hit the real browser — and its `settings.get` returns `{}` (it cannot read
   your manifest), so manifest-declared settings only show their defaults
   inside the real app.
2. **Developer mode inside Mezzanine.** Settings → Addons → Developer →
   enter `http://localhost:5173` → Load → read the consent panel. The dev
   server must send `Access-Control-Allow-Origin: *` (the template's
   `vite.config.ts` already does; sandboxed frames have origin `null`).
   Re-load after manifest changes; close and reopen the addon after code
   changes. Dev mode does **not** enforce the CSP — so:
3. **Packed build.** `npm run build && npm run pack`, then Settings → Addons
   → Install from file… and pick `release/<id>-<version>.mzaddon`. Test this
   before every release: it is the only stage that enforces the CSP, the
   package limits (50 MB, 2000 files) and the real permission checks.

---

## Step 12 — Pack and publish

Same workflow as any addon from the
[addon template](https://github.com/thatBiologyStudent/mezzanine-addon-template):

1. Bump `version` in `manifest.json`.
2. Commit, tag `v<version>` (must match the manifest or the workflow fails),
   push. The template's GitHub workflow builds, packs and attaches the
   `.mzaddon` to a GitHub release. Tags containing `-` become pre-releases.
3. Users install via Settings → Addons → Add an addon with your `owner/repo`;
   updates install silently unless they add permissions or network sites, in
   which case the user is asked first.
4. Optionally submit to the curated catalog (see [Catalog](catalog.md)):
   public source, working tagged release, minimal justified permissions.

For a port, also: keep the original project's license and attribution, and
say in the README which SillyTavern extension it ports and what was dropped
(Step 2's "drop" bucket is exactly your "known differences" list).

---

## Appendix A — API mapping table

Quick reference for the most common SillyTavern APIs. "Drop" means no
Mezzanine equivalent exists by design.

| SillyTavern | Mezzanine SDK | Permission |
|---|---|---|
| `loadWorldInfo` / `saveWorldInfo` | `mz.cards.get` / `mz.cards.save` (lorebook = card's `character_book`), or `mz.lorebooks.get` / `mz.lorebooks.save` for standalone books (0.10.1+) | `cards.read` / `cards.write`, or `lorebooks.read` / `lorebooks.write` |
| `world_names`, `world_info`, `selected_world_info` | `mz.cards.list({ kind? })`, plus `mz.lorebooks.list()` for standalone books (0.10.1+) | `cards.read` (+ `lorebooks.read`) |
| `createNewWorldInfo`, `createWorldInfoEntry` | `mz.cards.save` (create card / add entry to `character_book` and save), or `mz.lorebooks.save` without `id` for a standalone book (0.10.1+) | `cards.write` / `lorebooks.write` |
| `deleteWorldInfoEntry` | edit `character_book` + `mz.cards.save` | `cards.write` |
| delete a whole book | **Drop** — no card-delete in the addon API | — |
| `extension_settings` + `settings.html` | manifest `settings` + `mz.settings.get/onChange`; complex state in `mz.storage` | none |
| `localStorage` | `mz.storage` / `mz.blobs` (sandboxed frame: `localStorage` throws) | none |
| `eventSource.on(event_types.*)` | `mz.events.on(...)` (background extensions only; chat-pipeline events) | `chat.read` (+`memory.read` for some) |
| prompt interception / generation hooks | `mz.slots.handle(slot, …)` (`prompt.block`, `prompt.final`, `lorebook.match`, `reply.post`, …) | `pipeline.provide` + slot-specific |
| `SlashCommandParser` | **Drop** — no slash commands | — |
| `Popup`, `POPUP_RESULT` | your own in-page dialog (`alert`/`confirm` blocked) | — |
| `toastr` | `mz.ui.toast(...)` | none |
| `getRequestHeaders`, `fetch('/api/…')` | SDK calls, or `mz.net.fetch` to declared `network` hosts | site declaration |
| `renderExtensionTemplateAsync` | your own bundled HTML/TS | — |
| `uuidv4` | `crypto.randomUUID()` where available, else your own id helper | — |
| jQuery `$`, `hljs` | vanilla DOM, or bundle the library (remote scripts blocked) | — |
| host CSS classes, themes | `ui/tokens.css` `--mz-*` vars; host theme auto-applied at connect | — |
| FontAwesome | inline SVG / bundled fonts | — |
| AI calls with your own API key | `mz.llm.chat` (host runs it with the user's connection; keys never reach you) | `llm.chat` |
| image generation | `mz.images.generate` / `images.edit` / `images.upscale` | `images.generate` |
| chat metadata, personas | `mz.chat.current/get`, `mz.personas.list` | `chat.read` / `personas.read` |
| file download/upload helpers | `mz.files.open` / `mz.files.save` (user's dialogs) | none |

## Appendix B — WID feature-by-feature port plan

The third column shows what the reference port (the template repo's
`examples/world-info-drawer/`) actually does with each feature.

| WID feature | Port verdict | In the reference port |
|---|---|---|
| Drawer shell mounted in `#WorldInfo` | Rebuild as addon `page` + `cardActions` (Step 7) | Built: sidebar page + "Edit lorebook" card action |
| Book browser (all books, search, folders, drag & drop) | Data from `mz.cards.list` + `cards.get`, plus `mz.lorebooks.list`/`get` for standalone books (0.10.1+); folders in `mz.storage` | Built: all cards incl. empty ones plus the standalone lorebooks (badged), search, folders with import/export; folder assignment via select (no drag & drop) |
| Create new books / first entry | `cards.save` without `id` creates a card; `character_book` is created on first save; `mz.lorebooks.save` without `id` creates a standalone book (0.10.1+) | Built: "New world card" and "New lorebook" (standalone) buttons; empty books get their lorebook on first save |
| Source icons (character/chat/persona-attached) | Partial: card kind, plus a standalone badge since 0.10.1; chat/persona attachment still not exposed | Chat/persona icons dropped (API limitation); standalone books badged in the browser |
| Editor panel reusing `#entry_edit_template` | Rebuild as own form; field set limited to Step 9 table | Built: own editor for the 7 host-kept fields |
| Entry manager (bulk edit, filters, drag reorder) | Bulk edit of supported fields; filters for dropped fields go away | Built: table view with inline + bulk editing, move/copy/delete; reorder via Up/Down buttons (no drag & drop) |
| Entry tag manager | Tags in `mz.storage` | Built: definitions, assignment, filter pills |
| Splitter, sort helpers, tag filters | Portable as-is (Step 2) | Built (rewritten in TS against the same logic) |
| Settings panel in `#extensions_settings` | Manifest `settings` array + `mz.storage` (Step 6) | Built: global sort + confirm-before-delete in manifest; UI state in `mz.storage` |
| `WORLDINFO_UPDATED` cache reconciliation | Re-read on focus/after save (Step 8) | Built: refresh button + focus re-read with unsaved-changes guard |
| Core-UI bridge (clicking host buttons) | API calls where they exist; delete dropped (Step 10) | Built where possible (rename/duplicate via save); card delete dropped (no API) |
| `originalData` mirroring | Drop (Step 9) | Dropped |
| Third-party integrations (Bulk Edit, wiee, STLO) | Drop or reimplement via `mz.files.save` (Step 10) | Dropped; folder import/export uses `mz.files` |
| Slash command execution | Drop (Step 8) | Dropped |
| Moonlit/theme compat, host CSS | Drop; use `--mz-*` tokens (Step 7) | Dropped; all styles on `--mz-*` tokens |
| `localStorage` splitter size | `mz.storage` (Step 6) | Built: splitter size in `mz.storage` |

## Appendix C — Pitfalls checklist

- [ ] Addon id chosen carefully — it is permanent and keys storage/updates.
- [ ] Only declared permissions; remember updates adding permissions need
      re-consent.
- [ ] No `localStorage`/`IndexedDB` in the frame — use `mz.storage`/`mz.blobs`.
- [ ] No host DOM, no host CSS classes, no jQuery globals, no FontAwesome
      from CDN.
- [ ] `alert`/`confirm` blocked — build in-page dialogs.
- [ ] Rich SillyTavern entry fields do not survive `cards.save` — decide
      drop vs. addon-side storage before building the editor UI.
- [ ] No card-delete, no slash commands, no chat/persona-attached lorebook
      access in the addon API.
- [ ] App addons are not resident — no host events while closed.
- [ ] Dev mode skips the CSP — always test the packed `.mzaddon`.
- [ ] `kinds` in `cardActions` is not validated — empty list never matches.
- [ ] Mock host `settings.get` returns `{}` — verify manifest settings inside
      the real app.
- [ ] Remote scripts/styles/fonts blocked — bundle everything; declare every
      external host in `network`.
