/**
 * Release notes shown in the app ("What's new"). Add an entry here in mezzanine-dev for every
 * release, before it is merged to live (see RELEASING.md); release.ps1 refuses to build without one.
 * Every new feature gets a `where`: how to find it in the app.
 */
export interface WhatsNewItem {
  text: string;
  /** Where to find it, e.g. "Story tab → Plan a story arc". */
  where?: string;
}

export interface WhatsNewEntry {
  version: string;
  title: string;
  items: WhatsNewItem[];
}

/** Newest first. */
export const WHATS_NEW: WhatsNewEntry[] = [
  {
    version: '0.10.2',
    title: 'Backups for large libraries',
    items: [
      {
        text: 'Exporting a backup no longer fails with "Invalid string length" when your library holds a lot of images. Backups of any older version can still be restored.',
        where: 'Settings → Backup',
      },
      { text: 'Restoring large backups works too. The file is now read completely before anything is replaced, so a damaged or incomplete backup leaves your data as it is.' },
      { text: 'If an image cannot be read during the export, the rest is still saved and the app tells you how many are missing.' },
    ],
  },
  {
    version: '0.10.1',
    title: 'Lorebooks: link them, share them, keep them',
    items: [
      {
        text: 'Standalone lorebooks (books from the Lorebook Manager) can now be attached to any card, not just the one you have open. The Lorebook Manager also offers a card picker when no card is open.',
        where: 'Card editor → Linked lorebooks; Lorebook Manager',
      },
      {
        text: 'Link another character or world card\'s lorebook to a card: its entries are merged live into prompts and exports, and editing the source card updates every card linked to it. A confirmation warning appears first, because deleting the source card removes the entries from every card linked to it.',
        where: 'Card editor → Linked lorebooks → Linked cards',
      },
      {
        text: 'Convert to standalone lorebook: move a card\'s embedded lorebook into a standalone Lorebook Manager book, linked back to the card so nothing changes in chats. The lore then survives the card being deleted and can be linked to any card.',
        where: 'Card editor → Linked lorebooks → Convert to standalone lorebook',
      },
      {
        text: 'For addon makers: a new mz.lorebooks.list/get/save API (SDK 1.9.0 in the addon template) exposes the standalone lorebooks, with new lorebooks.read/lorebooks.write permissions; docs at docs/addons/api.md in the repo. The World Info Drawer addon is updated to 0.2.0 and now browses and edits standalone lorebooks next to card lorebooks; it requires Mezzanine 0.10.1+.',
        where: 'Settings → Addons → Discover (World Info Drawer)',
      },
      {
        text: 'macOS: a Mac build (Apple silicon, .dmg) now exists alongside Windows and Android. It is built right after this release and added to the same release page shortly after publishing. The in-app one-click update button still shows only on Windows; other desktops get the download link.',
        where: 'Update banner → download link, or the Mezzanine release page on GitHub',
      },
      { text: 'Deleting a card now automatically unlinks it from every card that linked to it.' },
      { text: 'The one-click "Update now" button in the update banner now shows only on Windows (the in-app updater only handles Windows installers); on other desktops the banner offers the download link instead.' },
    ],
  },
  {
    version: '0.10.0',
    title: 'Extensions: addons that change how your chats run',
    items: [
      {
        text: 'Addons can now be extensions: they work in the background and can take over or add to parts of a chat, such as summaries, memories, story tracking, the prompt, replies, scene pictures, the story clock, card AI Assist, Convert to World and chat import. If an extension fails or is too slow, Mezzanine falls back to its own step, so a chat never breaks.',
        where: 'Settings → Addons → Extensions',
      },
      {
        text: 'Switch each extension on or off globally or for a single chat. Steps an extension handles show "Handled by …" where the built-in setting would be.',
        where: 'Chat side panel → Addons tab (appears once an extension is installed)',
      },
      {
        text: 'The Pipeline overview shows which addon handles which step, and what went wrong if one failed.',
        where: 'Settings → Addons → Extensions → Pipeline',
      },
      {
        text: 'Dropping a file Mezzanine can\'t read onto the window opens chat import when an import extension can read it.',
      },
      { text: 'The story clock no longer skips a day when a character falls asleep after midnight.' },
      { text: 'Crossing midnight at the end of a month (or of a made-up month) is no longer seen as the clock going backwards, and a long evening into the night is no longer cut short to a few minutes.' },
    ],
  },
  {
    version: '0.9.1',
    title: 'Scenarios for alternative openings, and fixes',
    items: [
      {
        text: 'Each alternative opening can have its own scenario. A chat that starts with that opening uses it instead of the card\'s scenario. Wyvern cards bring theirs along when imported.',
        where: 'Card editor → Alternative openings → Scenario for this opening',
      },
      { text: 'Importing newer Wyvern cards no longer puts an alternative opening\'s scenario where its opening message should be.' },
      { text: 'Fix Formatting on world openings now removes the old "Name:" speaker tags when it adds the [Name] sections.' },
      { text: 'Asking the card wizard to change an alternative opening no longer overwrites the main opening. It can now edit, add and remove alternative openings.' },
    ],
  },
  {
    version: '0.9.0',
    title: 'Beta: addons (Alembic and Dramatis inside Mezzanine) and more providers',
    items: [
      {
        text: 'Addons: small apps that run inside Mezzanine and use your connections. Install them from the Discover list, from a GitHub link (they then update themselves) or from a downloaded .mzaddon file. Each addon asks before it gets access to your cards, chats or AI, and runs walled off from everything else.',
        where: 'Settings → Addons',
      },
      {
        text: 'Alembic, the image studio: design a character\'s portrait, or every NPC portrait and location backdrop of a world, including people and places your chats discovered. It uses the models you saved in Mezzanine, and every change can be undone.',
        where: 'Card editor → Design portrait in Alembic / Design world images in Alembic',
      },
      {
        text: 'Dramatis, the card builder: create character and world cards step by step; they land straight in your library.',
        where: 'New Card menu → Create character with Dramatis / Create world with Dramatis',
      },
      {
        text: 'Installed addons get their own section in the left sidebar. Fold it to a row of icons if it takes too much room.',
        where: 'Left sidebar → Addons',
      },
      {
        text: 'Many more providers: OpenAI, Anthropic, Gemini, xAI, Mistral, DeepSeek, Groq, Together, DeepInfra, Requesty, Chutes, Ollama, LM Studio and more for text; Cloudflare, NVIDIA, Civitai, Gemini, SD.Next and more for images.',
        where: 'Settings → Providers → Add connection',
      },
      {
        text: 'Build your own addon: a template with the SDK, a UI kit and a mock host, plus full documentation.',
        where: 'github.com/thatBiologyStudent/mezzanine-addon-template',
      },
      { text: 'The Settings tabs wrap onto a second row on narrow windows instead of running off the edge.' },
    ],
  },
  {
    version: '0.3.3',
    title: 'A Discord server, and an easier way to report bugs',
    items: [
      {
        text: 'Mezzanine now has a Discord server, shared with my other apps: news about new versions, help with setup, bug reports, feature ideas, and a place to share your stories.',
        where: 'Left sidebar → bottom → Discord',
      },
      {
        text: 'Report a bug: send it as a GitHub issue or post it in the bug-reports forum on Discord. Feature ideas are welcome there too.',
        where: 'Left sidebar → bottom → Report a bug',
      },
    ],
  },
  {
    version: '0.3.2',
    title: 'Turn a chat into a world, steadier story plans, and no more typing lag',
    items: [
      {
        text: 'Turn into a world: a character chat that grew its own cast becomes a world chat. The AI reads the story summary, memories and threads and suggests a premise plus the people and places it found; you edit and untick before anything is made. You get a new world card (the character joins as an NPC) and a full copy of the chat with every swipe, memory, thread and plan. The original stays as it is.',
        where: 'Character chat → right panel → World tab → Turn into a world…',
      },
      {
        text: 'Story plans no longer rush: a step can\'t be finished in its first half, the next step stays hidden until the current one is nearly due, and twists come from the plan instead of piling up. A step that drags on gets wrapped up after about 15 replies.',
      },
      {
        text: 'Bring this step to its end: tell the next reply to conclude the current plan step.',
        where: 'Right panel → Story tab → Story Plan → flag button',
      },
      {
        text: 'Story threads: the AI can now drop threads, threads nobody touched for a while fade, and you choose how many the AI sees and how many may be open at once.',
        where: 'Right panel → Story tab → Story Threads',
      },
      {
        text: 'The story clock no longer jumps a whole day because someone mentions tonight or tomorrow. Replies show a "New day" marker when the date changes and "Clock corrected" when the app fixed the time. Short skips of an hour or two still work without a cue.',
      },
      {
        text: 'Typing in long chats is fast again, and streaming replies use less battery.',
      },
    ],
  },
  {
    version: '0.3.1',
    title: 'Story plans, your own openings, and a sharper story clock',
    items: [
      {
        text: 'Plan a story arc: the AI asks what kind of story you want next (or you hit YOLO) and plans a few steps, each with a rough length in story time. It steers the story there; you only see each step once it begins.',
        where: 'Right panel → Story tab → Plan a story arc',
      },
      {
        text: 'Write your own opening: describe how the story should start and the AI writes the first message, as another swipe next to the card\'s greetings. It uses your card-creation model.',
        where: 'A new chat, below the first message → Write my own opening…',
      },
      {
        text: 'The scan now always picks up characters who speak under their own [Name] heading but have no cast entry yet.',
        where: 'Message menu → Scan for new characters (also runs after replies)',
      },
      {
        text: 'The story clock catches a day that jumps without reason (Day 6 12:30 → Day 7 12:40) and weekdays that don\'t match the day, and repairs them.',
      },
      {
        text: 'This window: what changed in each update, and where to find it.',
        where: 'Bottom of the left sidebar → What\'s new',
      },
    ],
  },
];

/** Compare dotted versions numerically: 0.2.10 > 0.2.9. A missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Entries newer than `lastSeen`, up to and including `current`, newest first. */
export function entriesSince(lastSeen: string, current: string, entries: WhatsNewEntry[] = WHATS_NEW): WhatsNewEntry[] {
  return entries
    .filter((e) => compareVersions(e.version, lastSeen) > 0 && compareVersions(e.version, current) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version));
}

export const LAST_SEEN_KEY = 'mezzanine.lastSeenVersion';
export const UPDATED_AT_KEY = 'mezzanine.updatedAt';
/** The sidebar button shows a dot for this long after an update. */
export const NEW_DOT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What to do on startup: 'first-install' (store silently), 'show' (with the entries) or 'none'.
 * An update with no notes for the versions in between stores the version without showing anything.
 */
export function startupDecision(
  lastSeen: string | null,
  current: string,
  entries: WhatsNewEntry[] = WHATS_NEW
): { kind: 'first-install' } | { kind: 'none' } | { kind: 'show'; entries: WhatsNewEntry[] } | { kind: 'updated-silently' } {
  if (!lastSeen) return { kind: 'first-install' };
  if (compareVersions(current, lastSeen) <= 0) return { kind: 'none' };
  const fresh = entriesSince(lastSeen, current, entries);
  return fresh.length > 0 ? { kind: 'show', entries: fresh } : { kind: 'updated-silently' };
}
