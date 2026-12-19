# The manifest

Every addon has a `manifest.json` at the root of its folder (and at the root of
the `.mzaddon` file). Mezzanine validates it on install and on every update.
The rules below are the ones the app enforces — `scripts/check.mjs` in the
template checks the same rules before packing.

Unknown fields are tolerated on purpose, so a manifest written for a newer
Mezzanine still loads here. That is also why you can add a `"$schema"` key
pointing at a JSON Schema for editor completion — the app ignores it.

## Example

```json
{
  "$schema": "./manifest.schema.json",
  "id": "com.example.namegen",
  "name": "Name generator",
  "version": "0.1.0",
  "apiVersion": 1,
  "author": "Your name here",
  "description": "Pick a genre and a count, get character names from your text AI.",
  "icon": "icon.png",
  "entry": "index.html",
  "permissions": ["llm.chat", "cards.write", "cards.read"],
  "network": [],
  "contributes": {
    "page": { "title": "Name generator" },
    "newCard": [{ "id": "generate", "label": "Name generator" }],
    "cardActions": [{ "id": "rename", "label": "Suggest a new name", "kinds": ["character"] }]
  },
  "repository": "https://github.com/you/your-addon"
}
```

## Fields

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | string | yes | Lowercase reverse-domain: `^[a-z0-9]+(\.[a-z0-9-]+)+$`, max 100 characters. The first segment is lowercase letters and digits only; later segments may also contain `-`. Example: `com.example.namegen`. |
| `name` | string | yes | Shown to the user everywhere. |
| `version` | string | yes | Semver `x.y.z` (numeric parts), with an optional `-pre` suffix made of letters, digits, `.` and `-`. Examples: `1.2.3`, `0.0.1`, `1.2.3-beta.1`. |
| `apiVersion` | number | yes | Must be `1` or `2`. `2` is needed for `background`, `slots`, `events` or `settings`. Anything else means the addon needs a newer Mezzanine. |
| `minMezzanine` | string | no | Oldest app version that can run this addon, same format as `version`. The app refuses the install if it is older. |
| `author` | string | yes | Shown in the consent panel. |
| `description` | string | no | Shown in the consent panel and the addon list. Defaults to empty. |
| `icon` | string | no | Relative path to an image inside the addon, e.g. `"icon.png"`. Shown in the sidebar and lists. |
| `entry` | string | no | Relative path to the HTML page, default `"index.html"`. |
| `permissions` | string[] | no | The permissions the addon needs. See [Permissions](permissions.md). Unknown names are rejected. |
| `network` | string[] | no | The sites the addon may talk to. See the rules below. |
| `background` | boolean | no | `true` runs the addon as a background **extension** (API v2): Mezzanine keeps its frame alive to answer slot calls and events. Slots and events also require it. |
| `slots` | string[] | no | Pipeline slots the addon takes over: `summary`, `memory.extract`, `memory.recall`, `memory.embed`, `memory.keywords`, `relations`, `scene.prompt`. Each needs `pipeline.provide` plus the slot's own permissions (see [Extensions](api.md#extensions-api-v3)). Needs apiVersion 2 and `background: true`. |
| `events` | string[] | no | Pipeline events the addon listens to: `chat.opened`, `message.added`, `reply.finished`, `message.edited`, `message.deleted`, `chat.rewound`, `summary.updated`, `memories.changed`. Every event needs `chat.read`; `summary.updated` and `memories.changed` also need `memory.read`. Needs apiVersion 2 and `background: true`. |
| `settings` | object[] | no | Settings Mezzanine renders itself (at most 50). See below. Needs apiVersion 2. |
| `contributes` | object | no | Where the addon appears in the app's own UI. See below. |
| `repository` | string | no | Link to the source, e.g. a GitHub URL. |

## Path rules (`entry`, `icon`)

Both must be relative paths inside the addon folder:

- no leading `/`, no backslashes, no drive letters (`C:`), no NUL bytes;
- no empty segments (`a//b`) and no `..` segments.

## Network host rules

Each entry is a bare hostname, optionally with a leading `*.`:

- no scheme (`https://`), no path, no port — only hostname characters
  (letters, digits, `-`, `.`);
- no IP addresses, except `localhost`;
- `*` alone is not allowed — declare specific hosts;
- anything under `.localhost` is refused (that includes `tauri.localhost`,
  `ipc.localhost`, `mzaddon.localhost`), except plain `localhost`.

A leading `*.` matches proper subdomains at any depth, but not the bare domain:
`*.cdn.example.com` matches `a.cdn.example.com` and `a.b.cdn.example.com`, not
`cdn.example.com`. A bare host matches exactly. Declared hosts are contacted
over https; `localhost` may use http on any port (for dev servers).

These hosts are used in two places: the CSP that limits what your page can load
(installed addons), and the app's own check for `net.fetch`.

## `contributes`

Every key inside `contributes` is optional — omit the whole object, or any part
of it. An addon with no `page` gets **no sidebar entry** and no Open button in
Settings; it appears only where its other contributions put it (the New Card
menu, the card editor). An addon with an empty `contributes` simply opens when
the user opens it from Settings → Addons.

```json
"contributes": {
  "page": { "title": "Name generator" },
  "newCard": [{ "id": "generate", "label": "Name generator" }],
  "cardActions": [{ "id": "rename", "label": "Suggest a new name", "kinds": ["character"] }]
}
```

- **`page`** — the addon gets a page in the app: a row in the sidebar's Addons
  section and an Open button in Settings. `title` is used where a title is
  needed.
- **`newCard`** — entries in the sidebar's New Card menu (below "Blank
  character" / "Blank world"). Each has an `id` and a `label`. Choosing one
  opens the addon with context `{ action: "newCard", contributionId }`.
- **`cardActions`** — buttons in the card editor, shown for existing cards
  whose type is listed in `kinds` (`"character"` and/or `"world"`). Choosing
  one opens the addon with context
  `{ action: "cardAction", contributionId, cardId }`.

Only enabled addons contribute, and only addons whose manifest could be read.
Note: `kinds` is not validated by the app — list the types explicitly, because
an action with an empty `kinds` list never matches any card.

## Extensions and settings

An extension manifest sets `"background": true` (with `apiVersion: 2`) and
lists `slots` and/or `events` — see [the API doc](api.md#extensions-api-v3)
for what each slot receives and returns, and the events' payloads.

`settings` declares the controls Mezzanine renders for the addon, in Settings
→ Addons and (for chat-scoped settings) in the chat's Addons tab. Each entry:

- `id` — 1–64 characters of letters, digits, `.`, `_` and `-`; unique in the
  manifest;
- `label` — shown on the field, at most 80 characters; `help?` — muted text
  under it;
- `type` — `boolean`, `number`, `select`, `text`, `textarea` or `connection`;
- `default?` — must have the JSON type matching the type (boolean, number or
  string);
- `number` only: `min?` / `max?` (min must not exceed max, and a numeric
  default must lie inside them) and `step?` (values are rounded to step
  multiples from min, or 0);
- `select` only: `options` — at least one `{ value, label }`; a default must
  equal one option value;
- `text` / `textarea` only: `maxLength?` — 1–10000 (default 10000);
- `connection` only: `connection` — `"text"` or `"image"`; Mezzanine offers the
  user's connections of that kind and stores the connection id;
- `scope?` — `"global"` (default) or `"chat"` (overridable per chat);
- `section?` — groups fields under a heading; `slot?` — must be one of this
  manifest's own slots.

```json
"settings": [
  {
    "id": "detail",
    "label": "Detail level",
    "type": "number",
    "min": 1,
    "max": 5,
    "step": 1,
    "default": 3,
    "section": "Summary"
  },
  {
    "id": "style",
    "label": "Prompt style",
    "type": "select",
    "options": [
      { "value": "natural", "label": "Natural language" },
      { "value": "tags", "label": "Tags" }
    ],
    "default": "natural",
    "scope": "chat"
  },
  {
    "id": "model",
    "label": "Prompt model",
    "type": "connection",
    "connection": "text",
    "help": "Leave unset to use my default model."
  }
]
```

The values reach you as `settings` in every slot input and through
`mz.settings.get()`; changes arrive as `settings.changed` events.

## Package limits

When installing from a file or GitHub:

- the `.mzaddon` / `.zip` file is at most **50 MB**;
- unpacked, the addon is at most **50 MB** across at most **2000 files**;
- `manifest.json` must be at the archive root (a single wrapping top-level
  folder is accepted and stripped);
- the `entry` file must exist in the package;
- no absolute paths, `..`, backslashes, drive letters or symlinks inside.
