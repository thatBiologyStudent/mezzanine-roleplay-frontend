<div align="center">

<img src="branding/mezzanine-icon.png" width="96" alt="Mezzanine icon" />

# Mezzanine

**A local-first roleplay client for Windows and Android.**
Bring your own model, keep your stories on your own devices.

<a href="https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases/download/v0.3.2/Mezzanine_0.3.2_x64-setup.exe"><img src="https://img.shields.io/badge/Download-Windows-D99B3E?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" height="40" /></a>
&nbsp;
<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend"><img src="https://img.shields.io/badge/Get_it_on-Obtainium-6750A4?style=for-the-badge&logo=android&logoColor=white" alt="Get it on Obtainium" height="40" /></a>
&nbsp;
<a href="https://discord.gg/xmERHKqrb5"><img src="https://img.shields.io/badge/Join-Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join the Discord" height="40" /></a>

[All releases](https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases) · Alpha · GPL-3.0

</div>

![A world chat: each character speaks in their own section with a portrait](docs/screenshots/world-chat.png)

Mezzanine plays character cards and whole worlds with any OpenAI-compatible model. It keeps track of the story for you: what happened, who knows what, how everyone feels about you, and which plot threads are still open. It can illustrate scenes and places as you go. Everything is stored on your device; nothing goes through a server of ours.

> **Alpha.** Expect rough edges, and back up your data (Settings → Backup) before updating.

## Features

### Characters and worlds
- **Character cards and world cards.** Import V2/V3 cards (PNG, JSON, CHARX) from SillyTavern, Wyvern and other frontends, or make your own.
- **World mode.** A world card runs a whole cast. Replies come in speaker sections with each character's portrait, and new people and places the story introduces are added to the world on their own.
- **Group chats.** Mix several characters, plus one world, in the same chat.
- **AI creation wizard.** Describe a rough idea, answer a few questions, and get a finished card. Every field also has its own AI Assist.
- **Browse cardex.** Search millions of archived cards and import one with a click.
- **Lorebooks** with keyword triggers, shared between cards.

### Memory that keeps up with long stories
- **Memories** are pulled out of the chat automatically and brought back when they matter: ranked by how well they fit the current scene, with a cap you set per chat and a recall log that shows why each one was picked.
- **Recall by meaning** (experimental). A small model that ships with the app and runs offline on your device finds memories by what they mean, not just matching words.
- **Rolling summary.** The story so far, kept in order and condensed as it grows, with a length you choose.
- **Story threads.** Plot hooks the AI opens and settles by itself. Pin one to have it woven back in.
- **How people see you.** Private notes on trust, grudges and debts for every character, updated as you play and only sent while that person is in the scene.
- **Persona progress.** Your standing, allies and goals carry over into new chats with the same card.

### Pictures
- **Scene visualization.** Illustrate any reply with one click, or let the AI ask for a picture when a moment calls for one.
- **Portraits and location backdrops.** Generate portraits for characters and NPCs, and a backdrop for each place, shown behind the chat while you're there.
- Works with **OpenAI-compatible image APIs, Automatic1111, ComfyUI and Sogni**.

### Writing quality
- **House formatting rules** for narration, thoughts and dialogue, with automatic clean-up when a model drifts.
- **Prompt conflict check.** When you import a card with its own formatting block, the AI points out instructions that clash with yours and lets you remove them.
- **Banned words and phrases.** Mezzanine rewrites the sentence or marks it, your choice.
- **Regenerate with feedback**, a director's note for the next reply, author's note, and fork chat at any message.
- **Reply length** in words, and **reasoning** shown in a collapsible block, with effort settings for models that support it.

### Providers
- **Any OpenAI-compatible API:** OpenRouter, NanoGPT, Literouter, Featherless, ArliAI, or your own local server.
- **Several connections and API keys**, a saved model library, and a separate model per task (chat, summaries, memories, image prompts, card creation).
- **Spicy mode** with its own text and image profiles, switchable per chat.

### Bring your chats with you
- **Import chats** from SillyTavern, Wyvern (JSONL) or a plain-text transcript. Mezzanine can convert them to its formatting, write a summary of the whole chat, and scan it for memories and relationships.
- **Text-message mode** for phone-style cards, with read receipts and typing pauses.
- **Sync between PC and phone** on your local network, end-to-end encrypted, no cloud.
- **Full backup and restore** to a single file.

## Screenshots

| | |
|---|---|
| ![Scene visualization](docs/screenshots/scene-image.webp) | ![Location backdrop behind the chat](docs/screenshots/location-backdrop.webp) |
| **Scene visualization** in the chat | **Location backdrops** and the world's places |
| ![Memory and summary engine](docs/screenshots/memory.png) | ![Story threads and how people see you](docs/screenshots/story-threads.png) |
| **Memories** and the rolling summary | **Story threads** and relationships |
| ![Text-message chat](docs/screenshots/text-message-chat.png) | ![Browse cardex](docs/screenshots/cardex-browser.webp) |
| **Text-message mode** | **Browse cardex** |
| ![Character creation with the AI wizard](docs/screenshots/character-creation.png) | ![Importing a Wyvern chat](docs/screenshots/chat-import.webp) |
| **AI creation wizard** | **Chat import** from SillyTavern or Wyvern |

### On Android

| | | |
|---|---|---|
| ![Android chat](docs/screenshots/android-chat.webp) | ![Android library](docs/screenshots/android-library.webp) | ![Android memory panel](docs/screenshots/android-memory.webp) |

## Install

**Windows:** download `Mezzanine_x.y.z_x64-setup.exe` from the [releases](https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases) and run it. The app shows a banner when a new release is out.

**Android (arm64):** add `https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend` in [Obtainium](https://github.com/ImranR98/Obtainium) and turn on **Include prereleases** to get updates automatically, or install the APK from the releases page.

Then open **Settings → Providers**, add a connection with your API key, and pick a model.

## Build from source

Requirements: [Bun](https://bun.sh) (or Node), Rust, and for Android the Android SDK, NDK and a JDK, as described in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
bun install
bun run dev                                  # browser preview at http://localhost:3000
bunx tauri build                             # Windows installer
bunx tauri android build --apk --target aarch64
```

Tests: `bunx tsx --test "src/**/*.test.ts"`

Built with React, Vite, Tailwind, Dexie (IndexedDB) and Tauri 2.

## License

Mezzanine is free software, licensed under the [GNU General Public License v3.0 or later](LICENSE).

## Credits

Recall by meaning uses these, bundled with the app and run fully offline:

- [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) by sentence-transformers (Apache-2.0), in the ONNX conversion by [Xenova](https://huggingface.co/Xenova/all-MiniLM-L6-v2) (Apache-2.0)
- [transformers.js](https://github.com/huggingface/transformers.js) by Hugging Face (Apache-2.0)
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) by Microsoft (MIT)

Card search uses the [cardex](https://cardex.zip) archive.
