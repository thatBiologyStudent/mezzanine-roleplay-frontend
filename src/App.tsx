import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, ensureDatabaseSeeded, normalizeSettings, saveMediaBlob } from './db';
import { startSyncRuntime } from './services/sync/runtime';
import { ChatWorkspace } from './components/chat/ChatWorkspace';
import { RightInspector, type InspectorTab } from './components/inspector/RightInspector';
import { LibrarySidebar } from './components/layout/LibrarySidebar';
import { CardEditorModal } from './components/modals/CardEditorModal';
import { LorebookManagerModal } from './components/modals/LorebookManagerModal';
import { CardexBrowserModal } from './components/modals/CardexBrowserModal';
import { ChatImportModal } from './components/modals/ChatImportModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { PersonasModal } from './components/modals/PersonasModal';
import { ToastProvider, useToast } from './components/ui/ToastProvider';
import {
  exportCardAsJson,
  exportCardAsPng,
  importCardFromFile,
  importFullBackup,
  type ChooseImportType,
} from './services/backup';
import {
  createChatSessionForCard,
  deleteCardWithChats,
  mergeCardEdits,
  pickPersonaForCard,
  refreshGreetingsInUntouchedChats,
} from './services/cards/cardSessions';
import { startAddonUpdateChecks } from './services/addons/updates';
import { callAddonSlot } from './services/addons/backgroundHost';
import { EXTEND_SLOTS, extendSlotProviders, isExtension, resolveSlotProvider } from './services/addons/extensions';
import type { SlotOwnerInfo } from './components/addons/HandledBy';
import { emitExtensionEvent } from './services/addons/events';
import { createSlotRunner, builtinSceneTrigger, shouldAdvancePlanStep, shouldCheckStoryClock, type AddonSlotHelper, type SlotValidationContext } from './services/addons/slots';
import { notifyAddonsChanged, useAddons } from './hooks/useAddons';
import { AddonView } from './components/addons/AddonView';
import { BackgroundAddonHost } from './components/addons/BackgroundAddonHost';
import { addonIconUrl } from './components/addons/AddonIcon';
import { cardActionsFor, newCardEntries, pageAddons } from './services/addons/contributions';
import type { SettingsTab } from './components/modals/SettingsModal';
import { classifyImportFile, hasFiles } from './services/platform/fileDrop';
import { applyArtStyleToPrompt, buildPortraitPrompt, extractSceneImagePrompt, generateImageWithProfile, isTagBasedImageBackend } from './services/image';
import {
  completeText,
  parseModelJson,
  runCharacterStateUpdate,
  runKeywordFixScan,
  runMaintenanceScan,
  runMemoryExtraction,
  runRollingSummary,
  streamChatCompletion,
  type CharacterStateUpdate,
  type ExtractedMemoryDraft,
} from './services/llm/client';
import { scanForNewEntries, unknownNameCandidates, withSpeakers } from './services/llm/npcScan';
import {
  minutesOnStep,
  parsePlan,
  parsePlanQuestions,
  planProgress,
  acceptStepDone,
  planPrompt,
  planQuestionsPrompt,
  storySoFar,
} from './services/llm/storyPlan';
import { enforceBannedPhrases, findBannedHits, parseBannedList } from './services/llm/bannedPhrases';
import {
  assemblePromptMessages,
  lorebookCandidates,
  lorebookRecentText,
  matchLorebookEntries,
  buildForkedChatMessages,
  compareStoryTime,
  exportChatToMarkdown,
  flattenSpeakerMarkers,
  getActiveBranchMessages,
  getChatLocations,
  findLocationByName,
  findKnownNpc,
  unannouncedSpeakers,
  getChatRoster,
  computeScenePresence,
  CONTINUE_REPLY_INSTRUCTION,
  joinContinuation,
  impersonateInstruction,
  cleanImpersonation,
  renameInGreetings,
  openingScenePresence,
  linkedCardLoreEntries,
  getSiblingsForMessage,
  parseStructuredTags,
  replaceMacros,
  ROOT_PARENT_KEY,
  applyThreadTags,
  threadLimits,
  tidyThreads,
  cardRelationKey,
  collectDescendantIds,
  stateAt,
  withStateSnapshot,
  npcMentioned,
  unwrapAsteriskNarration,
  DEFAULT_STORY_TIME,
  storyClockPrompt,
  storyTimeFromCheck,
  sameStoryTime,
  advanceStoryTime,
  STORY_TIME_FALLBACK_MINUTES,
  DEFAULT_MEMORY_LIMIT,
  type OpenAIMessage,
  type MemoryRecallOverride,
  type LoreMatchOverride,
  type AddonPromptBlock,
} from './services/llm/logic';
import { conflictFields, findPromptConflicts, removeConflicts, type PromptConflict } from './services/llm/promptConflicts';
import { PromptConflictReview } from './components/modals/PromptConflictReview';
import { recordSentPrompt } from './services/llm/promptLog';
import { recallSimilarity, useEmbedderState } from './services/memory/recall';
import { loadEmbedder } from './services/memory/semantic';
import { UpdateBanner } from './components/ui/UpdateBanner';
import { WhatsNewModal } from './components/modals/WhatsNewModal';
import { ConvertToWorldDialog } from './components/modals/ConvertToWorldDialog';
import { buildWorldConversion, type WorldDraft } from './services/convertToWorld';
import { LAST_SEEN_KEY, NEW_DOT_MS, UPDATED_AT_KEY, WHATS_NEW, startupDecision, type WhatsNewEntry } from './whatsNew';
import {
  getImageProfileModel,
  isEffectiveSpicyMode,
  resolveActiveImageProfile,
  resolveActiveTextProvider,
  resolveCardArtStyle,
  resolveChatArtStyle,
  resolveTaskTextModel,
  findSavedTextModel,
  resolveUtilityTextProvider,
} from './services/llm/presets';
import { configureProviderConcurrency, DEFAULT_MAX_PARALLEL } from './services/platform/http';
import {
  pickFile,
  sanitizeFilename,
  saveBlobFile,
  saveTextFile,
} from './services/platform/files';
import type {
  AppSettings,
  CardType,
  ChatMessage,
  ChatSession,
  Lorebook,
  LorebookEntry,
  MemoryEntry,
  StoryCard,
  StoryPlan,
  StoryThread,
  StoryTime,
  UserPersona,
  WorldLocation,
  WorldNpc,
} from './types';
import { useWindowDragging, usesCustomTitleBar } from './components/layout/WindowTitleBar';
import { useFrozenWhile, useStableList } from './hooks/renderStability';

/** The phase-1 pipeline slots, for the "Handled by X" markers on built-in controls. */
const PHASE1_SLOTS = ['summary', 'memory.extract', 'memory.recall', 'memory.embed', 'memory.keywords', 'relations', 'scene.prompt'] as const;

/** Phase-2 slots that also get a marker in the chat UI (threads, clock, plan, lorebook). */
const MARKER_SLOTS = [...PHASE1_SLOTS, 'threads', 'clock', 'storyPlan.create', 'lorebook.match'] as const;

function StudioShell() {
  const { notify, confirm } = useToast();

  const [dbReady, setDbReady] = useState(false);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);

  // Responsive drawer & modal state
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('card');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('text');
  const { addons, loaded: addonsLoaded } = useAddons();
  const [openAddon, setOpenAddon] = useState<{ id: string; context?: unknown } | null>(null);
  // What's new: shown once after an update; the sidebar button reopens it.
  const [whatsNew, setWhatsNew] = useState<{ entries: WhatsNewEntry[]; afterUpdate: boolean } | null>(null);
  const [whatsNewDot, setWhatsNewDot] = useState(() => {
    const at = Number(localStorage.getItem(UPDATED_AT_KEY) || 0);
    return at > 0 && Date.now() - at < NEW_DOT_MS;
  });
  const whatsNewChecked = useRef(false);
  useEffect(() => {
    if (!dbReady || whatsNewChecked.current) return;
    whatsNewChecked.current = true;
    void (async () => {
      // No stored version but cards or chats already there: an update from before What's new existed.
      let lastSeen = localStorage.getItem(LAST_SEEN_KEY);
      if (!lastSeen && ((await db.cards.count()) > 0 || (await db.chats.count()) > 0)) lastSeen = '0.0.0';
      const decision = startupDecision(lastSeen, __APP_VERSION__);
      if (decision.kind === 'none') return;
      if (decision.kind === 'show') {
        setWhatsNew({ entries: decision.entries, afterUpdate: true });
        return;
      }
      if (decision.kind === 'updated-silently') {
        localStorage.setItem(UPDATED_AT_KEY, String(Date.now()));
        setWhatsNewDot(true);
      }
      localStorage.setItem(LAST_SEEN_KEY, __APP_VERSION__);
    })();
  }, [dbReady]);
  // Addon update checks: first 15 s after start, then every 6 h (Rust skips addons
  // checked recently). No-op outside the Tauri runtime.
  useEffect(() => {
    return startAddonUpdateChecks({
      notify,
      onChange: notifyAddonsChanged,
      onReview: () => {
        setSettingsTab('addons');
        setSettingsOpen(true);
      },
    });
  }, [notify]);
  const closeWhatsNew = () => {
    if (whatsNew?.afterUpdate) {
      localStorage.setItem(LAST_SEEN_KEY, __APP_VERSION__);
      localStorage.setItem(UPDATED_AT_KEY, String(Date.now()));
      setWhatsNewDot(true);
    }
    setWhatsNew(null);
  };
  const [personasOpen, setPersonasOpen] = useState(false);
  const [lorebookManagerOpen, setLorebookManagerOpen] = useState(false);
  const [cardexOpen, setCardexOpen] = useState(false);
  const [chatImportOpen, setChatImportOpen] = useState(false);
  /** Files dropped on the window that a dialog loads when it opens. */
  const [chatImportFile, setChatImportFile] = useState<File | undefined>();
  const [conflictReview, setConflictReview] = useState<{ card: StoryCard; conflicts: PromptConflict[] } | null>(null);
  const [lorebookImportFile, setLorebookImportFile] = useState<File | undefined>();
  const [fileDragging, setFileDragging] = useState(false);
  const [pendingChatId, setPendingChatId] = useState<string | null>(null);
  const [convertToWorldOpen, setConvertToWorldOpen] = useState(false);
  const [cardEditorState, setCardEditorState] = useState<{
    open: boolean;
    card: StoryCard | null;
    initialType: CardType;
  }>({ open: false, card: null, initialType: 'character' });

  // Active async operation states
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const [visualizingMessageId, setVisualizingMessageId] = useState<string | null>(null);
  const [isExtractingMemory, setIsExtractingMemory] = useState(false);
  const [isFixingKeywords, setIsFixingKeywords] = useState(false);
  const [isUpdatingSummary, setIsUpdatingSummary] = useState(false);
  const [generatingNpcId, setGeneratingNpcId] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  // Guards so background memory / summary passes never overlap per chat.
  const memoryRunningRef = useRef<Set<string>>(new Set());
  const summaryRunningRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    ensureDatabaseSeeded()
      .then(() => {
        setDbReady(true);
        void startSyncRuntime().catch((err) => console.error('Sync start failed', err));
      })
      .catch((err) => {
        console.error(err);
        setDbReady(true);
      });
  }, []);

  // Reactive IndexedDB queries
  const settingsRec = useLiveQuery(() => db.settings.get('app_settings'), []);
  const settings: AppSettings = useMemo(() => normalizeSettings(settingsRec), [settingsRec]);

  // Addon extension slots & events: the latest addon list and settings live in
  // refs, so the slot runner and event helpers below never go stale and the
  // maintenance callbacks don't need them as dependencies.
  const addonsRef = useRef(addons);
  addonsRef.current = addons;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const slotRunner = useMemo(() => createSlotRunner({ callSlot: callAddonSlot, notify }), [notify]);
  const slotCtx = (chat: ChatSession | null) => ({ addons: addonsRef.current, settings: settingsRef.current, chat });
  const slotProvider = (slot: string, chat: ChatSession | null) =>
    resolveSlotProvider(slot, addonsRef.current, settingsRef.current, chat);
  const addonSlotHelper: AddonSlotHelper = {
    async run<T>(
      slot: string,
      chat: ChatSession | null,
      input: Record<string, unknown>,
      builtin: () => Promise<T>,
      adapt: (validated: unknown) => T,
      validation: SlotValidationContext = {},
      opts?: { requireExtra?: string[] },
    ) {
      const requireExtra = opts?.requireExtra;
      if (requireExtra?.length) {
        const provider = resolveSlotProvider(slot, addonsRef.current, settingsRef.current, chat);
        if (requireExtra.some((permission) => !provider?.addon.grantedPermissions.includes(permission))) {
          return { value: await builtin(), by: null };
        }
      }
      const result = await slotRunner.runSlot<T>(slot, slotCtx(chat), input, builtin, adapt, validation);
      return { value: result.value, by: result.by?.id ?? null };
    },
    async first<T>(
      slot: string,
      chat: ChatSession | null,
      input: Record<string, unknown>,
      adapt: (validated: unknown) => T,
      validation: SlotValidationContext = {},
    ) {
      return slotRunner.runFirstSlot<T>(slot, slotCtx(chat), input, adapt, validation);
    },
    has(slot, chat) {
      return EXTEND_SLOTS.has(slot)
        ? extendSlotProviders(slot, addonsRef.current, settingsRef.current, chat).length > 0
        : resolveSlotProvider(slot, addonsRef.current, settingsRef.current, chat) !== null;
    },
    name(addonId) {
      return addonsRef.current.find((addon) => addon.id === addonId)?.manifest?.name ?? addonId.split('.').pop() ?? addonId;
    },
  };
  const emitEvent = (name: string, chat: ChatSession | null, data: Record<string, unknown>) =>
    emitExtensionEvent(addonsRef.current, settingsRef.current, chat, name, data);
  const finalPromptForTurn = async (
    chat: ChatSession,
    model: string,
    messages: OpenAIMessage[],
    spicy: boolean,
  ): Promise<{ messages: OpenAIMessage[]; by?: string }> => {
    const result = await slotRunner.runSlot<OpenAIMessage[]>(
      'prompt.final',
      slotCtx(chat),
      { messages, model, chatId: chat.id, spicy },
      () => Promise.resolve(messages),
      (value) => value as OpenAIMessage[],
      { original: messages },
    );
    const changed =
      result.value.length !== messages.length ||
      result.value.some((message, index) => {
        const original = messages[index];
        return !original || message.role !== original.role || message.content !== original.content;
      });
    return { messages: result.value, by: result.by && changed ? result.by.id : undefined };
  };

  // The synchronous preview reuses the last real-send addon inputs for each chat.
  const lastPromptOverridesRef = useRef<Record<string, { loreMatchOverride?: LoreMatchOverride; addonBlocks?: AddonPromptBlock[] }>>({});

  /**
   * The memory context for one reply: meaning scores (the memory.embed slot, or the
   * built-in recallSimilarity) and, when an addon provides memory.recall, its pick.
   * Both slots run on every reply, so each goes through the slot runner with the
   * built-in step as fallback. Reads settings through refs like the other helpers.
   */
  const recallForTurn = async (
    chat: ChatSession,
    memories: MemoryEntry[],
    branch: ChatMessage[]
  ): Promise<{ memorySimilarity?: Map<string, number>; memoryRecallOverride?: MemoryRecallOverride }> => {
    const nonPinned = memories.filter((m) => !m.pinned);
    // The last scan_depth messages as the query, cut to the last 4000 characters.
    const query = branch
      .slice(-Math.max(1, chat.scan_depth))
      .map((m) => `${m.role}: ${m.content}`)
      .join('\n')
      .slice(-4000);
    const builtinSimilarity = () =>
      recallSimilarity(settingsRef.current.advanced.semantic_memory === true, memories, branch, chat.scan_depth);

    let memorySimilarity: Map<string, number> | undefined;
    if (nonPinned.length === 0) {
      // No non-pinned memories: nothing to score (pinned ones always go, unscored).
      memorySimilarity = undefined;
    } else if (!slotProvider('memory.embed', chat)) {
      memorySimilarity = await builtinSimilarity();
    } else {
      const candidateIds = new Set(nonPinned.map((m) => m.id));
      const embedded = await slotRunner.runSlot<Map<string, number> | undefined>(
        'memory.embed',
        slotCtx(chat),
        { query, memories: nonPinned.map((m) => ({ id: m.id, content: m.content, keywords: m.keywords })) },
        builtinSimilarity,
        (v) => {
          // Drop ids that are not in the candidate list.
          const scores = v as Map<string, number>;
          const out = new Map<string, number>();
          for (const [id, score] of scores) if (candidateIds.has(id)) out.set(id, score);
          return out;
        }
      );
      memorySimilarity = embedded.value;
    }

    let memoryRecallOverride: MemoryRecallOverride | undefined;
    if (nonPinned.length > 0 && slotProvider('memory.recall', chat)) {
      const recalled = await slotRunner.runSlot<{ ids: string[]; reasons?: Record<string, string> } | null>(
        'memory.recall',
        slotCtx(chat),
        {
          recentText: query,
          memories: memories.map((m) => ({ id: m.id, content: m.content, keywords: m.keywords, pinned: m.pinned })),
          limit: chat.memory_limit ?? DEFAULT_MEMORY_LIMIT,
          similarity: memorySimilarity ? Object.fromEntries(memorySimilarity) : null,
        },
        () => Promise.resolve(null), // no override: the normal ranking applies
        (v) => v as { ids: string[]; reasons?: Record<string, string> } | null
      );
      // A fallback run (by === null) means no override.
      if (recalled.by && recalled.value) {
        memoryRecallOverride = { ...recalled.value, by: recalled.by.id };
      }
    }
    return { memorySimilarity, memoryRecallOverride };
  };
  const lorebooks = useLiveQuery(() => db.lorebooks.toArray(), []) ?? [];

  const cards = useLiveQuery(() => db.cards.orderBy('updated_at').reverse().toArray(), []) ?? [];
  const chats = useLiveQuery(() => db.chats.orderBy('updated_at').reverse().toArray(), []) ?? [];
  const personas = useLiveQuery(() => db.personas.toArray(), []) ?? [];

  const liveChatMessages =
    useLiveQuery(
      () =>
        activeChatId
          ? db.messages.where('chat_id').equals(activeChatId).sortBy('created_at')
          : Promise.resolve([] as ChatMessage[]),
      [activeChatId]
    ) ?? [];
  // Unchanged messages keep their object, so a streamed word only redraws the message it lands in.
  const allChatMessages = useStableList(liveChatMessages);

  const chatMemories =
    useLiveQuery(
      () =>
        activeChatId
          ? db.memories.where('chat_id').equals(activeChatId).reverse().sortBy('created_at')
          : Promise.resolve([] as MemoryEntry[]),
      [activeChatId]
    ) ?? [];

  // A chat written outside the normal flow (import) is selected once the live list has it;
  // selecting it earlier would be undone by the check below.
  useEffect(() => {
    if (!pendingChatId) return;
    const chat = chats.find((c) => c.id === pendingChatId);
    if (!chat) return;
    setActiveCardId(chat.card_id);
    setActiveChatId(chat.id);
    setPendingChatId(null);
  }, [pendingChatId, chats]);

  // Push per-provider parallel limits into the request queue (keyed by host, so all
  // models and connections on the same provider share one pool).
  useEffect(() => {
    configureProviderConcurrency([
      ...(settings.text_connections ?? []),
      ...(settings.image_connections ?? []),
    ].map((c) => ({ baseUrl: c.base_url, limit: c.max_parallel ?? DEFAULT_MAX_PARALLEL })));
  }, [settings.text_connections, settings.image_connections]);

  // Ensure valid active card & chat selection once DB loads
  useEffect(() => {
    if (!dbReady || cards.length === 0 || pendingChatId) return;

    if (!activeCardId || !cards.some((c) => c.id === activeCardId)) {
      // Default to the card owning the most recent conversation (chats are newest-first),
      // not merely the most recently edited card.
      const newestChat = chats[0];
      const firstCard = (newestChat && cards.find((c) => c.id === newestChat.card_id)) || cards[0];
      setActiveCardId(firstCard.id);
      const firstChat = chats.find((ch) => ch.card_id === firstCard.id);
      setActiveChatId(firstChat?.id ?? null);
      return;
    }

    const cardChats = chats.filter((c) => c.card_id === activeCardId);
    if (cardChats.length > 0 && (!activeChatId || !cardChats.some((c) => c.id === activeChatId))) {
      setActiveChatId(cardChats[0].id);
    } else if (cardChats.length === 0 && activeChatId !== null) {
      setActiveChatId(null);
    }
  }, [dbReady, cards, chats, activeCardId, activeChatId, pendingChatId]);

  const activeCard = useMemo(
    () => cards.find((c) => c.id === activeCardId) ?? null,
    [cards, activeCardId]
  );

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) ?? null,
    [chats, activeChatId]
  );

  // Extension event: a chat was opened.
  useEffect(() => {
    if (!activeChatId) return;
    const chat = chats.find((c) => c.id === activeChatId);
    if (!chat) return;
    emitEvent('chat.opened', chat, { chatId: chat.id, cardId: chat.card_id });
    // Only when the open chat changes, not when the chat list refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChatId]);

  // Installed extensions drive the inspector's Addons tab (enabled or not: a chat
  // override can switch one on for just this chat). Apps never count.
  const installedExtensions = useMemo(() => addons.filter((a) => isExtension(a.manifest)), [addons]);
  // The Addons tab hides when no extension is installed: fall back to the Story tab.
  useEffect(() => {
    if (inspectorTab === 'addons' && installedExtensions.length === 0) setInspectorTab('story');
  }, [inspectorTab, installedExtensions.length]);

  /** Who handles each marked slot for the active chat (undefined = built-in). */
  const slotOwners = useMemo(() => {
    const owners: Partial<Record<string, SlotOwnerInfo>> = {};
    for (const slot of MARKER_SLOTS) {
      const provider = resolveSlotProvider(slot, addons, settings, activeChat);
      if (provider) owners[slot] = { id: provider.addon.id, name: provider.addon.manifest?.name ?? provider.addon.id };
    }
    return owners;
  }, [addons, settings, activeChat]);
  /** Same, globally (Settings has no active chat). */
  const globalSlotOwners = useMemo(() => {
    const owners: Partial<Record<string, SlotOwnerInfo>> = {};
    for (const slot of PHASE1_SLOTS) {
      const provider = resolveSlotProvider(slot, addons, settings, null);
      if (provider) owners[slot] = { id: provider.addon.id, name: provider.addon.manifest?.name ?? provider.addon.id };
    }
    return owners;
  }, [addons, settings]);
  /** Addon id -> display name, for "by X" badges. */
  const addonNames = useMemo(
    () => Object.fromEntries(addons.map((a) => [a.id, a.manifest?.name ?? a.id])),
    [addons]
  );

  /**
   * Group chats: the chat's primary card plus member cards. The scene card is the
   * world (if one participates) or the primary card; everyone else is the group.
   */
  const resolveChatCast = useCallback(
    (primary: StoryCard, chat: ChatSession | null) => {
      const members = (chat?.member_card_ids ?? [])
        .filter((id) => id !== primary.id)
        .map((id) => cards.find((c) => c.id === id))
        .filter((c): c is StoryCard => Boolean(c));
      const all = [primary, ...members];
      const scene = all.find((c) => c.type === 'world') ?? primary;
      return { scene, group: all.filter((c) => c.id !== scene.id), all };
    },
    [cards]
  );

  const activeCast = useMemo(
    () => (activeCard ? resolveChatCast(activeCard, activeChat) : null),
    [activeCard, activeChat, resolveChatCast]
  );
  const sceneCard = activeCast?.scene ?? null;

  const activePersona: UserPersona = useMemo(() => {
    const byChat = activeChat
      ? personas.find((p) => p.id === activeChat.persona_id)
      : undefined;
    const byDefault = personas.find((p) => p.id === settings.default_persona_id);
    return (
      byChat ??
      byDefault ??
      personas[0] ?? {
        id: 'fallback',
        name: 'Traveler',
        bio: '',
        created_at: 0,
      }
    );
  }, [activeChat, personas, settings.default_persona_id]);

  const effectiveSpicy = isEffectiveSpicyMode(settings, activeChat);

  // Backdrop of the location the scene is in (world chats).
  const currentBackgroundBlobId = useMemo(() => {
    if (!activeChat || settings.advanced.show_backdrops === false || sceneCard?.type !== 'world') return undefined;
    return getChatLocations(sceneCard, activeChat).find((l) => l.location.id === activeChat.current_location_id)
      ?.location.background_blob_id;
  }, [activeChat, sceneCard]);
  const { provider: activeTextProvider, sampling: activeSampling, spicyAppendix } =
    resolveActiveTextProvider(settings, effectiveSpicy, activeChat);

  /** Entries from standalone lorebooks linked to a card and/or active in a chat, plus linked cards' lore (embedded entries and the standalone books they link). */
  const collectExtraLore = useCallback(
    (castCards: StoryCard[], chat: ChatSession | null, books: Lorebook[] = lorebooks): LorebookEntry[] => {
      const ids = new Set([
        ...castCards.flatMap((c) => c.linked_lorebook_ids ?? []),
        ...(chat?.lorebook_ids ?? []),
      ]);
      const standalone = books.filter((b) => ids.has(b.id)).flatMap((b) => b.entries);
      const cardsById = new Map(cards.map((c) => [c.id, c]));
      const booksById = new Map(books.map((b) => [b.id, b]));
      return [
        ...standalone,
        ...linkedCardLoreEntries(castCards, (id) => cardsById.get(id), standalone, (id) => booksById.get(id)),
      ];
    },
    [lorebooks, cards]
  );

  const branchMessages = useMemo(() => {
    if (!activeChat) return [];
    return getActiveBranchMessages(allChatMessages, activeChat.active_children);
  }, [activeChat, allChatMessages]);
  // The prompt preview (token meter, recall) is rebuilt from the branch; while a reply streams in it
  // would be rebuilt for every few words, so it waits until the reply is finished.
  const previewBranch = useFrozenWhile(streamingMessageId !== null, branchMessages);

  // Semantic recall: meaning scores for the preview, refreshed when the scene or memories change.
  const semanticMemory = settings.advanced.semantic_memory === true;
  const embedder = useEmbedderState();
  const [previewSimilarity, setPreviewSimilarity] = useState<Map<string, number> | undefined>(undefined);
  useEffect(() => {
    if (semanticMemory) void loadEmbedder();
  }, [semanticMemory]);
  useEffect(() => {
    let cancelled = false;
    if (!semanticMemory || !activeChat || embedder.status !== 'ready') {
      setPreviewSimilarity(undefined);
      return;
    }
    // The live preview stays on the built-in path: it re-runs on every keystroke and
    // branch change, so it never calls addons (no memory.embed/memory.recall slots here).
    void recallSimilarity(true, chatMemories, previewBranch, activeChat.scan_depth).then((sims) => {
      if (!cancelled) setPreviewSimilarity(sims);
    });
    return () => {
      cancelled = true;
    };
  }, [semanticMemory, embedder.status, chatMemories, previewBranch, activeChat?.scan_depth, activeChat?.id]);

  // Live assembled prompt preview (drives token budget meter & matched memories/lore indicators)
  const assembledPreview = useMemo(() => {
    if (!activeCard || !activeChat) {
      return {
        messages: [],
        matchedMemoryIds: [] as string[],
        memoryRecall: { memories: [], log: [], overLimit: 0, usedMeaning: false },
        matchedLoreIds: [] as string[],
        estimatedTokens: 0,
        prunedMessageCount: 0,
      };
    }
    const lastPromptOverrides = lastPromptOverridesRef.current[activeChat.id];
    return assemblePromptMessages({
      card: activeCast?.scene ?? activeCard,
      groupCards: activeCast?.group ?? [],
      chat: activeChat,
      branchMessages: previewBranch,
      memories: chatMemories,
      persona: activePersona,
      contextBudget: activeSampling.context_budget,
      maxTokens: activeSampling.max_tokens,
      spicyAppendix: effectiveSpicy ? spicyAppendix : '',
      advanced: settings.advanced,
      extraLore: collectExtraLore(activeCast?.all ?? [activeCard], activeChat),
      allowSceneImages: settings.advanced.ai_scene_visualization,
      memorySimilarity: previewSimilarity,
      loreMatchOverride: lastPromptOverrides?.loreMatchOverride,
      addonBlocks: lastPromptOverrides?.addonBlocks,
    });
  }, [
    previewSimilarity,
    activeCast,
    settings.advanced,
    collectExtraLore,
    activeCard,
    activeChat,
    previewBranch,
    chatMemories,
    activePersona,
    activeSampling.context_budget,
    activeSampling.max_tokens,
    effectiveSpicy,
    spicyAppendix,
  ]);

  // Create a fresh chat session for a card
  const createNewChatForCard = useCallback(
    async (card: StoryCard): Promise<ChatSession> => {
      const { personaId, personaName } = pickPersonaForCard(card, settings, personas);
      const session = await createChatSessionForCard(card, {
        personaId,
        personaName,
        memoryInterval: settings.advanced.default_memory_interval,
        summaryInterval: settings.advanced.default_summary_interval,
      });
      setActiveCardId(card.id);
      setActiveChatId(session.id);
      return session;
    },
    [personas, settings.default_persona_id, settings.advanced]
  );

  const handleSelectCard = async (cardId: string) => {
    setActiveCardId(cardId);
    const existing = chats.find((c) => c.card_id === cardId);
    if (existing) {
      setActiveChatId(existing.id);
    } else {
      const target = cards.find((c) => c.id === cardId);
      if (target) {
        await createNewChatForCard(target);
      }
    }
  };

  // ---- Addons ----
  // The open addon view; cleared when the addon is removed or disabled.
  const openAddonRecord = openAddon
    ? addons.find((a) => a.id === openAddon.id && a.enabled) ?? null
    : null;
  useEffect(() => {
    if (!addonsLoaded || !openAddon) return;
    if (!addons.some((a) => a.id === openAddon.id && a.enabled)) setOpenAddon(null);
  }, [addons, addonsLoaded, openAddon]);

  /** addon.done: close the view; a returned cardId selects that card. */
  const handleAddonDone = (result: unknown) => {
    setOpenAddon(null);
    const cardId =
      result && typeof result === 'object' ? (result as { cardId?: unknown }).cardId : undefined;
    if (typeof cardId === 'string') {
      void db.cards.get(cardId).then((card) => {
        if (card) void handleSelectCard(cardId);
      });
    }
  };

  const openAddonSettings = () => {
    setSettingsTab('addons');
    setSettingsOpen(true);
  };

  const handleNewChat = async (cardId: string) => {
    const target = cards.find((c) => c.id === cardId);
    if (!target) return;
    await createNewChatForCard(target);
    notify({ type: 'info', title: `Started new session with ${target.name}` });
  };

  const handleDeleteChat = async (chat: ChatSession) => {
    const ok = await confirm({
      title: `Delete session "${chat.title}"?`,
      description: 'All messages and memories in this session will be permanently deleted.',
      confirmLabel: 'Delete Session',
      destructive: true,
    });
    if (!ok) return;
    await db.transaction('rw', [db.chats, db.messages, db.memories], async () => {
      await db.messages.where('chat_id').equals(chat.id).delete();
      await db.memories.where('chat_id').equals(chat.id).delete();
      await db.chats.delete(chat.id);
    });
    notify({ type: 'info', title: `Deleted "${chat.title}"` });
  };

  /** A character card that brings its own cast (Wyvern and others): offer to import it as a world. */
  const chooseImportType: ChooseImportType = async (card, candidate) => {
    const list = (items: { name?: string; keys: string[] }[]) => {
      const names = items.map((e) => e.name || e.keys[0]).filter(Boolean);
      return names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ');
    };
    const places = candidate.places.length > 0 ? `\nPlaces: ${list(candidate.places)}` : '';
    const asWorld = await confirm({
      title: `Import "${card.name}" as a world?`,
      description:
        `This character card comes with other people${candidate.places.length > 0 ? ' and places' : ''} in its lorebook.\nPeople: ${list(candidate.people)}${places}\n\n` +
        `As a world, the AI narrates and plays everyone: ${card.name} and each of these people becomes an NPC the story always knows, with their own portrait, presence in the scene and relationship to you, and the places become locations you can move between.\n\n` +
        `As a character, the AI only plays ${card.name}. The others exist only while a keyword brings their lorebook entry into the prompt, so they tend to be forgotten or mixed up.`,
      confirmLabel: 'Import as world (recommended)',
      cancelLabel: 'Import as character',
    });
    return asWorld ? 'world' : 'character';
  };

  const handleImportCard = async () => {
    const file = await pickFile('.png,.json,.charx,image/png,application/json');
    if (file) await importCardFile(file);
  };

  const importCardFile = async (file: File) => {
    try {
      const { card, specLabel } = await importCardFromFile(file, undefined, chooseImportType);
      await createNewChatForCard(card);
      notify({
        type: 'success',
        title: `Imported "${card.name}"`,
        description: `Parsed ${specLabel} card and started a new session.`,
      });
      void checkCardPromptConflicts(card);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Card import failed',
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  /**
   * After an import: let the utility model look for formatting instructions in the card that
   * fight the app's Formatting Rules, and offer to remove them. Skipped for cards whose own
   * prompts take over, and when no model or no rules are set.
   */
  const checkCardPromptConflicts = async (card: StoryCard) => {
    const rules = settings.advanced.formatting_rules.trim();
    const formattingOn = settings.advanced.block_order.some((b) => b.id === 'formatting' && b.enabled);
    if (!rules || !formattingOn || card.custom_prompts || conflictFields(card).length === 0) return;
    const model = resolveTaskTextModel(settings, 'utility', false);
    if (!model.baseUrl || !model.model) return;
    try {
      const conflicts = await findPromptConflicts({ ...model, card, rules });
      if (conflicts.length > 0) setConflictReview({ card, conflicts });
    } catch (err) {
      notify({
        type: 'warning',
        title: 'Could not check the card for conflicting instructions',
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  /** Files dropped anywhere on the window: each goes where it belongs. */
  const handleDroppedFiles = async (files: File[]) => {
    let opened = false;
    for (const file of files) {
      const kind = await classifyImportFile(file);
      if (kind === 'card') {
        await importCardFile(file);
      } else if ((kind === 'chat' || kind === 'lorebook') && !opened) {
        opened = true;
        if (kind === 'chat') {
          setChatImportFile(file);
          setChatImportOpen(true);
        } else {
          setLorebookImportFile(file);
          setLorebookManagerOpen(true);
        }
      } else if (kind === 'backup') {
        const ok = await confirm({
          title: 'Restore from backup archive?',
          description: `"${file.name}" is a full backup. Restoring replaces your current library, chats, memories and settings with its contents.`,
          confirmLabel: 'Restore Backup',
          destructive: true,
        });
        if (!ok) continue;
        try {
          const res = await importFullBackup(file);
          setActiveCardId(null);
          setActiveChatId(null);
          notify({
            type: 'success',
            title: 'Backup restored',
            description: `Loaded ${res.cardsCount} cards, ${res.chatsCount} chats, and ${res.memoriesCount} memories.`,
          });
        } catch (err) {
          notify({ type: 'error', title: 'Backup restore failed', description: err instanceof Error ? err.message : String(err) });
        }
      } else if (kind === 'image') {
        notify({
          type: 'info',
          title: `"${file.name}" is a picture, not a card`,
          description: 'To use it as a portrait, drop it on the portrait in the card editor, the World tab or your persona.',
        });
      } else {
        if (!opened && addonSlotHelper.has('import.format', null)) {
          opened = true;
          setChatImportFile(file);
          setChatImportOpen(true);
        } else {
          notify({
            type: 'warning',
            title: `Can't import "${file.name}"`,
            description: 'Drop a character card (PNG, JSON, CHARX), a chat (JSONL, TXT), a lorebook (JSON) or a backup.',
          });
        }
      }
    }
  };
  const dropHandler = useRef(handleDroppedFiles);
  dropHandler.current = handleDroppedFiles;

  // App-wide drop. Dialogs and portraits with their own drop spot handle their files first.
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setFileDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // otherwise the webview opens the file itself
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setFileDragging(false);
    };
    const drop = (e: DragEvent) => {
      depth = 0;
      setFileDragging(false);
      if (!hasFiles(e)) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) void dropHandler.current(files);
    };
    const reset = () => {
      depth = 0;
      setFileDragging(false);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('dragend', reset);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragend', reset);
    };
  }, []);

  const handleSaveCard = async (edited: StoryCard, isNew: boolean) => {
    const previous = isNew ? undefined : await db.cards.get(edited.id);
    // Persona progress and location backdrops change outside the editor; keep the stored ones.
    const card: StoryCard = mergeCardEdits(previous, edited);
    await db.cards.put(card);
    if (isNew) {
      await createNewChatForCard(card);
      notify({ type: 'success', title: `Created "${card.name}"` });
      return;
    }
    // Chats hold a copy of the greetings. Refresh them in chats that are still just the greetings.
    const { greetingsChanged, refreshed } = previous
      ? await refreshGreetingsInUntouchedChats(
          card,
          previous,
          (chat) => personas.find((p) => p.id === chat.persona_id)?.name || 'Traveler'
        )
      : { greetingsChanged: false, refreshed: 0 };
    notify({
      type: 'success',
      title: `Saved changes to "${card.name}"`,
      description:
        greetingsChanged
          ? refreshed > 0
            ? `Updated the greeting in ${refreshed} unstarted chat${refreshed === 1 ? '' : 's'}. Chats already under way keep their old greeting; start a new chat to see the new one.`
            : 'Chats already under way keep their old greeting; start a new chat to see the new one.'
          : undefined,
    });
  };

  const handleDeleteCard = async (card: StoryCard) => {
    await deleteCardWithChats(card.id);
    notify({ type: 'info', title: `Deleted card "${card.name}"` });
  };

  /** Delete from the library list: same as the editor's Delete, with its confirmation. */
  const handleDeleteCardFromLibrary = async (card: StoryCard) => {
    const chatCount = chats.filter((c) => c.card_id === card.id).length;
    const ok = await confirm({
      title: `Delete "${card.name}"?`,
      description:
        chatCount > 0
          ? `Its ${chatCount} chat${chatCount === 1 ? '' : 's'} and their memories are deleted too. This can't be undone.`
          : "This can't be undone.",
      confirmLabel: 'Delete Card',
      destructive: true,
    });
    if (!ok) return;
    await handleDeleteCard(card);
  };

  /** Save an NPC portrait: card NPCs update the card, chat NPCs update the chat. */
  const storeNpcPortrait = async (
    target: { source: 'card'; cardId: string } | { source: 'chat'; chatId: string },
    npcId: string,
    blobId: string
  ) => {
    const patchNpc = (n: WorldNpc) =>
      n.id === npcId ? { ...n, avatar_blob_id: blobId, fallback_avatar_url: undefined } : n;
    if (target.source === 'card') {
      const freshCard = await db.cards.get(target.cardId);
      if (freshCard) {
        await db.cards.update(target.cardId, { npcs: freshCard.npcs.map(patchNpc), updated_at: Date.now() });
      }
    } else {
      const freshChat = await db.chats.get(target.chatId);
      if (freshChat) {
        await db.chats.update(target.chatId, { chat_npcs: (freshChat.chat_npcs ?? []).map(patchNpc) });
      }
    }
  };

  const uploadPortraitForNpc = async (
    target: { source: 'card'; cardId: string } | { source: 'chat'; chatId: string },
    npc: WorldNpc,
    dropped?: File
  ) => {
    const file = dropped ?? (await pickFile('image/*'));
    if (!file) return;
    const blobId = await saveMediaBlob(file);
    await storeNpcPortrait(target, npc.id, blobId);
    notify({ type: 'success', title: `Portrait set for ${npc.name}` });
  };

  // Portrait generator for World NPCs.
  const generatePortraitForNpc = useCallback(
    async (
      target: { source: 'card'; cardId: string } | { source: 'chat'; chatId: string },
      npc: WorldNpc,
      spicyFlag: boolean,
      chatForModel?: ChatSession | null,
      world?: StoryCard | null
    ) => {
      if (!npc.visual_tags.trim() && !npc.short_description.trim()) return;
      setGeneratingNpcId(npc.id);
      try {
        const imgProfile = resolveActiveImageProfile(settings, spicyFlag, chatForModel);
        const ownerCard = world ?? (target.source === 'card' ? cards.find((c) => c.id === target.cardId) : undefined) ?? null;
        const { prompt: promptText, fallbackReason } = await buildPortraitPrompt({
          promptModel: resolveTaskTextModel(settings, 'scene_prompt', spicyFlag, chatForModel),
          imageProfile: imgProfile,
          subject: { name: npc.name, kind: 'npc', visualTags: npc.visual_tags, description: npc.short_description },
          setting: world ? { name: world.name, visualTags: world.visual_tags, description: world.description } : null,
          artStyle: resolveCardArtStyle(settings, ownerCard),
        });
        if (fallbackReason) {
          notify({ type: 'warning', title: `Simple portrait prompt for ${npc.name}`, description: fallbackReason });
        }
        const res = await generateImageWithProfile(imgProfile, { prompt: promptText });
        const blobId = await saveMediaBlob(res.blob);
        await storeNpcPortrait(target, npc.id, blobId);
        notify({ type: 'success', title: `Generated portrait for ${npc.name}` });
      } catch (err) {
        notify({
          type: 'error',
          title: `Portrait generation failed for ${npc.name}`,
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setGeneratingNpcId(null);
      }
    },
    [cards, notify, settings]
  );

  const speakerLabel = useCallback(
    (m: ChatMessage, card: StoryCard, chat?: ChatSession | null) =>
      m.role === 'user'
        ? activePersona.name
        : card.type === 'world' || (chat?.member_card_ids?.length ?? 0) > 0
          ? 'Narrator'
          : card.name,
    [activePersona.name]
  );

  /** Addon lorebook and prompt-block inputs for one real reply. */
  const addonPromptInputs = async (
    chat: ChatSession,
    card: StoryCard,
    groupCards: StoryCard[],
    extraLore: LorebookEntry[],
    branch: ChatMessage[],
  ): Promise<{ loreMatchOverride?: LoreMatchOverride; addonBlocks: AddonPromptBlock[] }> => {
    const candidates = lorebookCandidates(card, groupCards, extraLore);
    const candidateIds = candidates.map((entry) => entry.id);
    const recentCorpus = lorebookRecentText(branch, chat.scan_depth);
    const recentText = branch
      .slice(-4)
      .map((m) => `${speakerLabel(m, card, chat)}: ${flattenSpeakerMarkers(m.content)}`)
      .join('\n\n');
    const location =
      getChatLocations(card, chat).find((entry) => entry.location.id === chat.current_location_id)?.location.name ?? null;

    const [lore, blocks] = await Promise.all([
      slotRunner.runSlot<{ ids: string[] }>(
        'lorebook.match',
        slotCtx(chat),
        {
          entries: candidates.map((entry) => ({
            id: entry.id,
            keys: entry.keys,
            content: entry.content,
            enabled: entry.enabled,
            ...(entry.name !== undefined ? { name: entry.name } : {}),
            ...(entry.priority !== undefined ? { priority: entry.priority } : {}),
            ...(entry.constant !== undefined ? { constant: entry.constant } : {}),
          })),
          recentText: recentCorpus,
          scanDepth: chat.scan_depth,
        },
        () =>
          Promise.resolve({
            ids: matchLorebookEntries(candidates, branch, chat.scan_depth).map((entry) => entry.id),
          }),
        (value) => value as { ids: string[] },
        { lorebookIds: candidateIds },
      ),
      slotRunner.runExtendSlot<{ text: string }>(
        'prompt.block',
        slotCtx(chat),
        {
          recentText,
          cardName: card.name,
          personaName: activePersona.name,
          storyTime: chat.current_story_time ?? null,
          location,
        },
        (value) => value as { text: string },
      ),
    ]);

    const loreMatchOverride: LoreMatchOverride | undefined = lore.by
      ? { ids: lore.value.ids, by: lore.by.id }
      : undefined;
    const addonBlocks = blocks
      .map((block) => ({ addonId: block.addonId, name: block.name, text: block.value.text }))
      .filter((block) => block.text.length > 0);
    lastPromptOverridesRef.current[chat.id] = { loreMatchOverride, addonBlocks };
    return { loreMatchOverride, addonBlocks };
  };

  // Scene Visualization Pipeline for an assistant message
  const visualizeMessage = useCallback(
    async (
      message: ChatMessage,
      customPrompt?: string,
      overrideBranch?: ChatMessage[],
      overrideCard?: StoryCard,
      overrideSpicy?: boolean,
      overrideChat?: ChatSession,
      /** customPrompt is the story model's moment, not a finished prompt typed by the player. */
      customIsMoment = false
    ) => {
      const targetCard = overrideCard ?? activeCard;
      const targetBranch = overrideBranch ?? branchMessages;
      const targetChat = overrideChat ?? activeChat;
      const spicyFlag = overrideSpicy ?? effectiveSpicy;
      if (!targetCard) return;

      setVisualizingMessageId(message.id);
      try {
        const imgProfile = resolveActiveImageProfile(settings, spicyFlag, targetChat);
        const artStyle = resolveChatArtStyle(settings, targetChat, targetCard);
        let finalPrompt = customPrompt?.trim() || '';
        // Set when the scene.prompt step produced the prompt: the addon's negative
        // prompt and who wrote it (for the by_addon badge).
        let imageNegativePrompt: string | undefined;
        let imagePromptAddon: string | undefined;

        // Everyone who can be on screen, described by look (image models know no names).
        const lookOf = (tags: string, desc: string) =>
          tags.trim() || desc.replace(/\s+/g, ' ').trim().slice(0, 320);
        const primary = cards.find((c) => c.id === targetChat?.card_id) ?? targetCard;
        const chatCast = resolveChatCast(primary, targetChat ?? null).all;
        const castCards = chatCast.filter((c) => c.type === 'character');
        const worldCard = chatCast.find((c) => c.type === 'world');
        // On stage, or named in the message being drawn (stage flags lag behind the story).
        const msgText = message.content.toLowerCase();
        const npcs = worldCard
          ? getChatRoster(worldCard, targetChat ?? null)
              .filter((r) => r.active || msgText.includes(r.npc.name.toLowerCase().split(' ')[0]))
              .map((r) => r.npc)
          : [];
        const cast = [
          ...castCards.map((c) => ({ name: c.name, look: lookOf(c.visual_tags, c.description) })),
          ...npcs.map((n) => ({ name: n.name, look: lookOf(n.visual_tags, n.short_description) })),
        ].filter((c) => c.look);
        const chatPersona = personas.find((p) => p.id === targetChat?.persona_id) ?? activePersona;

        // The story model's own <scene_image> prompt names people the image model can't know:
        // it goes through the prompt writer too, as the moment to depict, with everyone's look.
        if (!finalPrompt || customIsMoment) {
          const moment = finalPrompt;
          const msgIdx = targetBranch.findIndex((m) => m.id === message.id);
          const recentWindow =
            msgIdx >= 0 ? targetBranch.slice(Math.max(0, msgIdx - 3), msgIdx + 1) : [message];
          const recentText = recentWindow
            .map((m) => `${speakerLabel(m, targetCard, targetChat)}: ${flattenSpeakerMarkers(m.content)}`)
            .join('\n\n');
          const promptModel = resolveTaskTextModel(settings, 'scene_prompt', spicyFlag, targetChat);
          const currentLocation = worldCard
            ? getChatLocations(worldCard, targetChat ?? null).find(
                (l) => l.location.id === targetChat?.current_location_id
              )?.location
            : undefined;

          const personaInput = {
            name: chatPersona.name,
            look: lookOf(chatPersona.appearance ?? '', chatPersona.bio ?? ''),
          };
          const locationInput = currentLocation
            ? { name: currentLocation.name, description: currentLocation.description }
            : null;
          const tagBased = isTagBasedImageBackend(imgProfile.backend);
          const extracted = await slotRunner.runSlot<{ prompt: string; fallbackReason?: string; negativePrompt?: string }>(
            'scene.prompt',
            slotCtx(targetChat ?? null),
            {
              moment,
              recentText,
              cast,
              persona: personaInput,
              location: locationInput,
              artStyle: artStyle ? { id: artStyle.id, label: artStyle.label, prompt: artStyle.prompt } : null,
              imageBackend: imgProfile.backend,
              tagBased,
            },
            () =>
              extractSceneImagePrompt({
                utilityProvider: promptModel,
                imageProfile: imgProfile,
                card: worldCard ?? targetCard,
                recentMessagesText: recentText,
                cast,
                persona: personaInput,
                moment,
                location: locationInput,
                artStyle,
              }),
            (v) => {
              const validated = v as { prompt: string; negativePrompt: string; keepArtStyle: boolean };
              return {
                prompt:
                  validated.keepArtStyle && artStyle
                    ? applyArtStyleToPrompt(validated.prompt, artStyle, tagBased)
                    : validated.prompt,
                negativePrompt: validated.negativePrompt || undefined,
              };
            }
          );
          finalPrompt = extracted.value.prompt;
          imageNegativePrompt = extracted.value.negativePrompt;
          imagePromptAddon = extracted.by?.id;
          if (extracted.value.fallbackReason) {
            notify({
              type: 'warning',
              title: 'Used a basic image prompt',
              description: extracted.value.fallbackReason,
            });
          }
        }

        const result = await generateImageWithProfile(imgProfile, {
          prompt: finalPrompt,
          negativePromptOverride: imageNegativePrompt,
        });
        const blobId = await saveMediaBlob(result.blob);
        await db.messages.update(message.id, {
          scene_image: {
            blob_id: blobId,
            prompt: result.prompt,
            negative_prompt: result.negativePrompt,
            is_spicy: spicyFlag,
            backend: imgProfile.backend,
            created_at: Date.now(),
            ...(imagePromptAddon ? { by_addon: imagePromptAddon } : {}),
          },
          updated_at: Date.now(),
        });

        notify({
          type: 'success',
          title: 'Scene visualized',
          description: spicyFlag
            ? 'Rendered via Spicy Image Profile.'
            : `Rendered via ${imgProfile.backend.toUpperCase()} backend.`,
        });
      } catch (err) {
        notify({
          type: 'error',
          title: 'Scene visualization failed',
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setVisualizingMessageId(null);
      }
    },
    [activeCard, activeChat, activePersona, branchMessages, cards, effectiveSpicy, notify, personas, resolveChatCast, settings, speakerLabel]
  );

  const utilityReady = useCallback(
    (spicyFlag: boolean, chat: ChatSession) => {
      const utility = resolveUtilityTextProvider(settings, spicyFlag, chat);
      const isLocal =
        utility.baseUrl.includes('127.0.0.1') || utility.baseUrl.includes('localhost');
      return { utility, ok: Boolean(utility.apiKey.trim()) || isLocal };
    },
    [settings]
  );

  // Memory Extraction Runner (runs automatically every N messages, or on demand)
  const runMemoryExtractionForChat = useCallback(
    async (
      chat: ChatSession,
      branch: ChatMessage[],
      card: StoryCard,
      spicyFlag: boolean,
      manual = false,
      /** Import scan: a fixed window and no toasts. Returns the number of new memories. */
      batch?: { window: number }
    ): Promise<number> => {
      const { utility, ok } = utilityReady(spicyFlag, chat);
      if (!ok) {
        if (manual) {
          notify({
            type: 'warning',
            title: 'API key required for memory extraction',
            description: 'Configure your Text or Utility provider key in Settings first.',
          });
        }
        if (batch) throw new Error('No API key for the utility model. Set one in Settings first.');
        return 0;
      }
      if (memoryRunningRef.current.has(chat.id)) return 0;
      memoryRunningRef.current.add(chat.id);

      setIsExtractingMemory(true);
      try {
        const existingMems = await db.memories.where('chat_id').equals(chat.id).toArray();
        const recentTranscript = branch
          .slice(-(batch?.window ?? Math.max(chat.memory_interval, 6)))
          .map((m) => `${speakerLabel(m, card, chat)}: ${flattenSpeakerMarkers(m.content)}`)
          .join('\n\n');

        const extracted = await slotRunner.runSlot<ExtractedMemoryDraft[]>(
          'memory.extract',
          slotCtx(chat),
          {
            recentTranscript,
            existingMemories: existingMems.map((m) => ({ id: m.id, content: m.content, keywords: m.keywords })),
            messageCount: branch.length,
          },
          () =>
            runMemoryExtraction({
              baseUrl: utility.baseUrl,
              apiKey: utility.apiKey,
              model: utility.model,
              recentTranscript,
              existingMemoriesSummary: existingMems.map((m) => `- ${m.content}`).join('\n'),
              maxOutputTokens: utility.maxOutputTokens,
            }),
          (v) => v as ExtractedMemoryDraft[]
        );
        const drafts = extracted.value;

        const now = Date.now();
        if (drafts.length > 0) {
          await db.memories.bulkPut(
            drafts.map((d) => ({
              id: `mem-${crypto.randomUUID().slice(0, 10)}`,
              chat_id: chat.id,
              content: d.content,
              keywords: d.keywords,
              pinned: false,
              source: 'auto' as const,
              ...(extracted.by ? { addon_id: extracted.by.id } : {}),
              created_at: now,
              updated_at: now,
            }))
          );
          emitEvent('memories.changed', chat, { chatId: chat.id, added: drafts.length });
        }
        await db.chats.update(chat.id, { last_memory_msg_count: branch.length });
        if (batch) return drafts.length;
        if (manual || drafts.length > 0) {
          notify({
            type: 'success',
            title:
              drafts.length > 0
                ? `${manual ? 'Extracted' : 'Auto-scan saved'} ${drafts.length} new ${drafts.length === 1 ? 'memory' : 'memories'}`
                : 'No new plot memories detected',
          });
        }
      } catch (err) {
        // Mark the window as scanned either way so a broken utility model doesn't retry every turn.
        await db.chats.update(chat.id, { last_memory_msg_count: branch.length });
        if (batch) throw err;
        notify({
          type: manual ? 'error' : 'warning',
          title: manual ? 'Memory extraction failed' : 'Automatic memory scan failed',
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        memoryRunningRef.current.delete(chat.id);
        setIsExtractingMemory(memoryRunningRef.current.size > 0);
      }
      return 0;
    },
    [notify, speakerLabel, utilityReady]
  );

  // Rolling Story Summary Runner (runs automatically every N messages, or on demand)
  const runRollingSummaryForChat = useCallback(
    async (chat: ChatSession, branch: ChatMessage[], card: StoryCard, spicyFlag: boolean, manual = false) => {
      const { utility, ok } = utilityReady(spicyFlag, chat);
      if (!ok) {
        if (manual) {
          notify({
            type: 'warning',
            title: 'API key required for summary update',
            description: 'Configure your Text or Utility provider key in Settings first.',
          });
        }
        return;
      }
      if (summaryRunningRef.current.has(chat.id)) return;
      summaryRunningRef.current.add(chat.id);

      setIsUpdatingSummary(true);
      try {
        // Summarize everything since the last summary (bounded), so nothing falls through the gaps.
        const since = Math.max(0, Math.min(chat.last_summary_msg_count, branch.length));
        const windowSize = Math.min(40, Math.max(chat.summary_interval, branch.length - since, 8));
        const recentTranscript = branch
          .slice(-windowSize)
          .map((m) => `${speakerLabel(m, card, chat)}: ${flattenSpeakerMarkers(m.content)}`)
          .join('\n\n');

        const freshChat = (await db.chats.get(chat.id)) ?? chat;
        const result = await slotRunner.runSlot<string>(
          'summary',
          slotCtx(freshChat),
          {
            previousSummary: freshChat.rolling_summary,
            recentTranscript,
            maxWords: freshChat.summary_max_words,
            messageCount: branch.length,
          },
          () =>
            runRollingSummary({
              baseUrl: utility.baseUrl,
              apiKey: utility.apiKey,
              model: utility.model,
              previousSummary: freshChat.rolling_summary,
              recentTranscript,
              maxWords: freshChat.summary_max_words,
              maxOutputTokens: utility.maxOutputTokens,
            }),
          (v) => v as string
        );
        const updated = result.value;

        await db.chats.update(chat.id, {
          rolling_summary: updated || freshChat.rolling_summary,
          last_summary_msg_count: branch.length,
          // Snapshot the new summary so a rewind can restore the story as of this point.
          ...(updated
            ? {
                state_history: withStateSnapshot(freshChat.state_history ?? freshChat.summary_history, branch.length, Date.now(), { summary: updated }),
                // Who wrote the summary: the addon, or undefined when the built-in step ran.
                summary_by: result.by?.id,
              }
            : {}),
          updated_at: Date.now(),
        });
        if (updated) {
          emitEvent('summary.updated', freshChat, { chatId: chat.id, by: result.by?.id ?? null });
        }
        notify({
          type: 'success',
          title: manual ? 'Rolling story summary updated' : 'Story summary auto-updated',
        });
      } catch (err) {
        await db.chats.update(chat.id, { last_summary_msg_count: branch.length });
        notify({
          type: manual ? 'error' : 'warning',
          title: manual ? 'Summary update failed' : 'Automatic summary failed',
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        summaryRunningRef.current.delete(chat.id);
        setIsUpdatingSummary(summaryRunningRef.current.size > 0);
      }
    },
    [notify, speakerLabel, utilityReady]
  );

  // How NPCs see you, and your progress in this card (runs with the memory scan, or on demand).
  const relationRunningRef = useRef<Set<string>>(new Set());
  const [isUpdatingRelations, setIsUpdatingRelations] = useState(false);
  const runCharacterStateForChat = useCallback(
    async (
      chat: ChatSession,
      branch: ChatMessage[],
      primary: StoryCard,
      spicyFlag: boolean,
      manual = false,
      /** Import scan: a fixed window, no toasts, errors thrown. Returns how many views changed. */
      batch?: { window: number }
    ): Promise<number> => {
      const { utility, ok } = utilityReady(spicyFlag, chat);
      if (!ok) {
        if (manual) {
          notify({
            type: 'warning',
            title: 'API key required',
            description: 'Configure your Text or Utility provider key in Settings first.',
          });
        }
        if (batch) throw new Error('No API key for the utility model. Set one in Settings first.');
        return 0;
      }
      if (relationRunningRef.current.has(chat.id)) return 0;
      relationRunningRef.current.add(chat.id);
      setIsUpdatingRelations(true);
      try {
        const freshChat = (await db.chats.get(chat.id)) ?? chat;
        const { scene, all } = resolveChatCast(primary, freshChat);
        const persona = personas.find((p) => p.id === freshChat.persona_id) ?? activePersona;
        const window = branch.slice(-(batch?.window ?? Math.max(freshChat.memory_interval, 8)));
        const windowText = window.map((m) => m.content).join('\n');
        const recentTranscript = window
          .map((m) => `${speakerLabel(m, scene, freshChat)}: ${flattenSpeakerMarkers(m.content)}`)
          .join('\n\n');
        const relations = freshChat.npc_relations ?? {};
        // Characters of the chat always count; world NPCs only when they were around.
        const people: Array<{ key: string; name: string }> = all
          .filter((c) => c.type === 'character')
          .map((c) => ({ key: cardRelationKey(c.id), name: c.name }));
        if (scene.type === 'world') {
          const freshScene = (await db.cards.get(scene.id)) ?? scene;
          for (const r of getChatRoster(freshScene, freshChat)) {
            if (r.active || npcMentioned(r.npc.name, windowText)) people.push({ key: r.npc.id, name: r.npc.name });
          }
        }
        const progressCard = (await db.cards.get(scene.id)) ?? scene;
        const peopleInput = people.map((p) => ({ name: p.name, previous: relations[p.key]?.note ?? '' }));
        const previousProgress = progressCard.persona_progress?.[persona.id] ?? '';
        const result = await slotRunner.runSlot<CharacterStateUpdate>(
          'relations',
          slotCtx(freshChat),
          {
            userName: persona.name,
            worldName: scene.name,
            people: peopleInput,
            previousProgress,
            recentTranscript,
          },
          () =>
            runCharacterStateUpdate({
              baseUrl: utility.baseUrl,
              apiKey: utility.apiKey,
              model: utility.model,
              maxOutputTokens: utility.maxOutputTokens,
              userName: persona.name,
              worldName: scene.name,
              people: peopleInput,
              previousProgress,
              recentTranscript,
            }),
          // The validated slot output is already { relations, progress }.
          (v) => v as CharacterStateUpdate
        );
        const update = result.value;
        const now = Date.now();
        const nextRelations = { ...relations };
        let changed = 0;
        for (const [name, note] of Object.entries(update.relations)) {
          const person =
            people.find((p) => p.name.toLowerCase() === name.trim().toLowerCase()) ??
            people.find((p) => npcMentioned(p.name, name));
          if (!person) continue;
          nextRelations[person.key] = { note, updated_at: now };
          changed += 1;
        }
        if (changed > 0 || update.progress) {
          await db.chats.update(chat.id, {
            ...(changed > 0 ? { npc_relations: nextRelations } : {}),
            // Snapshot the progress note so a rewind can restore it (relations are rewound by updated_at).
            ...(update.progress
              ? { state_history: withStateSnapshot(freshChat.state_history ?? freshChat.summary_history, branch.length, now, { progress: update.progress }) }
              : {}),
          });
        }
        if (update.progress) {
          await db.cards.update(scene.id, {
            persona_progress: { ...(progressCard.persona_progress ?? {}), [persona.id]: update.progress },
          });
        }
        if (batch) return changed;
        if (manual) {
          notify({
            type: 'success',
            title: changed > 0 || update.progress ? 'Relationships updated' : 'No changes in how people see you',
          });
        }
      } catch (err) {
        if (batch) throw err;
        if (manual) {
          notify({
            type: 'error',
            title: 'Relationship update failed',
            description: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        relationRunningRef.current.delete(chat.id);
        setIsUpdatingRelations(relationRunningRef.current.size > 0);
      }
      return 0;
    },
    [activePersona, notify, personas, resolveChatCast, speakerLabel, utilityReady]
  );

  /**
   * Imported chats: walk the whole history in batches for memories and how people see you.
   * Runs in the background; the chat can be read meanwhile.
   */
  const scanImportedChat = useCallback(
    async (chatId: string, batchSize: number) => {
      const chat = await db.chats.get(chatId);
      const card = chat ? await db.cards.get(chat.card_id) : undefined;
      if (!chat || !card) return;
      const all = await db.messages.where('chat_id').equals(chatId).toArray();
      const branch = getActiveBranchMessages(all, chat.active_children);
      const spicyFlag = isEffectiveSpicyMode(settings, chat);
      const size = Math.max(5, batchSize);
      const steps = Math.ceil(branch.length / size);
      notify({
        type: 'info',
        title: 'Scanning the imported chat',
        description: `${steps} batch${steps === 1 ? '' : 'es'} of up to ${size} messages for memories and relationships. You can keep reading meanwhile.`,
      });
      let memories = 0;
      let relations = 0;
      try {
        for (let end = Math.min(size, branch.length); ; end = Math.min(end + size, branch.length)) {
          const prefix = branch.slice(0, end);
          const window = { window: end - Math.floor((end - 1) / size) * size };
          const fresh = (await db.chats.get(chatId)) ?? chat;
          memories += await runMemoryExtractionForChat(fresh, prefix, card, spicyFlag, false, window);
          relations += await runCharacterStateForChat(fresh, prefix, card, spicyFlag, false, window);
          if (end >= branch.length) break;
        }
        notify({
          type: 'success',
          title: 'Imported chat scanned',
          description: `${memories} ${memories === 1 ? 'memory' : 'memories'} saved, ${relations} relationship note${relations === 1 ? '' : 's'} updated.`,
        });
      } catch (err) {
        notify({
          type: 'error',
          title: 'Scan of the imported chat stopped',
          description: `${(err instanceof Error ? err.message : String(err)).replace(/\.\s*$/, '')}. ${memories} memories were saved before that; run the memory scan from the chat tools to continue.`,
        });
      }
    },
    [notify, runCharacterStateForChat, runMemoryExtractionForChat, settings]
  );

  // Location backdrops shown behind the chat.
  const [generatingBackgroundId, setGeneratingBackgroundId] = useState<string | null>(null);
  const generateLocationBackground = useCallback(
    async (location: WorldLocation, source: 'card' | 'chat', worldCard: StoryCard, chat: ChatSession, spicyFlag: boolean) => {
      setGeneratingBackgroundId(location.id);
      try {
        const profile = resolveActiveImageProfile(settings, spicyFlag, chat);
        const look = (location.visual_tags?.trim() || location.description.replace(/\s+/g, ' ').trim()).slice(0, 400);
        const style = worldCard.visual_tags.trim() ? `, ${worldCard.visual_tags.trim().slice(0, 200)}` : '';
        const prompt = `${location.name}: ${look}${style}. Wide establishing shot, scenery only, no people, no text, atmospheric lighting, detailed background art`;
        const backdrop = await slotRunner.runSlot<{ prompt: string; negativePrompt?: string }>(
          'backdrop.prompt',
          slotCtx(chat),
          {
            location: {
              name: location.name,
              description: location.description,
              visualTags: location.visual_tags?.trim() ?? '',
            },
            worldVisualTags: worldCard.visual_tags,
            imageBackend: profile.backend,
            tagBased: isTagBasedImageBackend(profile.backend),
          },
          () => Promise.resolve({ prompt }),
          (value) => value as { prompt: string; negativePrompt?: string },
        );
        const result = await generateImageWithProfile(profile, {
          prompt: backdrop.value.prompt,
          negativePromptOverride: backdrop.value.negativePrompt,
        });
        const blobId = await saveMediaBlob(result.blob);
        if (source === 'card') {
          const fresh = await db.cards.get(worldCard.id);
          if (fresh) {
            await db.cards.update(worldCard.id, {
              locations: (fresh.locations ?? []).map((l) => (l.id === location.id ? { ...l, background_blob_id: blobId } : l)),
            });
          }
        } else {
          const fresh = await db.chats.get(chat.id);
          if (fresh) {
            await db.chats.update(chat.id, {
              chat_locations: (fresh.chat_locations ?? []).map((l) =>
                l.id === location.id ? { ...l, background_blob_id: blobId } : l
              ),
            });
          }
        }
      } catch (err) {
        notify({
          type: 'error',
          title: `Backdrop for ${location.name} failed`,
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setGeneratingBackgroundId(null);
      }
    },
    [notify, settings, slotRunner]
  );

  /**
   * Consolidated maintenance: one utility call covering memory extraction, relations and
   * the rolling summary (Settings → Advanced toggle falls back to the separate runners).
   */
  const maintenanceRunningRef = useRef<Set<string>>(new Set());
  const runConsolidatedMaintenance = useCallback(
    async (
      chat: ChatSession,
      branch: ChatMessage[],
      card: StoryCard,
      spicyFlag: boolean,
      memDue: boolean,
      sumDue: boolean
    ) => {
      const { utility, ok } = utilityReady(spicyFlag, chat);
      if (!ok) return;
      if (maintenanceRunningRef.current.has(chat.id)) return;
      maintenanceRunningRef.current.add(chat.id);
      try {
        const freshChat = (await db.chats.get(chat.id)) ?? chat;
        const { scene, all: castCards } = resolveChatCast(card, freshChat);
        const persona =
          personas.find((p) => p.id === freshChat.persona_id) ?? activePersona;
        const windowSize = Math.max(
          memDue ? freshChat.memory_interval : 0,
          sumDue ? freshChat.summary_interval : 0,
          8
        );
        const window = branch.slice(-windowSize);
        const windowText = window.map((m) => m.content).join('\n');
        const recentTranscript = window
          .map((m) => `${speakerLabel(m, scene, freshChat)}: ${flattenSpeakerMarkers(m.content)}`)
          .join('\n\n');
        const existingMems = await db.memories.where('chat_id').equals(chat.id).toArray();
        const progressScene = (await db.cards.get(scene.id)) ?? scene;
        const relations = freshChat.npc_relations ?? {};
        // Characters of the chat always count; world NPCs only when they are around.
        const people: Array<{ key: string; name: string }> = castCards
          .filter((c) => c.type === 'character')
          .map((c) => ({ key: cardRelationKey(c.id), name: c.name }));
        if (scene.type === 'world') {
          const freshScene = (await db.cards.get(scene.id)) ?? scene;
          for (const r of getChatRoster(freshScene, freshChat)) {
            if (r.active || npcMentioned(r.npc.name, windowText)) {
              people.push({ key: r.npc.id, name: r.npc.name });
            }
          }
        }
        const result = await runMaintenanceScan({
          baseUrl: utility.baseUrl,
          apiKey: utility.apiKey,
          model: utility.model,
          maxOutputTokens: utility.maxOutputTokens,
          userName: persona.name,
          worldName: scene.name,
          people: people.map((p) => ({ name: p.name, previous: relations[p.key]?.note ?? '' })),
          existingMemories: existingMems.map((m) => `- ${m.content}`).join('\n'),
          previousProgress: progressScene.persona_progress?.[persona.id] ?? '',
          previousSummary: freshChat.rolling_summary,
          recentTranscript,
          summaryMaxWords: freshChat.summary_max_words,
        });
        const now = Date.now();
        if (result.memories.length > 0) {
          await db.memories.bulkPut(
            result.memories.map((d) => ({
              id: `mem-${crypto.randomUUID().slice(0, 10)}`,
              chat_id: chat.id,
              content: d.content,
              keywords: d.keywords,
              pinned: false,
              source: 'auto' as const,
              created_at: now,
              updated_at: now,
            }))
          );
          emitEvent('memories.changed', chat, { chatId: chat.id, added: result.memories.length });
        }
        const patch: Partial<ChatSession> = {};
        if (Object.keys(result.relations).length > 0) {
          patch.npc_relations = { ...relations };
          for (const [name, note] of Object.entries(result.relations)) {
            const person =
              people.find((p) => p.name.toLowerCase() === name.trim().toLowerCase()) ??
              people.find((p) => npcMentioned(p.name, name));
            if (person) patch.npc_relations[person.key] = { note, updated_at: now };
          }
        }
        if (memDue) patch.last_memory_msg_count = branch.length;
        if (sumDue) {
          patch.last_summary_msg_count = branch.length;
          patch.rolling_summary = result.summary || freshChat.rolling_summary;
          if (result.summary || result.progress) {
            patch.state_history = withStateSnapshot(
              freshChat.state_history ?? freshChat.summary_history,
              branch.length,
              now,
              { ...(result.summary ? { summary: result.summary } : {}), ...(result.progress ? { progress: result.progress } : {}) }
            );
          }
        }
        await db.chats.update(chat.id, patch);
        // The consolidated scan is always the built-in step (a slot provider would
        // have rerouted to the separate runners), so the summary is by nobody.
        if (sumDue && result.summary) {
          emitEvent('summary.updated', freshChat, { chatId: chat.id, by: null });
        }
        if (result.progress) {
          await db.cards.update(scene.id, {
            persona_progress: {
              ...(progressScene.persona_progress ?? {}),
              [persona.id]: result.progress,
            },
          });
        }
        if (result.memories.length > 0) {
          notify({
            type: 'success',
            title: `Auto-scan saved ${result.memories.length} new ${
              result.memories.length === 1 ? 'memory' : 'memories'
            }`,
          });
        }
      } catch (err) {
        // Mark the windows as scanned either way so a broken utility model doesn't retry every turn.
        const patch: Partial<ChatSession> = {};
        if (memDue) patch.last_memory_msg_count = branch.length;
        if (sumDue) patch.last_summary_msg_count = branch.length;
        await db.chats.update(chat.id, patch);
        notify({
          type: 'warning',
          title: 'Automatic maintenance scan failed',
          description: err instanceof Error ? err.message : String(err),
        });
      } finally {
        maintenanceRunningRef.current.delete(chat.id);
      }
    },
    [activePersona, notify, personas, resolveChatCast, speakerLabel, utilityReady]
  );

  /** Run the automatic memory scan / summary if their message intervals have elapsed. */
  const runAutoMaintenance = useCallback(
    (chat: ChatSession, branch: ChatMessage[], card: StoryCard, spicyFlag: boolean) => {
      const len = branch.length;
      // A counter larger than the branch means the user switched branches; restart the count.
      const memBase = chat.last_memory_msg_count > len ? 0 : chat.last_memory_msg_count;
      const sumBase = chat.last_summary_msg_count > len ? 0 : chat.last_summary_msg_count;
      const memDue = chat.memory_interval > 0 && len - memBase >= chat.memory_interval;
      const sumDue = chat.summary_interval > 0 && len - sumBase >= chat.summary_interval;
      if (!memDue && !sumDue) return;
      // A slot provider takes over its own step: run the separate runners even when
      // consolidated maintenance is on, so each part comes from its own provider.
      const slotTaken =
        slotProvider('summary', chat) !== null ||
        slotProvider('memory.extract', chat) !== null ||
        slotProvider('relations', chat) !== null;
      if (settings.advanced.consolidate_maintenance !== false && !slotTaken) {
        void runConsolidatedMaintenance(chat, branch, card, spicyFlag, memDue, sumDue);
        return;
      }
      if (memDue) {
        void runMemoryExtractionForChat(chat, branch, card, spicyFlag, false);
        void runCharacterStateForChat(chat, branch, card, spicyFlag, false);
      }
      if (sumDue) {
        void runRollingSummaryForChat(chat, branch, card, spicyFlag, false);
      }
    },
    [
      runMemoryExtractionForChat,
      runRollingSummaryForChat,
      runCharacterStateForChat,
      runConsolidatedMaintenance,
      settings.advanced.consolidate_maintenance,
    ]
  );

  /** Move NPCs in or out of the scene after a world reply. Returns the updated chat. */
  const applyScenePresence = async (
    worldCard: StoryCard,
    chat: ChatSession,
    branch: ChatMessage[]
  ): Promise<ChatSession> => {
    const fresh = (await db.cards.get(worldCard.id)) ?? worldCard;
    const roster = getChatRoster(fresh, chat);
    const recentText = branch
      .slice(-4)
      .map((m) => `${speakerLabel(m, fresh, chat)}: ${flattenSpeakerMarkers(m.content)}`)
      .join('\n\n');
    const presence = await slotRunner.runSlot(
      'presence',
      slotCtx(chat),
      {
        roster: roster.map((r) => ({ id: r.npc.id, name: r.npc.name, active: r.active, source: r.source })),
        recentText,
      },
      () => Promise.resolve(computeScenePresence(roster, branch)),
      (v) =>
        (v as Array<{ id: string; active: boolean }>).flatMap((c) => {
          const entry = roster.find((r) => r.npc.id === c.id);
          return entry ? [{ id: c.id, source: entry.source, active: c.active }] : [];
        }),
    );
    const changes = presence.value;
    if (changes.length === 0) return chat;
    const overrides = { ...(chat.npc_scene_overrides ?? {}) };
    const chatChanges = new Map<string, boolean>();
    for (const c of changes) {
      if (c.source === 'card') overrides[c.id] = c.active;
      else chatChanges.set(c.id, c.active);
    }
    const patch: Partial<ChatSession> = {
      npc_scene_overrides: overrides,
      chat_npcs: (chat.chat_npcs ?? []).map((n) =>
        chatChanges.has(n.id) ? { ...n, active_in_scene: chatChanges.get(n.id)! } : n
      ),
    };
    await db.chats.update(chat.id, patch);
    return { ...chat, ...patch };
  };

  // Core assistant streaming pipeline (used for both Send and Regenerate)
  /**
   * World chats: find named people and places in a reply that the chat doesn't know yet, and add
   * them. Runs after every reply (quietly) and from a message's menu (manual: always asks the model
   * and reports what it found).
   */
  const scanMessageForNewEntries = async (
    messageId: string,
    opts: { manual: boolean; extraCandidates?: string[] }
  ): Promise<void> => {
    const message = await db.messages.get(messageId);
    const chat = message ? await db.chats.get(message.chat_id) : undefined;
    const card = chat ? await db.cards.get(chat.card_id) : undefined;
    if (!message || !chat || !card || card.type !== 'world') return;
    const spicyFlag = isEffectiveSpicyMode(settings, chat);
    const { utility, ok } = utilityReady(spicyFlag, chat);
    const discoveryProvider = slotProvider('discovery', chat);
    if (!ok && !discoveryProvider) {
      if (opts.manual) {
        notify({ type: 'warning', title: 'API key required', description: 'Scanning needs a text model with an API key (Settings → Providers).' });
      }
      return;
    }
    if (opts.manual) {
      notify({ type: 'info', title: 'Scanning message…', description: 'Looking for characters and places the chat is missing.' });
    }
    const persona =
      personas.find((p) => p.id === chat.persona_id) ?? personas.find((p) => p.id === settings.default_persona_id) ?? activePersona;
    const content = message.content;
    try {
      const roster = getChatRoster(card, chat);
      const places = getChatLocations(card, chat).map((l) => l.location.name);
      const knownNames = [...roster.map((r) => r.npc.name), ...places, card.name, persona.name];
      // People with their own [Name] section but no cast entry: always added (the model only describes them).
      const speakers = [
        ...new Set([
          ...(opts.extraCandidates ?? []),
          ...unannouncedSpeakers(content, { personaName: persona.name, announced: [] }),
        ]),
      ].filter((name) => !findKnownNpc(name, roster));
      const candidates = [...new Set([...speakers, ...unknownNameCandidates(content, knownNames)])];
      // The automatic built-in pass skips the model call when no unfamiliar name turns up.
      // A discovery provider gets the call instead, even with an empty candidate list.
      if (!opts.manual && candidates.length === 0 && !discoveryProvider) return;
      const parent = opts.manual && message.parent_id ? await db.messages.get(message.parent_id) : undefined;
      const slotInput = {
        reply: content,
        context: parent ? parent.content.slice(-1500) : undefined,
        knownNames: roster.map((r) => r.npc.name),
        knownPlaces: places,
        personaName: persona.name,
        candidates,
        speakers,
      };
      const builtin = async (): Promise<Awaited<ReturnType<typeof scanForNewEntries>>> => {
        if (!ok) {
          if (opts.manual) throw new Error('Scanning needs a text model with an API key.');
          return { npcs: withSpeakers([], speakers), places: [] };
        }
        // If the model call fails, the [Name] speakers still join (without a description).
        return scanForNewEntries({ ...utility, ...slotInput }).catch((err) => {
          if (speakers.length === 0) throw err;
          console.warn('NPC scan failed; adding the speakers without a description', err);
          return { npcs: withSpeakers([], speakers), places: [] };
        });
      };
      const discovered = await slotRunner.runSlot<Awaited<ReturnType<typeof scanForNewEntries>>>(
        'discovery',
        slotCtx(chat),
        slotInput,
        builtin,
        (v) => v as Awaited<ReturnType<typeof scanForNewEntries>>,
        { reply: content, speakers },
      );
      const found = discovered.value;

      const latest = (await db.chats.get(chat.id)) ?? chat;
      const latestRoster = getChatRoster(card, latest);
      const latestPlaces = getChatLocations(card, latest);
      const added: WorldNpc[] = [];
      for (const npc of found.npcs) {
        if (findKnownNpc(npc.name, [...latestRoster, ...added.map((n) => ({ npc: n, source: 'chat' as const, active: true }))])) continue;
        added.push({
          id: `npc-${crypto.randomUUID().slice(0, 8)}`,
          name: npc.name,
          short_description: npc.desc,
          visual_tags: npc.visual,
          active_in_scene: true,
          created_at: Date.now(),
        });
      }
      const addedPlaces: WorldLocation[] = [];
      for (const place of found.places) {
        const known = [...latestPlaces, ...addedPlaces.map((l) => ({ location: l }))];
        if (findLocationByName(place.name, known)) continue;
        addedPlaces.push({ id: `loc-${crypto.randomUUID().slice(0, 8)}`, name: place.name, description: place.desc, created_at: Date.now() });
      }

      if (added.length === 0 && addedPlaces.length === 0) {
        if (opts.manual) notify({ type: 'info', title: 'Nothing new found', description: 'Everyone and everywhere named in this message is already in the chat.' });
        return;
      }
      const chatPatch: Partial<ChatSession> = {};
      if (added.length > 0) chatPatch.chat_npcs = [...(latest.chat_npcs ?? []), ...added];
      if (addedPlaces.length > 0) chatPatch.chat_locations = [...(latest.chat_locations ?? []), ...addedPlaces];
      await db.chats.update(chat.id, chatPatch);
      const msgNow = await db.messages.get(messageId);
      if (msgNow) {
        await db.messages.update(messageId, {
          ...(added.length > 0 ? { spawned_npc_names: [...(msgNow.spawned_npc_names ?? []), ...added.map((n) => n.name)] } : {}),
          ...(addedPlaces.length > 0
            ? { spawned_location_names: [...(msgNow.spawned_location_names ?? []), ...addedPlaces.map((l) => l.name)] }
            : {}),
        });
      }
      const parts = [
        added.length > 0 ? `Characters: ${added.map((n) => n.name).join(', ')}` : '',
        addedPlaces.length > 0 ? `Places: ${addedPlaces.map((l) => l.name).join(', ')}` : '',
      ].filter(Boolean);
      notify({ type: 'success', title: 'Added to this chat', description: parts.join(' · ') });
      if (settings.auto_portrait_on_npc_spawn) {
        for (const npc of added) {
          void generatePortraitForNpc({ source: 'chat', chatId: chat.id }, npc, spicyFlag, { ...latest, ...chatPatch }, card);
        }
      }
    } catch (err) {
      if (opts.manual) {
        notify({ type: 'error', title: 'Scan failed', description: err instanceof Error ? err.message : String(err) });
      } else {
        console.warn('NPC scan failed', err);
      }
    }
  };

  const streamAssistantTurn = async (
    chat: ChatSession,
    primaryCard: StoryCard,
    historyBranch: ChatMessage[],
    parentMessageId: string | null,
    opts: {
      respondAs?: string;
      regenReason?: string;
      continueScene?: boolean;
      direction?: string;
      /** Write my own opening: the user's description of the start; written by the card-creation model. */
      opening?: string;
      /** Retry in place: reuse this message id instead of creating a sibling. */
      reuseMessageId?: string;
    } = {}
  ) => {
    const { scene: card, group: groupCards, all: castCards } = resolveChatCast(primaryCard, chat);
    const spicyFlag = isEffectiveSpicyMode(settings, chat);
    const active = resolveActiveTextProvider(settings, spicyFlag, chat);
    const { sampling, spicyAppendix: appendix, savedModel } = active;
    let provider = active.provider;
    let omitSampling = savedModel?.omit_sampling_params === true;
    const opening = opts.opening?.trim() || undefined;
    if (opening) {
      // Openings come from the card-creation model (usually the best writer), not the chat model.
      const writer = resolveTaskTextModel(settings, 'creation', spicyFlag, chat);
      provider = { ...provider, base_url: writer.baseUrl, api_key: writer.apiKey, model: writer.model };
      omitSampling = findSavedTextModel(settings, settings.task_models?.creation)?.omit_sampling_params === true;
    }

    const isLocal =
      provider.base_url.includes('127.0.0.1') || provider.base_url.includes('localhost');
    if (!provider.api_key.trim() && !isLocal) {
      notify({
        type: 'error',
        title: spicyFlag ? 'Spicy Text API Key Missing' : 'Text Provider API Key Missing',
        description:
          'Open Settings and paste your BYOK API key (or switch to Custom for local Ollama / LM Studio).',
      });
      return;
    }

    const now = Date.now();
    const assistantMsgId = opts.reuseMessageId ?? `msg-${crypto.randomUUID().slice(0, 10)}`;
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      chat_id: chat.id,
      parent_id: parentMessageId,
      role: 'assistant',
      content: '',
      created_at: now,
      updated_at: now,
      model_used: provider.model,
      regen_note: opts.regenReason?.trim() || undefined,
      respond_as: opts.respondAs || undefined,
      director_note: opts.direction?.trim() || undefined,
      opening_note: opening,
    };

    const nextActiveChildren = {
      ...chat.active_children,
      [parentMessageId ?? ROOT_PARENT_KEY]: assistantMsgId,
    };

    await db.messages.put(assistantMsg);
    await db.chats.update(chat.id, {
      active_children: nextActiveChildren,
      active_leaf_id: assistantMsgId,
      updated_at: now,
    });

    const memories = await db.memories.where('chat_id').equals(chat.id).toArray();
    const freshBooks = await db.lorebooks.toArray();
    const extraLore = collectExtraLore(castCards, chat, freshBooks);
    const [
      { memorySimilarity, memoryRecallOverride },
      { loreMatchOverride, addonBlocks },
    ] = await Promise.all([
      recallForTurn(chat, memories, historyBranch),
      addonPromptInputs(chat, card, groupCards, extraLore, historyBranch),
    ]);
    let pickedSpeaker: string | null = null;
    let speakerBy: string | undefined;
    const speakerCast =
      card.type === 'world'
        ? getChatRoster(card, chat)
            .filter((entry) => entry.active)
            .map((entry) => ({ name: entry.npc.name, active: true }))
        : groupCards.length > 0
          ? castCards
              .filter((entry) => entry.type === 'character')
              .map((entry) => ({ name: entry.name, active: true }))
          : [];
    if (
      !opts.respondAs?.trim() &&
      !opening &&
      !opts.continueScene &&
      speakerCast.length > 0 &&
      slotProvider('speaker.pick', chat)
    ) {
      const picked = await slotRunner.runSlot<string | null>(
        'speaker.pick',
        slotCtx(chat),
        {
          cast: speakerCast,
          recentText: historyBranch
            .slice(-4)
            .map((m) => `${speakerLabel(m, card, chat)}: ${flattenSpeakerMarkers(m.content)}`)
            .join('\n\n'),
          personaName: activePersona.name,
          location:
            getChatLocations(card, chat).find((entry) => entry.location.id === chat.current_location_id)
              ?.location.name ?? null,
          direction: opts.direction?.trim() || null,
        },
        () => Promise.resolve(null),
        (value) => value as string | null,
        { cast: speakerCast },
      );
      pickedSpeaker = picked.value;
      speakerBy = picked.value && picked.by ? picked.by.id : undefined;
    }
    const assembled = assemblePromptMessages({
      memorySimilarity,
      memoryRecallOverride,
      loreMatchOverride,
      addonBlocks,
      card,
      chat,
      branchMessages: historyBranch,
      memories,
      persona: activePersona,
      contextBudget: sampling.context_budget,
      maxTokens: sampling.max_tokens,
      spicyAppendix: spicyFlag ? appendix : '',
      advanced: settings.advanced,
      extraLore,
      allowSceneImages: settings.advanced.ai_scene_visualization,
      groupCards,
      respondAs: pickedSpeaker ?? opts.respondAs,
      regenReason: opts.regenReason,
      continueScene: opts.continueScene,
      direction: opts.direction,
      opening,
    });
    const finalPrompt = await finalPromptForTurn(chat, provider.model, assembled.messages, spicyFlag);
    const requestMessages = finalPrompt.messages;
    const promptBy = finalPrompt.by;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsStreaming(true);
    setStreamingMessageId(assistantMsgId);

    let lastPersist = 0;
    let finalRaw = '';
    let reasoning = '';
    let usage: ChatMessage['usage'];
    // The app's formatting rules apply (no card takeover): a reply wrapped in asterisks
    // throughout is narration in the wrong style, not one long thought. Declared here so
    // the story-time rejection path in the catch block can use it too.
    const appFormatting =
      !(card.custom_prompts && (card.type === 'world' || groupCards.length === 0)) &&
      Boolean(settings.advanced.formatting_rules.trim()) &&
      (card.message_style ?? 'prose') === 'prose';
    const houseStyleFix = (text: string) => (appFormatting ? unwrapAsteriskNarration(text) : text);
    recordSentPrompt({
      messageId: assistantMsgId,
      model: provider.model,
      host: (() => { try { return new URL(provider.base_url).host; } catch { return provider.base_url; } })(),
      sentAt: Date.now(),
      params: { ...sampling },
      messages: requestMessages,
    });

    try {
      finalRaw = await streamChatCompletion({
        baseUrl: provider.base_url,
        apiKey: provider.api_key,
        model: provider.model,
        messages: requestMessages,
        sampling,
        omitSampling,
        signal: controller.signal,
        onToken: (_delta, fullText) => {
          finalRaw = fullText;
          const t = Date.now();
          if (t - lastPersist > 70) {
            lastPersist = t;
            db.messages.update(assistantMsgId, { content: fullText, updated_at: t });
          }
        },
        onUsage: (u) => {
          usage = u;
        },
        onReasoning: (full) => {
          reasoning = full;
          const t = Date.now();
          if (t - lastPersist > 70) {
            lastPersist = t;
            db.messages.update(assistantMsgId, { reasoning: full, updated_at: t });
          }
        },
      });

      const { cleanContent, spawnedNpcs, spawnedLocations, sceneImagePrompt, threadsOpened, threadsResolved, threadsDropped, movedTo, malformedTags, planStepDone, storyTime: taggedStoryTime } =
        parseStructuredTags(finalRaw);
      if (malformedTags.length > 0) {
        const what: Record<string, string> = {
          scene_image: 'scene picture',
          new_npc: 'new character',
          new_location: 'new location',
          move_to: 'scene move',
          thread_open: 'story thread',
          thread_resolve: 'resolved thread',
          thread_drop: 'dropped thread',
          plan_step_done: 'story plan step',
        };
        notify({
          type: 'warning',
          title: 'A tag in this reply was malformed',
          description: `Couldn't read the ${malformedTags.map((t) => what[t] ?? t).join(', ')} tag, so it was skipped. Fix it with Edit, or regenerate.`,
        });
      }
      // In-story time: take the reply's own <story_time/> when it is readable and plausible. When it is
      // missing, backwards or a big unexplained jump, a short separate call reads the reply and sets the
      // clock (the reply itself is kept: regenerating it would resend the whole context).
      const tracking = chat.story_time_enabled !== false;
      // An opening starts the clock: whatever time it gives is taken as the start.
      const baseStoryTime = opening ? null : (chat.current_story_time ?? null);
      const builtinClock = async (): Promise<StoryTime | null> => {
        if (!shouldCheckStoryClock(baseStoryTime, taggedStoryTime, cleanContent)) return taggedStoryTime;
        const prev = baseStoryTime ?? taggedStoryTime;
        if (!prev) return null; // No clock yet and no readable tag: nothing to go on.
        try {
          const { utility, ok } = utilityReady(spicyFlag, chat);
          const model = ok
            ? utility
            : { baseUrl: provider.base_url, apiKey: provider.api_key, model: provider.model };
          const answer = await completeText({
            ...model,
            messages: storyClockPrompt(prev, taggedStoryTime, cleanContent),
            temperature: 0.1,
            maxTokens: 300,
            reasoningEffort: 'low',
            timeoutMs: 30000,
          });
          return storyTimeFromCheck(prev, answer, cleanContent);
        } catch {
          return advanceStoryTime(prev, STORY_TIME_FALLBACK_MINUTES);
        }
      };
      let storyTime = taggedStoryTime;
      let storyTimeBy: string | undefined;
      if (tracking) {
        const clock = await slotRunner.runSlot<StoryTime | null>(
          'clock',
          slotCtx(chat),
          {
            previousTime: baseStoryTime,
            taggedTime: taggedStoryTime,
            reply: cleanContent,
            opening: Boolean(opening),
          },
          builtinClock,
          (v) => v as StoryTime | null,
        );
        storyTime = clock.value;
        storyTimeBy = clock.by?.id;
      }
      const spawnedNames: string[] = [];
      const spawnedLocationNames: string[] = [];
      let freshChat = (await db.chats.get(chat.id)) ?? chat;
      // Characters the model gave a [Name] section but never announced with <new_npc>.
      const npcScanModel = card.type === 'world' ? utilityReady(spicyFlag, chat) : null;
      const discoveryProvider = card.type === 'world' ? slotProvider('discovery', freshChat) : null;
      const rosterCard = card.type === 'world' ? ((await db.cards.get(card.id)) ?? card) : card;
      const silentSpeakers =
        card.type === 'world'
          ? unannouncedSpeakers(cleanContent, {
              personaName: activePersona.name,
              announced: spawnedNpcs.map((n) => n.name),
            }).filter((name) => !findKnownNpc(name, getChatRoster(rosterCard, freshChat)))
          : [];
      // Without a utility model or discovery provider they join right away (no description).
      if (silentSpeakers.length > 0 && !npcScanModel?.ok && !discoveryProvider) {
        for (const name of silentSpeakers) spawnedNpcs.push({ name, desc: '', visual: '' });
      }
      let movedToKnown: string | null = null;

      // World Mode: AI-introduced NPCs and locations belong to this chat, never to the card.
      if (card.type === 'world' && (spawnedNpcs.length > 0 || spawnedLocations.length > 0)) {
        const freshCard = (await db.cards.get(card.id)) ?? card;
        const roster = getChatRoster(freshCard, freshChat);
        const newNpcEntries: WorldNpc[] = [];
        // Known NPCs the model announced again (often card NPCs on first appearance): bring them on stage.
        const sceneOverrides: Record<string, boolean> = { ...(freshChat.npc_scene_overrides ?? {}) };
        const reactivatedChatNpcIds = new Set<string>();
        for (const spawned of spawnedNpcs) {
          const known = findKnownNpc(spawned.name, [
            ...roster,
            ...newNpcEntries.map((npc) => ({ npc, source: 'chat' as const, active: true })),
          ]);
          if (known) {
            if (!known.active) {
              if (known.source === 'card') sceneOverrides[known.npc.id] = true;
              else reactivatedChatNpcIds.add(known.npc.id);
            }
            continue;
          }
          newNpcEntries.push({
            id: `npc-${crypto.randomUUID().slice(0, 8)}`,
            name: spawned.name,
            short_description: spawned.desc,
            visual_tags: spawned.visual,
            active_in_scene: true,
            created_at: Date.now(),
          });
          spawnedNames.push(spawned.name);
        }

        const newLocations: WorldLocation[] = [];
        for (const loc of spawnedLocations) {
          // A "new" place the world already has is a move there.
          const existing = findLocationByName(loc.name, [
            ...getChatLocations(freshCard, freshChat),
            ...newLocations.map((location) => ({ location })),
          ]);
          if (existing) {
            movedToKnown = existing.location.name;
            continue;
          }
          newLocations.push({
            id: `loc-${crypto.randomUUID().slice(0, 8)}`,
            name: loc.name,
            description: loc.desc,
            created_at: Date.now(),
          });
          spawnedLocationNames.push(loc.name);
        }

        const overridesChanged =
          JSON.stringify(sceneOverrides) !== JSON.stringify(freshChat.npc_scene_overrides ?? {});
        if (newNpcEntries.length > 0 || newLocations.length > 0 || overridesChanged || reactivatedChatNpcIds.size > 0) {
          const patch: Partial<ChatSession> = {
            chat_npcs: [
              ...(freshChat.chat_npcs ?? []).map((n) =>
                reactivatedChatNpcIds.has(n.id) ? { ...n, active_in_scene: true } : n
              ),
              ...newNpcEntries,
            ],
            chat_locations: [...(freshChat.chat_locations ?? []), ...newLocations],
            npc_scene_overrides: sceneOverrides,
          };
          if (newLocations.length > 0) {
            patch.current_location_id = newLocations[newLocations.length - 1].id;
          }
          await db.chats.update(chat.id, patch);
          freshChat = { ...freshChat, ...patch };

          if (newNpcEntries.length > 0) {
            notify({
              type: 'success',
              title: `New NPC${newNpcEntries.length > 1 ? 's' : ''} joined this chat`,
              description: newNpcEntries.map((n) => n.name).join(', '),
            });
            if (settings.auto_portrait_on_npc_spawn) {
              for (const npc of newNpcEntries) {
                void generatePortraitForNpc({ source: 'chat', chatId: chat.id }, npc, spicyFlag, freshChat, freshCard);
              }
            }
          }
          if (newLocations.length > 0) {
            notify({
              type: 'info',
              // No names here: they would spoil the story. The message's "Story notes" has them.
              title: newLocations.length > 1 ? 'New places discovered' : 'New place discovered',
            });
          }
        }
      }

      const finalizedMsg: ChatMessage = {
        ...assistantMsg,
        content: houseStyleFix(cleanContent) || '(Empty response)',
        reasoning: reasoning.trim() || undefined,
        usage,
        story_time: tracking ? (storyTime ?? undefined) : undefined,
        story_time_corrected:
          tracking && storyTime && taggedStoryTime && !sameStoryTime(taggedStoryTime, storyTime) && !opening
            ? true
            : undefined,
        story_time_by: tracking && storyTime ? storyTimeBy : undefined,
        speaker_by: speakerBy,
        prompt_by: promptBy,
        spawned_npc_names: spawnedNames.length > 0 ? spawnedNames : undefined,
        spawned_location_names: spawnedLocationNames.length > 0 ? spawnedLocationNames : undefined,
        updated_at: Date.now(),
      };
      // Story plan: the reply finished the current step.
      const plan = chat.story_plan;
      const planBefore = plan ? planProgress(plan, historyBranch) : null;
      const planPushed = Boolean(
        plan && planBefore && chat.plan_push?.plan_id === plan.id && chat.plan_push.step === planBefore.current
      );
      if (plan && planBefore && !planBefore.done) {
        const stepIndex = planBefore.current;
        const planCheck = await slotRunner.runSlot<boolean>(
          'storyPlan.check',
          slotCtx(chat),
          {
            plan,
            stepIndex,
            step: plan.steps[stepIndex],
            reply: cleanContent,
            storyTime: tracking ? storyTime : null,
            tagSaysDone: planStepDone,
            pushed: planPushed,
          },
          () =>
            Promise.resolve(
              shouldAdvancePlanStep(
                planStepDone,
                acceptStepDone(plan, planBefore, tracking ? storyTime : null, tracking, planPushed),
              ),
            ),
          (v) => v as boolean,
        );
        if (planCheck.value) {
          finalizedMsg.plan_advance = { plan_id: plan.id, steps: 1 };
        }
      }
      // "Bring this step to its end" applies to one reply.
      if (chat.plan_push) {
        await db.chats.update(chat.id, { plan_push: undefined });
        freshChat = { ...freshChat, plan_push: undefined };
      }
      await db.messages.put(finalizedMsg);
      if (plan && planBefore && finalizedMsg.plan_advance) {
        const nextIndex = planBefore.current + 1;
        notify(
          nextIndex >= plan.steps.length
            ? { type: 'success', title: 'Story arc complete', description: 'Every step of the story plan has happened.' }
            : { type: 'info', title: `Story plan: step ${nextIndex + 1} of ${plan.steps.length} begins`, description: 'See the Story tab.' }
        );
      }
      if (tracking && storyTime) {
        await db.chats.update(chat.id, { current_story_time: storyTime });
        freshChat = { ...freshChat, current_story_time: storyTime };
      }
      // A custom opening of a world chat decides who is on stage, as a card greeting does.
      if (opening && card.type === 'world' && card.npcs.length > 0) {
        const presence = openingScenePresence(card.npcs, finalizedMsg.content);
        await db.chats.update(chat.id, { npc_scene_overrides: presence });
        freshChat = { ...freshChat, npc_scene_overrides: presence };
      }

      // World Mode: catch characters and places the model introduced without a tag, in the background.
      if (card.type === 'world' && (npcScanModel?.ok || discoveryProvider)) {
        void scanMessageForNewEntries(finalizedMsg.id, { manual: false, extraCandidates: silentSpeakers });
      }

      // Banned words/phrases: rewrite only the offending sentences (or just mark them), in the background.
      const bannedEntries = parseBannedList(settings.advanced.banned_phrases);
      let bannedPhraseRewrite: Promise<string | null> = Promise.resolve(finalizedMsg.content);
      if (bannedEntries.length > 0 && findBannedHits(finalizedMsg.content, bannedEntries).length > 0) {
        bannedPhraseRewrite = (async () => {
          const original = finalizedMsg.content;
          const mode = settings.advanced.banned_mode ?? 'fix';
          let remaining: string[] = [];
          try {
            const { utility, ok } = utilityReady(spicyFlag, chat);
            const model = ok
              ? utility
              : { baseUrl: provider.base_url, apiKey: provider.api_key, model: provider.model };
            const result = await enforceBannedPhrases({
              text: original,
              entries: bannedEntries,
              mode,
              complete: (messages) =>
                completeText({ ...model, messages, temperature: 0.4, maxTokens: 2000 }),
            });
            remaining = result.remaining;
            const current = await db.messages.get(finalizedMsg.id);
            // The user may have edited, swiped or deleted the reply meanwhile: leave it alone then.
            if (!current || current.content !== original) return null;
            await db.messages.update(finalizedMsg.id, {
              content: result.text,
              banned_hits: remaining.length > 0 ? remaining : undefined,
              updated_at: Date.now(),
            });
            if (result.fixed > 0) {
              notify({
                type: remaining.length > 0 ? 'warning' : 'info',
                title: remaining.length > 0 ? 'Some banned phrases are left' : 'Banned phrases rewritten',
                description: `${result.fixed} sentence${result.fixed > 1 ? 's' : ''} changed.`,
              });
            }
            return result.text;
          } catch (err) {
            const current = await db.messages.get(finalizedMsg.id);
            let failedText: string | null = null;
            if (current && current.content === original) {
              const hits = [...new Set(findBannedHits(original, bannedEntries).map((h) => h.match.toLowerCase()))];
              await db.messages.update(finalizedMsg.id, { banned_hits: hits });
              failedText = original;
            }
            notify({
              type: 'warning',
              title: 'Could not rewrite banned phrases',
              description: err instanceof Error ? err.message : String(err),
            });
            return failedText;
          }
        })();
      }

      // Reply polish is also background work. Wait for the banned-phrase pass so
      // the chain sees its result, then guard both the text and the active branch.
      if (!opening) {
        void bannedPhraseRewrite
          .then(async (expectedText) => {
            if (expectedText === null) return;
            const beforePolish = await db.messages.get(finalizedMsg.id);
            if (!beforePolish || beforePolish.content !== expectedText) return;
            const currentChat = await db.chats.get(chat.id);
            if (!currentChat || currentChat.active_leaf_id !== finalizedMsg.id) return;
            const polished = await slotRunner.runChainSlot<string>(
              'reply.post',
              slotCtx(freshChat),
              {
                text: expectedText,
                speaker: pickedSpeaker ?? opts.respondAs ?? null,
                chatId: chat.id,
                recentText: historyBranch
                  .slice(-4)
                  .map((m) => `${speakerLabel(m, card, chat)}: ${flattenSpeakerMarkers(m.content)}`)
                  .join('\n\n'),
                personaName: activePersona.name,
              },
              'text',
              (value) => value as string,
              { original: expectedText },
            );
            if (polished.by.length === 0 || polished.value === expectedText) return;
            const current = await db.messages.get(finalizedMsg.id);
            // Reuse the banned-phrase guard: a late result must not overwrite an edit.
            if (!current || current.content !== expectedText) return;
            const latestChat = await db.chats.get(chat.id);
            if (!latestChat || latestChat.active_leaf_id !== finalizedMsg.id) return;
            await db.messages.update(finalizedMsg.id, {
              content: polished.value,
              pre_polish_content: expectedText,
              polished_by: polished.by,
              updated_at: Date.now(),
            });
          })
          .catch((err) => console.warn('Reply polish failed', err));
      }

      const newBranch = [...historyBranch, finalizedMsg];

      // Story threads: plot hooks the reply opened, advanced or settled.
      // Every reply also tidies up: long-untouched threads fade, and the open-thread limit holds.
      const threadLimit = threadLimits(freshChat).maxOpen;
      const before = freshChat.threads ?? [];
      const hasThreadTags = threadsOpened.length > 0 || threadsResolved.length > 0 || threadsDropped.length > 0;
      const threadNow = Date.now();
      const makeThreadId = () => `thr-${crypto.randomUUID().slice(0, 8)}`;
      const threadResult = await slotRunner.runSlot<StoryThread[]>(
        'threads',
        slotCtx(freshChat),
        {
          threads: before,
          opened: threadsOpened,
          resolved: threadsResolved,
          dropped: threadsDropped,
          reply: cleanContent,
          branchLength: newBranch.length,
          maxOpen: threadLimit,
        },
        () =>
          Promise.resolve(
            hasThreadTags
              ? applyThreadTags(
                  before,
                  threadsOpened,
                  threadsResolved,
                  newBranch.length,
                  threadNow,
                  makeThreadId,
                  threadsDropped,
                  threadLimit,
                )
              : tidyThreads(before, newBranch.length, threadLimit, threadNow),
          ),
        (v) => v as StoryThread[],
        {
          threads: before,
          branchLength: newBranch.length,
          maxOpen: threadLimit,
          now: threadNow,
          makeId: makeThreadId,
        },
      );
      let threads = threadResult.value;
      const threadProviderId = threadResult.by?.id;
      if (threadProviderId) {
        threads = threads.map((t) =>
          !before.some((b) => b.id === t.id) ? { ...t, by_addon: threadProviderId } : t,
        );
      }
      if (hasThreadTags || threads !== before) {
        await db.chats.update(chat.id, { threads });
        freshChat = { ...freshChat, threads };
      }
      if (hasThreadTags) {
        const added = threads.filter((t) => !before.some((b) => b.id === t.id));
        const settled = threads.filter(
          (t) => t.status === 'resolved' && before.some((b) => b.id === t.id && b.status !== 'resolved')
        );
        if (added.length > 0) {
          notify({
            type: 'info',
            title: added.length > 1 ? 'New story threads' : 'New story thread',
            description: added.map((t) => t.title).join(', '),
          });
        }
        if (settled.length > 0) {
          notify({
            type: 'success',
            title: settled.length > 1 ? 'Story threads resolved' : 'Story thread resolved',
            description: settled.map((t) => t.title).join(', '),
          });
        }
        if (added.length > 0 || settled.length > 0) {
          await db.messages.update(finalizedMsg.id, {
            threads_opened: added.length > 0 ? added.map((t) => t.title) : undefined,
            threads_resolved: settled.length > 0 ? settled.map((t) => t.title) : undefined,
          });
        }
      }

      // Worlds: the scene moved to a known place.
      const moveTarget = movedTo ?? movedToKnown;
      if (card.type === 'world' && moveTarget) {
        const freshCard = (await db.cards.get(card.id)) ?? card;
        let target = findLocationByName(moveTarget, getChatLocations(freshCard, freshChat));
        if (!target && movedTo) {
          // <move_to> named a place the world doesn't have yet: add it.
          const created: WorldLocation = {
            id: `loc-${crypto.randomUUID().slice(0, 8)}`,
            name: movedTo.trim(),
            description: '',
            created_at: Date.now(),
          };
          const chatLocations = [...(freshChat.chat_locations ?? []), created];
          await db.chats.update(chat.id, { chat_locations: chatLocations });
          freshChat = { ...freshChat, chat_locations: chatLocations };
          target = { location: created, source: 'chat' };
        }
        if (target && target.location.id !== freshChat.current_location_id) {
          await db.chats.update(chat.id, { current_location_id: target.location.id });
          await db.messages.update(finalizedMsg.id, { moved_to: target.location.name });
          notify({ type: 'info', title: 'Scene moved', description: target.location.name });
          freshChat = { ...freshChat, current_location_id: target.location.id };
        }
      }

      // Backdrop for the place the scene is in, generated once when auto backgrounds are on.
      if (card.type === 'world' && settings.advanced.show_backdrops !== false && settings.advanced.auto_backdrops && freshChat.current_location_id) {
        const freshCard = (await db.cards.get(card.id)) ?? card;
        const here = getChatLocations(freshCard, freshChat).find((l) => l.location.id === freshChat.current_location_id);
        if (here && !here.location.background_blob_id) {
          void generateLocationBackground(here.location, here.source, freshCard, freshChat, spicyFlag);
        }
      }

      // World chats: keep track of who is actually in the scene, so people elsewhere stay there.
      if (card.type === 'world') {
        freshChat = await applyScenePresence(card, freshChat, newBranch);
      }

      // Extension event: the assistant reply is done. Every send/regenerate/continue
      // path shares streamAssistantTurn, so this one spot covers them all.
      emitEvent('reply.finished', freshChat, { chatId: chat.id, messageId: finalizedMsg.id });
      runAutoMaintenance(freshChat, newBranch, card, spicyFlag);

      // Scene images: fixed cadence (per chat) and/or AI-directed (opt-in in Advanced settings).
      const assistantCount = newBranch.filter((m) => m.role === 'assistant').length;
      let repliesSinceImage = 0;
      for (let i = historyBranch.length - 1; i >= 0; i -= 1) {
        if (historyBranch[i].scene_image) break;
        if (historyBranch[i].role === 'assistant') repliesSinceImage += 1;
      }
      const hasEarlierImage = historyBranch.some((m) => m.scene_image);
      const triggerFacts = {
        assistantCount,
        everyN: freshChat.auto_visualize_every ?? 0,
        aiScenePrompt: sceneImagePrompt ?? null,
        aiEnabled: settings.advanced.ai_scene_visualization,
        repliesSinceImage,
        hasEarlierImage,
        minGap: settings.advanced.ai_scene_min_gap,
      };
      void (async () => {
        const trigger = await slotRunner.runSlot<{ illustrate: boolean; aiDirected: boolean }>(
          'scene.trigger',
          slotCtx(freshChat),
          { ...triggerFacts, reply: cleanContent },
          () => Promise.resolve(builtinSceneTrigger(triggerFacts)),
          (value) => ({
            illustrate: value as boolean,
            // An addon may request an AI-directed image even when the built-in
            // cadence path would have passed no custom prompt.
            aiDirected: Boolean(sceneImagePrompt),
          }),
        );
        if (!trigger.value.illustrate) return;
        void visualizeMessage(
          finalizedMsg,
          trigger.value.aiDirected ? (sceneImagePrompt ?? undefined) : undefined,
          newBranch,
          card,
          spicyFlag,
          freshChat,
          trigger.value.aiDirected,
        );
      })();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (finalRaw.trim()) {
          await db.messages.update(assistantMsgId, {
            content: parseStructuredTags(finalRaw).cleanContent,
            reasoning: reasoning.trim() || undefined,
            updated_at: Date.now(),
          });
        } else {
          await db.messages.delete(assistantMsgId);
        }
        notify({ type: 'info', title: 'Generation stopped' });
      } else {
        await db.messages.delete(assistantMsgId);
        notify({
          type: 'error',
          title: 'Response generation failed',
          description: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      abortControllerRef.current = null;
      setIsStreaming(false);
      setStreamingMessageId(null);
    }
  };

  const handleSendMessage = async (text: string, respondAs?: string, direction?: string) => {
    if (!activeCard || !activeChat) return;
    const now = Date.now();
    const lastMsg = branchMessages[branchMessages.length - 1] ?? null;
    const parentId = lastMsg ? lastMsg.id : null;

    const note = direction?.trim() || undefined;
    // A director's note alone: it steers the next reply and is never part of the story.
    if (note && !text.trim()) {
      if (isStreaming) return;
      await streamAssistantTurn(activeChat, activeCard, branchMessages, parentId, {
        respondAs,
        continueScene: true,
        direction: note,
      });
      return;
    }

    // Empty send: no message from you, the story just moves on (in group chats, optionally
    // led by the chosen speaker).
    if (!text.trim()) {
      if (isStreaming) return;
      await streamAssistantTurn(activeChat, activeCard, branchMessages, parentId, {
        respondAs,
        continueScene: true,
      });
      return;
    }

    const userMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 10)}`,
      chat_id: activeChat.id,
      parent_id: parentId,
      role: 'user',
      content: text,
      persona_id: activePersona.id,
      created_at: now,
      updated_at: now,
    };

    const nextActiveChildren = {
      ...activeChat.active_children,
      [parentId ?? ROOT_PARENT_KEY]: userMsg.id,
    };

    const updatedChat: ChatSession = {
      ...activeChat,
      active_children: nextActiveChildren,
      active_leaf_id: userMsg.id,
      updated_at: now,
    };

    await db.messages.put(userMsg);
    await db.chats.put(updatedChat);
    emitEvent('message.added', updatedChat, { chatId: activeChat.id, messageId: userMsg.id, role: 'user' });

    await streamAssistantTurn(updatedChat, activeCard, [...branchMessages, userMsg], userMsg.id, {
      respondAs,
      direction: note,
    });
  };

  /** The story clock as of the end of `history` (last stamped message, else the card's start). */
  const storyClockAt = (history: ChatMessage[]): StoryTime => {
    let t: StoryTime | undefined;
    for (const m of history) if (m.story_time) t = m.story_time;
    return t ?? sceneCard?.story_start ?? DEFAULT_STORY_TIME;
  };

  /** A reply written from an earlier point in the story starts from that point's clock, not the later branch's. */
  const rewindClockFor = async (chat: ChatSession, history: ChatMessage[]): Promise<ChatSession> => {
    const at = storyClockAt(history);
    await db.chats.update(chat.id, { current_story_time: at });
    return { ...chat, current_story_time: at };
  };

  const handleRegenerateMessage = async (message: ChatMessage, reason?: string) => {
    if (!activeCard || !activeChat || isStreaming) return;
    const msgIdx = branchMessages.findIndex((m) => m.id === message.id);
    const historyBefore = msgIdx > 0 ? branchMessages.slice(0, msgIdx) : [];
    const chat = await rewindClockFor(activeChat, historyBefore);
    await streamAssistantTurn(chat, activeCard, historyBefore, message.parent_id, {
      regenReason: reason,
      respondAs: message.respond_as,
      direction: message.director_note,
      opening: message.opening_note,
      // A reply that followed an empty send (no user message before it) keeps that framing.
      continueScene: historyBefore.length > 0 && historyBefore[historyBefore.length - 1].role !== 'user',
    });
  };

  /** Write a new reply to one of your own messages; earlier replies stay as swipeable branches. */
  const handleResendMessage = async (message: ChatMessage) => {
    if (!activeCard || !activeChat || isStreaming || message.role !== 'user') return;
    const msgIdx = branchMessages.findIndex((m) => m.id === message.id);
    if (msgIdx < 0) return;
    const history = [...branchMessages.slice(0, msgIdx), message];
    const chat = await rewindClockFor((await db.chats.get(activeChat.id)) ?? activeChat, history);
    await streamAssistantTurn(chat, activeCard, history, message.id);
  };

  /** Provider, prompt and spicy flag for an extra generation on the active chat (continue, impersonate). */
  const prepareChatGeneration = async (history: ChatMessage[]) => {
    if (!activeCard || !activeChat) return null;
    const { scene: card, group: groupCards, all: castCards } = resolveChatCast(activeCard, activeChat);
    const spicyFlag = isEffectiveSpicyMode(settings, activeChat);
    const { provider, sampling, spicyAppendix, savedModel } = resolveActiveTextProvider(settings, spicyFlag, activeChat);
    const omitSampling = savedModel?.omit_sampling_params === true;
    const isLocal = provider.base_url.includes('127.0.0.1') || provider.base_url.includes('localhost');
    if (!provider.api_key.trim() && !isLocal) {
      notify({
        type: 'error',
        title: spicyFlag ? 'Spicy Text API Key Missing' : 'Text Provider API Key Missing',
        description: 'Open Settings and paste your BYOK API key (or switch to Custom for local Ollama / LM Studio).',
      });
      return null;
    }
    const memories = await db.memories.where('chat_id').equals(activeChat.id).toArray();
    const freshBooks = await db.lorebooks.toArray();
    const extraLore = collectExtraLore(castCards, activeChat, freshBooks);
    const [
      { memorySimilarity, memoryRecallOverride },
      { loreMatchOverride, addonBlocks },
    ] = await Promise.all([
      recallForTurn(activeChat, memories, history),
      addonPromptInputs(activeChat, card, groupCards, extraLore, history),
    ]);
    const assembled = assemblePromptMessages({
      memorySimilarity,
      memoryRecallOverride,
      loreMatchOverride,
      addonBlocks,
      card,
      chat: activeChat,
      branchMessages: history,
      memories,
      persona: activePersona,
      contextBudget: sampling.context_budget,
      maxTokens: sampling.max_tokens,
      spicyAppendix: spicyFlag ? spicyAppendix : '',
      advanced: settings.advanced,
      extraLore,
      allowSceneImages: false,
      groupCards,
    });
    return { provider, sampling, messages: assembled.messages, omitSampling };
  };

  /** Continue a reply that stopped early: the model writes on from where it ends, appended to it. */
  const handleContinueMessage = async (message: ChatMessage) => {
    if (!activeChat || isStreaming || message.role !== 'assistant') return;
    const idx = branchMessages.findIndex((m) => m.id === message.id);
    if (idx < 0) return;
    const original = message.content;
    const prep = await prepareChatGeneration(branchMessages.slice(0, idx + 1));
    if (!prep) return;
    const continueMessages: OpenAIMessage[] = [
      ...prep.messages,
      { role: 'system', content: CONTINUE_REPLY_INSTRUCTION },
    ];
    const finalPrompt = await finalPromptForTurn(
      activeChat,
      prep.provider.model,
      continueMessages,
      isEffectiveSpicyMode(settings, activeChat),
    );

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsStreaming(true);
    setStreamingMessageId(message.id);
    let added = '';
    let lastPersist = 0;
    try {
      if (finalPrompt.by) await db.messages.update(message.id, { prompt_by: finalPrompt.by });
      added = await streamChatCompletion({
        baseUrl: prep.provider.base_url,
        apiKey: prep.provider.api_key,
        model: prep.provider.model,
        messages: finalPrompt.messages,
        sampling: prep.sampling,
        omitSampling: prep.omitSampling,
        signal: controller.signal,
        onToken: (_delta, fullText) => {
          added = fullText;
          const t = Date.now();
          if (t - lastPersist > 70) {
            lastPersist = t;
            db.messages.update(message.id, { content: joinContinuation(original, fullText), updated_at: t });
          }
        },
      });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        await db.messages.update(message.id, { content: original, updated_at: Date.now() });
        notify({
          type: 'error',
          title: 'Continue failed',
          description: err instanceof Error ? err.message : String(err),
        });
        added = '';
      }
    } finally {
      if (added.trim()) {
        await db.messages.update(message.id, {
          content: parseStructuredTags(joinContinuation(original, added)).cleanContent,
          updated_at: Date.now(),
        });
      }
      abortControllerRef.current = null;
      setIsStreaming(false);
      setStreamingMessageId(null);
    }
  };

  /** Let the model draft your next message; it lands in the input box for you to edit and send. */
  const handleImpersonate = async (draft: string, onText: (text: string) => void) => {
    if (!activeChat || isStreaming) return;
    const cardForLabels = sceneCard ?? activeCard;
    if (!cardForLabels) return;
    const prep = await prepareChatGeneration(branchMessages);
    if (!prep) return;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsStreaming(true);
    let text = '';
    const builtin = async (): Promise<string> => {
      if (controller.signal.aborted) return draft;
      text = await streamChatCompletion({
        baseUrl: prep.provider.base_url,
        apiKey: prep.provider.api_key,
        model: prep.provider.model,
        messages: [
          ...prep.messages,
          { role: 'system', content: impersonateInstruction(activePersona.name, activePersona.bio, draft) },
        ],
        sampling: prep.sampling,
        signal: controller.signal,
        onToken: (_delta, fullText) => {
          text = fullText;
          onText(cleanImpersonation(fullText, activePersona.name));
        },
      });
      onText(cleanImpersonation(text, activePersona.name));
      return text;
    };
    try {
      const result = await slotRunner.runSlot<string>(
        'impersonate',
        slotCtx(activeChat),
        {
          draft,
          recentText: branchMessages
            .slice(-6)
            .map((m) => `${speakerLabel(m, cardForLabels, activeChat)}: ${flattenSpeakerMarkers(m.content)}`)
            .join('\n\n'),
          personaName: activePersona.name,
          personaBio: activePersona.bio,
        },
        builtin,
        (value) => value as string,
      );
      // A provider result is not streamed. If the user aborted while it was
      // running, leave the draft untouched instead of replacing it.
      if (controller.signal.aborted) return;
      if (result.by) onText(result.value);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (text.trim()) onText(cleanImpersonation(text, activePersona.name));
      } else {
        onText(draft);
        notify({
          type: 'error',
          title: 'Impersonate failed',
          description: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      abortControllerRef.current = null;
      setIsStreaming(false);
    }
  };

  const handleSwipeMessage = async (message: ChatMessage, direction: -1 | 1) => {
    if (!activeChat) return;
    const { siblings, index } = getSiblingsForMessage(allChatMessages, message);
    const target = siblings[index + direction];
    if (!target) return;
    const nextActiveChildren = {
      ...activeChat.active_children,
      [message.parent_id ?? ROOT_PARENT_KEY]: target.id,
    };
    // Swiping to another opening of a world chat that hasn't started: reset who is on stage.
    const notStarted = allChatMessages.every((m) => m.parent_id === null);
    const openingNpcs = sceneCard?.type === 'world' ? sceneCard.npcs : [];
    // The clock follows the branch on screen.
    const shownBranch = getActiveBranchMessages(allChatMessages, nextActiveChildren);
    await db.chats.update(activeChat.id, {
      active_children: nextActiveChildren,
      current_story_time: storyClockAt(shownBranch),
      updated_at: Date.now(),
      ...(message.parent_id === null && notStarted && openingNpcs.length > 0
        ? { npc_scene_overrides: openingScenePresence(openingNpcs, target.content) }
        : {}),
    });
  };

  // ---------- Story planner (Story tab) ----------

  /** The chat's own model (incl. Spicy and the per-chat switch) and the story so far, for the planner. */
  const planningInput = () => {
    if (!activeCard || !activeChat) return null;
    const card = sceneCard ?? activeCard;
    const spicy = isEffectiveSpicyMode(settings, activeChat);
    const { provider } = resolveActiveTextProvider(settings, spicy, activeChat);
    const story = storySoFar({
      card,
      persona: activePersona,
      chat: activeChat,
      branch: branchMessages,
      cast: getChatRoster(card, activeChat).map((r) => r.npc.name),
      places: getChatLocations(card, activeChat).map((l) => l.location.name),
    });
    return { model: { baseUrl: provider.base_url, apiKey: provider.api_key, model: provider.model }, story };
  };

  const handlePlanQuestions = async (): Promise<string[]> => {
    const input = planningInput();
    if (!input) return [];
    const raw = await completeText({ ...input.model, messages: planQuestionsPrompt(input.story), temperature: 0.7, maxTokens: 1500 });
    const questions = parsePlanQuestions(parseModelJson(raw));
    if (questions.length === 0) throw new Error('The model asked no questions. Try again, or use YOLO.');
    return questions;
  };

  /** `answers` null = YOLO. */
  const handleCreatePlan = async (questions: string[], answers: string | null): Promise<void> => {
    const input = planningInput();
    if (!input || !activeChat) return;
    const createdAt = Date.now();
    const startedAt = activeChat.story_time_enabled !== false ? activeChat.current_story_time : undefined;
    const makeId = () => `plan-${crypto.randomUUID().slice(0, 8)}`;
    const builtin = async (): Promise<StoryPlan> => {
      const raw = await completeText({
        ...input.model,
        messages: planPrompt(input.story, questions, answers),
        temperature: 0.8,
        maxTokens: 4000,
        timeoutMs: 180_000,
      });
      return parsePlan(parseModelJson(raw), makeId, createdAt, startedAt);
    };
    const created = await slotRunner.runSlot<StoryPlan>(
      'storyPlan.create',
      slotCtx(activeChat),
      { story: input.story, questions, answers },
      builtin,
      (v) => v as StoryPlan,
      { now: createdAt, makeId, startedAt },
    );
    const plan = created.by ? { ...created.value, by_addon: created.by.id } : created.value;
    await db.chats.update(activeChat.id, { story_plan: plan, updated_at: Date.now() });
    notify({ type: 'success', title: 'Story arc planned', description: `${plan.steps.length} steps. The first one starts now.` });
  };

  /** Skip step: the newest message on screen counts as finishing the current step. */
  const handleSkipPlanStep = async () => {
    const plan = activeChat?.story_plan;
    const leaf = branchMessages[branchMessages.length - 1];
    if (!plan || !leaf || planProgress(plan, branchMessages).done) return;
    const steps = leaf.plan_advance?.plan_id === plan.id ? leaf.plan_advance.steps + 1 : 1;
    await db.messages.update(leaf.id, { plan_advance: { plan_id: plan.id, steps }, updated_at: Date.now() });
  };

  /** Bring this step to its end: the next reply is told to conclude the current step. */
  const handlePushPlanStep = async () => {
    const plan = activeChat?.story_plan;
    if (!plan || !activeChat) return;
    const progress = planProgress(plan, branchMessages);
    if (progress.done) return;
    await db.chats.update(activeChat.id, { plan_push: { plan_id: plan.id, step: progress.current } });
    notify({ type: 'info', title: 'Next reply wraps up this step', description: 'Send or continue to let it happen.' });
  };

  /** Turn into a world: a new world card plus a full copy of this chat on it. The original stays. */
  const handleConvertToWorld = async (draft: WorldDraft) => {
    if (!activeChat || !activeCard) return;
    const chat = (await db.chats.get(activeChat.id)) ?? activeChat;
    const card = (await db.cards.get(activeCard.id)) ?? activeCard;
    const [messages, memories] = await Promise.all([
      db.messages.where('chat_id').equals(chat.id).toArray(),
      db.memories.where('chat_id').equals(chat.id).toArray(),
    ]);
    const out = buildWorldConversion({
      card,
      chat,
      messages,
      memories,
      draft,
      now: Date.now(),
      createId: (prefix) => `${prefix}-${crypto.randomUUID().slice(0, 10)}`,
    });
    await db.transaction('rw', [db.cards, db.chats, db.messages, db.memories], async () => {
      await db.cards.put(out.card);
      await db.chats.put(out.chat);
      if (out.messages.length > 0) await db.messages.bulkPut(out.messages);
      if (out.memories.length > 0) await db.memories.bulkPut(out.memories);
    });
    setPendingChatId(out.chat.id);
    notify({
      type: 'success',
      title: `Created the world "${out.card.name}"`,
      description: `${out.chat.title}: ${out.messages.length} messages, ${out.chat.chat_npcs?.length ?? 0} people and ${out.chat.chat_locations?.length ?? 0} places. The character chat is unchanged.`,
    });
  };

  const storyPlanView = (() => {
    const plan = activeChat?.story_plan;
    if (!plan || !activeChat) return null;
    const progress = planProgress(plan, branchMessages);
    const clockOn = activeChat.story_time_enabled !== false;
    const pushed = activeChat.plan_push?.plan_id === plan.id && activeChat.plan_push.step === progress.current;
    return { plan, progress, minutesSpent: clockOn ? minutesOnStep(progress, activeChat.current_story_time ?? null) : null, clockOn, pushed };
  })();

  /** Write my own opening: a new first message written from the user's description, next to the card's greetings. */
  const handleWriteOpening = async (description: string) => {
    if (!activeCard || !activeChat || isStreaming || !description.trim()) return;
    const chat = await rewindClockFor(activeChat, []);
    await streamAssistantTurn(chat, activeCard, [], null, { opening: description });
  };

  const handleEditMessage = async (messageId: string, newContent: string) => {
    const prev = await db.messages.get(messageId);
    const bannedEntries = parseBannedList(settings.advanced.banned_phrases);
    const stillBanned = prev?.banned_hits
      ? [...new Set(findBannedHits(newContent, bannedEntries).map((h) => h.match.toLowerCase()))]
      : [];
    await db.messages.update(messageId, {
      content: newContent,
      updated_at: Date.now(),
      ...(prev?.banned_hits ? { banned_hits: stillBanned.length > 0 ? stillBanned : undefined } : {}),
      // A hand edit replaces any addon polish, so the old "original" no longer applies.
      ...(prev?.pre_polish_content !== undefined ? { pre_polish_content: undefined, polished_by: undefined } : {}),
    });
    if (prev) {
      emitEvent('message.edited', chats.find((c) => c.id === prev.chat_id) ?? null, {
        chatId: prev.chat_id,
        messageId,
      });
    }
    notify({ type: 'success', title: 'Message updated' });
  };

  const handleForkFromMessage = async (messageId: string) => {
    if (!activeChat) return;
    const newChatId = `chat-${crypto.randomUUID().slice(0, 10)}`;
    const now = Date.now();
    const { clonedMessages, activeChildren, activeLeafId } = buildForkedChatMessages(
      branchMessages,
      messageId,
      newChatId
    );

    const forkedChat: ChatSession = {
      ...activeChat,
      id: newChatId,
      title: `${activeChat.title} (Fork)`,
      active_children: activeChildren,
      active_leaf_id: activeLeafId,
      forked_from_chat_id: activeChat.id,
      created_at: now,
      updated_at: now,
    };

    const existingMems = await db.memories.where('chat_id').equals(activeChat.id).toArray();
    const clonedMems = existingMems.map((m) => ({
      ...m,
      id: `mem-${crypto.randomUUID().slice(0, 10)}`,
      chat_id: newChatId,
    }));

    await db.transaction('rw', [db.chats, db.messages, db.memories], async () => {
      await db.chats.put(forkedChat);
      if (clonedMessages.length > 0) await db.messages.bulkPut(clonedMessages);
      if (clonedMems.length > 0) await db.memories.bulkPut(clonedMems);
    });

    setActiveChatId(newChatId);
    notify({
      type: 'success',
      title: 'Forked conversation',
      description: `Created "${forkedChat.title}" with ${clonedMessages.length} ${
        clonedMessages.length === 1 ? 'message' : 'messages'
      }.`,
    });
  };

  const handleDeleteMessage = async (message: ChatMessage) => {
    if (!activeChat) return;
    const ok = await confirm({
      title: 'Delete this message?',
      description:
        'Deleting this message will also remove any replies branching directly beneath it.',
      confirmLabel: 'Delete Message',
      destructive: true,
    });
    if (!ok) return;

    // Collect message and all descendant IDs
    const toDelete = new Set<string>([message.id]);
    let added = true;
    while (added) {
      added = false;
      for (const m of allChatMessages) {
        if (m.parent_id && toDelete.has(m.parent_id) && !toDelete.has(m.id)) {
          toDelete.add(m.id);
          added = true;
        }
      }
    }

    await db.messages.bulkDelete(Array.from(toDelete));
    emitEvent('message.deleted', activeChat, { chatId: activeChat.id, messageId: message.id });

    // The story clock follows the branch: deleting the latest reply rewinds it to the last
    // remaining message's time, so the next reply advances from there instead of the deleted one.
    const remaining = allChatMessages.filter((m) => !toDelete.has(m.id));
    const freshBranch = getActiveBranchMessages(remaining, activeChat.active_children);
    let rewound: StoryTime | undefined;
    for (const m of freshBranch) if (m.story_time) rewound = m.story_time;
    await db.chats.update(activeChat.id, { current_story_time: rewound ?? sceneCard?.story_start ?? DEFAULT_STORY_TIME });

    notify({ type: 'info', title: 'Message removed' });
  };

  /** Rewind: delete every message after this one on the branch and reset clock, memories and summary. */
  const handleRewindToMessage = async (message: ChatMessage) => {
    if (!activeChat) return;
    const descendants = collectDescendantIds(allChatMessages, message.id);
    if (descendants.size === 0) {
      notify({
        type: 'info',
        title: 'Nothing after this message',
        description: 'This is the latest message on the active branch.',
      });
      return;
    }
    const ok = await confirm({
      title: 'Rewind to this message?',
      description: `Deletes the ${descendants.size} message${descendants.size === 1 ? '' : 's'} after this one and resets the story clock, memories and summary to this point. This can't be undone.`,
      confirmLabel: 'Rewind',
      destructive: true,
    });
    if (!ok) return;

    await db.messages.bulkDelete(Array.from(descendants));

    // Branch pointers: drop children that pointed into the deleted subtree, land on the rewind target.
    const prunedChildren: Record<string, string> = {};
    for (const [parent, child] of Object.entries(activeChat.active_children)) {
      if (!descendants.has(child)) prunedChildren[parent] = child;
    }
    prunedChildren[message.parent_id ?? ROOT_PARENT_KEY] = message.id;

    // The clock follows the remaining branch, ending at the rewind target's own time when known.
    const remaining = allChatMessages.filter((m) => !descendants.has(m.id));
    const freshBranch = getActiveBranchMessages(remaining, prunedChildren);
    let rewound: StoryTime | undefined;
    for (const m of freshBranch) if (m.story_time) rewound = m.story_time;

    // Memories extracted after the rewind point described events that no longer happened.
    const mems = await db.memories.where('chat_id').equals(activeChat.id).toArray();
    const staleMemIds = mems.filter((m) => m.created_at > message.created_at).map((m) => m.id);

    // Restore summary and progress as of the rewind point instead of clearing them, so the start of
    // a long conversation stays in the prompt; without a snapshot the next scan rebuilds from the start.
    const freshChat = (await db.chats.get(activeChat.id)) ?? activeChat;
    const st = stateAt(freshChat.state_history ?? freshChat.summary_history, freshBranch.length);

    // Relations carry updated_at: keep only the ones last touched at or before the rewind target.
    const prunedRelations: typeof freshChat.npc_relations = {};
    for (const [key, rel] of Object.entries(freshChat.npc_relations ?? {})) {
      if (rel.updated_at <= message.created_at) prunedRelations[key] = rel;
    }

    await db.transaction('rw', [db.chats, db.memories], async () => {
      await db.chats.update(activeChat.id, {
        active_children: prunedChildren,
        active_leaf_id: message.id,
        current_story_time: rewound ?? sceneCard?.story_start ?? DEFAULT_STORY_TIME,
        rolling_summary: st.summary ?? '',
        last_summary_msg_count: st.summary_at ?? 0,
        last_memory_msg_count: freshBranch.length,
        npc_relations: prunedRelations,
        updated_at: Date.now(),
      });
      if (staleMemIds.length > 0) await db.memories.bulkDelete(staleMemIds);
    });
    emitEvent('chat.rewound', activeChat, { chatId: activeChat.id, messageCount: freshBranch.length });
    if (st.progress !== undefined && sceneCard) {
      await db.cards.update(sceneCard.id, {
        persona_progress: { ...(sceneCard.persona_progress ?? {}), [activeChat.persona_id]: st.progress },
      });
    }

    notify({
      type: 'success',
      title: 'Rewound the story',
      description: `Removed ${descendants.size} later message${descendants.size === 1 ? '' : 's'}${staleMemIds.length > 0 ? ` and ${staleMemIds.length} memor${staleMemIds.length === 1 ? 'y' : 'ies'}` : ''}. Clock, summary, relations, progress and memory scan reset to this point.`,
    });
  };

  const handleSaveSceneImage = async (message: ChatMessage) => {
    if (!message.scene_image) return;
    const rec = await db.mediaBlobs.get(message.scene_image.blob_id);
    if (!rec?.blob) {
      notify({ type: 'error', title: 'Image blob not found in local storage' });
      return;
    }
    const ext = rec.mime_type.includes('jpeg') ? 'jpg' : 'png';
    await saveBlobFile(rec.blob, `scene_${sanitizeFilename(activeCard?.name ?? 'story')}.${ext}`);
  };

  const handleRemoveSceneImage = async (messageId: string) => {
    await db.messages.update(messageId, { scene_image: undefined, updated_at: Date.now() });
  };

  const handleToggleSpicyQuick = async () => {
    if (!activeChat) {
      await db.settings.put({ ...settings, global_spicy_mode: !settings.global_spicy_mode });
      return;
    }
    const nextOverride = effectiveSpicy ? 'off' : 'on';
    await db.chats.update(activeChat.id, { spicy_override: nextOverride });
    notify({
      type: 'info',
      title: nextOverride === 'on' ? 'Spicy Mode enabled for this chat' : 'Switched to SFW Mode',
      description:
        nextOverride === 'on'
          ? 'Routing text & scene imagery through your Spicy profiles.'
          : 'Using your standard SFW text & image profiles.',
    });
  };

  const handleExportCard = async (format: 'v2_png' | 'v3_png' | 'v3_json') => {
    if (!activeCard) return;
    try {
      if (format === 'v2_png') await exportCardAsPng(activeCard, 'v2');
      else if (format === 'v3_png') await exportCardAsPng(activeCard, 'v3');
      else await exportCardAsJson(activeCard, 'v3');
      notify({
        type: 'success',
        title: `Exported "${activeCard.name}" (${format.toUpperCase().replace('_', ' ')})`,
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Card export failed',
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleExportMarkdown = async () => {
    if (!activeCard || !activeChat) return;
    const md = exportChatToMarkdown(activeCard, activeChat, activePersona, branchMessages);
    await saveTextFile(md, `${sanitizeFilename(activeChat.title)}.md`, 'text/markdown;charset=utf-8');
    notify({ type: 'success', title: 'Story transcript exported as Markdown' });
  };

  // --- World roster: card NPCs are prewritten; chat NPCs were met during this chat. ---
  const handleToggleNpcActive = async (npcId: string, source: 'card' | 'chat') => {
    if (!sceneCard || !activeChat) return;
    if (source === 'card') {
      const npc = sceneCard.npcs.find((n) => n.id === npcId);
      if (!npc) return;
      const overrides = activeChat.npc_scene_overrides ?? {};
      const current = overrides[npcId] ?? npc.active_in_scene;
      await db.chats.update(activeChat.id, {
        npc_scene_overrides: { ...overrides, [npcId]: !current },
      });
    } else {
      await db.chats.update(activeChat.id, {
        chat_npcs: (activeChat.chat_npcs ?? []).map((n) =>
          n.id === npcId ? { ...n, active_in_scene: !n.active_in_scene } : n
        ),
      });
    }
  };

  const handleAddNpc = async (draft: {
    name: string;
    short_description: string;
    visual_tags: string;
  }) => {
    if (!activeChat) return;
    const npc: WorldNpc = {
      id: `npc-${crypto.randomUUID().slice(0, 8)}`,
      name: draft.name,
      short_description: draft.short_description,
      visual_tags: draft.visual_tags,
      active_in_scene: true,
      created_at: Date.now(),
    };
    await db.chats.update(activeChat.id, {
      chat_npcs: [...(activeChat.chat_npcs ?? []), npc],
    });
    notify({ type: 'success', title: `Added "${npc.name}" to this chat` });
  };

  const handleDeleteNpc = async (npc: WorldNpc) => {
    if (!activeChat) return;
    const ok = await confirm({
      title: `Remove "${npc.name}" from this chat?`,
      description: 'The NPC is only removed from this chat. The world card is not changed.',
      confirmLabel: 'Remove NPC',
      destructive: true,
    });
    if (!ok) return;
    await db.chats.update(activeChat.id, {
      chat_npcs: (activeChat.chat_npcs ?? []).filter((n) => n.id !== npc.id),
    });
  };

  const handlePromoteNpcToCard = async (npc: WorldNpc) => {
    if (!sceneCard || !activeChat) return;
    const ok = await confirm({
      title: `Add "${npc.name}" to the world card?`,
      description:
        'The NPC becomes a prewritten NPC on the card: it will appear in every chat and be included when the card is exported.',
      confirmLabel: 'Add to Card',
    });
    if (!ok) return;
    await db.transaction('rw', [db.cards, db.chats], async () => {
      await db.cards.update(sceneCard.id, {
        npcs: [...sceneCard.npcs, { ...npc }],
        updated_at: Date.now(),
      });
      await db.chats.update(activeChat.id, {
        chat_npcs: (activeChat.chat_npcs ?? []).filter((n) => n.id !== npc.id),
      });
    });
    notify({ type: 'success', title: `"${npc.name}" is now part of ${sceneCard.name}` });
  };

  const handleAddLocation = async (draft: { name: string; description: string }) => {
    if (!activeChat) return;
    const loc: WorldLocation = {
      id: `loc-${crypto.randomUUID().slice(0, 8)}`,
      name: draft.name,
      description: draft.description,
      created_at: Date.now(),
    };
    await db.chats.update(activeChat.id, {
      chat_locations: [...(activeChat.chat_locations ?? []), loc],
    });
  };

  const handleDeleteLocation = async (loc: WorldLocation) => {
    if (!activeChat) return;
    await db.chats.update(activeChat.id, {
      chat_locations: (activeChat.chat_locations ?? []).filter((l) => l.id !== loc.id),
      current_location_id:
        activeChat.current_location_id === loc.id ? undefined : activeChat.current_location_id,
    });
  };

  const handlePromoteLocationToCard = async (loc: WorldLocation) => {
    if (!sceneCard || !activeChat) return;
    await db.transaction('rw', [db.cards, db.chats], async () => {
      await db.cards.update(sceneCard.id, {
        locations: [...(sceneCard.locations ?? []), { ...loc }],
        updated_at: Date.now(),
      });
      await db.chats.update(activeChat.id, {
        chat_locations: (activeChat.chat_locations ?? []).filter((l) => l.id !== loc.id),
      });
    });
    notify({ type: 'success', title: `"${loc.name}" added to ${sceneCard.name}` });
  };

  const handleAddMemory = async (content: string, keywords: string[], pinned: boolean) => {
    if (!activeChat) return;
    const now = Date.now();
    await db.memories.put({
      id: `mem-${crypto.randomUUID().slice(0, 10)}`,
      chat_id: activeChat.id,
      content,
      keywords,
      pinned,
      source: 'manual',
      created_at: now,
      updated_at: now,
    });
    notify({ type: 'success', title: 'Memory saved' });
  };

  // Re-extract distinctive trigger keywords for all memories of the active chat in one request.
  const handleFixMemoryKeywords = useCallback(async () => {
    if (!activeChat) return;
    const { utility, ok } = utilityReady(effectiveSpicy, activeChat);
    if (!ok) {
      notify({
        type: 'warning',
        title: 'API key required to fix keywords',
        description: 'Configure your Text or Utility provider key in Settings first.',
      });
      return;
    }
    const mems = await db.memories.where('chat_id').equals(activeChat.id).toArray();
    if (mems.length === 0) {
      notify({ type: 'info', title: 'No memories to fix', description: 'This chat has no memories yet.' });
      return;
    }
    setIsFixingKeywords(true);
    try {
      const result = await slotRunner.runSlot(
        'memory.keywords',
        slotCtx(activeChat),
        {
          memories: mems.map((m) => ({ id: m.id, content: m.content, keywords: m.keywords })),
        },
        () =>
          runKeywordFixScan({
            baseUrl: utility.baseUrl,
            apiKey: utility.apiKey,
            model: utility.model,
            memories: mems.map((m) => ({ id: m.id, content: m.content })),
            maxOutputTokens: utility.maxOutputTokens,
          }),
        (v) => {
          // The validated slot output is a record id -> keywords; keep only this chat's memories.
          const record = v as Record<string, string[]>;
          const ids = new Set(mems.map((m) => m.id));
          return Object.entries(record)
            .filter(([id]) => ids.has(id))
            .map(([id, keywords]) => ({ id, keywords }));
        }
      );
      const results = result.value;
      const byId = new Map(results.map((r) => [r.id, r.keywords]));
      const now = Date.now();
      let fixed = 0;
      await db.transaction('rw', db.memories, async () => {
        for (const m of mems) {
          const kw = byId.get(m.id);
          if (kw && kw.length > 0) {
            fixed += 1;
            await db.memories.update(m.id, { keywords: kw, updated_at: now });
          }
        }
      });
      notify({
        type: 'success',
        title: `Keywords refreshed for ${fixed} of ${mems.length} ${mems.length === 1 ? 'memory' : 'memories'}`,
        description: result.by
          ? `Done by ${result.by.manifest?.name}.`
          : 'Distinctive, non-shared trigger keywords re-extracted with the utility model.',
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Keyword fix failed',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsFixingKeywords(false);
    }
  }, [activeChat, effectiveSpicy, notify, utilityReady]);

  const sidebarNode = (
    <LibrarySidebar
      cards={cards}
      chats={chats}
      activeCardId={activeCardId}
      activeChatId={activeChatId}
      onSelectCard={(id) => {
        setOpenAddon(null);
        void handleSelectCard(id);
      }}
      onSelectChat={(id) => {
        setOpenAddon(null);
        setActiveChatId(id);
      }}
      onNewChat={(id) => {
        setOpenAddon(null);
        void handleNewChat(id);
      }}
      onDeleteChat={handleDeleteChat}
      onDeleteCard={handleDeleteCardFromLibrary}
      onCreateCard={(initialType) => {
        setOpenAddon(null);
        setCardEditorState({ open: true, card: null, initialType });
      }}
      onImportCard={() => {
        setOpenAddon(null);
        void handleImportCard();
      }}
      onImportChat={() => setChatImportOpen(true)}
      onOpenLorebooks={() => setLorebookManagerOpen(true)}
      onOpenPersonas={() => setPersonasOpen(true)}
      onOpenCardex={() => setCardexOpen(true)}
      addons={pageAddons(addons).map((a) => {
        const iconUrl = addonIconUrl(a);
        return { id: a.id, name: a.manifest!.name, ...(iconUrl ? { iconUrl } : {}) };
      })}
      activeAddonId={openAddon?.id ?? null}
      onOpenAddon={(id) => setOpenAddon({ id })}
      addonNewCards={newCardEntries(addons, addonIconUrl)}
      onAddonNewCard={(entry) =>
        setOpenAddon({
          id: entry.addonId,
          context: { action: 'newCard', contributionId: entry.contributionId },
        })
      }
      appVersion={__APP_VERSION__}
      whatsNewDot={whatsNewDot}
      onOpenWhatsNew={() => setWhatsNew({ entries: WHATS_NEW, afterUpdate: false })}
      onCloseMobile={() => setLeftDrawerOpen(false)}
    />
  );

  const inspectorNode = (
    <RightInspector
      activeTab={inspectorTab}
      onChangeTab={setInspectorTab}
      card={activeCard}
      sceneCard={sceneCard}
      allCards={cards}
      chat={activeChat}
      lorebooks={lorebooks}
      memories={chatMemories}
      branchLength={branchMessages.length}
      matchedMemoryIds={assembledPreview.matchedMemoryIds}
      matchedLoreIds={assembledPreview.matchedLoreIds}
      effectiveSpicy={effectiveSpicy}
      artStyles={settings.art_styles}
      defaultArtStyleId={settings.advanced.default_art_style_id}
      isExtractingMemory={isExtractingMemory}
      isFixingKeywords={isFixingKeywords}
      memoryRecall={assembledPreview.memoryRecall}
      semanticMemory={semanticMemory}
      embedder={embedder}
      onToggleSemanticMemory={(enabled) => {
        void db.settings.put({ ...settings, advanced: { ...settings.advanced, semantic_memory: enabled } });
      }}
      isUpdatingSummary={isUpdatingSummary}
      generatingNpcId={generatingNpcId}
      onEditCard={() =>
        activeCard &&
        setCardEditorState({ open: true, card: activeCard, initialType: activeCard.type })
      }
      onExportCard={handleExportCard}
      onToggleNpcActive={handleToggleNpcActive}
      onAddNpc={handleAddNpc}
      onDeleteNpc={handleDeleteNpc}
      onPromoteNpc={handlePromoteNpcToCard}
      onGenerateNpcPortrait={(npc, source) => {
        if (!sceneCard || !activeChat) return;
        void generatePortraitForNpc(
          source === 'card'
            ? { source: 'card', cardId: sceneCard.id }
            : { source: 'chat', chatId: activeChat.id },
          npc,
          effectiveSpicy,
          activeChat,
          sceneCard
        );
      }}
      onUploadNpcPortrait={(npc, source, dropped) => {
        if (!sceneCard || !activeChat) return;
        void uploadPortraitForNpc(
          source === 'card' ? { source: 'card', cardId: sceneCard.id } : { source: 'chat', chatId: activeChat.id },
          npc,
          dropped
        );
      }}
      storyPlan={storyPlanView}
      canSkipPlanStep={branchMessages.length > 0}
      onPlanQuestions={handlePlanQuestions}
      onCreatePlan={handleCreatePlan}
      onSkipPlanStep={() => void handleSkipPlanStep()}
      onPushPlanStep={() => void handlePushPlanStep()}
      onConvertToWorld={() => setConvertToWorldOpen(true)}
      onDropPlan={() => {
        if (activeChat) void db.chats.update(activeChat.id, { story_plan: undefined, updated_at: Date.now() });
      }}
      onAddLocation={handleAddLocation}
      onDeleteLocation={handleDeleteLocation}
      onPromoteLocation={handlePromoteLocationToCard}
      onOpenLorebooks={() => setLorebookManagerOpen(true)}
      onUpdateChat={(patch) =>
        activeChat && db.chats.update(activeChat.id, { ...patch, updated_at: Date.now() })
      }
      onAddMemory={handleAddMemory}
      onUpdateMemory={(id, patch) =>
        db.memories.update(id, { ...patch, updated_at: Date.now() })
      }
      onDeleteMemory={(id) => db.memories.delete(id)}
      onFixMemoryKeywords={() => void handleFixMemoryKeywords()}
      onRunMemoryExtractionNow={() =>
        activeChat &&
        activeCard &&
        void runMemoryExtractionForChat(activeChat, branchMessages, activeCard, effectiveSpicy, true)
      }
      onRunSummaryNow={() =>
        activeChat &&
        activeCard &&
        void runRollingSummaryForChat(activeChat, branchMessages, activeCard, effectiveSpicy, true)
      }
      onExportMarkdown={handleExportMarkdown}
      persona={activePersona}
      isUpdatingRelations={isUpdatingRelations}
      onRunRelationsNow={() =>
        activeChat &&
        activeCard &&
        void runCharacterStateForChat(activeChat, branchMessages, activeCard, effectiveSpicy, true)
      }
      onUpdateProgress={(text) => {
        const target = sceneCard ?? activeCard;
        if (!target) return;
        void db.cards.update(target.id, {
          persona_progress: { ...(target.persona_progress ?? {}), [activePersona.id]: text },
        });
      }}
      generatingBackgroundId={generatingBackgroundId}
      onGenerateBackground={(location, source) =>
        sceneCard && activeChat && void generateLocationBackground(location, source, sceneCard, activeChat, effectiveSpicy)
      }
      onCloseMobile={() => setRightDrawerOpen(false)}
      extensions={installedExtensions}
      appSettings={settings}
      slotOwners={slotOwners}
      addonNames={addonNames}
      onOpenAddonSettings={() => {
        setSettingsTab('addons');
        setSettingsOpen(true);
      }}
    />
  );

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[#0B0B0D] text-[#ECEAE4]">
    <div className="relative flex min-h-0 w-full flex-1 overflow-hidden">
      {/* Desktop Left Sidebar */}
      <div className="hidden h-full w-[276px] shrink-0 lg:block">{sidebarNode}</div>

      {/* Mobile Left Slide-Over Drawer */}
      {leftDrawerOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <button
            type="button"
            aria-label="Close library backdrop"
            onClick={() => setLeftDrawerOpen(false)}
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
          />
          <div className="relative z-10 h-full w-[290px] max-w-[85vw] shadow-2xl">
            {sidebarNode}
          </div>
        </div>
      )}

      {/* Center Narrative Workspace, or the open addon's view */}
      {openAddonRecord ? (
        <AddonView
          addon={openAddonRecord}
          context={openAddon?.context}
          onClose={() => setOpenAddon(null)}
          onOpenSettings={openAddonSettings}
          getOpenChat={() => (activeChatId ? { chatId: activeChatId } : null)}
          onDone={handleAddonDone}
        />
      ) : (
      <ChatWorkspace
        card={activeCard}
        sceneCard={sceneCard}
        groupCards={activeCast?.group ?? []}
        chat={activeChat}
        addonNames={addonNames}
        allChatMessages={allChatMessages}
        branchMessages={branchMessages}
        personas={personas}
        activePersona={activePersona}
        effectiveSpicy={effectiveSpicy}
        spicyBlurImages={settings.spicy_blur_images}
        activeModelName={activeTextProvider.model}
        savedTextModels={settings.saved_text_models}
        savedImageModels={settings.saved_image_models}
        defaultImageModelLabel={(() => {
          const base = resolveActiveImageProfile(settings, effectiveSpicy);
          return getImageProfileModel(base) || base.backend;
        })()}
        onPickTextModel={(id) =>
          activeChat && db.chats.update(activeChat.id, { text_model_id: id || undefined })
        }
        onPickImageModel={(id) =>
          activeChat && db.chats.update(activeChat.id, { image_model_id: id || undefined })
        }
        estimatedTokens={assembledPreview.estimatedTokens}
        contextBudget={activeSampling.context_budget}
        matchedMemoryCount={assembledPreview.matchedMemoryIds.length}
        prunedMessageCount={assembledPreview.prunedMessageCount}
        isStreaming={isStreaming}
        streamingMessageId={streamingMessageId}
        visualizingMessageId={visualizingMessageId}
        onSendMessage={handleSendMessage}
        onStopStreaming={() => abortControllerRef.current?.abort()}
        onSwipeMessage={handleSwipeMessage}
        onEditMessage={handleEditMessage}
        onRegenerateMessage={handleRegenerateMessage}
        onResendMessage={handleResendMessage}
        onContinueMessage={handleContinueMessage}
        onImpersonate={handleImpersonate}
        onForkFromMessage={handleForkFromMessage}
        onDeleteMessage={handleDeleteMessage}
        onRewindToMessage={handleRewindToMessage}
        onVisualizeMessage={(msg, customPrompt) => void visualizeMessage(msg, customPrompt)}
        onWriteOpening={(description) => void handleWriteOpening(description)}
        onScanMessage={
          activeCard?.type === 'world'
            ? (msg) => void scanMessageForNewEntries(msg.id, { manual: true })
            : undefined
        }
        onSaveSceneImage={handleSaveSceneImage}
        onRemoveSceneImage={handleRemoveSceneImage}
        onSwitchPersona={(personaId) => {
          if (!activeChat) return;
          const oldName = activePersona?.name ?? '';
          const newName = personas.find((p) => p.id === personaId)?.name ?? '';
          void db.chats.update(activeChat.id, { persona_id: personaId });
          // The openings were written with the old persona's name: swap in the new one.
          void (async () => {
            const msgs = await db.messages.where('chat_id').equals(activeChat.id).toArray();
            const renamed = renameInGreetings(msgs, oldName, newName);
            if (renamed.length === 0) return;
            const now = Date.now();
            await db.transaction('rw', db.messages, async () => {
              for (const r of renamed) await db.messages.update(r.id, { content: r.content, updated_at: now });
            });
          })().catch((err) => console.error('Could not rename the persona in the greeting', err));
          // The card remembers this persona for its next chats.
          const target = sceneCard ?? activeCard;
          if (target) void db.cards.update(target.id, { preferred_persona_id: personaId });
        }}
        onToggleSpicyQuick={handleToggleSpicyQuick}
        onOpenAuthorsNote={() => {
          setInspectorTab('notes');
          setRightDrawerOpen(true);
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenLeftDrawer={() => setLeftDrawerOpen(true)}
        onOpenRightDrawer={() => setRightDrawerOpen(true)}
        onRenameChat={(title) =>
          activeChat && db.chats.update(activeChat.id, { title, updated_at: Date.now() })
        }
        backgroundBlobId={currentBackgroundBlobId}
        messageStyle={(sceneCard ?? activeCard)?.message_style ?? 'prose'}
      />
      )}

      {/* Desktop Right Inspector */}
      <div className="hidden h-full w-[328px] shrink-0 xl:block">{inspectorNode}</div>

      {/* Mobile / Tablet Right Slide-Over Drawer */}
      {rightDrawerOpen && (
        <div className="fixed inset-0 z-40 flex justify-end xl:hidden">
          <button
            type="button"
            aria-label="Close inspector backdrop"
            onClick={() => setRightDrawerOpen(false)}
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
          />
          <div className="relative z-10 h-full w-[336px] max-w-[90vw] shadow-2xl">
            {inspectorNode}
          </div>
        </div>
      )}

      {/* Modals */}
      {personasOpen && <PersonasModal settings={settings} personas={personas} addonHelper={addonSlotHelper} onClose={() => setPersonasOpen(false)} />}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          initialTab={settingsTab}
          slotOwners={globalSlotOwners}
          addons={addons}
          onOpenAddon={(id) => {
            setSettingsOpen(false);
            setSettingsTab('text');
            setOpenAddon({ id });
          }}
          onSaveSettings={async (next) => {
            await db.settings.put(next);
          }}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsTab('text');
          }}
          onDatabaseRestored={() => {
            setActiveCardId(null);
            setActiveChatId(null);
          }}
        />
      )}

      {fileDragging && (
        <div className="pointer-events-none fixed inset-2 z-[60] flex items-start justify-center rounded-2xl border-2 border-dashed border-[#D99B3E]/70 bg-[#0B0B0D]/40">
          <div className="mt-6 rounded-lg border border-[#3A3A46] bg-[#15151B] px-4 py-2.5 text-center shadow-2xl">
            <p className="text-sm font-semibold text-[#ECEAE4]">Drop to import</p>
            <p className="text-[11px] text-[#9C988D]">Character cards (PNG, JSON, CHARX), chats (JSONL, TXT), lorebooks or a backup</p>
          </div>
        </div>
      )}

      {conflictReview && (
        <PromptConflictReview
          card={conflictReview.card}
          conflicts={conflictReview.conflicts}
          onDone={async (remove) => {
            const { card } = conflictReview;
            setConflictReview(null);
            if (remove.length === 0) return;
            const fresh = (await db.cards.get(card.id)) ?? card;
            const cleaned = removeConflicts(fresh, remove);
            await db.cards.put({ ...cleaned, updated_at: Date.now() });
            notify({
              type: 'success',
              title: `Removed ${remove.length} conflicting instruction${remove.length > 1 ? 's' : ''}`,
              description: `"${card.name}" now follows your Formatting Rules.`,
            });
          }}
        />
      )}

      {chatImportOpen && (
        <ChatImportModal
          cards={cards}
          personas={personas}
          settings={settings}
          addonHelper={addonSlotHelper}
          initialFile={chatImportFile}
          onClose={() => {
            setChatImportOpen(false);
            setChatImportFile(undefined);
          }}
          onImported={(chat, scanBatch) => {
            setPendingChatId(chat.id);
            if (scanBatch) void scanImportedChat(chat.id, scanBatch);
          }}
        />
      )}

      {cardexOpen && (
        <CardexBrowserModal
          allowNsfw={effectiveSpicy}
          onImportFile={async (file, cover) => {
            const { card } = await importCardFromFile(file, cover, chooseImportType);
            void checkCardPromptConflicts(card);
            return card.name;
          }}
          onClose={() => setCardexOpen(false)}
        />
      )}

      {lorebookManagerOpen && (
        <LorebookManagerModal
          lorebooks={lorebooks}
          activeCard={activeCard}
          activeChat={activeChat}
          settings={settings}
          effectiveSpicy={effectiveSpicy}
          initialFile={lorebookImportFile}
          onClose={() => {
            setLorebookManagerOpen(false);
            setLorebookImportFile(undefined);
          }}
        />
      )}

      {cardEditorState.open && (
        <CardEditorModal
          initialCard={cardEditorState.card}
          initialType={cardEditorState.initialType}
          settings={settings}
          effectiveSpicy={effectiveSpicy}
          addonHelper={addonSlotHelper}
          onSave={handleSaveCard}
          onDelete={cardEditorState.card ? handleDeleteCard : undefined}
          onClose={() => setCardEditorState({ open: false, card: null, initialType: 'character' })}
          addonActions={cardActionsFor(
            addons,
            cardEditorState.card?.type ?? cardEditorState.initialType,
            addonIconUrl
          )}
          onAddonAction={(action) =>
            setOpenAddon({
              id: action.addonId,
              context: {
                action: 'cardAction',
                contributionId: action.contributionId,
                cardId: cardEditorState.card?.id,
              },
            })
          }
        />
      )}
      {convertToWorldOpen && activeCard && activeChat && (
        <ConvertToWorldDialog
          card={activeCard}
          chat={activeChat}
          personaName={activePersona.name}
          settings={settings}
          spicy={effectiveSpicy}
          addonHelper={addonSlotHelper}
          onCreate={handleConvertToWorld}
          onClose={() => setConvertToWorldOpen(false)}
        />
      )}
      {whatsNew && (
        <WhatsNewModal
          entries={whatsNew.entries}
          afterUpdate={whatsNew.afterUpdate}
          currentVersion={__APP_VERSION__}
          onClose={closeWhatsNew}
        />
      )}
      <BackgroundAddonHost
        addons={addons}
        getOpenChat={() => (activeChatId ? { chatId: activeChatId } : null)}
      />
    </div>
    </div>
  );
}

const customTitleBar = usesCustomTitleBar();

export default function App() {
  useWindowDragging(customTitleBar);
  return (
    <ToastProvider>
      <StudioShell />
      <UpdateBanner />
    </ToastProvider>
  );
}
