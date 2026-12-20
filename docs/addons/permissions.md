# Permissions

Permissions are declared in `manifest.json` and granted by the user on the
consent panel at install time. Version 1 is all-or-nothing: the user accepts
all of them or installs nothing. Every API call is checked against the granted
list — a call whose permission was not granted fails with `permission_denied`.

These are all the permissions the API knows (versions 1–3 — v3 added
`memory.read`, `memory.write`, `pipeline.provide` and `prompt.write` for
background extensions; `lorebooks.read` and `lorebooks.write` were added in
Mezzanine 0.10.1). Anything else in the manifest is rejected at install.

| Permission | What the user sees on the consent panel | What it allows |
|---|---|---|
| `llm.chat` | "Use your text AI connection" | `llm.chat` — generate text with the user's configured text model, including tool calling and image inputs (API v2). Also `llm.connections` and `llm.models` (API v2): list the user's text connections — each with the user's saved models on it and the chat task's default model — and pick one. Names and ids only — never keys or URLs. |
| `images.generate` | "Use your image connection" | `images.generate` — generate images with the user's configured image backend. API v2 adds the whole image engine under the same permission: `images.connections/models/samplers/upscalers/modelDefaults`, `images.edit` (img2img, inpaint, reference mode), `images.upscale`, `images.interrogate`. `images.connections` entries carry the user's saved image models and the image task's default. Connection names and capabilities only — never keys or URLs. |
| `cards.read` | "Read your character and world cards" | `cards.list`, `cards.get` — read card summaries and full card objects (V3) with portraits. No chats, memories or persona progress. API v2 adds `cards.images`: a world card's portrait plus its NPC and location entries with their images. Entries discovered in the card's chats (`source: 'chat'`) are included only when the addon also holds `chat.read`; without it they are omitted silently. The `card.assist` and `world.convert` slots also require it; persona `card.assist` calls additionally require `personas.read`. |
| `cards.write` | "Create and change cards" | `cards.save`, `cards.setPortrait` — create cards and update existing ones. The app shows an undo toast after each change. API v2 adds `cards.setImage`: set a card portrait, an NPC portrait or a location backdrop, on the card or — when `chatId` is passed, which also requires `chat.read` — on one of its chats. |
| `lorebooks.read` | "Read your standalone lorebooks" | `lorebooks.list`, `lorebooks.get` — list and read the standalone lorebooks (the Lorebook Manager's books): summaries with entry counts, sorted by updated date, and full books with their entries. Requires Mezzanine 0.10.1+. Card-attached lorebooks stay under `cards.read` (`cards.get` → `data.character_book`); chat/persona-linked lorebooks are not exposed to addons. |
| `lorebooks.write` | "Create and change standalone lorebooks" | `lorebooks.save` — create standalone lorebooks (no `id`) and update existing ones (updates keep the creation date and bump the updated date). Requires Mezzanine 0.10.1+. On save the entry fields are whitelisted to exactly `id`/`name`/`keys`/`content`/`enabled`/`priority`/`constant` (an entry `id` is kept when it is a non-empty string, otherwise a new uuid is assigned; defaults `enabled: true`, `priority: 10`, `constant: false`); `book.name` is required (1–200 chars); 5 MB JSON limit. No undo toast (unlike `cards.save`). |
| `personas.read` | "Read your personas" | `personas.list` — names and descriptions of the user's personas. Persona `card.assist` calls also require it. |
| `chat.read` | "Read the chat you have open" | `chat.current` — the currently open chat: card, and the last 200 messages. API v3 adds `chat.get`: any chat's branch by id. Also gates the chat-discovered entries in `cards.images` (API v2), chat targets (`chatId`) in `cards.setImage` (API v2), every pipeline event, and the slots that require it: `summary`, `memory.extract`, `relations`, `scene.prompt`, `prompt.block`, `lorebook.match`, `threads`, `storyPlan.create`, `storyPlan.check`, `clock`, `discovery`, `presence`, `speaker.pick`, `impersonate`, `scene.trigger`, `backdrop.prompt`, `reply.post`, `prompt.final` and `world.convert`. |
| `memory.read` | "Read what the AI remembers" (memories, summary, story notes, relationships) | `memory.list` and `chat.state` (API v3). Also needed for the `memory.recall`, `memory.embed` and `world.convert` slots and the `summary.updated` / `memories.changed` events. |
| `memory.write` | "Change what the AI remembers" | `memory.add`, `memory.update`, `memory.remove` and `chat.setState` (API v3). Also needed for the `summary`, `memory.extract`, `memory.keywords` and `relations` slots. |
| `pipeline.provide` | "Take over parts of how your chats run" | Required for every slot a background extension declares in `slots`. Replace slots call your handler instead of the built-in step (with a fallback per call); `prompt.block` combines all active providers in parallel, `reply.post` runs its providers as a chain in the user's order, and `import.format` uses first-claim ordering in that order. |
| `prompt.write` | "Can change what is sent to the AI" | Required for the `prompt.block`, `lorebook.match`, `reply.post` and `prompt.final` slots; lets an extension contribute prompt blocks, choose lorebook entries, polish replies or adjust the final prompt. |

Always allowed (no permission needed): `storage.get/set/remove/keys`,
`blobs.put/get/remove/list/usage` (API v2), `settings.get` (API v3),
`ui.toast`, `ui.theme`,
`ui.setTitle`, `files.open`, `files.save`, `context.get`, `addon.done`,
`net.fetch` (the site check below applies), `call.cancel`.

**Addons never see keys or URLs.** No method returns a provider URL, API key
or token: connection lists carry ids, names and capabilities only, and
generation calls run on the host side. The only exception is `net.fetch`,
where you may send your own `authorization` header to your own declared site.

Only declare what you use. Every permission is a line on the user's consent
panel, and updates that add permissions need the user's OK again before they
install.

## Network (declared sites)

`network` in the manifest lists the sites your addon may talk to. It is not a
permission with a checkbox of its own — the sites are listed on the same
consent panel, and `net.fetch` plus the CSP enforce them.

Rules for each entry (enforced at install):

- a bare hostname, optionally with a leading `*.`;
- no scheme, path or port;
- no IP addresses, except `localhost`;
- `*` alone is refused;
- anything under `.localhost` is refused (including `tauri.localhost`,
  `ipc.localhost`, `mzaddon.localhost`), except plain `localhost`.

What a declaration allows:

- **In your page (installed addons):** the CSP lets images, media and
  `fetch`/`XHR` go to `https://<host>` for each declared host. `*.host` allows
  `https://*.host` (proper subdomains, any depth — not the bare domain).
  `localhost` allows `http://localhost:*` and `https://localhost:*` (any port,
  for dev servers). Scripts, styles and fonts always come only from your own
  files.
- **`net.fetch`:** the app checks the URL's host against the granted list with
  the same matching rules, requires https (http only for `localhost`), refuses
  IP literals, and does not follow redirects.

If your addon needs no external sites, leave `network` empty — the consent
panel then says "No external sites."
