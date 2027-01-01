import { db, DEFAULT_SETTINGS, saveMediaBlob } from '../db';
import { resetSyncCursors } from './sync/state';
import type { LorebookEntry, SerializedMediaBlob, StoryCard } from '../types';
import { linkedCardLoreEntries } from './llm/logic';
import {
  embedCardJsonIntoPng,
  extractCardJsonFromPng,
  isPngBytes,
  parseImportedCardJson,
  storyCardToV2,
  storyCardToV3,
} from '../utils/pngCard';
import { extractCharx, isZipLike } from '../utils/charx';
import { convertToWorld, dropOwnNamePrefix, worldCandidate, type WorldCandidate } from '../utils/worldConversion';
import {
  base64ToBlob,
  blobToBase64,
  ensurePngBlob,
  sanitizeFilename,
  saveBlobFile,
  saveTextFile,
} from './platform/files';
import { buildArchiveBlob, readArchive } from './backupStream';

const BACKUP_FORMAT = 'foliorp_backup_v1';

/** Tables written by a full backup, in archive key order. */
const BACKUP_LIST_TABLES = [
  { key: 'personas', table: () => db.personas },
  { key: 'cards', table: () => db.cards },
  { key: 'chats', table: () => db.chats },
  { key: 'messages', table: () => db.messages },
  { key: 'memories', table: () => db.memories },
  { key: 'lorebooks', table: () => db.lorebooks },
] as const;

export async function exportFullBackup(): Promise<{ skippedMedia: number }> {
  const settingsRec = await db.settings.get('app_settings');

  let skippedMedia = 0;

  // Media blobs are streamed one at a time: first the primary keys, then each
  // row via get(). A row that cannot be read is skipped and counted.
  async function* mediaRows(): AsyncIterable<SerializedMediaBlob> {
    const keys = await db.mediaBlobs.toCollection().primaryKeys();
    for (const id of keys) {
      let rec;
      try {
        rec = await db.mediaBlobs.get(id as string);
      } catch {
        rec = undefined;
      }
      if (!rec) {
        skippedMedia++;
        continue;
      }
      let base64: string;
      try {
        base64 = await blobToBase64(rec.blob);
      } catch {
        skippedMedia++;
        continue; // unreadable media row: skip, counted
      }
      yield {
        id: rec.id,
        mime_type: rec.mime_type || rec.blob.type || 'image/png',
        base64,
        created_at: rec.created_at,
      };
    }
  }

  const head: Record<string, unknown> = {
    format: BACKUP_FORMAT,
    exported_at: Date.now(),
    settings: settingsRec ?? DEFAULT_SETTINGS,
  };

  const lists: { key: string; rows: AsyncIterable<unknown> | Iterable<unknown> }[] =
    BACKUP_LIST_TABLES.map(({ key, table }) => ({
      key,
      rows: (async function* () {
        const rows = await table().toArray();
        for (const row of rows) yield row;
      })(),
    }));
  lists.push({ key: 'media_blobs', rows: mediaRows() });

  const blob = await buildArchiveBlob(head, lists);

  const stamp = new Date().toISOString().slice(0, 10);
  await saveBlobFile(blob, `foliorp_backup_${stamp}.json`, 60_000);

  return { skippedMedia };
}

export async function importFullBackup(file: File): Promise<{
  cardsCount: number;
  chatsCount: number;
  memoriesCount: number;
}> {
  // Collected lists; media blobs are converted to Blob rows immediately so the
  // base64 text can be dropped.
  const lists: Record<string, unknown[]> = {};
  const mediaRows: { id: string; mime_type: string; blob: Blob; created_at: number }[] = [];

  const result = await readArchive(file, (key, item) => {
    if (key === 'media_blobs') {
      const rec = item as Partial<SerializedMediaBlob>;
      if (!rec || typeof rec.id !== 'string' || typeof rec.base64 !== 'string') return;
      const mime = rec.mime_type || 'image/png';
      mediaRows.push({
        id: rec.id,
        mime_type: mime,
        blob: base64ToBlob(rec.base64, mime),
        created_at: typeof rec.created_at === 'number' ? rec.created_at : Date.now(),
      });
      return;
    }
    if (!lists[key]) lists[key] = [];
    lists[key].push(item);
  });

  // Check the format before anything is deleted.
  if (result.format !== BACKUP_FORMAT) {
    throw new Error('Unrecognized backup format. Expected a Mezzanine (or FolioRP) JSON backup archive.');
  }

  const settings = result.settings as Record<string, unknown> | undefined;
  const rowsOf = (key: string) => (lists[key] ?? []) as { id: string }[];

  // Only start the transaction when the whole file was read without an error.
  await db.quietly(
    [db.settings, db.personas, db.cards, db.chats, db.messages, db.memories, db.mediaBlobs, db.lorebooks],
    async () => {
      await Promise.all([
        db.lorebooks.clear(),
        db.personas.clear(),
        db.cards.clear(),
        db.chats.clear(),
        db.messages.clear(),
        db.memories.clear(),
        db.mediaBlobs.clear(),
      ]);

      if (settings) {
        await db.settings.put({ ...DEFAULT_SETTINGS, ...settings, id: 'app_settings' } as never);
      }

      const putRows = async (table: { bulkPut: (rows: never[]) => Promise<unknown> }, rows: { id: string }[]) => {
        const valid = rows.filter((r) => r && typeof r.id === 'string');
        if (valid.length > 0) await table.bulkPut(valid as never[]);
      };

      await putRows(db.personas, rowsOf('personas'));
      await putRows(db.cards, rowsOf('cards'));
      await putRows(db.chats, rowsOf('chats'));
      await putRows(db.messages, rowsOf('messages'));
      await putRows(db.lorebooks, rowsOf('lorebooks'));
      await putRows(db.memories, rowsOf('memories'));

      if (mediaRows.length > 0) {
        await db.mediaBlobs.bulkPut(mediaRows as never[]);
      }
    }
  );

  await resetSyncCursors();
  return {
    cardsCount: rowsOf('cards').length,
    chatsCount: rowsOf('chats').length,
    memoriesCount: rowsOf('memories').length,
  };
}

/**
 * Build the card as it should be exported: the card's own (prewritten) lore plus
 * entries from linked standalone lorebooks and from linked cards — their embedded
 * lorebooks and the standalone books those cards link themselves (one level).
 * Chat-only NPCs and locations live on chat sessions and are never part of the card.
 */
export async function buildExportCard(card: StoryCard): Promise<StoryCard> {
  const linkedIds = card.linked_lorebook_ids ?? [];
  const linkedCardIds = (card.linked_card_ids ?? []).filter((id) => id !== card.id);
  if (linkedIds.length === 0 && linkedCardIds.length === 0) return card;
  const books = (await db.lorebooks.bulkGet(linkedIds)).filter(Boolean);
  const linkedCards = (await db.cards.bulkGet(linkedCardIds)).filter(Boolean);
  const bookEntries = books.flatMap((b) => b!.entries);
  // A linked card's entries may live in standalone books it links itself (e.g. after
  // "Convert to standalone lorebook"); gather those one level too.
  const linkedBookIds = [...new Set(linkedCards.flatMap((c) => c!.linked_lorebook_ids ?? []))];
  const linkedBooks = (await db.lorebooks.bulkGet(linkedBookIds)).filter(Boolean);
  const cardsById = new Map(linkedCards.map((c) => [c!.id, c!]));
  const booksById = new Map([...books, ...linkedBooks].map((b) => [b!.id, b!]));
  // Dedupe by entry id against the card's own lorebook and across all merged sources.
  const seen = new Set(card.lorebook.map((e) => e.id));
  const extra: LorebookEntry[] = [];
  for (const e of [
    ...bookEntries,
    ...linkedCardLoreEntries([card], (id) => cardsById.get(id), bookEntries, (id) => booksById.get(id)),
  ]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    extra.push(e);
  }
  return { ...card, lorebook: [...card.lorebook, ...extra] };
}

export async function exportCardAsPng(rawCard: StoryCard, version: 'v2' | 'v3'): Promise<void> {
  const card = await buildExportCard(rawCard);
  const existingBlobRec = card.avatar_blob_id
    ? await db.mediaBlobs.get(card.avatar_blob_id)
    : undefined;
  const pngBlob = await ensurePngBlob(existingBlobRec?.blob, card.fallback_avatar_url);
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
  const embedded = embedCardJsonIntoPng(pngBytes, card, version);
  const outBlob = new Blob([embedded.buffer as ArrayBuffer], { type: 'image/png' });
  await saveBlobFile(outBlob, `${sanitizeFilename(card.name)}_${version}.png`);
}

export async function exportCardAsJson(rawCard: StoryCard, version: 'v2' | 'v3'): Promise<void> {
  const card = await buildExportCard(rawCard);
  const specObj = version === 'v3' ? storyCardToV3(card) : storyCardToV2(card);
  await saveTextFile(
    JSON.stringify(specObj, null, 2),
    `${sanitizeFilename(card.name)}_${version}.json`,
    'application/json'
  );
}

/** Asked when a character card brings its own cast: import it as a world instead? */
export type ChooseImportType = (card: StoryCard, candidate: WorldCandidate) => Promise<'world' | 'character'>;

async function storeImported(card: StoryCard, chooseType?: ChooseImportType): Promise<StoryCard> {
  const candidate = chooseType ? worldCandidate(card) : null;
  const final =
    candidate && (await chooseType!(card, candidate)) === 'world'
      ? convertToWorld(card, candidate)
      : card.type === 'character'
        ? {
            ...card,
            first_message: dropOwnNamePrefix(card.first_message, card),
            alternate_greetings: card.alternate_greetings?.map((g) => dropOwnNamePrefix(g, card)),
          }
        : card;
  await db.cards.put(final);
  return final;
}

/**
 * Import a PNG (V2/V3), JSON, or RisuAI .charx card. `fallbackAvatar` is used as
 * the portrait when the file itself carries no image (e.g. a bare JSON card).
 */
export async function importCardFromFile(
  file: File,
  fallbackAvatar?: Blob,
  chooseType?: ChooseImportType
): Promise<{
  card: StoryCard;
  specLabel: string;
}> {
  const lower = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (lower.endsWith('.charx') || (!isPngBytes(bytes) && isZipLike(bytes))) {
    const { raw, avatar } = await extractCharx(bytes);
    const parsed = parseImportedCardJson(raw);
    const portrait = avatar ?? fallbackAvatar;
    const card: StoryCard = {
      ...parsed,
      avatar_blob_id: portrait ? await saveMediaBlob(portrait) : undefined,
    };
    return { card: await storeImported(card, chooseType), specLabel: 'RisuAI CHARX' };
  }

  if (lower.endsWith('.png') || isPngBytes(bytes)) {
    const { specVersion, raw } = extractCardJsonFromPng(bytes);
    const parsed = parseImportedCardJson(raw);
    const avatarBlobId = await saveMediaBlob(new Blob([bytes], { type: 'image/png' }));
    const card: StoryCard = {
      ...parsed,
      avatar_blob_id: avatarBlobId,
    };
    return {
      card: await storeImported(card, chooseType),
      specLabel: specVersion === 'v3' ? 'PNG V3 (ccv3)' : 'PNG V2 (chara)',
    };
  }

  const text = new TextDecoder('utf-8').decode(bytes);
  const raw = JSON.parse(text) as Record<string, unknown>;
  return importCardFromJsonObject(raw, fallbackAvatar, chooseType);
}

/**
 * Import a card from an already-parsed JSON object (a V2/V3 spec or bare card data) — the
 * exact path the JSON branch of importCardFromFile takes. The addon host's cards.save uses
 * it so addon-made cards go through the same parsing and storing as a file import.
 */
export async function importCardFromJsonObject(
  raw: Record<string, unknown>,
  fallbackAvatar?: Blob,
  chooseType?: ChooseImportType
): Promise<{
  card: StoryCard;
  specLabel: string;
}> {
  const parsed = parseImportedCardJson(raw);
  const card: StoryCard = {
    ...parsed,
    avatar_blob_id: fallbackAvatar ? await saveMediaBlob(fallbackAvatar) : undefined,
  };
  return {
    card: await storeImported(card, chooseType),
    specLabel: raw.spec === 'chara_card_v3' ? 'JSON V3' : 'JSON V2',
  };
}
