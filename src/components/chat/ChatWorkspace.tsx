import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getEnterToSend } from '../../utils/device';
import {
  Clapperboard,
  Cpu,
  Flame,
  Image as ImageIcon,
  Menu,
  PanelRight,
  Send,
  Settings,
  Square,
  StickyNote,
  UserCircle2,
  WandSparkles,
  X,
} from 'lucide-react';
import type {
  ChatMessage,
  ChatSession,
  MessageStyle,
  SavedImageModel,
  SavedTextModel,
  StoryCard,
  StoryTime,
  UserPersona,
} from '../../types';
import { getChatRoster, DEFAULT_STORY_TIME } from '../../services/llm/logic';
import { AvatarImage } from '../ui/AvatarImage';
import { useBlobUrl } from '../../hooks/useBlobUrl';
import { MessageItem, type SpeakerPortrait } from './MessageItem';
import { useLatestCallback } from '../../hooks/renderStability';
import { CustomOpening } from './CustomOpening';
import { WindowControls, usesCustomTitleBar, windowDragRegion } from '../layout/WindowTitleBar';

const customTitleBar = usesCustomTitleBar();

interface ChatWorkspaceProps {
  card: StoryCard | null;
  /** World card when one participates in the chat, otherwise the primary card. */
  sceneCard: StoryCard | null;
  /** Group chats: other participating cards besides the scene card. */
  groupCards: StoryCard[];
  chat: ChatSession | null;
  allChatMessages: ChatMessage[];
  branchMessages: ChatMessage[];
  personas: UserPersona[];
  activePersona: UserPersona;
  effectiveSpicy: boolean;
  spicyBlurImages: boolean;
  activeModelName: string;
  savedTextModels: SavedTextModel[];
  savedImageModels: SavedImageModel[];
  defaultImageModelLabel: string;
  onPickTextModel: (id: string) => void;
  onPickImageModel: (id: string) => void;
  estimatedTokens: number;
  contextBudget: number;
  matchedMemoryCount: number;
  prunedMessageCount: number;
  isStreaming: boolean;
  streamingMessageId: string | null;
  visualizingMessageId: string | null;
  /** `direction`: a director's note for the reply, sent with the message or on its own. */
  onSendMessage: (text: string, respondAs?: string, direction?: string) => void;
  onStopStreaming: () => void;
  onSwipeMessage: (message: ChatMessage, direction: -1 | 1) => void;
  /** Write my own opening: the AI writes the story's first message from this description. */
  onWriteOpening: (description: string) => void;
  onEditMessage: (messageId: string, newContent: string) => void;
  onRegenerateMessage: (message: ChatMessage, reason?: string) => void;
  onResendMessage: (message: ChatMessage) => void;
  onContinueMessage: (message: ChatMessage) => void;
  onImpersonate: (draft: string, onText: (text: string) => void) => Promise<void>;
  onForkFromMessage: (messageId: string) => void;
  onDeleteMessage: (message: ChatMessage) => void;
  onRewindToMessage: (message: ChatMessage) => void;
  onVisualizeMessage: (message: ChatMessage, customPrompt?: string) => void;
  /** World chats: look for named characters and places in a reply that the chat doesn't have yet. */
  onScanMessage?: (message: ChatMessage) => void;
  onSaveSceneImage: (message: ChatMessage) => void;
  onRemoveSceneImage: (messageId: string) => void;
  onSwitchPersona: (personaId: string) => void;
  onToggleSpicyQuick: () => void;
  onOpenAuthorsNote: () => void;
  onOpenSettings: () => void;
  onOpenLeftDrawer: () => void;
  onOpenRightDrawer: () => void;
  onRenameChat: (title: string) => void;
  /** Backdrop of the current location, shown behind the messages. */
  backgroundBlobId?: string;
  /** How replies look (prose, text thread, journal, …). */
  messageStyle?: MessageStyle;
  /** Addon id -> display name, for the "by X" badge on addon-written scene images. */
  addonNames?: Record<string, string>;
}

export function ChatWorkspace({
  card,
  sceneCard,
  groupCards,
  chat,
  allChatMessages,
  branchMessages,
  personas,
  activePersona,
  effectiveSpicy,
  spicyBlurImages,
  activeModelName,
  savedTextModels,
  savedImageModels,
  defaultImageModelLabel,
  onPickTextModel,
  onPickImageModel,
  estimatedTokens,
  contextBudget,
  matchedMemoryCount,
  prunedMessageCount,
  isStreaming,
  streamingMessageId,
  visualizingMessageId,
  onSendMessage,
  onStopStreaming,
  onSwipeMessage,
  onWriteOpening,
  onEditMessage,
  onRegenerateMessage,
  onResendMessage,
  onContinueMessage,
  onImpersonate,
  onForkFromMessage,
  onDeleteMessage,
  onRewindToMessage,
  onVisualizeMessage,
  onScanMessage,
  onSaveSceneImage,
  onRemoveSceneImage,
  onSwitchPersona,
  onToggleSpicyQuick,
  onOpenAuthorsNote,
  onOpenSettings,
  onOpenLeftDrawer,
  onOpenRightDrawer,
  onRenameChat,
  backgroundBlobId,
  messageStyle = 'prose',
  addonNames,
}: ChatWorkspaceProps) {
  const [composer, setComposer] = useState('');
  const [directorMode, setDirectorMode] = useState(false);
  const [directorNote, setDirectorNote] = useState('');
  const backgroundUrl = useBlobUrl(backgroundBlobId);
  const isTexting = messageStyle === 'texting';
  const storyTimeEnabled = chat?.story_time_enabled !== false;
  // Only an opening on screen (no reply to it yet): another opening can still be written.
  const storyNotStarted =
    branchMessages.length === 1 && branchMessages[0].parent_id === null && branchMessages[0].role === 'assistant';
  // In-story time per message: each message shows the latest known <story_time>,
  // carried forward over messages (greetings, yours) that carry no tag of their own.
  const storyTimeByMessage = useMemo(() => {
    const map = new Map<string, StoryTime>();
    // Messages without their own tag inherit the nearest earlier story time; chats that
    // predate the tag start from the chat's clock, else the card's start, else the default.
    let carry: StoryTime | undefined = chat?.current_story_time ?? sceneCard?.story_start ?? DEFAULT_STORY_TIME;
    for (const msg of branchMessages) {
      if (msg.story_time) carry = msg.story_time;
      if (carry) map.set(msg.id, carry);
    }
    return map;
  }, [branchMessages, chat?.current_story_time, sceneCard?.story_start]);
  // Replies that moved the story to another day get a "New day" marker.
  const newDayByMessage = useMemo(() => {
    const map = new Map<string, string>();
    let prev: StoryTime | undefined;
    for (const msg of branchMessages) {
      const t = msg.story_time;
      if (!t) continue;
      if (prev && (prev.day !== t.day || prev.month.trim().toLowerCase() !== t.month.trim().toLowerCase())) {
        map.set(msg.id, t.weekday.trim() || `Day ${t.day}`);
      }
      prev = t;
    }
    return map;
  }, [branchMessages]);
  const [respondAs, setRespondAs] = useState('');
  const isGroup = groupCards.length > 0;
  const castCharacters = [sceneCard, ...groupCards].filter(
    (c): c is StoryCard => Boolean(c) && c!.type === 'character'
  );
  const speakerMode = sceneCard?.type === 'world' || isGroup;
  const groupHeaderName =
    isGroup && sceneCard?.type !== 'world' ? castCharacters.map((c) => c.name).join(', ') : undefined;
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [branchMessages.length, chat?.id]);

  const resolveSpeaker = useCallback(
    (name: string): SpeakerPortrait | null => {
      if (!card) return null;
      const target = name.trim().toLowerCase();
      const castCards = [card, sceneCard, ...groupCards].filter((c): c is StoryCard => Boolean(c));
      const castMatch =
        castCards.find((c) => c.name.trim().toLowerCase() === target) ??
        castCards.find(
          (c) => c.type === 'character' && c.name.trim().toLowerCase().split(/\s+/)[0] === target.split(/\s+/)[0]
        );
      if (castMatch) {
        return {
          name: castMatch.name,
          avatar_blob_id: castMatch.avatar_blob_id,
          fallback_avatar_url: castMatch.fallback_avatar_url,
        };
      }
      if (target === activePersona.name.trim().toLowerCase()) {
        return {
          name: activePersona.name,
          avatar_blob_id: activePersona.avatar_blob_id,
          fallback_avatar_url: activePersona.fallback_avatar_url,
        };
      }
      const roster = getChatRoster(sceneCard ?? card, chat).map((r) => r.npc);
      const exact = roster.find((n) => n.name.trim().toLowerCase() === target);
      const partial =
        exact ??
        roster.find((n) => {
          const full = n.name.trim().toLowerCase();
          return full.split(/\s+/).includes(target) || target.split(/\s+/).includes(full.split(/\s+/)[0]);
        });
      return partial
        ? {
            name: partial.name,
            avatar_blob_id: partial.avatar_blob_id,
            fallback_avatar_url: partial.fallback_avatar_url,
          }
        : null;
    },
    [card, sceneCard, groupCards, chat, activePersona]
  );

  // Handlers that keep one identity for the life of the view, so the memoized messages
  // don't redraw when the parent re-creates them (it does on every update).
  const swipe = useLatestCallback(onSwipeMessage);
  const edit = useLatestCallback(onEditMessage);
  const regenerate = useLatestCallback(onRegenerateMessage);
  const resend = useLatestCallback(onResendMessage);
  const fork = useLatestCallback(onForkFromMessage);
  const remove = useLatestCallback(onDeleteMessage);
  const rewind = useLatestCallback(onRewindToMessage);
  const visualize = useLatestCallback(onVisualizeMessage);
  const scanLatest = useLatestCallback((m: ChatMessage) => onScanMessage?.(m));
  const scan = onScanMessage ? scanLatest : undefined;
  const saveSceneImage = useLatestCallback(onSaveSceneImage);
  const removeSceneImage = useLatestCallback(onRemoveSceneImage);

  // Swipe position of every message, worked out once per change instead of per message.
  const siblingInfo = useMemo(() => {
    const groups = new Map<string, ChatMessage[]>();
    for (const m of allChatMessages) {
      const key = m.parent_id ?? '';
      const list = groups.get(key);
      if (list) list.push(m);
      else groups.set(key, [m]);
    }
    const info = new Map<string, { index: number; count: number }>();
    for (const list of groups.values()) {
      list.sort((a, b) => a.created_at - b.created_at);
      list.forEach((m, i) => info.set(m.id, { index: i, count: list.length }));
    }
    return info;
  }, [allChatMessages]);

  // The message list only rebuilds when the chat changes, not on every keystroke in the composer.
  const viewCard = sceneCard ?? card;
  const messageList = useMemo(
    () =>
      viewCard
        ? branchMessages.map((msg) => {
            const sib = siblingInfo.get(msg.id) ?? { index: 0, count: 1 };
            const msgPersona = personas.find((p) => p.id === msg.persona_id) ?? activePersona;
            return (
              <MessageItem
                key={msg.id}
                message={msg}
                messageStyle={messageStyle}
                card={viewCard}
                speakerMode={speakerMode}
                headerName={groupHeaderName}
                persona={msgPersona}
                siblingIndex={sib.index}
                siblingCount={sib.count}
                isStreaming={isStreaming && streamingMessageId === msg.id}
                isVisualizing={visualizingMessageId === msg.id}
                spicyBlurImages={spicyBlurImages}
                resolveSpeaker={speakerMode ? resolveSpeaker : undefined}
                onSwipe={swipe}
                onEdit={edit}
                onRegenerate={regenerate}
                onResend={isStreaming ? undefined : resend}
                storyTime={storyTimeEnabled ? storyTimeByMessage.get(msg.id) : undefined}
                storyTimeEnabled={storyTimeEnabled}
                newDay={newDayByMessage.get(msg.id)}
                onFork={fork}
                onDelete={remove}
                onRewind={rewind}
                onVisualize={visualize}
                onScan={scan}
                onSaveSceneImage={saveSceneImage}
                onRemoveSceneImage={removeSceneImage}
                addonNames={addonNames}
              />
            );
          })
        : null,
    // Handlers are stable (useLatestCallback); everything else that a message shows is listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      viewCard,
      branchMessages,
      siblingInfo,
      personas,
      activePersona,
      messageStyle,
      speakerMode,
      groupHeaderName,
      isStreaming,
      streamingMessageId,
      visualizingMessageId,
      spicyBlurImages,
      resolveSpeaker,
      storyTimeEnabled,
      storyTimeByMessage,
      newDayByMessage,
      Boolean(onScanMessage),
    ]
  );

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = composer.trim();
    if (isStreaming) return;
    const note = directorMode ? directorNote.trim() : '';
    setComposer('');
    onSendMessage(trimmed, isGroup && respondAs ? respondAs : undefined, note || undefined);
    if (note) {
      setDirectorNote('');
      setDirectorMode(false);
    }
  };

  const noteOnly = directorMode && Boolean(directorNote.trim()) && !composer.trim();
  const budgetRatio = Math.min(1, contextBudget > 0 ? estimatedTokens / contextBudget : 0);
  const budgetBarColor =
    budgetRatio > 0.9
      ? 'bg-[#C83E4D]'
      : budgetRatio > 0.72
        ? 'bg-[#D99B3E]'
        : 'bg-[#6D8B74]';

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-[#0B0B0D] safe-pt safe-pt-strip">
      {/* Top Studio Bar */}
      <header
        {...windowDragRegion}
        className="flex shrink-0 items-center justify-between gap-3 border-b border-[#212129] bg-[#0F0F13] px-3.5 py-2.5 sm:px-5"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenLeftDrawer}
            aria-label="Open library sidebar"
            className="rounded-lg p-2 text-[#CFCBC0] hover:bg-white/5 hover:text-[#ECEAE4] lg:hidden"
          >
            <Menu className="h-4.5 w-4.5" />
          </button>

          {card && (
            <AvatarImage
              blobId={card.avatar_blob_id}
              fallbackUrl={card.fallback_avatar_url}
              name={card.name}
              sizeClass="h-8 w-8"
            />
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate font-display text-base font-semibold text-[#ECEAE4]">
                {card?.name ?? 'Mezzanine'}
              </h1>
              {chat && (
                <>
                  <span className="hidden text-xs text-[#5A5852] sm:inline" aria-hidden="true">
                    /
                  </span>
                  {editingTitle ? (
                    <input
                      type="text"
                      autoFocus
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onBlur={() => {
                        setEditingTitle(false);
                        if (titleDraft.trim() && titleDraft.trim() !== chat.title) {
                          onRenameChat(titleDraft.trim());
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          setEditingTitle(false);
                          if (titleDraft.trim() && titleDraft.trim() !== chat.title) {
                            onRenameChat(titleDraft.trim());
                          }
                        } else if (e.key === 'Escape') {
                          setEditingTitle(false);
                        }
                      }}
                      aria-label="Rename chat session"
                      className="w-40 rounded border border-[#D99B3E] bg-[#0B0B0D] px-2 py-0.5 text-xs text-[#ECEAE4] focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(chat.title);
                        setEditingTitle(true);
                      }}
                      title="Click to rename session"
                      className="hidden max-w-[200px] truncate text-xs text-[#9C988D] hover:text-[#ECEAE4] sm:inline"
                    >
                      {chat.title}
                    </button>
                  )}
                </>
              )}
            </div>
            <div className="hidden items-center gap-1.5 text-[11px] text-[#706D64] md:flex">
              <span>{card?.type === 'world' ? 'World Mode' : 'Character Mode'}</span>
              <span aria-hidden="true">·</span>
              <span className="max-w-[220px] truncate font-mono">{activeModelName || 'No model set'}</span>
            </div>
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onToggleSpicyQuick}
            aria-pressed={effectiveSpicy}
            aria-label={effectiveSpicy ? 'Spicy Mode' : 'SFW Mode'}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 sm:px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              effectiveSpicy
                ? 'border-[#C83E4D] bg-[#281519] text-[#F5C2C9] hover:bg-[#331A1F]'
                : 'border-[#272731] bg-[#16161C] text-[#CFCBC0] hover:bg-[#1E1E26] hover:text-[#ECEAE4]'
            }`}
          >
            <Flame
              className={`h-3.5 w-3.5 ${effectiveSpicy ? 'text-[#E36574]' : 'text-[#9C988D]'}`}
              aria-hidden="true"
            />
            <span className="sm:hidden">{effectiveSpicy ? 'Spicy' : 'SFW'}</span>
            <span className="hidden sm:inline">{effectiveSpicy ? 'Spicy Mode' : 'SFW Mode'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenAuthorsNote}
            aria-label="Open Author's Note"
            className="hidden items-center gap-1.5 rounded-lg border border-[#272731] bg-[#16161C] px-2.5 py-1.5 text-xs font-medium text-[#CFCBC0] transition-colors hover:bg-[#1E1E26] hover:text-[#ECEAE4] whitespace-nowrap shrink-0 sm:inline-flex"
          >
            <StickyNote className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
            <span>Author&apos;s Note</span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open Studio Settings"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#272731] bg-[#16161C] px-2.5 py-1.5 text-xs font-medium text-[#ECEAE4] transition-colors hover:bg-[#21212B] whitespace-nowrap shrink-0"
          >
            <Settings className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
            <span className="hidden sm:inline">Settings</span>
          </button>

          <button
            type="button"
            onClick={onOpenRightDrawer}
            aria-label="Open story inspector and memories"
            className="rounded-lg border border-[#272731] bg-[#16161C] p-1.5 text-[#CFCBC0] hover:bg-[#21212B] hover:text-[#ECEAE4] xl:hidden"
          >
            <PanelRight className="h-4 w-4" />
          </button>
          {/* The docked inspector holds the window buttons on wide screens. */}
          {customTitleBar && <WindowControls className="ml-1 border-l border-[#272731] pl-1.5 xl:hidden" />}
        </div>
      </header>

      {/* Message Stream, over the current location's backdrop */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      {backgroundUrl && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <img
            src={backgroundUrl}
            alt=""
            className="h-full w-full scale-105 object-cover opacity-70 blur-[1px] transition-opacity duration-700"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-[#0B0B0D]/55 via-[#0B0B0D]/25 to-[#0B0B0D]/70" />
        </div>
      )}
      <div
        ref={scrollRef}
        className="relative flex-1 overflow-y-auto px-3.5 py-6 sm:px-6"
      >
        <div
          className={
            isTexting
              ? 'mx-auto max-w-[460px] space-y-3 rounded-[28px] border border-[#24262B] bg-[#0E1114]/90 p-3 shadow-2xl sm:p-4'
              : 'mx-auto max-w-[780px] space-y-4'
          }
        >
          {!card || !chat ? (
            <div className="rounded-xl border border-dashed border-[#262630] bg-[#111116] p-8 text-center">
              <p className="font-display text-lg text-[#ECEAE4]">
                Select or create a Character or World card to begin
              </p>
              <p className="mt-2 text-xs text-[#9C988D]">
                Import a V2/V3 PNG card or launch the AI Creation Wizard from the left library.
              </p>
            </div>
          ) : branchMessages.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#262630] bg-[#111116] p-8 text-center">
              <p className="font-display text-base text-[#ECEAE4]">
                Blank canvas for {card.name}
              </p>
              <p className="mt-1.5 text-xs text-[#9C988D]">
                Write your opening action or dialogue below to begin the scene.
              </p>
              <div className="mt-4">
                <CustomOpening onWrite={onWriteOpening} disabled={isStreaming} />
              </div>
            </div>
          ) : (
            messageList
          )}
          {card && chat && storyNotStarted && !isStreaming && (
            <CustomOpening onWrite={onWriteOpening} disabled={isStreaming} />
          )}
        </div>
      </div>
      </div>

      {/* Bottom Composer & Live Token Budget Meter */}
      {card && chat && (
        <div className="shrink-0 border-t border-[#212129] bg-[#0F0F13] px-3.5 pt-2.5 safe-pb-3 sm:px-6">
          <div className="mx-auto max-w-[780px] space-y-2">
            {/* Persona & Real Estimated Token Budget Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9C988D]">
              <div className="flex flex-wrap items-center gap-1.5">
                <UserCircle2 className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                <label htmlFor="persona-switcher" className="sr-only">
                  Active User Persona
                </label>
                <select
                  id="persona-switcher"
                  value={activePersona.id}
                  onChange={(e) => onSwitchPersona(e.target.value)}
                  className="rounded-md border border-[#262630] bg-[#15151B] px-2 py-0.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                >
                  {personas.map((p) => (
                    <option key={p.id} value={p.id}>
                      Speaking as {p.name}
                    </option>
                  ))}
                </select>
                <Cpu className="ml-2 h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                <label htmlFor="text-model-picker" className="sr-only">
                  Text model for this chat
                </label>
                <select
                  id="text-model-picker"
                  value={chat.text_model_id ?? ''}
                  onChange={(e) => onPickTextModel(e.target.value)}
                  title="Text model for this chat (manage the list in Settings → Models)"
                  className="max-w-[180px] truncate rounded-md border border-[#262630] bg-[#15151B] px-2 py-0.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                >
                  <option value="">Default · {activeModelName || 'none'}</option>
                  {savedTextModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <ImageIcon className="ml-1 h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                <label htmlFor="image-model-picker" className="sr-only">
                  Image model for this chat
                </label>
                <select
                  id="image-model-picker"
                  value={chat.image_model_id ?? ''}
                  onChange={(e) => onPickImageModel(e.target.value)}
                  title="Image model for this chat (manage the list in Settings → Models)"
                  className="max-w-[160px] truncate rounded-md border border-[#262630] bg-[#15151B] px-2 py-0.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                >
                  <option value="">Default · {defaultImageModelLabel || 'none'}</option>
                  {savedImageModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="font-mono tabular-nums text-[#9C988D]">
                  Est. {estimatedTokens.toLocaleString()} / {contextBudget.toLocaleString()} tok
                </span>
                <span aria-hidden="true" className="text-[#4B4B57]">
                  ·
                </span>
                <span className="tabular-nums text-[#9C988D]">
                  {matchedMemoryCount} {matchedMemoryCount === 1 ? 'memory' : 'memories'} injected
                </span>
                {prunedMessageCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-[#4B4B57]">
                      ·
                    </span>
                    <span className="tabular-nums text-[#D99B3E]">
                      {prunedMessageCount} pruned
                    </span>
                  </>
                )}
                <div
                  aria-hidden="true"
                  className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-[#22222B] sm:block"
                >
                  <div
                    className={`h-full transition-all duration-200 ${budgetBarColor}`}
                    style={{ width: `${Math.round(budgetRatio * 100)}%` }}
                  />
                </div>
              </div>
            </div>

            {isGroup && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#9C988D]">
                <span>Next reply:</span>
                {[{ id: '', label: 'Auto' }, ...castCharacters.map((c) => ({ id: c.name, label: c.name }))].map(
                  (opt) => (
                    <button
                      key={opt.id || 'auto'}
                      type="button"
                      onClick={() => setRespondAs(opt.id)}
                      aria-pressed={respondAs === opt.id}
                      className={`rounded-full border px-2.5 py-0.5 transition-colors ${
                        respondAs === opt.id
                          ? 'border-[#D99B3E] bg-[#1F1A12] text-[#F6E8CC]'
                          : 'border-[#272731] text-[#CFCBC0] hover:bg-white/5'
                      }`}
                    >
                      {opt.label}
                    </button>
                  )
                )}
                {respondAs && <span className="text-[#706D64]">Send with an empty box to let {respondAs} take a turn.</span>}
              </div>
            )}

            {/* Director's note: steers the next reply, sent alone or together with a message */}
            {directorMode && !isStreaming && (
              <div className="mb-2 flex items-start gap-2">
                <Clapperboard className="mt-2.5 h-3.5 w-3.5 shrink-0 text-[#B9AEE6]" aria-hidden="true" />
                <textarea
                  value={directorNote}
                  onChange={(e) => setDirectorNote(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && getEnterToSend()) {
                      e.preventDefault();
                      handleSubmit();
                    }
                    if (e.key === 'Escape') setDirectorMode(false);
                  }}
                  rows={1}
                  autoFocus
                  placeholder={`Director's note for the next reply, e.g. "Mara doesn't know about the letter yet". Not part of the story.`}
                  aria-label="Director's note for the next reply"
                  className="max-h-28 min-h-[38px] flex-1 resize-y rounded-lg border border-[#7E6BC4] bg-[#16141F] px-3 py-2 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#9D8BE0] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setDirectorNote('');
                    setDirectorMode(false);
                  }}
                  aria-label="Remove director's note"
                  className="mt-1.5 rounded p-1 text-[#9C988D] hover:text-[#ECEAE4]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Message Input Form */}
            <form onSubmit={handleSubmit} className="flex items-end gap-2">
              <textarea
                value={composer}
                onChange={(e) => setComposer(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && getEnterToSend()) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                rows={2}
                enterKeyHint={getEnterToSend() ? 'send' : 'enter'}
                placeholder={
                  directorMode
                    ? `Write as ${activePersona.name}, or leave empty to send only the note`
                    : `Write as ${activePersona.name}…${getEnterToSend() ? ' (Shift+Enter for new line)' : ''}`
                }
                aria-label="Message input"
                className="max-h-40 min-h-[56px] flex-1 resize-y rounded-xl border border-[#282832] bg-[#141419] px-3.5 py-2.5 text-sm leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none"
              />
              {!isStreaming && (
                <button
                  type="button"
                  onClick={() => setDirectorMode((v) => !v)}
                  aria-pressed={directorMode}
                  aria-label="Add a director's note: steer the next reply without speaking in character"
                  title="Director's note: tell the AI what should happen or what to fix. Sent with your message (or alone), applies to one reply and never shows up as dialogue."
                  className={`inline-flex h-[52px] w-11 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                    directorMode
                      ? 'border-[#7E6BC4] bg-[#221D33] text-[#C9BEF5]'
                      : 'border-[#282832] bg-[#141419] text-[#CFCBC0] hover:border-[#7E6BC4] hover:text-[#ECEAE4]'
                  }`}
                >
                  <Clapperboard className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
              {!isStreaming && (
                <button
                  type="button"
                  onClick={() => void onImpersonate(composer, setComposer)}
                  aria-label={`Let the AI write your next message as ${activePersona.name}`}
                  title={
                    composer.trim()
                      ? `Impersonate: the AI rewrites your draft as ${activePersona.name}`
                      : `Impersonate: the AI drafts your next message as ${activePersona.name}`
                  }
                  className="inline-flex h-[52px] w-11 shrink-0 items-center justify-center rounded-xl border border-[#282832] bg-[#141419] text-[#CFCBC0] transition-colors hover:border-[#D99B3E] hover:text-[#ECEAE4]"
                >
                  <WandSparkles className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
              {isStreaming ? (
                <button
                  type="button"
                  onClick={onStopStreaming}
                  aria-label="Stop generating response"
                  className="inline-flex h-[52px] shrink-0 items-center gap-1.5 rounded-xl bg-[#C83E4D] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#DC4F5F]"
                >
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label={
                    composer.trim()
                      ? 'Send message'
                      : noteOnly
                        ? "Send only the director's note"
                        : 'Continue the scene without a message'
                  }
                  title={composer.trim() || noteOnly ? undefined : 'Send nothing: the story moves on without you'}
                  className={`inline-flex h-[52px] shrink-0 items-center gap-1.5 rounded-xl px-4 text-xs font-semibold transition-colors disabled:opacity-40 ${
                    effectiveSpicy
                      ? 'bg-[#C83E4D] text-white hover:bg-[#DC4F5F]'
                      : 'bg-[#D99B3E] text-[#0B0B0D] hover:bg-[#E5AB52]'
                  }`}
                >
                  {noteOnly ? (
                    <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {composer.trim() ? 'Send' : noteOnly ? 'Direct' : 'Continue'}
                </button>
              )}
            </form>
          </div>
        </div>
      )}
    </main>
  );
}
