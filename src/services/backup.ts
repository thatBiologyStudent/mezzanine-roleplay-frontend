import { db, DEFAULT_SETTINGS, saveMediaBlob } from '../db';
import { resetSyncCursors } from './sync/state';
import type { FullBackupArchive, LorebookEntry, SerializedMediaBlob, StoryCard } from '../types';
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

export async function exportFullBackup(): Promise<void> {
  const [settingsRec, personas, cards, chats, messages, memories, blobs, lorebooks] = await Promise.all([
    db.settings.get('app_settings'),
    db.personas.toArray(),
    db.cards.toArray(),
    db.chats.toArray(),
    db.messages.toArray(),
    db.memories.toArray(),
    db.mediaBlobs.toArray(),
    db.lorebooks.toArray(),
  ]);

  const serializedBlobs: SerializedMediaBlob[] = [];
  for (const item of blobs) {
    const base64 = await blobToBase64(item.blob);
    serializedBlobs.push({
      id: item.id,
      mime_type: item.mime_type || item.blob.type || 'image/png',
      base64,
      created_at: item.created_at,
    });
  }

  const archive: FullBackupArchive = {
    format: 'foliorp_backup_v1',
    exported_at: Date.now(),
    settings: settingsRec ?? DEFAULT_SETTINGS,
    personas,
    cards,
    chats,
    messages,
    memories,
    lorebooks,
    media_blobs: serializedBlobs,
  };

  const stamp = new Date().toISOString().slice(0, 10);
  await saveTextFile(
    JSON.stringify(archive, null, 2),
    `foliorp_backup_${stamp}.json`,
    'application/json'
  );
}

export async function importFullBackup(file: File): Promise<{
  cardsCount: number;
  chatsCount: number;
  memoriesCount: number;
}> {
  const text = await file.text();
  const parsed = JSON.parse(text) as Partial<FullBackupArchive>;
  if (parsed.format !== 'foliorp_backup_v1') {
    throw new Error('Unrecognized backup format. Expected a Mezzanine (or FolioRP) JSON backup archive.');
  }

  // Quiet: a restore replaces this device's data without deleting it on paired devices.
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

      if (parsed.settings) {
        await db.settings.put({ ...DEFAULT_SETTINGS, ...parsed.settings, id: 'app_settings' });
      }
      if (Array.isArray(parsed.personas) && parsed.personas.length > 0) {
        await db.personas.bulkPut(parsed.personas);
      }
      if (Array.isArray(parsed.cards) && parsed.cards.length > 0) {
        await db.cards.bulkPut(parsed.cards);
      }
      if (Array.isArray(parsed.chats) && parsed.chats.length > 0) {
        await db.chats.bulkPut(parsed.chats);
      }
      if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
        await db.messages.bulkPut(parsed.messages);
      }
      if (Array.isArray(parsed.lorebooks) && parsed.lorebooks.length > 0) {
        await db.lorebooks.bulkPut(parsed.lorebooks);
      }
      if (Array.isArray(parsed.memories) && parsed.memories.length > 0) {
        await db.memories.bulkPut(parsed.memories);
      }
      if (Array.isArray(parsed.media_blobs) && parsed.media_blobs.length > 0) {
        const blobRows = parsed.media_blobs.map((b) => ({
          id: b.id,
          mime_type: b.mime_type || 'image/png',
          blob: base64ToBlob(b.base64, b.mime_type || 'image/png'),
          created_at: b.created_at || Date.now(),
        }));
        await db.mediaBlobs.bulkPut(blobRows);
      }
    }
  );

  await resetSyncCursors();
  return {
    cardsCount: parsed.cards?.length ?? 0,
    chatsCount: parsed.chats?.length ?? 0,
    memoriesCount: parsed.memories?.length ?? 0,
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
