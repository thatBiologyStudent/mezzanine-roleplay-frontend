import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, DEFAULT_SETTINGS } from '../db';
import { buildExportCard, importFullBackup } from './backup';
import { buildArchiveBlob } from './backupStream';
import type { Lorebook, LorebookEntry, StoryCard, ChatSession, ChatMessage, MemoryEntry, UserPersona } from '../types';

const entry = (id: string): LorebookEntry => ({ id, keys: [id], content: `content-${id}`, enabled: true });

const makeCard = (id: string, extra: Partial<StoryCard> = {}): StoryCard =>
  ({
    id,
    type: 'character',
    name: id,
    description: '',
    personality: '',
    scenario: '',
    first_message: '',
    mes_example: '',
    system_prompt: '',
    visual_tags: '',
    lorebook: [],
    npcs: [],
    tags: [],
    created_at: 0,
    updated_at: 0,
    ...extra,
  }) as StoryCard;

const makeBook = (id: string, entryIds: string[]): Lorebook => ({
  id,
  name: id,
  description: '',
  entries: entryIds.map(entry),
  created_at: 0,
  updated_at: 0,
});

test('buildExportCard returns the card unchanged when nothing is linked', async () => {
  const card = makeCard('exp-plain', { lorebook: [entry('own')] });
  assert.equal(await buildExportCard(card), card);
});

test('buildExportCard merges linked standalone lorebook and linked card entries, deduped by entry id', async () => {
  const book = makeBook('exp-book', ['book-1', 'shared']);
  const linked = makeCard('exp-linked', { lorebook: [entry('card-1'), entry('shared')] });
  const card = makeCard('exp-main', {
    lorebook: [entry('own'), entry('shared')],
    linked_lorebook_ids: ['exp-book'],
    linked_card_ids: ['exp-linked'],
  });
  await db.lorebooks.put(book);
  await db.cards.put(linked);
  try {
    const exported = await buildExportCard(card);
    assert.deepEqual(
      exported.lorebook.map((e) => e.id),
      ['own', 'shared', 'book-1', 'card-1']
    );
  } finally {
    await db.lorebooks.delete('exp-book');
    await db.cards.delete('exp-linked');
  }
});

test('buildExportCard skips missing linked cards and self-references', async () => {
  const card = makeCard('exp-main2', {
    lorebook: [entry('own')],
    linked_card_ids: ['exp-main2', 'exp-gone'],
  });
  const exported = await buildExportCard(card);
  assert.deepEqual(exported.lorebook.map((e) => e.id), ['own']);
});

test('buildExportCard follows direct links only: no transitive merge', async () => {
  const c = makeCard('exp-c', { lorebook: [entry('c-1')] });
  const a = makeCard('exp-a', { lorebook: [entry('a-1')], linked_card_ids: ['exp-c'] });
  const b = makeCard('exp-b', { lorebook: [entry('b-1')], linked_card_ids: ['exp-a'] });
  await db.cards.bulkPut([a, b, c]);
  try {
    const exported = await buildExportCard(b);
    assert.deepEqual(exported.lorebook.map((e) => e.id), ['b-1', 'a-1']);
  } finally {
    await db.cards.bulkDelete(['exp-a', 'exp-b', 'exp-c']);
  }
});

test('buildExportCard dedupes entries shared by two linked cards', async () => {
  const a = makeCard('exp-da', { lorebook: [entry('dup')] });
  const c = makeCard('exp-dc', { lorebook: [entry('dup'), entry('dc-1')] });
  const b = makeCard('exp-db', { lorebook: [], linked_card_ids: ['exp-da', 'exp-dc'] });
  await db.cards.bulkPut([a, b, c]);
  try {
    const exported = await buildExportCard(b);
    assert.deepEqual(exported.lorebook.map((e) => e.id), ['dup', 'dc-1']);
  } finally {
    await db.cards.bulkDelete(['exp-da', 'exp-db', 'exp-dc']);
  }
});

test("buildExportCard gathers the standalone books a linked card links itself (e.g. after convert)", async () => {
  const bookA = makeBook('exp-book-a', ['book-a-1']);
  const a = makeCard('exp-ca', { lorebook: [entry('a-1')], linked_lorebook_ids: ['exp-book-a'] });
  const b = makeCard('exp-cb', { lorebook: [entry('b-1')], linked_card_ids: ['exp-ca'] });
  await db.lorebooks.put(bookA);
  await db.cards.bulkPut([a, b]);
  try {
    const exported = await buildExportCard(b);
    assert.deepEqual(exported.lorebook.map((e) => e.id), ['b-1', 'a-1', 'book-a-1']);
  } finally {
    await db.lorebooks.delete('exp-book-a');
    await db.cards.bulkDelete(['exp-ca', 'exp-cb']);
  }
});

test("buildExportCard dedupes a linked card's book entries against the card's own lorebook", async () => {
  const bookA = makeBook('exp-book-b', ['shared', 'book-b-1']);
  const a = makeCard('exp-ea', { lorebook: [entry('shared')], linked_lorebook_ids: ['exp-book-b'] });
  const b = makeCard('exp-eb', { lorebook: [entry('own'), entry('book-b-1')], linked_card_ids: ['exp-ea'] });
  await db.lorebooks.put(bookA);
  await db.cards.bulkPut([a, b]);
  try {
    const exported = await buildExportCard(b);
    assert.deepEqual(exported.lorebook.map((e) => e.id), ['own', 'book-b-1', 'shared']);
  } finally {
    await db.lorebooks.delete('exp-book-b');
    await db.cards.bulkDelete(['exp-ea', 'exp-eb']);
  }
});

test('buildExportCard still follows direct card links only: no transitive books', async () => {
  const bookC = makeBook('exp-book-c', ['book-c-1']);
  const c = makeCard('exp-tc', { lorebook: [entry('c-1')], linked_lorebook_ids: ['exp-book-c'] });
  const a = makeCard('exp-ta', { lorebook: [entry('a-1')], linked_card_ids: ['exp-tc'] });
  const b = makeCard('exp-tb', { lorebook: [entry('b-1')], linked_card_ids: ['exp-ta'] });
  await db.lorebooks.put(bookC);
  await db.cards.bulkPut([a, b, c]);
  try {
    const exported = await buildExportCard(b);
    // b links a: only a's embedded entries merge; c's entries and c's book stay out.
    assert.deepEqual(exported.lorebook.map((e) => e.id), ['b-1', 'a-1']);
  } finally {
    await db.lorebooks.delete('exp-book-c');
    await db.cards.bulkDelete(['exp-ta', 'exp-tb', 'exp-tc']);
  }
});

// ---------------------------------------------------------------------------
// Full backup round-trip and import safety (streaming backup format)
// ---------------------------------------------------------------------------

const makeChat = (id: string, extra: Partial<ChatSession> = {}): ChatSession =>
  ({
    id,
    card_id: 'card-1',
    title: id,
    persona_id: 'persona-1',
    active_leaf_id: null,
    active_children: {},
    authors_note: '',
    authors_note_depth: 4,
    scan_depth: 28,
    memory_interval: 2,
    summary_interval: 4,
    last_memory_msg_count: 0,
    last_summary_msg_count: 0,
    rolling_summary: '',
    auto_visualize_every: 0,
    spicy_override: 'inherit',
    created_at: 0,
    updated_at: 0,
    ...extra,
  }) as ChatSession;

const makeMessage = (id: string, chatId: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({
    id,
    chat_id: chatId,
    parent_id: null,
    role: 'user',
    content: `msg-${id}`,
    created_at: 0,
    updated_at: 0,
    ...extra,
  }) as ChatMessage;

const makeMemory = (id: string, extra: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id,
  chat_id: 'chat-1',
  content: `mem-${id}`,
  keywords: [],
  pinned: false,
  source: 'manual',
  created_at: 0,
  updated_at: 0,
  ...extra,
});

const makePersona = (id: string): UserPersona => ({
  id,
  name: id,
  bio: `bio-${id}`,
  created_at: 0,
});

async function clearAllTables(): Promise<void> {
  await Promise.all([
    db.cards.clear(),
    db.chats.clear(),
    db.messages.clear(),
    db.memories.clear(),
    db.personas.clear(),
    db.mediaBlobs.clear(),
    db.lorebooks.clear(),
  ]);
}

async function seedFullDatabase(): Promise<void> {
  await clearAllTables();
  await db.cards.put(makeCard('rt-card-1', { name: 'Alice 🎭', description: 'héllo wörld' }));
  await db.cards.put(makeCard('rt-card-2'));
  await db.chats.put(makeChat('rt-chat-1'));
  await db.messages.put(makeMessage('rt-msg-1', 'rt-chat-1'));
  await db.memories.put(makeMemory('rt-mem-1'));
  await db.personas.put(makePersona('rt-persona-1'));
  await db.lorebooks.put(makeBook('rt-book-1', ['rt-entry-1']));
  await db.mediaBlobs.put({
    id: 'rt-blob-1',
    blob: new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'image/png' }),
    mime_type: 'image/png',
    created_at: 123,
  });
  await db.settings.put({ ...DEFAULT_SETTINGS, id: 'app_settings' });
}

/** Build the archive blob the same way exportFullBackup does, minus the DOM save. */
async function buildDbArchiveBlob(): Promise<Blob> {
  const settingsRec = await db.settings.get('app_settings');
  const head: Record<string, unknown> = {
    format: 'foliorp_backup_v1',
    exported_at: 456,
    settings: settingsRec ?? DEFAULT_SETTINGS,
  };
  const lists: { key: string; rows: AsyncIterable<unknown> }[] = [
    { key: 'personas', rows: (async function* () { for (const r of await db.personas.toArray()) yield r; })() },
    { key: 'cards', rows: (async function* () { for (const r of await db.cards.toArray()) yield r; })() },
    { key: 'chats', rows: (async function* () { for (const r of await db.chats.toArray()) yield r; })() },
    { key: 'messages', rows: (async function* () { for (const r of await db.messages.toArray()) yield r; })() },
    { key: 'memories', rows: (async function* () { for (const r of await db.memories.toArray()) yield r; })() },
    { key: 'lorebooks', rows: (async function* () { for (const r of await db.lorebooks.toArray()) yield r; })() },
    {
      key: 'media_blobs',
      rows: (async function* () {
        const keys = await db.mediaBlobs.toCollection().primaryKeys();
        for (const id of keys) {
          const rec = await db.mediaBlobs.get(id as string);
          if (!rec) continue;
          const buf = new Uint8Array(await rec.blob.arrayBuffer());
          let binary = '';
          for (const b of buf) binary += String.fromCharCode(b);
          yield {
            id: rec.id,
            mime_type: rec.mime_type,
            base64: btoa(binary),
            created_at: rec.created_at,
          };
        }
      })(),
    },
  ];
  return buildArchiveBlob(head, lists, 256); // small flush limit to exercise chunking
}

test('round trip: full database including media bytes', async () => {
  await seedFullDatabase();
  const blob = await buildDbArchiveBlob();
  const file = new File([blob], 'backup.json', { type: 'application/json' });

  // Wipe, then import.
  await clearAllTables();
  const res = await importFullBackup(file);

  assert.equal(res.cardsCount, 2, 'should report 2 cards');
  assert.equal(res.chatsCount, 1, 'should report 1 chat');
  assert.equal(res.memoriesCount, 1, 'should report 1 memory');

  const cards = await db.cards.toArray();
  assert.equal(cards.length, 2, 'cards should be restored');
  const card1 = cards.find((c) => c.id === 'rt-card-1');
  assert.ok(card1, 'rt-card-1 should exist');
  assert.equal(card1.name, 'Alice 🎭', 'emoji in card name should survive');
  assert.equal(card1.description, 'héllo wörld', 'umlauts in description should survive');

  const blobRec = await db.mediaBlobs.get('rt-blob-1');
  assert.ok(blobRec, 'media blob should be restored');
  const restoredBytes = new Uint8Array(await blobRec.blob.arrayBuffer());
  assert.deepEqual([...restoredBytes], [1, 2, 3, 4, 5], 'media bytes should match');


  await clearAllTables();
});

test('old pretty-printed file imports the same', async () => {
  await seedFullDatabase();
  const blob = await buildDbArchiveBlob();
  const text = await new TextDecoder().decode(await blob.arrayBuffer());
  const parsed = JSON.parse(text);
  const pretty = JSON.stringify(parsed, null, 2);
  const file = new File([pretty], 'old-backup.json', { type: 'application/json' });

  await clearAllTables();
  const res = await importFullBackup(file);

  assert.equal(res.cardsCount, 2, 'pretty-printed file should restore 2 cards');
  const card1 = await db.cards.get('rt-card-1');
  assert.ok(card1, 'rt-card-1 should exist after pretty-printed import');
  assert.equal(card1.name, 'Alice 🎭', 'emoji should survive pretty-printed import');

  const blobRec = await db.mediaBlobs.get('rt-blob-1');
  assert.ok(blobRec, 'media blob should be restored from pretty-printed file');

  await clearAllTables();
});

test('cut-off file throws and leaves the database unchanged', async () => {
  await seedFullDatabase();
  const before = await db.cards.count();

  const cutOff = '{"format":"foliorp_backup_v1","cards":[{"id":"x"';
  const file = new File([cutOff], 'cut.json', { type: 'application/json' });

  await assert.rejects(
    importFullBackup(file),
    (err: Error) => err.message === 'The backup file is damaged or incomplete.',
    'cut-off file should throw the damaged message'
  );

  const after = await db.cards.count();
  assert.equal(after, before, 'database should be unchanged after a cut-off file');
  const card1 = await db.cards.get('rt-card-1');
  assert.ok(card1, 'original data should still be present');

  await clearAllTables();
});

test('wrong format throws and leaves the database unchanged', async () => {
  await seedFullDatabase();
  const before = await db.cards.count();

  const wrongFormat = JSON.stringify({ format: 'something_else', cards: [{ id: 'x' }] });
  const file = new File([wrongFormat], 'wrong.json', { type: 'application/json' });

  await assert.rejects(
    importFullBackup(file),
    (err: Error) => err.message.includes('Unrecognized backup format'),
    'wrong format should throw'
  );

  const after = await db.cards.count();
  assert.equal(after, before, 'database should be unchanged after a wrong-format file');
  const card1 = await db.cards.get('rt-card-1');
  assert.ok(card1, 'original data should still be present');

  await clearAllTables();
});
