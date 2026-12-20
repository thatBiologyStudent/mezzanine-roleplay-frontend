import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { db, DEFAULT_SETTINGS, normalizeSettings } from '../../db';
import type {
  ChatMessage as DbChatMessage,
  ChatSession,
  ImageProfileConfig,
  Lorebook,
  StoryCard,
  ToastItem,
  WorldLocation,
  WorldNpc,
} from '../../types';
import { defaultPortedConfig, withImageSize } from '../llm/presets';
import { createHostDeps, mapChatMessagesForAddon, responseHeadersForAddon } from './hostDeps';
import { createApiHandlers } from './handlers';
import { BridgeError, type HandlerContext } from './bridge';

function makeProfile(backend: ImageProfileConfig['backend']): ImageProfileConfig {
  return {
    backend,
    openai: { base_url: 'https://api.openai.com/v1', api_key: 'k', model: 'gpt-image-1', size: '1024x1024', quality: 'high' },
    a1111: {
      base_url: 'http://127.0.0.1:7860',
      checkpoint: 'model.safetensors',
      available_checkpoints: [],
      sampler: 'DPM++ 2M',
      steps: 20,
      cfg_scale: 7,
      width: 512,
      height: 512,
      negative_prompt: '',
    },
    comfyui: {
      base_url: 'http://127.0.0.1:8188',
      workflow_json: '{}',
      mapping: { positive_node_id: '6', positive_field: 'text', negative_node_id: '7', negative_field: 'text', seed_node_id: '3', seed_field: 'seed' },
      negative_prompt: '',
    },
    sogni: {
      base_url: 'https://api.sogni.ai',
      bearer_token: 't',
      model: 'sogni-xl',
      style: 'photo',
      width: 1024,
      height: 1024,
      steps: 30,
      negative_prompt: '',
    },
    prompt_extractor_instructions: '',
  };
}

test('withImageSize: openai gets size "WxH"', () => {
  const profile = makeProfile('openai');
  const sized = withImageSize(profile, 512, 768);
  assert.equal(sized.openai.size, '512x768');
  assert.equal(sized.openai.model, 'gpt-image-1');
  assert.equal(profile.openai.size, '1024x1024', 'original untouched');
});

test('withImageSize: a1111 and sogni get width/height', () => {
  const a1111 = withImageSize(makeProfile('a1111'), 640, 384);
  assert.equal(a1111.a1111.width, 640);
  assert.equal(a1111.a1111.height, 384);
  const sogni = withImageSize(makeProfile('sogni'), 640, 384);
  assert.equal(sogni.sogni.width, 640);
  assert.equal(sogni.sogni.height, 384);
});

test('withImageSize: comfyui ignores the size (workflow fixes dimensions)', () => {
  const profile = makeProfile('comfyui');
  assert.equal(withImageSize(profile, 640, 384), profile);
});

test('withImageSize: ported backends merge defaults under the stored config', () => {
  const profile = makeProfile('nvidia');
  const sized = withImageSize(profile, 512, 512);
  const cfg = sized.ported?.nvidia;
  assert.ok(cfg);
  assert.equal(cfg.width, 512);
  assert.equal(cfg.height, 512);
  assert.equal(cfg.base_url, defaultPortedConfig('nvidia').base_url, 'provider default base URL');

  const withStored = makeProfile('nvidia');
  withStored.ported = { nvidia: { ...defaultPortedConfig('nvidia'), api_key: 'secret', model: 'my-model', width: 1024, height: 1024 } };
  const sized2 = withImageSize(withStored, 256, 256);
  assert.equal(sized2.ported?.nvidia?.width, 256);
  assert.equal(sized2.ported?.nvidia?.api_key, 'secret', 'stored values kept');
  assert.equal(sized2.ported?.nvidia?.model, 'my-model');
});

function msg(partial: Partial<DbChatMessage> & Pick<DbChatMessage, 'role' | 'content'>): DbChatMessage {
  return {
    id: 'm1',
    chat_id: 'c1',
    parent_id: null,
    created_at: 1,
    updated_at: 1,
    ...partial,
  };
}

test('mapChatMessagesForAddon: roles, speaker names and content', () => {
  const mapped = mapChatMessagesForAddon(
    [
      msg({ role: 'system', content: 'rules' }),
      msg({ role: 'user', content: 'hi' }),
      msg({ role: 'assistant', content: 'hello' }),
      msg({ role: 'assistant', content: 'group reply', respond_as: 'Kaelen' }),
    ],
    { personaName: 'Traveler', cardName: 'Aria' }
  );
  assert.deepEqual(mapped, [
    { role: 'system', content: 'rules' },
    { role: 'user', name: 'Traveler', content: 'hi' },
    { role: 'assistant', name: 'Aria', content: 'hello' },
    { role: 'assistant', name: 'Kaelen', content: 'group reply' },
  ]);
});

test('mapChatMessagesForAddon: no names when none are known', () => {
  const mapped = mapChatMessagesForAddon([msg({ role: 'user', content: 'hi' })], {});
  assert.deepEqual(mapped, [{ role: 'user', content: 'hi' }]);
});

test('responseHeadersForAddon: plain object, set-cookie dropped', () => {
  const headers = new Headers({
    'content-type': 'text/plain',
    'x-custom': 'yes',
    'set-cookie': 'session=secret',
  });
  const out = responseHeadersForAddon(headers);
  assert.equal(out['content-type'], 'text/plain');
  assert.equal(out['x-custom'], 'yes');
  assert.equal('set-cookie' in out, false);
});

// ---------------------------------------------------------------------------
// World images: cardImages and setCardImage against the real (fake-indexeddb) db
// ---------------------------------------------------------------------------

let uid = 0;
const nextId = (prefix: string) => `${prefix}-${++uid}`;

function worldCard(overrides: Partial<StoryCard> = {}): StoryCard {
  const now = Date.now();
  return {
    id: nextId('card'),
    type: 'world',
    name: 'Ashfall',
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
    created_at: now,
    updated_at: 1,
    ...overrides,
  };
}

function chatSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: nextId('chat'),
    card_id: 'none',
    title: 'A chat',
    persona_id: 'p',
    active_leaf_id: null,
    active_children: {},
    authors_note: '',
    authors_note_depth: 2,
    scan_depth: 4,
    memory_interval: 8,
    summary_interval: 12,
    last_memory_msg_count: 0,
    last_summary_msg_count: 0,
    rolling_summary: '',
    auto_visualize_every: 0,
    spicy_override: 'inherit',
    created_at: 0,
    updated_at: 0,
    ...overrides,
  } as ChatSession;
}

function npc(overrides: Partial<WorldNpc> & { id: string; name: string }): WorldNpc {
  return { short_description: '', visual_tags: '', active_in_scene: true, created_at: 0, ...overrides };
}

function loc(overrides: Partial<WorldLocation> & { id: string; name: string }): WorldLocation {
  return { description: '', created_at: 0, ...overrides };
}

function pngBlob(): Blob {
  return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
}

function hostDepsWith(toasts: Omit<ToastItem, 'id'>[]) {
  return createHostDeps({
    notify: (t) => toasts.push(t),
    getOpenChat: () => null,
    setTitle: () => {},
    addonName: 'TestAddon',
    addonId: 'com.example.test',
  });
}

test('setCardImage patches a card NPC, toasts, and Undo restores blob id and fallback URL', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const card = worldCard({
    npcs: [npc({ id: 'n1', name: 'Kaelen', avatar_blob_id: 'old-blob', fallback_avatar_url: 'https://x/y.png' })],
  });
  await db.cards.put(card);

  await deps.setCardImage!({ id: card.id, target: 'npc', targetId: 'n1', image: pngBlob() });

  const after = await db.cards.get(card.id);
  const patched = after!.npcs[0];
  assert.ok(patched.avatar_blob_id && patched.avatar_blob_id !== 'old-blob', 'new blob id stored');
  assert.equal(patched.fallback_avatar_url, undefined, 'fallback URL cleared, like storeNpcPortrait');
  assert.ok(after!.updated_at > 1, 'updated_at bumped');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].title, 'TestAddon set the portrait of "Kaelen"');
  assert.equal(toasts[0].action?.label, 'Undo');

  await toasts[0].action!.onClick();
  const undone = await db.cards.get(card.id);
  assert.equal(undone!.npcs[0].avatar_blob_id, 'old-blob', 'Undo restores the previous blob id');
  assert.equal(undone!.npcs[0].fallback_avatar_url, 'https://x/y.png', 'Undo restores the fallback URL');
});

test('setCardImage patches a card location and Undo restores the previous backdrop', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const card = worldCard({
    locations: [loc({ id: 'l1', name: 'Lantern Steps', background_blob_id: 'old-bg' })],
  });
  await db.cards.put(card);

  await deps.setCardImage!({ id: card.id, target: 'location', targetId: 'l1', image: pngBlob() });

  const after = await db.cards.get(card.id);
  assert.ok(after!.locations![0].background_blob_id !== 'old-bg');
  assert.ok(after!.updated_at > 1);
  assert.equal(toasts[0].title, 'TestAddon set the backdrop of "Lantern Steps"');

  await toasts[0].action!.onClick();
  const undone = await db.cards.get(card.id);
  assert.equal(undone!.locations![0].background_blob_id, 'old-bg');
});

test('setCardImage patches a chat NPC (also via group-chat membership), not the card', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const card = worldCard({ npcs: [npc({ id: 'n1', name: 'Kaelen' })] });
  await db.cards.put(card);
  const own = chatSession({
    card_id: card.id,
    title: 'The Long Night',
    chat_npcs: [npc({ id: 'n2', name: 'Maren', avatar_blob_id: 'old-chat-blob', fallback_avatar_url: 'https://f' })],
  });
  await db.chats.put(own);
  // A group chat that holds the world as a member card.
  const group = chatSession({
    card_id: 'another-card',
    member_card_ids: [card.id],
    title: 'Group chat',
    chat_locations: [loc({ id: 'l9', name: 'Salt Wharf', background_blob_id: 'old-group-bg' })],
  });
  await db.chats.put(group);

  await deps.setCardImage!({ id: card.id, target: 'npc', targetId: 'n2', chatId: own.id, image: pngBlob() });
  const afterChat = await db.chats.get(own.id);
  assert.ok(afterChat!.chat_npcs![0].avatar_blob_id !== 'old-chat-blob');
  assert.equal(afterChat!.chat_npcs![0].fallback_avatar_url, undefined);
  const afterCard = await db.cards.get(card.id);
  assert.equal(afterCard!.npcs[0].avatar_blob_id, undefined, 'the card itself is untouched');
  assert.equal(toasts[0].title, 'TestAddon set the portrait of "Maren"');

  await toasts[0].action!.onClick();
  const undone = await db.chats.get(own.id);
  assert.equal(undone!.chat_npcs![0].avatar_blob_id, 'old-chat-blob');
  assert.equal(undone!.chat_npcs![0].fallback_avatar_url, 'https://f');

  // Group-chat member: the world may be a member card, so this chat is valid too.
  await deps.setCardImage!({ id: card.id, target: 'location', targetId: 'l9', chatId: group.id, image: pngBlob() });
  const afterGroup = await db.chats.get(group.id);
  assert.ok(afterGroup!.chat_locations![0].background_blob_id !== 'old-group-bg');
  assert.equal(toasts[1].title, 'TestAddon set the backdrop of "Salt Wharf"');
});

test('setCardImage rejects an unknown card, chat or target, and a chat of another card', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const card = worldCard({ npcs: [npc({ id: 'n1', name: 'Kaelen' })] });
  await db.cards.put(card);
  const other = chatSession({ card_id: 'someone-else', title: 'Other' });
  await db.chats.put(other);

  await assert.rejects(
    deps.setCardImage!({ id: 'missing-card', target: 'npc', targetId: 'n1', image: pngBlob() }),
    /Card not found/
  );
  await assert.rejects(
    deps.setCardImage!({ id: card.id, target: 'npc', targetId: 'n1', chatId: 'missing-chat', image: pngBlob() }),
    /Chat not found/
  );
  await assert.rejects(
    deps.setCardImage!({ id: card.id, target: 'npc', targetId: 'n1', chatId: other.id, image: pngBlob() }),
    /does not belong to card/
  );
  await assert.rejects(
    deps.setCardImage!({ id: card.id, target: 'npc', targetId: 'nope', image: pngBlob() }),
    /NPC "nope" not found on card/
  );
  await assert.rejects(
    deps.setCardImage!({ id: card.id, target: 'location', targetId: 'nope', image: pngBlob() }),
    /Location "nope" not found on card/
  );
  await assert.rejects(
    deps.setCardImage!({ id: card.id, target: 'npc', targetId: 'nope', chatId: other.id, image: pngBlob() }),
    /does not belong to card/,
    'the belongs-to check runs before the target lookup'
  );
  assert.equal(toasts.length, 0, 'no toast on failure');
});

test('cardImages: card entries always, chat entries only when includeChat, bad images omitted', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  await db.mediaBlobs.put({ id: 'blob-portrait', blob: pngBlob(), mime_type: 'image/png', created_at: 0 });
  await db.mediaBlobs.put({ id: 'blob-n1', blob: pngBlob(), mime_type: 'image/png', created_at: 0 });
  await db.mediaBlobs.put({ id: 'blob-l1', blob: pngBlob(), mime_type: 'image/png', created_at: 0 });

  const card = worldCard({
    avatar_blob_id: 'blob-portrait',
    npcs: [
      npc({ id: 'n1', name: 'Kaelen', short_description: 'Cartographer', visual_tags: 'tall, grey cloak', avatar_blob_id: 'blob-n1' }),
      npc({ id: 'n2', name: 'Maren', short_description: 'Lantern-keeper', visual_tags: '' }),
    ],
    locations: [
      loc({ id: 'l1', name: 'Lantern Steps', description: 'Stairs.', visual_tags: 'wet stone', background_blob_id: 'blob-l1' }),
      // The blob row is missing: the entry stays, its image is omitted.
      loc({ id: 'l2', name: 'Salt Wharf', description: 'Docks.', background_blob_id: 'missing-blob' }),
    ],
  });
  await db.cards.put(card);
  const own = chatSession({
    card_id: card.id,
    title: 'Chat One',
    chat_npcs: [npc({ id: 'n3', name: 'Innkeep', short_description: 'Host' })],
    chat_locations: [loc({ id: 'l3', name: 'Cellar', description: 'Below.' })],
  });
  await db.chats.put(own);
  const group = chatSession({
    card_id: 'another-card',
    member_card_ids: [card.id],
    title: 'Group chat',
    chat_npcs: [npc({ id: 'n4', name: 'Guard', short_description: 'Watch' })],
  });
  await db.chats.put(group);
  await db.chats.put(chatSession({ card_id: 'unrelated', title: 'Unrelated' }));

  const withChat = await deps.cardImages!({ id: card.id, includeChat: true });
  assert.ok(withChat);
  assert.ok(withChat.portrait instanceof Blob);
  const npcIds = withChat.npcs.map((e) => e.id).sort();
  assert.deepEqual(npcIds, ['n1', 'n2', 'n3', 'n4'], 'card NPCs plus both chats’ NPCs (direct + member)');
  const n1 = withChat.npcs.find((e) => e.id === 'n1')!;
  assert.equal(n1.source, 'card');
  assert.equal(n1.description, 'Cartographer', 'NPC description is short_description');
  assert.equal(n1.visualTags, 'tall, grey cloak');
  assert.ok(n1.image instanceof Blob);
  const n2 = withChat.npcs.find((e) => e.id === 'n2')!;
  assert.equal(n2.image, undefined);
  assert.equal(n2.visualTags, undefined, 'empty visual_tags omitted');
  const n3 = withChat.npcs.find((e) => e.id === 'n3')!;
  assert.deepEqual(
    { source: n3.source, chatId: n3.chatId, chatTitle: n3.chatTitle },
    { source: 'chat', chatId: own.id, chatTitle: 'Chat One' }
  );
  const n4 = withChat.npcs.find((e) => e.id === 'n4')!;
  assert.equal(n4.chatId, group.id, 'group-chat member chats are included');

  const l1 = withChat.locations.find((e) => e.id === 'l1')!;
  assert.equal(l1.description, 'Stairs.', 'location description is description');
  assert.equal(l1.visualTags, 'wet stone');
  assert.ok(l1.image instanceof Blob);
  const l2 = withChat.locations.find((e) => e.id === 'l2')!;
  assert.equal(l2.image, undefined, 'unreadable image omitted, entry kept');
  assert.ok(withChat.locations.some((e) => e.id === 'l3' && e.source === 'chat'));

  const withoutChat = await deps.cardImages!({ id: card.id, includeChat: false });
  assert.ok(withoutChat);
  assert.deepEqual(
    withoutChat.npcs.map((e) => e.id).sort(),
    ['n1', 'n2'],
    'no chat entries without includeChat'
  );
  assert.ok(withoutChat.npcs.every((e) => e.source === 'card'));

  // Character cards answer empty arrays plus the portrait.
  const character = worldCard({ type: 'character', avatar_blob_id: 'blob-portrait' });
  await db.cards.put(character);
  const charResult = await deps.cardImages!({ id: character.id, includeChat: true });
  assert.ok(charResult);
  assert.deepEqual(charResult.npcs, []);
  assert.deepEqual(charResult.locations, []);
  assert.ok(charResult.portrait instanceof Blob);

  assert.equal(await deps.cardImages!({ id: 'missing-card', includeChat: true }), null);
});

test('setChatSummary writes the summary, a state snapshot and last_summary_msg_count', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const chat = chatSession({ rolling_summary: 'old summary', last_summary_msg_count: 0, updated_at: 1 });
  await db.chats.put(chat);
  await db.messages.put(msg({ id: 'm1', chat_id: chat.id, role: 'user', content: 'hi', parent_id: null, created_at: 1 }));
  await db.messages.put(msg({ id: 'm2', chat_id: chat.id, role: 'assistant', content: 'hello', parent_id: 'm1', created_at: 2 }));

  const before = Date.now();
  const result = await deps.setChatSummary!({ chatId: chat.id, summary: 'A fresh summary' });
  assert.equal(result, true);

  const after = await db.chats.get(chat.id);
  assert.equal(after!.rolling_summary, 'A fresh summary');
  assert.equal(after!.last_summary_msg_count, 2, 'the addon covered both active-branch messages');
  assert.ok(after!.updated_at >= before, 'updated_at bumped');
  const history = after!.state_history ?? [];
  assert.equal(history.length, 1, 'one snapshot appended');
  assert.equal(history[0].msg_count, 2);
  assert.equal(history[0].summary, 'A fresh summary');
  assert.ok(history[0].at >= before);
  assert.equal(toasts.length, 0);

  assert.equal(await deps.setChatSummary!({ chatId: 'missing-chat', summary: 'x' }), null, 'unknown chat');
});

test('spicy chats hide chat and memory data from addons that have not opted in', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const chat = chatSession({ spicy_override: 'inherit' });
  await db.chats.put(chat);
  await db.memories.put({
    id: 'mem-spicy-test',
    chat_id: chat.id,
    content: 'a secret memory',
    keywords: [],
    pinned: false,
    source: 'auto',
    created_at: 1,
    updated_at: 1,
  });

  // Global spicy mode on; this addon has not opted in.
  await db.settings.put({ ...DEFAULT_SETTINGS, global_spicy_mode: true });
  assert.equal(await deps.getChat!({ chatId: chat.id, limit: 200 }), null, 'chat.get hidden');
  assert.equal(await deps.listMemories!(chat.id), null, 'memory.list hidden');
  assert.equal(await deps.getChatState!(chat.id), null, 'chat.state hidden');
  assert.equal(await deps.setChatSummary!({ chatId: chat.id, summary: 'x' }), null, 'chat.setState hidden');
  assert.equal(
    await deps.addMemory!({ chatId: chat.id, content: 'x', keywords: [], pinned: false, addonId: 'com.example.test' }),
    null,
    'memory.add hidden',
  );
  assert.equal(await deps.updateMemory!({ chatId: chat.id, id: 'mem-spicy-test' }), null, 'memory.update hidden');
  assert.equal(await deps.removeMemory!({ chatId: chat.id, id: 'mem-spicy-test' }), null, 'memory.remove hidden');

  // Opting in restores access for this addon.
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    global_spicy_mode: true,
    addon_extensions: { spicy_allowed: { 'com.example.test': true } },
  });
  assert.ok(await deps.getChat!({ chatId: chat.id, limit: 200 }), 'chat.get visible when allowed');
  assert.equal((await deps.listMemories!(chat.id))?.length, 1, 'memory.list visible when allowed');

  // A chat whose spicy override is off needs no opt-in.
  const sfw = chatSession({ spicy_override: 'off' });
  await db.chats.put(sfw);
  await db.settings.put({ ...DEFAULT_SETTINGS, global_spicy_mode: true });
  assert.ok(await deps.getChat!({ chatId: sfw.id, limit: 200 }), 'spicy override off: visible without opt-in');
});

test('handlers answer not_found for a spicy chat when the addon has not opted in', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const chat = chatSession({ spicy_override: 'inherit' });
  await db.chats.put(chat);
  await db.settings.put({ ...DEFAULT_SETTINGS, global_spicy_mode: true });

  const ctx: HandlerContext = {
    addon: {
      id: 'com.example.test',
      permissions: ['memory.read', 'memory.write', 'chat.read'],
      network: [],
    },
    context: null,
    theme: { mode: 'dark', tokens: {} },
    emit: () => {},
    callId: 'call-spicy',
    signal: new AbortController().signal,
  };
  const handlers = createApiHandlers(deps);
  const expectNotFound = async (promise: unknown) => {
    await assert.rejects(Promise.resolve(promise), (err: unknown) => {
      assert.ok(err instanceof BridgeError, `expected BridgeError, got ${String(err)}`);
      assert.equal(err.code, 'not_found');
      return true;
    });
  };

  await expectNotFound(handlers['chat.get']({ chatId: chat.id }, ctx));
  await expectNotFound(handlers['chat.state']({ chatId: chat.id }, ctx));
  await expectNotFound(handlers['chat.setState']({ chatId: chat.id, summary: 'x' }, ctx));
  await expectNotFound(handlers['memory.list']({ chatId: chat.id }, ctx));
  await expectNotFound(handlers['memory.add']({ chatId: chat.id, content: 'x' }, ctx));
  await expectNotFound(handlers['memory.update']({ chatId: chat.id, id: 'mem-x' }, ctx));
  await expectNotFound(handlers['memory.remove']({ chatId: chat.id, id: 'mem-x' }, ctx));

  // Opting in restores handler access for this addon.
  await db.settings.put({
    ...DEFAULT_SETTINGS,
    global_spicy_mode: true,
    addon_extensions: { spicy_allowed: { 'com.example.test': true } },
  });
  const visible = (await handlers['chat.get']({ chatId: chat.id }, ctx)) as { chatId: string };
  assert.equal(visible.chatId, chat.id);
});

test('listTextTaskDefaults resolves every task without exposing connection credentials', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);
  const sfw = { id: 'c-sfw', name: 'SFW', preset: 'custom' as const, base_url: 'https://sfw.example/v1', api_key: 'SECRET-SFW' };
  const spicy = { id: 'c-spicy', name: 'Spicy', preset: 'custom' as const, base_url: 'https://spicy.example/v1', api_key: 'SECRET-SPICY' };
  const saved = (id: string, connectionId: string, model: string) => ({
    id,
    label: id,
    connection_id: connectionId,
    preset: 'custom' as const,
    base_url: '',
    api_key: '',
    model,
  });
  await db.settings.put(
    normalizeSettings({
      global_spicy_mode: true,
      text_connections: [sfw, spicy],
      text_provider: {
        ...DEFAULT_SETTINGS.text_provider,
        connection_id: sfw.id,
        base_url: sfw.base_url,
        api_key: sfw.api_key,
        model: 'sfw-raw',
      },
      spicy_text_profile: {
        ...DEFAULT_SETTINGS.spicy_text_profile,
        provider: {
          ...DEFAULT_SETTINGS.spicy_text_profile.provider,
          connection_id: spicy.id,
          base_url: spicy.base_url,
          api_key: spicy.api_key,
          model: 'spicy-raw',
        },
      },
      saved_text_models: [saved('m-sfw', sfw.id, 'sfw-saved'), saved('m-spicy', spicy.id, 'spicy-saved')],
      task_models: { chat: 'm-sfw', chat_spicy: 'm-spicy', scene_prompt: 'm-spicy' },
    }),
  );

  const defaults = await deps.listTextTaskDefaults!();
  assert.deepEqual(defaults.chat, { connectionId: 'c-sfw', model: 'sfw-saved' });
  assert.equal(defaults.chat_spicy, null, 'chat_spicy is hidden without the addon opt-in');
  assert.deepEqual(defaults.utility, { connectionId: 'c-sfw', model: 'sfw-saved' }, 'helper fallback stays SFW');
  assert.deepEqual(defaults.creation, { connectionId: 'c-sfw', model: 'sfw-saved' });
  assert.deepEqual(defaults.lorebook, { connectionId: 'c-sfw', model: 'sfw-saved' });
  assert.deepEqual(defaults.scene_prompt, { connectionId: 'c-spicy', model: 'spicy-saved' });
  const json = JSON.stringify(defaults);
  assert.equal(json.includes('SECRET'), false);
  assert.equal(json.includes('http'), false);
  assert.equal(json.includes('base_url'), false);
  assert.equal(json.includes('api_key'), false);

  const allowedSettings = normalizeSettings(await db.settings.get('app_settings'));
  await db.settings.put({
    ...allowedSettings,
    addon_extensions: { spicy_allowed: { 'com.example.test': true } },
  });
  const allowed = await deps.listTextTaskDefaults!();
  assert.deepEqual(
    allowed.chat_spicy,
    { connectionId: 'c-spicy', model: 'spicy-saved' },
    'chat_spicy is visible with the addon opt-in',
  );

  await db.settings.put(
    normalizeSettings({
      text_connections: [],
      text_provider: { ...DEFAULT_SETTINGS.text_provider, connection_id: undefined, base_url: '', api_key: '', model: '' },
      spicy_text_profile: {
        ...DEFAULT_SETTINGS.spicy_text_profile,
        provider: {
          ...DEFAULT_SETTINGS.spicy_text_profile.provider,
          connection_id: undefined,
          base_url: '',
          api_key: '',
          model: '',
        },
      },
      saved_text_models: [],
      task_models: {},
      utility_model: { ...DEFAULT_SETTINGS.utility_model, enabled: false },
    }),
  );
  const empty = await deps.listTextTaskDefaults!();
  assert.ok(Object.values(empty).every((value) => value === null), 'unconfigured tasks are null');
});

// ---------------------------------------------------------------------------
// Standalone lorebooks: listLorebooks / getLorebook / saveLorebook against the
// real (fake-indexeddb) db
// ---------------------------------------------------------------------------

function lorebook(overrides: Partial<Lorebook> = {}): Lorebook {
  return {
    id: nextId('lore'),
    name: 'World',
    description: 'places',
    entries: [
      { id: 'e1', name: 'Kael', keys: ['kael'], content: 'The elven king.', enabled: true },
    ],
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

test('lorebook deps: list sorts by updatedAt desc, get maps defaults, save creates and updates', async () => {
  const toasts: Omit<ToastItem, 'id'>[] = [];
  const deps = hostDepsWith(toasts);

  const older = lorebook({ name: 'Older', updated_at: 100 });
  const newer = lorebook({
    name: 'Newer',
    updated_at: 200,
    entries: [{ id: 'e2', keys: ['kael'], content: 'x', enabled: false }],
  });
  await db.lorebooks.put(older);
  await db.lorebooks.put(newer);

  const list = await deps.listLorebooks();
  const mine = list.filter((b) => b.id === older.id || b.id === newer.id);
  assert.deepEqual(mine.map((b) => b.id), [newer.id, older.id], 'newest first');
  assert.equal(mine[0].entryCount, 1);
  assert.equal(mine[0].description, 'places');

  const got = await deps.getLorebook(newer.id);
  assert.ok(got);
  assert.equal(got.id, newer.id);
  assert.equal(got.book.name, 'Newer');
  assert.equal(got.book.entries[0].name, '', 'absent entry name defaults to empty');
  assert.equal(got.book.entries[0].priority, 10, 'absent priority defaults to 10');
  assert.equal(got.book.entries[0].constant, false);
  assert.equal(got.book.entries[0].enabled, false);
  assert.equal(await deps.getLorebook('nope'), null);

  // Create: fresh id and timestamps, created: true.
  const created = await deps.saveLorebook({
    book: { name: 'Fresh', description: '', entries: [] },
  });
  assert.equal(created.created, true);
  const storedCreated = await db.lorebooks.get(created.id);
  assert.ok(storedCreated);
  assert.equal(storedCreated.created_at, storedCreated.updated_at);
  assert.equal(storedCreated.name, 'Fresh');

  // Update: keeps created_at, bumps updated_at, created: false.
  const before = await db.lorebooks.get(older.id);
  const updated = await deps.saveLorebook({
    id: older.id,
    book: { name: 'Older v2', description: 'new', entries: [] },
  });
  assert.deepEqual(updated, { id: older.id, created: false });
  const storedUpdated = await db.lorebooks.get(older.id);
  assert.equal(storedUpdated!.created_at, before!.created_at, 'created_at kept');
  assert.ok(storedUpdated!.updated_at >= before!.updated_at);
  assert.equal(storedUpdated!.name, 'Older v2');

  // Unknown id on update: BridgeError('failed', 'Lorebook not found.').
  await assert.rejects(
    Promise.resolve(deps.saveLorebook({ id: 'nope', book: { name: 'x', description: '', entries: [] } })),
    (err: unknown) => {
      assert.ok(err instanceof BridgeError, `expected BridgeError, got ${String(err)}`);
      assert.equal((err as BridgeError).code, 'failed');
      assert.equal((err as BridgeError).message, 'Lorebook not found.');
      return true;
    }
  );
  assert.equal(toasts.length, 0, 'lorebook saves do not toast');
});
