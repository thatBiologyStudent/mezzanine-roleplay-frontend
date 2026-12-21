<div align="center">

<img src="branding/mezzanine-icon.png" width="96" alt="Mezzanine icon" />

# Mezzanine

**A local-first roleplay client for Windows, macOS and Android.**
Bring your own model, keep your stories on your own devices.

<a href="https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases/download/v0.10.1/Mezzanine_0.10.1_x64-setup.exe"><img src="https://img.shields.io/badge/Download-Windows-D99B3E?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" height="40" /></a>
&nbsp;
<a href="https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases/latest"><img src="https://img.shields.io/badge/Download-macOS-D99B3E?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" height="40" /></a>
&nbsp;
<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend"><img src="https://img.shields.io/badge/Get_it_on-Obtainium-6750A4?style=for-the-badge&logo=android&logoColor=white" alt="Get it on Obtainium" height="40" /></a>
&nbsp;
<a href="https://discord.gg/xmERHKqrb5"><img src="https://img.shields.io/badge/Join-Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join the Discord" height="40" /></a>

[All releases](https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases) · Beta · GPL-3.0

</div>

![A world chat: each character speaks in their own section with a portrait, the story panel on the right](docs/screenshots/world-chat-2.webp)

Mezzanine plays character cards and whole worlds with any OpenAI-compatible model. It keeps track of the story for you: what happened, who knows what, how everyone feels about you, and which plot threads are still open. It can plan where the story goes next and illustrate scenes and places as you go. Everything is stored on your device; nothing goes through a server of ours.

> **Beta.** Expect the odd rough edge, and back up your data (Settings → Backup) before updating.

## Features

### Characters and worlds
- **Character cards and world cards.** Import V2/V3 cards (PNG, JSON, CHARX) from SillyTavern, Wyvern and other frontends, or make your own.
- **World mode.** A world card runs a whole cast. Replies come in speaker sections with each character's portrait, and new people and places the story introduces are added to the world on their own.
- **Group chats.** Mix several characters, plus one world, in the same chat.
- **AI creation wizard.** Describe a rough idea, answer a few questions, and get a finished card. Every field also has its own AI Assist.
- **Browse cardex.** Search millions of archived cards and import one with a click.
- **Lorebooks** with keyword triggers, shared between cards.
- **Turn a chat into a world.** When a one-on-one chat grows a cast of its own, copy it onto a new world card. The character becomes an NPC; memories, threads, the summary and the story plan come along.
- **Write your own opening.** Skip the card's greeting and start the scene the way you want it.
- **Personas.** Several versions of yourself, picked per chat.

### Story direction
Left alone, models wander or rush. Give the story a plan, a clock and a pace, and the AI keeps it on course.
- **Story plans.** Plan the next arc as a few steps, each with a rough length in story time. The AI asks what you have in mind, or picks itself if you hit YOLO. You only see each step once it begins, and you can tell the AI to bring a step that drags on to its end.
- **The in-story clock.** Every reply carries the time and day in the story, and a new day gets its own marker.
- **Rewind to here.** Go back to any message, and the clock, memories and summary go back with it.
- **Pacing** from slow burn to brisk, and a **world attitude** from hostile (it pushes back, with lasting consequences) to gentle.
- **Story threads.** Plot hooks the AI opens, settles and drops by itself. Pin one to weave it back in, and set how many the AI sees and how many stay open.
- **Not everyone talks every turn.** In a group, only the characters who have something to say speak up.

<p align="center"><img src="docs/screenshots/panel-story.webp" width="256" alt="The Story tab: story plan, clock, pacing, world attitude and threads" /></p>

### Memory that keeps up with long stories
- **Memories** are pulled out of the chat automatically and brought back when they matter.
- **Every memory gets a score:** half how well its words match the scene, half how close its meaning is. The best ones go into the prompt, up to the Max Recall you set.
- **Recall by meaning** (experimental). A small model that ships with the app and runs offline on your device finds memories that fit the scene even when they share no words with it.
- **The recall log** shows which memories the next reply gets and why, scores included.
- **Rolling summary.** The story so far, kept in order and condensed as it grows, with a length you choose.
- **Story threads.** Plot hooks the AI opens and settles by itself. Pin one to have it woven back in.
- **How people see you.** Private notes on trust, grudges and debts for every character, updated as you play and only sent while that person is in the scene.
- **Persona progress.** Your standing, allies and goals carry over into new chats with the same card.

<p align="center"><img src="docs/screenshots/panel-memory.webp" width="256" alt="The Memory tab: summary, memories and settings" />&nbsp;&nbsp;<img src="docs/screenshots/panel-recall-log.webp" width="246" alt="The recall log: 98 memories, the 10 recalled ones with their scores" /></p>

### Pictures
- **Scene visualization.** Illustrate any reply with one click, or let the AI ask for a picture when a moment calls for one.
- **Portraits and location backdrops.** Generate portraits for characters and NPCs, and a backdrop for each place, shown behind the chat while you're there.
- **Art styles:** anime, semi-realistic, oil painting, comic, dark fantasy, watercolor, or your own. Set a default, then change it per card or per chat.
- Works with **OpenAI-compatible image APIs, Automatic1111, ComfyUI and Sogni**.

### Writing quality
- **House formatting rules** for narration, thoughts and dialogue, with automatic clean-up when a model drifts.
- **Prompt conflict check.** When you import a card with its own formatting block, the AI points out instructions that clash with yours and lets you remove them.
- **Banned words and phrases.** Mezzanine rewrites the sentence or marks it, your choice.
- **Regenerate with feedback**, a director's note for the next reply, author's note, rewind to any message, or fork the chat there.
- **Reply length** in words, and **reasoning** shown in a collapsible block, with effort settings for models that support it.

### Providers
- **Many providers:** OpenRouter, NanoGPT, Literouter, Featherless, ArliAI, OpenAI, Anthropic, Gemini, xAI, Mistral, DeepSeek, Groq, Together, DeepInfra and more, any OpenAI-compatible API, or your own local server (Ollama, LM Studio). Image backends from A1111, ComfyUI and SD.Next to Sogni, Cloudflare, NVIDIA and Civitai.
- **Several connections and API keys**, a saved model library, and a separate model per task (chat, summaries, memories, image prompts, card creation). Set how many requests a provider may run at once.
- **Spicy mode** with its own text and image profiles, switchable per chat.

### Addons
- **Apps inside Mezzanine** that use your connections: install from the built-in Discover list, a GitHub link (updates itself) or a `.mzaddon` file. Each addon runs sandboxed and asks before it can read or change your cards, chats or AI.
- **Extensions** change how your chats run: an extension can take over or add to summaries, memories, story tracking, the prompt, replies, scene pictures, the story clock, AI Assist and chat import. Switch each one on or off per chat; if one fails, Mezzanine runs its own step instead.
- **[Alembic](https://github.com/thatBiologyStudent/alembic-generative-studio)**: an image studio with an assistant. Design a character's portrait, or all NPC portraits and location backdrops of a world.
- **[Dramatis](https://github.com/thatBiologyStudent/dramatis-webapp)**: build character and world cards step by step.
- **Build your own** with the [addon template](https://github.com/thatBiologyStudent/mezzanine-addon-template) and the [addon docs](docs/addons/README.md), then [apply for verification](https://discord.gg/xmERHKqrb5) in **#addon-verification** on our Discord to get listed in Discover.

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
| ![Turn a chat into a world](docs/screenshots/panel-turn-into-world.webp) | ![Text-message chat](docs/screenshots/text-message-2.webp) |
| **Turn a chat into a world** | **Text-message mode** |
| ![Browse cardex](docs/screenshots/cardex-browser.webp) | |
| **Browse cardex** | |
| ![Character creation with the AI wizard](docs/screenshots/character-creation.png) | ![Importing a Wyvern chat](docs/screenshots/chat-import.webp) |
| **AI creation wizard** | **Chat import** from SillyTavern or Wyvern |

### On Android

| | | |
|---|---|---|
| ![Android chat](docs/screenshots/android-chat.webp) | ![Android library](docs/screenshots/android-library.webp) | ![Android memory panel](docs/screenshots/android-memory.webp) |

## Install

**Windows:** download `Mezzanine_x.y.z_x64-setup.exe` from the [releases](https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases) and run it. The app shows a banner when a new release is out.

**macOS (Apple silicon):** download `Mezzanine_x.y.z_aarch64.dmg` from the [releases](https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases), open it and drag Mezzanine into Applications. The app isn't notarized by Apple, so the first time right-click it and choose **Open** (or allow it under System Settings → Privacy & Security). The banner tells you when a new release is out; download it the same way.

**Android (arm64):** add `https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend` in [Obtainium](https://github.com/ImranR98/Obtainium) to get updates automatically, or download `Mezzanine_x.y.z_arm64.apk` from the [latest release](https://github.com/thatBiologyStudent/mezzanine-roleplay-frontend/releases/latest) and install it.

<details>
<summary>If installing on Android doesn't work</summary>

1. Open links in Chrome or another browser. The in-app browsers of Reddit, Discord and similar apps can't open Obtainium links.
2. The Obtainium button needs Obtainium installed first. Get its APK from [Obtainium's releases](https://github.com/ImranR98/Obtainium/releases/latest), or in Obtainium tap **Add App** and paste the repository link above.
3. When Android asks, allow your browser or Obtainium to **install unknown apps**.
4. If Android still blocks it because the developer isn't verified, turn on **Developer options** first (in **Settings → About phone**, tap **Build number** seven times). Then open **Settings → Developer options** and, under Apps, allow **Apps from unverified developers**. Android only lets unverified apps through 24 hours after you switch this on, and the setting can turn itself off again later, so check it if an update gets blocked. Mezzanine is open source, but it isn't on Google Play.

</details>

Then open **Settings → Providers**, add a connection with your API key, and pick a model.

## Build from source

Requirements: [Bun](https://bun.sh) (or Node), Rust, and for Android the Android SDK, NDK and a JDK, as described in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
bun install
bun run dev                                  # browser preview at http://localhost:3000
bunx tauri build                             # Windows installer
bunx tauri android build --apk --target aarch64
# macOS dmg (Apple silicon), or run scripts/build-mac.command
bunx tauri build --target aarch64-apple-darwin --bundles dmg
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
