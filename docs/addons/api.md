# The API

All examples use the SDK from the
[template](https://github.com/thatBiologyStudent/mezzanine-addon-template)
(`sdk/mezzanine.ts`, one dependency-free file). The SDK speaks the app's
postMessage protocol for you; everything below also describes what the app
itself enforces.

## Connecting

```ts
import { connect } from './sdk/mezzanine';

const mz = await connect();
```

`connect()` posts `hello` to the host frame and waits up to 5 seconds for the
`welcome` answer. If there is no host — a plain browser tab, or no answer in
time — it resolves with a **mock host** instead and sets `mz.isStandalone` to
`true`, so your UI works standalone during development.

From `welcome` you get:

- `mz.addonId` — the manifest id;
- `mz.permissions` — the permissions the user granted;
- `mz.network` — the sites the user granted;
- `mz.apiVersion` — `3` on current Mezzanine, `2` or `1` on older hosts. Use
  `mz.supports(2)` / `mz.supports(3)` to feature-detect the API v2 and v3 calls
  marked below.

The welcome also carries the app's theme; the SDK applies its tokens as CSS
variables on `<html>` automatically (see [The theme](#the-theme)).

Every call returns a promise. Failures reject with `MezzanineError`, which has
`err.code` (one of the error codes below) and `err.message` (plain English,
safe to show the user). Calls time out after 60 seconds; `llm.chat`, the
`images.*` calls and `blobs.put`/`blobs.get` get 5 minutes. Params must be
JSON-serialisable and under 10 MB — or 80 MB for `llm.chat` (which can carry
image parts), `images.generate`, `images.edit`, `images.upscale`,
`images.interrogate` and `blobs.put` — or the call fails with `too_large`.
Responses are not size-capped.

### Error codes

| Code | Meaning |
|---|---|
| `unknown_method` | The method name is not one the host knows (check `mz.apiVersion`). |
| `permission_denied` | The user did not grant the permission this call needs (or, for `net.fetch`, the site is not declared). |
| `bad_request` | The params are invalid — wrong type, out of range, too long. The message says what. |
| `failed` | The call was valid but could not be completed (no model configured, card not found, network error, a capability the connection lacks, …). |
| `too_large` | The params are over the method's limit (10 MB, or 80 MB for the image and blob methods). |
| `cancelled` | The call was cancelled via `call.cancel` (the SDK sends this when you pass an `AbortSignal` that aborts). |
| `timeout` | The host did not get an answer in time (a slot call the addon did not answer within its slot's time limit). |
| `not_found` | The chat or memory the call named does not exist (or does not belong to that chat). |

## `mz.llm.chat` — generate text

Permission: `llm.chat`.

```ts
const result = await mz.llm.chat({
  messages: [
    { role: 'system', content: 'You invent character names. One per line.' },
    { role: 'user', content: 'Give me 5 fantasy names.' },
  ],
  task: 'creation',
});
console.log(result.text);
```

Params:

- `messages` — 1 to 200 messages, at most 400,000 characters **of text** in
  total (image data does not count). V1 shape:
  `{ role: 'system' | 'user' | 'assistant', content: string }`. API v2 also
  accepts the shapes described under [Tool calling](#tool-calling-api-v2)
  below.
- `maxTokens?` — integer, 1–16384.
- `temperature?` — number, 0–2.
- `stream?` — boolean; see below.
- `task?` — `'creation'` or `'utility'`; picks which of the user's text
  connections to use. API v3 adds `'scene_prompt'`: the model that writes scene
  image prompts.
- `connectionId?` (v2) — run on this connection (see
  [`mz.llm.connections`](#mzllmconnections--mzllmmodels--text-connections-and-models-api-v2)).
- `model?` (v2) — run this model.
- `system?` (v2) — a system prompt; `role: 'system'` messages are folded in too.
- `tools?` (v2) — up to 64 tool definitions, 100 KB of JSON in total.
- `toolChoice?` (v2) — `'auto'` (default), `'none'` or `'required'`.

**Routing rule:** the call uses the v2 path (and can return `toolCalls`) when
any v2 field above is present or any message uses a v2 shape; otherwise it
behaves exactly like API v1. A v1-shaped call is never rejected for lacking v2
fields.

Returns `{ text, finishReason? }`, plus on the v2 path `toolCalls: [{ id,
name, args }]` (empty when the model called nothing) and `usage?`
(`{ prompt_tokens, completion_tokens, … }` when the provider reports it). The
addon never sees the URL, key or model — those stay in the app.

If the user has no text model configured, the call fails with `failed` and a
message saying so.

### Streaming and cancelling

```ts
const controller = new AbortController();

const result = await mz.llm.chat({
  messages: [{ role: 'user', content: 'Tell me a story.' }],
  stream: true,
  signal: controller.signal,
  onDelta: (delta) => console.log('delta:', delta),
});
// result.text is the full text; the deltas join up to the same text.

// Later, to stop it:
controller.abort(); // the call rejects with code 'cancelled'
```

With `stream: true` the app emits `llm.delta` events as tokens arrive; the SDK
matches them to your call and invokes `onDelta`. Passing an `AbortSignal` lets
you cancel: the SDK sends `call.cancel`, and the pending call rejects with
`cancelled`.

### Tool calling (API v2)

Permission: `llm.chat`. Give the model tools, get back the calls it wants to
make, run them yourself, and hand the results back:

```ts
const tools = [{
  name: 'get_weather',
  description: 'Get the current weather for a city',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
  },
}];

const first = await mz.llm.chat({
  messages: [{ role: 'user', content: 'Weather in Paris?' }],
  tools,
});
// first.toolCalls: [{ id, name: 'get_weather', args: { city: 'Paris' } }]

for (const call of first.toolCalls ?? []) {
  const args = call.args as { city: string };
  const weather = await myLookUpWeather(args.city); // your own code

  const second = await mz.llm.chat({
    messages: [
      { role: 'user', content: 'Weather in Paris?' },
      { role: 'assistant', content: '', toolCalls: [call] },
      {
        role: 'tool',
        results: [{ callId: call.id, name: call.name, content: JSON.stringify(weather) }],
      },
    ],
    tools,
  });
  console.log(second.text); // the model's final answer
}
```

Message shapes (v2):

- user: `content` is a string, or parts
  `[{ type: 'text', text }, { type: 'image', dataUrl }]` — image parts are png,
  jpeg, webp or gif data URLs, max 20 MB each, at most 20 images per request;
- assistant: `{ role: 'assistant', content, toolCalls?: [{ id, name, args }] }`;
- tool: `{ role: 'tool', results: [{ callId, name, content, images?, isError? }] }`
  — `images` hands image data URLs back to the model (same limits as user image
  parts);
- system: `{ role: 'system', content }` — folded into the `system` prompt.

Tool names are 1–64 characters of letters, digits, `_` and `-`. Streaming and
cancelling work exactly as above. On hosts where the connection is
Anthropic-native the tool loop runs over the native Messages API; everywhere
else over chat completions — the shapes above are the same either way.

### `mz.llm.connections` / `mz.llm.models` — text connections and models (API v2)

Permission: `llm.chat`.

```ts
const connections = await mz.llm.connections();
// [{ id, name, preset, isDefault, models, defaultModel? }] — names only, never URLs or keys.
// isDefault marks the connection the app picks for task 'creation'.
// models: the user's saved models on this connection (Settings → Models),
//   as { id, label } — id is the model name to pass as `model`.
// defaultModel?: the model Settings → Default Models assigns to the chat task,
//   when that saved model is on this connection.

const models = await mz.llm.models(connections[0].id);
// [{ id, name?, contextLength? }]
```

Pass a `connectionId` (and optionally `model`) to `mz.llm.chat` to run on a
specific connection — `model` accepts the ids from `models` above (and raw
provider model names). Unknown ids fail with `failed` and a clear message.
Saved models whose connection was removed, and legacy saved models (no linked
connection) whose own URL/key matches no listed connection, are left out of
`models`; a legacy model still runs when you pass just its `model` id.

### `mz.llm.taskDefaults` — per-task model defaults (API v3)

Permission: `llm.chat`. Feature-detect with `mz.supports(3)`.

```ts
const defaults = await mz.llm.taskDefaults();
// {
//   chat: { connectionId, model } | null,
//   chat_spicy: { connectionId, model } | null,
//   utility: { connectionId, model } | null,
//   creation: { connectionId, model } | null,
//   lorebook: { connectionId, model } | null,
//   scene_prompt: { connectionId, model } | null,
// }
```

Each non-null value can be passed to `mz.llm.chat` as `connectionId` and
`model`. Helper tasks (`utility`, `creation`, `lorebook`, `scene_prompt`)
resolve with Spicy Mode off; `chat` and `chat_spicy` report their respective
Default Models choices, but `chat_spicy` is `null` unless the addon has the
spicy-chat opt-in. `null` means there is no usable model on a listed
connection. Only connection ids and model names are returned—never URLs or
keys.

## `mz.images.generate` — generate an image

Permission: `images.generate`.

```ts
const { dataUrl, mime } = await mz.images.generate({
  prompt: 'A lighthouse on a cliff at dusk, painterly',
  width: 1024,
  height: 1024,
});
img.src = dataUrl;
```

Params: `prompt` (1–4000 characters), `negativePrompt?` (up to 2000),
`width?` / `height?` (integers, 256–2048, default 1024). Also accepts a
`signal` like `llm.chat`.

Returns `{ dataUrl, mime, images }` — `dataUrl`/`mime` are the first image;
`images` lists every generated image as `{ dataUrl, mime, seed? }` (the v1
path returns exactly one). Fails with `failed` if the user has no image
connection configured.

**Routing rule (API v2):** passing any of `connectionId`, `model`, `steps`
(1–200), `cfg` (0–50), `sampler`, `seed` (-1 = random), `count` (1–8) or
`pose` (an OpenPose skeleton data URL) routes the call through the full image
engine instead of the simple v1 path; without them the call behaves exactly
like v1. `pose` needs a backend with `capabilities.pose`, otherwise the call
fails with `failed`.

### The image engine (API v2)

Permission: `images.generate`. These methods talk to the user's image
connections directly. Omitting `connectionId` uses the connection behind the
app's normal image profile; if none is configured the call fails with
`failed`. `model` accepts the saved-model ids from `images.connections()`
entries' `models` (pass them together with that entry's `connectionId`, or
alone to run on the default connection).

```ts
const connections = await mz.images.connections();
// [{ id, name, backend, capabilities, isDefault, models, defaultModel? }] — names only, never URLs or keys.
// capabilities: { img2img, inpaint, upscale, interrogate, negative, steps,
//                 samplers, seed, denoise, promptStyle, pose? }
// models: the user's saved image models on this connection, as { id, label }.
// defaultModel?: the image task's Default Models pick, when it is on this
//   connection. Saved models without a linked connection belong to the default
//   image connection when their backend matches it; ones that match no listed
//   connection are left out (they still run when you pass just `model`).

const models = await mz.images.models({ connectionId: id, detailed: true });
// string[] normally; ImageModelInfo[] when detailed and the backend supports
// it, otherwise [{ id }] objects.

const samplers = await mz.images.samplers(id);   // string[], [] when unsupported
const upscalers = await mz.images.upscalers(id); // string[], [] when unsupported
const defaults = await mz.images.modelDefaults('model-a', id); // { steps, cfg, … } | null
```

Editing, upscaling and captioning:

```ts
// img2img — edit, inpaint (mask) or reference mode. Needs capabilities.img2img;
// a mask needs capabilities.inpaint.
const edited = await mz.images.edit({
  image: photoDataUrl,       // png/jpeg/webp, max 20 MB decoded
  prompt: 'make it night',
  denoise: 0.6,              // 0–1, required
  mask: maskDataUrl,         // optional; white = repaint
  reference: true,           // optional: image is a reference, not a canvas
  references: [refDataUrl],  // optional, up to 8
  width: 512, height: 512,
});
// { images: [{ dataUrl, mime, seed? }] }

const upscaled = await mz.images.upscale({ image: photoDataUrl, scale: 2 });
// { dataUrl, mime, seed? } — needs capabilities.upscale

const caption = await mz.images.interrogate({ image: photoDataUrl });
// { text } — needs capabilities.interrogate
```

When the connection's backend cannot do the operation, the call fails with
`failed` and a message naming the connection (e.g. "Local cannot edit images
(img2img is not supported).") — check `capabilities` from
`mz.images.connections()` first. Image inputs are png, jpeg or webp data URLs,
max 20 MB decoded each.

**Progress:** `images.generate` (v2 path), `images.edit` and `images.upscale`
accept `onProgress(fraction, preview?)`; the app emits `images.progress`
events (throttled to about 4 per second; `preview` is a data URL when the
backend provides one). All image calls also accept `signal` and run under a
5-minute cap — beyond that they fail with `failed` "The image request took too
long (max 5 minutes)."

## Cards

### `mz.cards.list` — list cards

Permission: `cards.read`.

```ts
const cards = await mz.cards.list({ kind: 'character' }); // kind optional
// [{ id, name, kind: 'character' | 'world', tags: string[], updatedAt: number, hasPortrait: boolean }]
```

### `mz.cards.get` — read one card

Permission: `cards.read`.

```ts
const { id, kind, card, portrait } = await mz.cards.get(cardId);
// card is the Character Card V2 or V3 object — the fields live under
// card.data, and most of them can be missing. Only card.data.name is
// guaranteed. portrait is a data URL when the card has one.
console.log(card.data.name, card.data.description ?? 'no description');
```

Fails with `failed` "Card not found." for an unknown id. No chats, memories or
persona progress are included. The SDK types the result as `CharacterCard`
(`data.name` plus the common optional fields; anything else reads as
`unknown`).

### `mz.cards.save` — create or update a card

Permission: `cards.write`.

```ts
// Create:
const created = await mz.cards.save({
  card: {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Mira Vale',
      description: 'A lamp-lighter in the old quarter.',
      personality: '',
      scenario: '',
      first_mes: '"You are late," Mira says.',
      mes_example: '',
    },
  },
});
// { id, created: true }

// Update (keeps the card's identity, portrait and persona progress):
const updated = await mz.cards.save({ id: created.id, card: { ...card, data: { ...card.data, name: 'New name' } } });
// { id, created: false }
```

Params: `card` (a Character Card V2 or V3 object — fields under `data`, most
optional, only `data.name` required; JSON under 5 MB), `id?`
(update that card instead of creating), `portrait?` (a png, jpeg or webp image
data URL, max 10 MB decoded).

The app shows an undo toast after the save. Updates keep the stored card's id,
creation date, portrait (unless you pass a new one) and persona progress, and
refresh the greeting in chats that have not started yet.

### `mz.cards.setPortrait` — change a card's portrait

Permission: `cards.write`.

```ts
await mz.cards.setPortrait(cardId, pngDataUrl); // -> { ok: true }
```

The image must be a png, jpeg or webp data URL, max 10 MB decoded. The app
shows an undo toast.

### `mz.cards.images` — a world card's portraits and backdrops (API v2)

Permission: `cards.read`. Chat-discovered entries additionally need
`chat.read` (see below).

```ts
const { portrait, npcs, locations } = await mz.cards.images(worldCardId);
// portrait?: data URL — the card's own portrait, when it has one.
// npcs / locations: [{
//   id, name, description, visualTags?, image?, source: 'card' | 'chat',
//   chatId?, chatTitle?   // chat entries only
// }]
```

For world cards this lists the prewritten NPCs (`npcs`) and locations
(`locations`) plus the NPCs and locations discovered in every chat on that
card — including group chats that hold the world as a member card. NPC
`description` is its short description, location `description` its
description; `visualTags` carries the entry's visual tags when it has any.
`image` is a data URL when the entry has a readable image; one unreadable
image omits only its own `image` field, never the whole answer. Character
cards answer `npcs: []`, `locations: []` plus the portrait.

Entries with `source: 'chat'` (with `chatId`/`chatTitle`) are included only
when the addon also holds `chat.read`; without it they are omitted silently.
Card-level entries are always included. Fails with `failed` "Card not
found." for an unknown id. Bridge responses are not size-capped, so a world
with many images answers with all of them.

### `mz.cards.setImage` — set a portrait, NPC portrait or backdrop (API v2)

Permission: `cards.write`. Passing `chatId` also requires `chat.read` —
without it the call fails with `permission_denied`.

```ts
// Card portrait — exactly cards.setPortrait:
await mz.cards.setImage({ id: cardId, target: 'portrait', image: pngDataUrl });

// An NPC's portrait or a location's backdrop, on the card:
await mz.cards.setImage({ id: worldId, target: 'npc', targetId: npcId, image: pngDataUrl });
await mz.cards.setImage({ id: worldId, target: 'location', targetId: locId, image: pngDataUrl });

// …or on one of the card's chats (the chat must belong to the card):
await mz.cards.setImage({ id: worldId, target: 'npc', targetId: npcId, chatId, image: pngDataUrl });
// -> { ok: true }
```

`image` must be a png, jpeg or webp data URL, max 10 MB decoded;
`targetId` is required for `npc` and `location` (the entry ids from
`cards.images`). Card-level changes patch the card's `npcs`/`locations` and
bump its updated date; chat-level changes patch that chat's discovered
`chat_npcs`/`chat_locations` (an NPC portrait also clears its fallback
avatar URL, like the app's own save path). Unknown card, chat or target
fail with `failed` and a clear message. The app shows an undo toast —
"`<Addon>` set the portrait of `<name>`" / "set the backdrop of `<name>`" —
whose Undo button restores the previous image (and fallback URL).

## Standalone lorebooks

The standalone lorebooks — the books managed in the app's Lorebook Manager,
separate from any card — are exposed since Mezzanine 0.10.1. They ride on the
existing API v3 (`mz.apiVersion` stays `3`), so gate on the manifest's
`minMezzanine: "0.10.1"` rather than `mz.supports()`; older hosts answer
`unknown_method`. Card-attached lorebooks stay under `mz.cards.*` (the card's
`data.character_book`), and chat/persona-linked lorebooks are not exposed to
addons.

### `mz.lorebooks.list` — list standalone lorebooks

Permission: `lorebooks.read`. Requires Mezzanine 0.10.1+.

```ts
const books = await mz.lorebooks.list();
// [{ id, name, description, entryCount, updatedAt }]
// sorted by updatedAt, newest first
```

### `mz.lorebooks.get` — read one standalone lorebook

Permission: `lorebooks.read`. Requires Mezzanine 0.10.1+.

```ts
const { id, book } = await mz.lorebooks.get(bookId);
// book: { name, description, entries: [{ id, name, keys, content, enabled, priority, constant }] }
```

Fails with `failed` "Lorebook not found." for an unknown id.

### `mz.lorebooks.save` — create or update a standalone lorebook

Permission: `lorebooks.write`. Requires Mezzanine 0.10.1+.

```ts
// Create:
const created = await mz.lorebooks.save({
  book: { name: 'Harbour lore', description: '', entries: [] },
});
// { id, created: true }

// Update (keeps the book's creation date, bumps its updated date):
const updated = await mz.lorebooks.save({ id: created.id, book: { ...book, description: 'New description' } });
// { id, created: false }
```

Params: `book` (`name` required, 1–200 chars; `description`; `entries` —
JSON under 5 MB), `id?` (update that book instead of creating). On save the
entry fields are whitelisted to exactly
`id`/`name`/`keys`/`content`/`enabled`/`priority`/`constant`: an entry `id`
is kept when it is a non-empty string, otherwise a new uuid is assigned;
defaults are `enabled: true`, `priority: 10`, `constant: false`. Unlike
`cards.save`, the app shows no undo toast.

## `mz.personas.list` — list personas

Permission: `personas.read`.

```ts
const personas = await mz.personas.list();
// [{ id, name, description }]
```

## `mz.chat.current` — the open chat

Permission: `chat.read`.

```ts
const chat = await mz.chat.current();
// null when no chat is open, otherwise:
// { chatId, cardId, cardName, messages: [{ role: 'user'|'assistant'|'system', name?, content }] }
```

`messages` are the last 200 messages in order, on the active branch.

## Extensions (API v3)

An **App** has a page or card buttons and calls the API when you open it. An
**extension** is a background addon: its manifest sets `"background": true`
(and `apiVersion: 2`) and declares `slots` and/or `events`. Mezzanine keeps its
frame alive and calls you — you never open a page.

**The on/off rule:** when an extension is on, it is *in charge* of the slots it
declares — Mezzanine calls your handler instead of its built-in step. When the
call fails, times out or returns an invalid output, Mezzanine falls back to the
built-in step **for that call only**; the next call tries you again. A chat can
also switch an extension on or off individually (the chat's Addons tab).

`mz.slots.handle(slot, handler)` registers a handler and returns an
unregister function. Every slot input also carries `chatId` (null when no chat
is open) and `settings` (your declared settings: defaults plus the stored
values, with per-chat overrides for chat-scoped ones).

`mz.slots.available()` returns a copy of the slot names this host knows.
`mz.slots.available(slot)` returns whether it knows that slot. Hosts that do not
send a slot list return `[]` or `false`; names from newer hosts are preserved.

```ts
const off = mz.slots.handle('summary', (input) => {
  // input: { chatId, settings, previousSummary, recentTranscript, maxWords, messageCount }
  return { summary: summarize(input.previousSummary, input.recentTranscript) };
});
// Later, to stop handling the slot: off();
```

Slot calls that arrive before your handler registers (right after the hello)
are queued for up to 10 seconds, then answered "No handler for \<slot\>." The
host validates your output: strings are trimmed and cut to their limits, empty
items dropped, embed scores clamped to 0–1. A wrong shape means the built-in
fallback — keep to the shapes below.

Every slot needs the `pipeline.provide` permission plus the ones listed here.

| Slot | Input (beyond `chatId`, `settings`) | Output | Timeout |
|---|---|---|---|
| `summary` | `previousSummary`, `recentTranscript`, `maxWords`, `messageCount` | `{ summary }` — 1–20000 chars | 120 s |
| `memory.extract` | `recentTranscript`, `existingMemories: [{ id, content, keywords }]`, `messageCount` | `{ memories: [{ content (1–4000), keywords? }] }` — max 50; keywords max 20 × 60 chars | 120 s |
| `memory.recall` | `recentText`, `memories: [{ id, content, keywords, pinned }]`, `limit`, `similarity` (object or null, from `memory.embed`) | `{ ids }` (max 500) + `reasons?` — the app filters the ids against the candidates | 5 s |
| `memory.embed` | `query` (the recent messages, last 4000 chars), `memories` (non-pinned) | `{ scores: { [id]: number } }` — clamped to 0–1 | 15 s |
| `memory.keywords` | `memories: [{ id, content, keywords }]` | `{ keywords: { [id]: string[] } }` | 120 s |
| `relations` | `userName`, `worldName`, `people: [{ name, previous }]`, `previousProgress`, `recentTranscript` | `{ relations: { [name]: note } }` (notes max 2000 chars, empty dropped) + `progress?` (max 4000) | 120 s |
| `scene.prompt` | `moment`, `recentText`, `cast: [{ name, look }]`, `persona`, `location`, `artStyle`, `imageBackend`, `tagBased` | `{ prompt }` (1–4000 chars) + `negativePrompt?` (max 2000), `keepArtStyle?` | 60 s |
| `threads` | `threads`, `opened`, `resolved`, `dropped`, `reply`, `branchLength`, `maxOpen` | `{ threads: [{ title, status: 'open'\|'resolved'\|'dropped'\|'faded', id?, pinned?, touched_at_msg?, created_at?, updated_at? }] }` | 30 s |
| `storyPlan.create` | `story`, `questions`, `answers` | `{ premise?, steps: [{ title, detail?, duration?, minutes? }] }` — the host assigns the step ids and timestamps | 120 s |
| `storyPlan.check` | `plan`, `stepIndex`, `step`, `reply`, `storyTime`, `tagSaysDone`, `pushed` | `{ done: boolean }` | 30 s |
| `clock` | `previousTime`, `taggedTime`, `reply`, `opening` | `{ time }` — a StoryTime (`{ month, day, weekday, time }`) or null | 30 s |
| `discovery` | `reply`, `context?`, `knownNames`, `knownPlaces`, `personaName`, `candidates`, `speakers` | `{ npcs: [{ name, desc?, visual? }], places: [{ name, desc? }] }` | 60 s |
| `presence` | `roster: [{ id, name, active, source: 'card'\|'chat' }]`, `recentText` | `{ changes: [{ id, active }] }` | 10 s |
| `prompt.block` | `recentText`, `cardName`, `personaName`, `storyTime`, `location` | `{ text }` — trimmed, at most 4000 chars; empty means no block this turn | 5 s |
| `lorebook.match` | `entries: [{ id, keys, content, enabled, name?, priority?, constant? }]`, `recentText`, `scanDepth` | `{ ids }` — the entry ids that match this turn | 5 s |
| `speaker.pick` | `cast: [{ name, active }]`, `recentText`, `personaName`, `location`, `direction` | `{ speaker: string \| null }` — a cast name or null | 10 s |
| `impersonate` | `draft`, `recentText`, `personaName`, `personaBio` | `{ text }` — 1–4000 chars | 60 s |
| `scene.trigger` | `assistantCount`, `everyN`, `aiScenePrompt`, `aiEnabled`, `repliesSinceImage`, `hasEarlierImage`, `minGap`, `reply` | `{ illustrate: boolean }` | 10 s |
| `backdrop.prompt` | `location: { name, description, visualTags }`, `worldVisualTags`, `imageBackend`, `tagBased` | `{ prompt }` (1–2000 chars) + `negativePrompt?` | 60 s |
| `reply.post` | `text`, `speaker`, `recentText`, `personaName` | `{ text }` — non-empty, at most `max(4 × original length, 2000)` chars | 30 s |
| `prompt.final` | `messages: [{ role, content }]`, `model`, `spicy` | `{ messages }` — the validated final message list | 10 s |
| `card.assist` | `target`, `card`, `fieldName`, `currentValue`, `action`, `formattingRules` | `{ text }` — 1–20000 chars | 120 s |
| `world.convert` | `card`, `characterName`, `personaName`, `sources` | `WorldDraft` — `{ name, premise, rules, npcs, locations }` | 240 s |
| `import.format` | `fileName`, `text` (text files only) | `{ chat: ImportedChat \| null }` — first non-null chat wins | 30 s |

Slot permissions besides `pipeline.provide`: `summary`, `memory.extract` and
`relations` need `chat.read` + `memory.write`; `memory.recall` and
`memory.embed` need `memory.read`; `memory.keywords` needs `memory.read` +
`memory.write`; `scene.prompt` needs `chat.read`; `threads`,
`storyPlan.create`, `storyPlan.check`, `clock`, `discovery` and `presence`
need `chat.read` + `memory.write`; `prompt.block` and `lorebook.match` need
`chat.read` + `prompt.write`; `speaker.pick`, `impersonate`, `scene.trigger`
and `backdrop.prompt` need `chat.read`; `reply.post` and `prompt.final` need
`chat.read` + `prompt.write`; `card.assist` needs `cards.read` (persona
assists also need `personas.read`); `world.convert` needs `chat.read` +
`memory.read` + `cards.read`; `import.format` needs no additional permission.
When an extension provides `memory.embed`, its scores replace the app's meaning
scores even when semantic memory is off in Settings.

**One provider or many:** every slot above except `prompt.block`, `reply.post`
and `import.format` is a *replace* slot — one addon is in charge, and when several
installed extensions declare it the user's pick in Settings → Addons wins
(otherwise the earliest install). `prompt.block` is an *extend* slot: all active
providers run in parallel (in the user's order, then install order) and each
contributes its own headed section to the prompt. `reply.post` is also an
*extend* slot, but its providers run as a **chain** in that order: each receives
the previous provider's text, and a failed provider is skipped. `import.format`
is an *extend*/first-claim slot: providers run in that order, and the first valid
non-null `chat` wins. Return `{ chat: null }` for files you do not handle; it
receives text files only.

**What the host validates:** a wrong shape means the built-in fallback for
that call. Beyond the general cleaning above:

- `threads` — each thread needs a non-empty `title` and a `status` of
  `open`, `resolved`, `dropped` or `faded`; `id` (string), `pinned` (boolean)
  and the timestamps must be well-typed when present. An id that matches an
  existing thread updates it; a new id creates a new thread; duplicate ids
  fail the call. The result is tidied like the app's own: at most `maxOpen`
  threads stay open, the least active ones fade.
- `storyPlan.create` — the host runs the plan through its own parser: steps
  need non-empty titles (at most 7 are kept), `minutes` fills in from
  `duration` when missing or unusable, `premise` falls back to the first
  step's title. Fewer than 2 usable steps fails the call.
- `storyPlan.check` — `done` must be a boolean. With a provider, `done` decides whether the reply
  advances the step; the built-in fallback additionally applies the app's own acceptance check.
- `clock` — `time` must be a valid StoryTime (`month` and `weekday` strings,
  finite `day` number, `time` string) or null; anything else fails the call.
- `discovery` — expects `npcs` and `places` arrays; entries need names longer
  than one character, and a name that does not appear in the reply is dropped
  (guards against invented entries). Speakers already in the scene are always
  kept.
- `presence` — each change needs a string `id` and boolean `active`; changes
  naming an id that is not on the roster are dropped at the call site.
- `prompt.block` — `text` is trimmed and cut to 4000 chars; an empty text
  contributes nothing rather than failing. A failing or invalid provider only
  skips its own section.
- `lorebook.match` — ids must be strings; unknown ids (not among the `entries`
  sent to you) and duplicates are dropped, and your order is kept.
- `speaker.pick` — `speaker` may be null. Otherwise it must match a cast name
  case-insensitively; the host returns the cast's exact spelling. An unknown
  name fails the call and uses the built-in choice.
- `impersonate` — `text` is trimmed, must be non-empty and is capped at 4000
  chars. A provider result is not streamed; if you abort while it runs, the
  draft is left alone.
- `scene.trigger` — `illustrate` must be a boolean. An addon can request an
  image even when the built-in cadence or AI toggle would not.
- `backdrop.prompt` — `prompt` is trimmed, must be non-empty and is capped at
  2000 chars; `negativePrompt`, when present, must be a string.
- `reply.post` — `text` is trimmed and must be non-empty. It may grow to at
  most `max(4 × the original reply length, 2000)` chars. Providers run in the
  user's order as a chain; a failure or timeout skips that provider and leaves
  the text unchanged for the next one. The app keeps the pre-polish text and
  offers **Show original**.
- `prompt.final` — `messages` must be a non-empty array with roles `system`,
  `user` or `assistant` and string content. The last message's role must match
  the original, and the total content may not exceed twice the original total
  plus 20000 chars. Anything else falls back to the original prompt.
- `card.assist` — `text` is trimmed, must be non-empty and is capped at 20000
  chars. Persona target fields are sent only when the addon also has
  `personas.read`.
- `world.convert` — `premise` must be non-empty; strings are trimmed. NPC and
  location arrays are capped at 40 entries, entries need a non-empty name, and
  names matching the character or persona are dropped case-insensitively.
- `import.format` — `chat: null` passes to the next provider. Otherwise `title`,
  `userName` and `characterName` are strings with defaults; `messages` must be a
  non-empty array of at most 20000 entries. Each message needs role `user` or
  `assistant`, string `name` and `content`, and a finite numeric `created_at`
  (defaulting to the current time plus its index). The host sets `format` to
  `addon`.

**What the user sees:** `speaker.pick` adds a “picked by `<addon>`” marker with
the tooltip “An addon chose who speaks”. `reply.post` adds “polished by
`<names>`” and, when the original text is kept, a **Show original** toggle.
`prompt.final` does not add a header badge; the model-used text has the title
“Prompt adjusted by `<addon>`” when the provider changed the prompt.
`card.assist` adds `(by <addon>)` to its success toast. `world.convert` shows
“Drafted by `<addon>`” under the dialog heading. For `import.format`, the file
name shows “Read by `<addon>`” next to it; with an `import.format` addon
installed, the file picker accepts any file.

**`prompt.final` is the most powerful slot:** it sees the whole prompt,
including character cards and chat history, and can change what is sent to the
model. It requires `prompt.write` as well as `pipeline.provide` and `chat.read`.

**Spicy Mode opt-in:** in a chat where Spicy Mode is in effect, an extension
the user has not opted in (Settings → Addons) is treated as off for that chat:
its slots fall back to the built-in step, it gets no events, and its chat and
memory calls for that chat fail with `not_found`.

### Events

`mz.events.on(name, fn)` subscribes and returns an unsubscribe function. The
manifest's `events` list declares what you listen to; every event needs
`chat.read`, and `summary.updated` / `memories.changed` also need
`memory.read`. **Never put message text in event data** — call `mz.chat.get`
when you need it.

| Event | Payload |
|---|---|
| `chat.opened` | `{ chatId, cardId }` |
| `message.added` | `{ chatId, messageId, role: 'user' }` |
| `reply.finished` | `{ chatId, messageId }` |
| `message.edited` / `message.deleted` | `{ chatId, messageId }` |
| `chat.rewound` | `{ chatId, messageCount }` |
| `summary.updated` | `{ chatId, by }` — `by` is the addon id, or null for the built-in step |
| `memories.changed` | `{ chatId, added }` — how many memories were stored |
| `settings.changed` | `{ chatId }` — null when the global settings changed; also fired when you change your own settings in Settings → Addons |

### Memories and chat state

```ts
const memories = await mz.memory.list(chatId);
// [{ id, content, keywords, pinned, source, addonId?, createdAt, updatedAt }]
// oldest first, at most 2000. Needs memory.read.

const { id } = await mz.memory.add({ chatId, content, keywords: ['harbour'], pinned: false });
// content 1–4000 chars; keywords up to 20 strings of 1–60 chars. Needs memory.write.

await mz.memory.update({ chatId, id, content: 'new content' }); // -> { ok: true }
await mz.memory.remove({ chatId, id });                         // -> { ok: true }
// update/remove: the memory must belong to that chat, else not_found.

const chat = await mz.chat.get({ chatId, limit: 50 });
// like mz.chat.current() but for any chat; limit 1–200, default 200. Needs chat.read.

const state = await mz.chat.state(chatId);
// { summary, summaryMaxWords, messageCount, relations: [{ key, note, updatedAt }] }
// Needs memory.read.

await mz.chat.setState({ chatId, summary }); // -> { ok: true }
// summary at most 20000 chars; stores a state snapshot like the app's own
// summary runs. Needs memory.write.
```

An unknown chat or memory fails with `not_found`.

### Settings

Declare `settings` in the manifest (see [the manifest doc](manifest.md));
Mezzanine renders the controls itself in Settings → Addons and, for
chat-scoped settings, in the chat's Addons tab.

```ts
const values = await mz.settings.get();        // global effective values
const forChat = await mz.settings.get(chatId); // including chat-scoped overrides
// No permission needed. Keys are your declared setting ids.

const off = mz.settings.onChange((data) => {
  // data.chatId is null for global changes; same as events.on('settings.changed', ...)
});
```

The same effective values arrive as `settings` in every slot input.

## Storage

Always allowed — no permission needed. Storage is per addon and persists
across sessions; removing the addon deletes its storage.

```ts
await mz.storage.set('lastGenre', 'fantasy');
const genre = await mz.storage.get('lastGenre'); // unknown | null
await mz.storage.remove('lastGenre');
const keys = await mz.storage.keys(); // string[]
```

- Keys are 1–200 characters.
- Values must be JSON-serialisable and under 5 MB each.
- The total per addon is 50 MB; beyond that, `set` fails with `failed` "Addon
  storage is full (50 MB)".

## Blobs (API v2)

Always allowed — no permission needed. Large binary storage for things that do
not fit in `mz.storage` (generated images, exports, caches). Per addon, on
disk; survives app restarts and addon **updates**, and is deleted when the
addon is uninstalled. The user can also wipe it any time with **Clear data**
in Settings → Addons (which clears `mz.storage` too).

```ts
await mz.blobs.put('renders/castle.png', pngDataUrl); // -> { size }
const got = await mz.blobs.get('renders/castle.png');
// null, or { dataUrl, mime, size, updatedAt }
await mz.blobs.remove('renders/castle.png');
const list = await mz.blobs.list('renders/'); // [{ key, size, mime, updatedAt }]
const { used, quota } = await mz.blobs.usage(); // bytes; quota is 2 GB
```

- Keys are 1–200 characters of `A–Z a–z 0–9 . _ / -`, with no `..` and no
  leading `/`. `list` takes an optional prefix.
- Each blob is at most 50 MB decoded; the total per addon is 2 GB. Beyond
  that, `put` fails with `failed` "Addon file storage is full (2 GB)." (or
  "That file is too large (max 50 MB per blob).").
- `blobs.put` params may be up to 80 MB (base64 inflates data by ~33%).

## UI

Always allowed.

```ts
await mz.ui.toast({ type: 'success', title: 'Saved', description: 'Optional detail' });
// type: 'info' | 'success' | 'warning' | 'error' (default 'info')

const theme = await mz.ui.theme(); // { mode: 'dark', tokens: { ... } }

await mz.ui.setTitle('My addon'); // up to 80 characters; sets the page header title
```

## Files

Always allowed — and always through the user's own dialogs.

```ts
// Open: null when the user cancels.
const file = await mz.files.open({ accept: ['.json'], as: 'text' });
// { name, text } or, with as: 'dataUrl', { name, dataUrl }. Max 20 MB.

// Save: exactly one of text or dataUrl; name is a plain filename, max 120 chars.
const { saved } = await mz.files.save({ name: 'export.json', text: '{}' });
```

One caveat: on some platforms the app cannot tell a cancelled save dialog from
a successful one, so `saved` may be `true` even when the user cancelled.

## `mz.net.fetch` — fetch a declared site

Always allowed as a method, but the app checks the URL against the sites the
user granted for your addon (`mz.network`). A host that is not declared fails
with `permission_denied`.

```ts
const res = await mz.net.fetch({ url: 'https://api.github.com/zen' });
// { status: 200, headers: { ... }, body: '...' }
```

Params:

- `url` — 1–2000 characters. https only, except `localhost` which may use http
  on any port. IP literals are refused. The host must match a declared entry
  (bare host = exact match; `*.example.com` = proper subdomains only).
- `method?` — `GET` (default), `POST`, `PUT`, `PATCH`, `DELETE`.
- `headers?` — up to 50 headers; names up to 100 characters, values up to
  8192. `cookie`, `host`, `origin` and `referer` are dropped — the app sets
  those itself. `authorization` is allowed (your own key for your own site).
- `body?` — string, up to 5 MB; not allowed on GET.
- `as?` — `'text'` (default) or `'base64'`.

Returns `{ status, headers, body }`. `set-cookie` never appears in the response
headers. Limits: 60-second timeout, response at most 20 MB (refused up front
when `content-length` says so, and cut off while reading otherwise).
**Redirects are not followed** — a 3xx response is returned to you as-is, so a
declared site cannot bounce your request to an undeclared host.

## Context and finishing

Always allowed.

```ts
const ctx = await mz.context();
// null when opened plainly, or why the app opened you — typed as AddonContext:
if (ctx?.action === 'cardAction') {
  // ctx.cardId, ctx.contributionId — from a card editor button
  const { card } = await mz.cards.get(ctx.cardId);
} else if (ctx?.action === 'newCard') {
  // ctx.contributionId — from the New Card menu
}

await mz.done({ cardId: 'the-card-id' }); // close the view; the app selects that card if it exists
await mz.done();                          // just close
```

`mz.done(result)` closes the addon's view. If `result` is an object with a
string `cardId` that exists, the app selects that card afterwards.

## The theme

`welcome` (and `mz.ui.theme()`) carry `{ mode: 'dark', tokens }`, where
`tokens` maps CSS custom property names (without the leading `--`) to values —
the app's current palette. The SDK's `connect()` applies them to
`document.documentElement` automatically; `applyTheme(theme)` is exported if
you want to re-apply manually. Prefer the `--mz-*` variables from the
template's `ui/tokens.css` in your styles so your addon follows the app's
look. See [Design](design.md).
