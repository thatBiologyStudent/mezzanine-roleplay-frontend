# Example: a card-action-only addon ("Mood line")

A complete small addon: no page of its own, one button in the card editor. When
the user clicks it on a character card, the addon reads the card, asks the
user's text AI for a one-line mood summary, shows it as a toast, and closes.

Start from the [template](https://github.com/thatBiologyStudent/mezzanine-addon-template),
then replace two files.

## manifest.json

```json
{
  "id": "com.example.moodline",
  "name": "Mood line",
  "version": "0.1.0",
  "apiVersion": 1,
  "author": "Your name",
  "description": "Shows a one-line mood summary of a character, as a toast.",
  "entry": "index.html",
  "permissions": ["cards.read", "llm.chat"],
  "network": [],
  "contributes": {
    "cardActions": [{ "id": "mood", "label": "Mood line", "kinds": ["character"] }]
  }
}
```

Note what is *not* here: no `page`, no `newCard`, no `icon`, no `network`.
Every `contributes` key is optional. Without `page` the addon gets **no sidebar
entry** — it only appears where it contributes: here, as a "Mood line" button in
the card editor, on character cards only (`kinds`).

## src/main.ts

```ts
import { connect } from '../sdk/mezzanine';

const mz = await connect();
const ctx = await mz.context();

if (ctx?.action !== 'cardAction') {
  // Opened plainly (no card): say so and close again.
  await mz.ui.toast({ type: 'warning', title: "Open Mood line from a card's editor" });
  await mz.done();
} else {
  const { card } = await mz.cards.get(ctx.cardId);
  const name = card.data.name;

  const result = await mz.llm.chat({
    messages: [
      { role: 'system', content: "Summarize the character's mood in one line, max 12 words." },
      {
        role: 'user',
        content: `${name}\n${card.data.description ?? ''}\n${card.data.personality ?? ''}`,
      },
    ],
    task: 'utility',
  });

  await mz.ui.toast({ type: 'info', title: name, description: result.text });
  await mz.done();
}
```

(No casts needed: `context()` is typed, and `cards.get` returns a typed card.)

## What happens when the user clicks the button

- The card editor closes and the **addon view opens**: full screen on a phone,
  the centre column on desktop (where the chat usually is). A Back button
  returns to the previous view.
- Your page runs; `mz.context()` returns
  `{ action: 'cardAction', contributionId: 'mood', cardId: '…' }`.
- `mz.done()` **closes the view and returns the user to where they were** — the
  chat or card view behind it (the card editor already closed when the action
  was clicked). Pass `{ cardId }` to `done()` and the app also selects that
  card.
- **The toast shown just before `done()` stays visible.** Toasts belong to the
  app, not to your page, so closing the addon view does not remove them. They
  dismiss themselves after a few seconds (10 s for toasts with an action
  button), or when the user closes them.

## What `contributionId` is for

One addon can declare several entries — two `cardActions`, or a `newCard` plus
a `cardAction`. The `contributionId` in the context tells you **which** entry
the user clicked, so one codebase can serve all of them:

```ts
if (ctx?.action === 'cardAction' && ctx.contributionId === 'mood') { /* … */ }
```

## Try it standalone

```sh
npm run dev
# open http://localhost:5173/?action=cardAction&cardId=demo-mira
```

The mock host answers `cards.get` with the demo character "Mira Vale" and
`llm.chat` with a canned reply, so the whole flow runs in a plain browser tab.
Then `npm run build && npm run pack` and install the `.mzaddon` to try it in
the app.
