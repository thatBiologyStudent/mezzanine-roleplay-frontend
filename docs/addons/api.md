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
- `mz.apiVersion` — `1`.

The welcome also carries the app's theme; the SDK applies its tokens as CSS
variables on `<html>` automatically (see [The theme](#the-theme)).

Every call returns a promise. Failures reject with `MezzanineError`, which has
`err.code` (one of the error codes below) and `err.message` (plain English,
safe to show the user). Calls time out after 60 seconds, except `llm.chat` and
`images.generate`, which get 5 minutes. Params must be JSON-serialisable and
under 10 MB, or the call fails with `too_large`.

### Error codes

| Code | Meaning |
|---|---|
| `unknown_method` | The method name is not part of API v1. |
| `permission_denied` | The user did not grant the permission this call needs (or, for `net.fetch`, the site is not declared). |
| `bad_request` | The params are invalid — wrong type, out of range, too long. The message says what. |
| `failed` | The call was valid but could not be completed (no model configured, card not found, network error, …). |
| `too_large` | The params are over 10 MB. |
| `cancelled` | The call was cancelled via `call.cancel` (the SDK sends this when you pass an `AbortSignal` that aborts). |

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

- `messages` — 1 to 200 messages, each `{ role: 'system' | 'user' | 'assistant', content: string }`, at most 400,000 characters in total.
- `maxTokens?` — integer, 1–16384.
- `temperature?` — number, 0–2.
- `stream?` — boolean; see below.
- `task?` — `'creation'` or `'utility'`; picks which of the user's text connections to use.

Returns `{ text: string, finishReason?: string }`. The addon never sees the
URL, key or model — those stay in the app.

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

Returns `{ dataUrl, mime }` — a base64 data URL you can put straight into an
`<img>`. Fails with `failed` if the user has no image connection configured.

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
