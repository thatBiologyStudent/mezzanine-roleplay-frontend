import { memo, useEffect, useState } from 'react';
import {
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  GitFork,
  History,
  Image as ImageIcon,
  Loader2,
  MessageSquareText,
  Pencil,
  RefreshCw,
  Send,
  Trash2,
  UserSearch,
  X,
} from 'lucide-react';
import type { ChatMessage, MessageStyle, StoryCard, StoryTime, UserPersona } from '../../types';
import { isOwnSender, parseTextThread } from '../../utils/textThread';
import type { ProseTone } from '../ui/ProseRenderer';
import { splitSpeakerSegments, stripStructuredTagsForDisplay } from '../../services/llm/logic';
import { AvatarImage } from '../ui/AvatarImage';
import { ImageLightbox } from '../ui/ImageLightbox';
import { ProseRenderer } from '../ui/ProseRenderer';
import { MessageMenu } from './MessageMenu';
import { TokenBreakdownDialog } from './TokenBreakdownDialog';

export interface SpeakerPortrait {
  name: string;
  avatar_blob_id?: string;
  fallback_avatar_url?: string;
}
import { SceneImageCard } from './SceneImageCard';
import { addonName } from '../addons/HandledBy';

/** One portrait size for every speaker in a prose message: world, character, NPC and persona alike. */
const MESSAGE_PORTRAIT_SIZE = 'h-20 w-20';

interface MessageItemProps {
  message: ChatMessage;
  /** How the card wants replies to look. */
  messageStyle?: MessageStyle;
  card: StoryCard;
  persona: UserPersona;
  siblingIndex: number;
  siblingCount: number;
  isStreaming: boolean;
  isVisualizing: boolean;
  spicyBlurImages: boolean;
  /** Resolve a `[Name]` speaker marker to a portrait (world cards / group chats). */
  resolveSpeaker?: (name: string) => SpeakerPortrait | null;
  /** Render `[Name]` speaker sections (world cards and group chats). */
  speakerMode?: boolean;
  /** Override for the assistant header name (e.g. group chats). */
  headerName?: string;
  onSwipe: (message: ChatMessage, direction: -1 | 1) => void;
  onEdit: (messageId: string, newContent: string) => void;
  onRegenerate: (message: ChatMessage, reason?: string) => void;
  /** Your own messages: write a new reply to this message (older replies stay as branches). */
  onResend?: (message: ChatMessage) => void;
  /** The reply's in-story time (carry-forward resolved by the caller); shown while tracking is on. */
  storyTime?: StoryTime;
  /** Whether the chat tracks in-story time in headers (default on). */
  storyTimeEnabled?: boolean;
  /** Set when this reply moved the story to another day: the new day's name, shown as a marker. */
  newDay?: string;
  onFork: (messageId: string) => void;
  onDelete: (message: ChatMessage) => void;
  /** Rewind: delete every message after this one and reset time/memories/summary. */
  onRewind: (message: ChatMessage) => void;
  onVisualize: (message: ChatMessage, customPrompt?: string) => void;
  onScan?: (message: ChatMessage) => void;
  onSaveSceneImage: (message: ChatMessage) => void;
  onRemoveSceneImage: (messageId: string) => void;
  /** Addon id -> display name, for the "by X" badge on addon-written scene images. */
  addonNames?: Record<string, string>;
}

/** Memoized: a message only redraws when its own data or props change, not on every keystroke or streamed word elsewhere. */
export const MessageItem = memo(function MessageItem({
  message,
  messageStyle = 'prose',
  card,
  persona,
  siblingIndex,
  siblingCount,
  isStreaming,
  isVisualizing,
  spicyBlurImages,
  resolveSpeaker,
  speakerMode = false,
  headerName,
  onSwipe,
  onEdit,
  onRegenerate,
  onResend,
  storyTime,
  storyTimeEnabled = true,
  newDay,
  onFork,
  onDelete,
  onRewind,
  onVisualize,
  onScan,
  onSaveSceneImage,
  onRemoveSceneImage,
  addonNames,
}: MessageItemProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.content);
  const [lightbox, setLightbox] = useState<SpeakerPortrait | null>(null);
  const [regenOpen, setRegenOpen] = useState(false);
  const [regenReason, setRegenReason] = useState('');
  const [tokensOpen, setTokensOpen] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  useEffect(() => setShowOriginal(false), [message.id]);
  const startEdit = () => {
    setShowOriginal(false);
    setEditDraft(message.content);
    setIsEditing(true);
  };

  const isUser = message.role === 'user';
  const isWorld = speakerMode;
  const speakerName = isUser ? persona.name : headerName ?? card.name;
  const contentForDisplay =
    showOriginal && message.pre_polish_content !== undefined ? message.pre_polish_content : message.content;
  const displayContent = isUser ? contentForDisplay : stripStructuredTagsForDisplay(contentForDisplay);
  const segments = !isUser && isWorld ? splitSpeakerSegments(displayContent) : [];
  const hasSpeakerSections = segments.some((seg) => seg.speaker && !/^narrator$/i.test(seg.speaker));
  const avatarBlobId = isUser ? persona.avatar_blob_id : card.avatar_blob_id;
  const avatarFallback = isUser ? persona.fallback_avatar_url : card.fallback_avatar_url;

  const style = messageStyle;
  const isTexting = style === 'texting';
  const sheet = STYLE_SHEETS[style];
  // Styled looks show speaker sections inline ("Name: …") instead of portrait cards.
  const flatContent =
    !isUser && isWorld
      ? segments
          .map((seg) =>
            seg.speaker && !/^narrator$/i.test(seg.speaker) ? `**${seg.speaker}:** ${seg.text}` : seg.text
          )
          .join('\n\n')
      : displayContent;
  const timeLabel = new Date(message.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  /** Who sent a text bubble: an NPC or group member by name, else the card's own character. */
  const threadPortrait = (sender: string): SpeakerPortrait => {
    const known = sender ? resolveSpeaker?.(sender) : null;
    if (known) return known;
    const name = sender || speakerName;
    const s = name.trim().toLowerCase();
    const cardNames = [card.name, card.nickname ?? '', speakerName].map((n) => n.trim().toLowerCase()).filter(Boolean);
    const isCard = !sender || cardNames.some((n) => n === s || n.split(/[\s|]+/)[0] === s || n.startsWith(`${s} `));
    return isCard
      ? { name, avatar_blob_id: card.avatar_blob_id, fallback_avatar_url: card.fallback_avatar_url }
      : { name };
  };

  const renderStyledBody = () => {
    if (isTexting) {
      const items = parseTextThread(flatContent);
      const bubbles = items.some((i) => i.kind === 'bubble')
        ? items
        : [{ kind: 'bubble' as const, sender: speakerName, time: timeLabel, text: flatContent }];
      let lastSender = '';
      return (
        <div className="space-y-1.5">
          {bubbles.map((item, idx) => {
            if (item.kind === 'meta') {
              lastSender = '';
              return (
                <p
                  key={idx}
                  className={`text-center text-[11px] ${item.strong ? 'font-bold tracking-widest text-[#E36574]' : 'italic text-[#7D8590]'}`}
                >
                  {item.text}
                </p>
              );
            }
            const own = isUser || isOwnSender(item.sender, persona.name);
            const senderKey = own ? '(you)' : item.sender;
            const showName = Boolean(item.sender || own) && senderKey !== lastSender;
            lastSender = senderKey;
            const who = own ? { name: persona.name, avatar_blob_id: persona.avatar_blob_id, fallback_avatar_url: persona.fallback_avatar_url } : threadPortrait(item.sender);
            return (
              <div key={idx} className={`flex flex-col ${own ? 'items-end' : 'items-start'}`}>
                {showName && (
                  <span className={`mb-1 mt-1 flex items-center gap-1.5 ${own ? 'mr-1 flex-row-reverse' : 'ml-1'}`}>
                    <AvatarImage
                      blobId={who.avatar_blob_id}
                      fallbackUrl={who.fallback_avatar_url}
                      name={who.name}
                      sizeClass="h-8 w-8"
                      roundedClass="rounded-full"
                      onOpen={() => setLightbox(who)}
                    />
                    <span className={`text-[11px] font-semibold ${own ? 'text-[#7FC8A9]' : 'text-[#8FB59A]'}`}>{who.name}</span>
                  </span>
                )}
                <div
                  className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-[14px] leading-snug shadow ${
                    own ? 'rounded-br-md bg-[#1F5C4A] text-[#F1FFF8]' : 'rounded-bl-md bg-[#23262D] text-[#ECEAE4]'
                  }`}
                >
                  <span className="whitespace-pre-wrap break-words">{item.text}</span>
                  {item.time && (
                    <span className="ml-2 inline-block translate-y-0.5 text-[10px] text-white/45">{item.time}</span>
                  )}
                </div>
              </div>
            );
          })}
          {isStreaming && <p className="ml-2 text-[11px] italic text-[#7D8590]">typing…</p>}
        </div>
      );
    }
    return (
      <div className={sheet.className}>
        {sheet.heading && (
          <p className={sheet.headingClass}>{sheet.heading(isUser ? persona.name : speakerName, timeLabel, isUser)}</p>
        )}
        <ProseRenderer
          content={style === 'terminal' && isUser ? `> ${flatContent}` : flatContent}
          isStreaming={isStreaming}
          tone={sheet.tone}
        />
        {style === 'letters' && (
          <p className="mt-4 text-right font-serif text-sm italic text-[#5A4C34]">
            — {isUser ? persona.name : speakerName}
          </p>
        )}
      </div>
    );
  };

  const handleSaveEdit = (resend = false) => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    onEdit(message.id, trimmed);
    setIsEditing(false);
    if (resend) onResend?.({ ...message, content: trimmed });
  };

  return (
    <article
      aria-label={`${speakerName} message`}
      className={
        isTexting
          ? 'group px-1 py-0.5'
          : `group rounded-xl border px-5 py-4 transition-colors ${
              isUser ? 'border-[#26262F] bg-[#141419]/90 backdrop-blur-sm' : 'border-[#202028] bg-[#101014]/85 backdrop-blur-sm'
            }`
      }
    >
      <div className={isTexting ? (siblingCount > 1 ? 'mb-1 flex justify-end' : 'hidden') : `mb-3 flex items-center gap-3 ${isUser ? 'justify-end' : 'justify-between'}`}>
        {!isTexting && (
        <div className={`flex min-w-0 items-center gap-3 ${isUser ? 'flex-row-reverse' : 'flex-1'}`}>
          <AvatarImage
            blobId={avatarBlobId}
            fallbackUrl={avatarFallback}
            name={speakerName}
            sizeClass={MESSAGE_PORTRAIT_SIZE}
            roundedClass="rounded-xl"
            onOpen={() => setLightbox({ name: speakerName, avatar_blob_id: avatarBlobId ?? undefined, fallback_avatar_url: avatarFallback ?? undefined })}
          />
          <div className={`min-w-0 ${isUser ? 'flex-1' : ''}`}>
            {/* Your own messages mirror the reply header: name beside the portrait, time outside it. */}
            <div className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 ${isUser ? 'flex-row-reverse' : ''}`}>
              <span
                className="font-display text-base font-semibold text-[#F2EFE8]"
              >
                {speakerName}
              </span>
              {!isUser && isWorld && (
                <span className="rounded border border-[#2B2B35] px-1.5 py-px text-[10px] uppercase tracking-wide text-[#9C988D]">
                  Narrator
                </span>
              )}
              <span className="text-xs text-[#706D64]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[11px] text-[#706D64] tabular-nums">
                {storyTimeEnabled && storyTime ? storyTime.label : timeLabel}
              </span>
              {storyTimeEnabled && newDay && (
                <span
                  className="rounded border border-[#3A3324] bg-[#1F1A12] px-1.5 py-px text-[10px] text-[#E8C27E]"
                  title="This reply moved the story to a new day"
                >
                  New day: {newDay}
                </span>
              )}
              {storyTimeEnabled && message.story_time_corrected && (
                <span
                  className="rounded border border-[#2B2B35] px-1.5 py-px text-[10px] text-[#9C988D]"
                  title="The reply's own time didn't fit the story, so the app corrected the clock. Edit it in the Story tab if it's wrong."
                >
                  Clock corrected
                </span>
              )}
              {storyTimeEnabled && message.story_time_by && (
                <span
                  className="text-[10px] text-[#706D64]"
                  title="An addon extension set the clock for this reply"
                >
                  by {addonName(addonNames, message.story_time_by)}
                </span>
              )}
              {message.speaker_by && (
                <span
                  className="text-[10px] text-[#706D64]"
                  title="An addon chose who speaks"
                >
                  picked by {addonName(addonNames, message.speaker_by)}
                </span>
              )}
              {message.polished_by && message.polished_by.length > 0 && (
                <span
                  className="text-[10px] text-[#706D64]"
                  title="Addons edited this reply after it was written"
                >
                  polished by {message.polished_by.map((id) => addonName(addonNames, id) ?? id).join(', ')}
                </span>
              )}
              {message.pre_polish_content !== undefined && (
                <button
                  type="button"
                  className="text-[10px] text-[#706D64] hover:text-[#ECEAE4] hover:underline"
                  onClick={() => setShowOriginal((value) => !value)}
                >
                  {showOriginal ? 'Show polished' : 'Show original'}
                </button>
              )}
              {message.model_used && (
                <>
                  <span className="text-xs text-[#706D64]" aria-hidden="true">
                    ·
                  </span>
                  <span
                    className="truncate font-mono text-[11px] text-[#706D64]"
                    title={message.prompt_by ? `Prompt adjusted by ${addonName(addonNames, message.prompt_by) ?? message.prompt_by}` : undefined}
                  >
                    {message.model_used}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
        )}

        {siblingCount > 1 && (
          <div className="flex shrink-0 items-center gap-1 rounded-md border border-[#262630] bg-[#16161C] px-1 py-0.5">
            <button
              type="button"
              onClick={() => onSwipe(message, -1)}
              disabled={siblingIndex <= 0}
              aria-label="Previous reply branch"
              className="rounded p-1 text-[#CFCBC0] hover:bg-white/5 disabled:opacity-30"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="px-1 font-mono text-[11px] text-[#CFCBC0] tabular-nums">
              {siblingIndex + 1} / {siblingCount}
            </span>
            <button
              type="button"
              onClick={() => onSwipe(message, 1)}
              disabled={siblingIndex >= siblingCount - 1}
              aria-label="Next reply branch"
              className="rounded p-1 text-[#CFCBC0] hover:bg-white/5 disabled:opacity-30"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {!isUser && !isEditing && message.reasoning && (
        <ReasoningBlock text={message.reasoning} live={!!isStreaming && !message.content.trim()} />
      )}
      {isEditing ? (
        <div className="space-y-2.5">
          <textarea
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            rows={Math.max(4, Math.min(14, editDraft.split('\n').length + 2))}
            aria-label="Edit message content"
            className="w-full rounded-lg border border-[#343442] bg-[#0C0C0F] p-3 text-sm leading-relaxed text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setEditDraft(message.content);
                setIsEditing(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B2B35] px-3 py-1.5 text-xs font-medium text-[#CFCBC0] hover:bg-white/5"
            >
              <X className="h-3.5 w-3.5" />
              Cancel
            </button>
            <button
              type="button"
              onClick={() => handleSaveEdit()}
              className={
                isUser && onResend
                  ? 'inline-flex items-center gap-1.5 rounded-lg border border-[#2B2B35] px-3 py-1.5 text-xs font-medium text-[#CFCBC0] hover:bg-white/5'
                  : 'inline-flex items-center gap-1.5 rounded-lg bg-[#D99B3E] px-3 py-1.5 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]'
              }
            >
              <Check className="h-3.5 w-3.5" />
              Save Edit
            </button>
            {isUser && onResend && (
              <button
                type="button"
                onClick={() => handleSaveEdit(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#D99B3E] px-3 py-1.5 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
              >
                <Send className="h-3.5 w-3.5" />
                Save &amp; Resend
              </button>
            )}
          </div>
        </div>
      ) : style !== 'prose' ? (
        renderStyledBody()
      ) : hasSpeakerSections ? (
        <div className="space-y-4">
          {segments.map((seg, idx) => {
            const isLast = idx === segments.length - 1;
            const named = seg.speaker && !/^narrator$/i.test(seg.speaker);
            if (!named) {
              return (
                <ProseRenderer key={idx} content={seg.text} isStreaming={isStreaming && isLast} />
              );
            }
            const portrait = resolveSpeaker?.(seg.speaker!) ?? null;
            return (
              <section
                key={idx}
                aria-label={`${seg.speaker} speaks`}
                className="rounded-lg border border-[#24242D] bg-[#14141A] p-3"
              >
                <header className="mb-2 flex items-center gap-2.5 border-b border-[#202028] pb-2">
                  <AvatarImage
                    blobId={portrait?.avatar_blob_id}
                    fallbackUrl={portrait?.fallback_avatar_url}
                    name={portrait?.name ?? seg.speaker!}
                    sizeClass={MESSAGE_PORTRAIT_SIZE}
                    roundedClass="rounded-xl"
                    onOpen={() =>
                      setLightbox({
                        name: portrait?.name ?? seg.speaker!,
                        avatar_blob_id: portrait?.avatar_blob_id,
                        fallback_avatar_url: portrait?.fallback_avatar_url,
                      })
                    }
                  />
                  <span className="font-display text-base font-semibold text-[#F2EFE8]">
                    {portrait?.name ?? seg.speaker}
                  </span>
                </header>
                <ProseRenderer content={seg.text} isStreaming={isStreaming && isLast} />
              </section>
            );
          })}
        </div>
      ) : (
        <ProseRenderer
          content={
            !isUser && isWorld ? segments.map((seg) => seg.text).join('\n\n') : displayContent
          }
          isStreaming={isStreaming}
        />
      )}

      {!isUser && (message.regen_note || message.respond_as || message.director_note) && (
        <p className="mt-3 text-[11px] text-[#9C988D]">
          {message.director_note && (
            <>
              Director: <span className="italic text-[#B9AEE6]">{message.director_note}</span>.{' '}
            </>
          )}
          {message.respond_as && <>Directed to {message.respond_as}. </>}
          {message.regen_note && <>Rewritten with feedback: <span className="italic">{message.regen_note}</span></>}
        </p>
      )}

      {message.banned_hits && message.banned_hits.length > 0 && (
        <p className="mt-2 text-[11px] text-[#C98A5A]" title="From your banned words list (Settings → Advanced)">
          Banned phrase{message.banned_hits.length > 1 ? 's' : ''}:{' '}
          {message.banned_hits.map((h) => `“${h}”`).join(', ')}
        </p>
      )}

      <StoryNotes message={message} />

      {message.scene_image && (
        <>
          <SceneImageCard
            attachment={message.scene_image}
            blurEnabled={spicyBlurImages}
            isGenerating={isVisualizing}
            onRegenerate={(customPrompt) => onVisualize(message, customPrompt)}
            onSave={() => onSaveSceneImage(message)}
            onRemove={() => onRemoveSceneImage(message.id)}
          />
          {message.scene_image.by_addon && (
            <p className="mt-1 text-[11px] text-[#706D64]">
              by {addonNames?.[message.scene_image.by_addon] ?? message.scene_image.by_addon}
            </p>
          )}
        </>
      )}

      {!isEditing && !isStreaming && (
        <div
          className={
            isTexting
              ? 'mt-1 flex flex-wrap items-center gap-1 text-[11px] text-[#7D8590] opacity-70 transition-opacity group-hover:opacity-100'
              : 'mt-3.5 flex flex-wrap items-center gap-1 border-t border-[#1D1D24] pt-2.5 text-xs text-[#9C988D]'
          }
        >
          {isUser ? (
            <button
              type="button"
              onClick={startEdit}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-white/5 hover:text-[#ECEAE4]"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Edit
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onRegenerate(message)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-white/5 hover:text-[#ECEAE4]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Regenerate
            </button>
          )}

          {isVisualizing && (
            <span className="inline-flex items-center gap-1 px-2 py-1 text-[#D99B3E]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              Visualizing…
            </span>
          )}

          <span className="ml-auto" />
          <MessageMenu
            label={`More actions for this message from ${speakerName}`}
            items={[
              ...(isUser
                ? onResend
                  ? [{ label: 'Resend', icon: <Send />, onSelect: () => onResend(message), hint: 'Write a new reply to this message. Earlier replies stay as branches.' }]
                  : []
                : [
                    { label: 'Edit', icon: <Pencil />, onSelect: startEdit },
                    { label: 'Regenerate with feedback', icon: <MessageSquareText />, onSelect: () => setRegenOpen(true), hint: 'Say what was wrong' },
                    { label: isVisualizing ? 'Visualizing…' : 'Visualize scene', icon: <ImageIcon />, onSelect: () => onVisualize(message), disabled: isVisualizing },
                    ...(onScan
                      ? [{ label: 'Find new NPCs & places', icon: <UserSearch />, onSelect: () => onScan(message), hint: 'Add named people and places from this message that the chat is missing' }]
                      : []),
                  ]),
              { label: 'Token breakdown', icon: <BarChart3 />, onSelect: () => setTokensOpen(true) },
              { label: 'Fork chat from here', icon: <GitFork />, onSelect: () => onFork(message.id) },
              { label: 'Rewind to here', icon: <History />, onSelect: () => onRewind(message), danger: true, hint: 'Deletes every message after this one and resets time, memories and summary' },
              { label: 'Delete', icon: <Trash2 />, onSelect: () => onDelete(message), danger: true },
            ]}
          />
        </div>
      )}

      {regenOpen && !isUser && !isStreaming && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!regenReason.trim()) return;
            onRegenerate(message, regenReason.trim());
            setRegenReason('');
            setRegenOpen(false);
          }}
          className="mt-2.5 space-y-2 rounded-lg border border-[#2C2C36] bg-[#14141A] p-2.5"
        >
          <label htmlFor={`regen-${message.id}`} className="block text-[11px] font-medium text-[#CFCBC0]">
            Why regenerate? What should the new reply avoid or do instead?
          </label>
          <textarea
            id={`regen-${message.id}`}
            rows={2}
            autoFocus
            value={regenReason}
            onChange={(e) => setRegenReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
              }
            }}
            placeholder="e.g. Too long and she spoke for me. Keep it to one paragraph and don't decide my actions."
            className="w-full rounded-md border border-[#2A2A34] bg-[#0D0D11] p-2 text-xs text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRegenOpen(false)}
              className="rounded-md px-2.5 py-1 text-xs text-[#9C988D] hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!regenReason.trim()}
              className="inline-flex items-center gap-1 rounded-md bg-[#D99B3E] px-3 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
            >
              <RefreshCw className="h-3 w-3" />
              Regenerate with feedback
            </button>
          </div>
        </form>
      )}
      {tokensOpen && <TokenBreakdownDialog message={message} onClose={() => setTokensOpen(false)} />}
      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}
    </article>
  );
});

/** The model's thinking: open while it thinks, folded away once the reply starts. */
function ReasoningBlock({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? false;
  return (
    <div className="mb-3 rounded-lg border border-[#24242D] bg-[#111116] text-xs">
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-[#8F8C84] hover:text-[#CFCBC0]"
      >
        <span aria-hidden="true">{shown ? '▾' : '▸'}</span>
        {live ? 'Thinking…' : 'Thoughts'}
        <span className="ml-auto font-mono text-[10px] text-[#5E5B54]">{Math.round(text.length / 3.8)} tokens</span>
      </button>
      {shown && (
        <div
          data-testid="reasoning-text"
          className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words border-t border-[#202028] px-3 py-2 leading-relaxed text-[#8F8C84]"
        >
          {text}
        </div>
      )}
    </div>
  );
}

interface StyleSheet {
  className: string;
  tone: ProseTone;
  headingClass?: string;
  heading?: (name: string, time: string, isUser: boolean) => string;
}

/** The page each message style is written on (texting draws its own bubbles). */
const STYLE_SHEETS: Record<MessageStyle, StyleSheet> = {
  prose: { className: '', tone: 'default' },
  texting: { className: '', tone: 'default' },
  journal: {
    className:
      'rounded-md border border-[#CDBF9F] bg-[#EFE6D2] px-5 py-4 font-serif shadow-inner [background-image:repeating-linear-gradient(transparent,transparent_27px,rgba(120,100,60,0.12)_28px)]',
    tone: 'paper',
    headingClass: 'mb-2 font-serif text-xs uppercase tracking-[0.2em] text-[#8A7652]',
    heading: (name, time) => `${name} · ${time}`,
  },
  letters: {
    className: 'rounded-sm border border-[#CDBF9F] bg-[#F3EAD6] px-6 py-5 font-serif shadow-md',
    tone: 'paper',
    headingClass: 'mb-3 font-serif text-sm italic text-[#5A4C34]',
    heading: (name, _time, isUser) => (isUser ? `My dear correspondent,` : `A letter from ${name}`),
  },
  radio: {
    className: 'rounded-md border border-[#3A3020] bg-[#15130D] px-4 py-3 font-mono text-[13px]',
    tone: 'radio',
    headingClass: 'mb-2 font-mono text-[11px] tracking-widest text-[#A98A52]',
    heading: (name, time, isUser) => `${isUser ? '◉ TX' : '◉ RX'} · ${name.toUpperCase()} · ${time}`,
  },
  terminal: {
    className: 'rounded-md border border-[#1A2E1C] bg-[#050805] px-4 py-3 font-mono text-[13px]',
    tone: 'terminal',
    headingClass: 'mb-2 font-mono text-[11px] text-[#4C9A58]',
    heading: (name, time) => `${name.toLowerCase().replace(/\s+/g, '_')}@term ${time} $`,
  },
};

/**
 * What the reply changed in the story (new people and places, plot threads, a change of scene),
 * closed like a spoiler so reading the reply is not spoiled by a list of names.
 */
function StoryNotes({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(false);
  const notes: Array<{ label: string; name: string; color: string }> = [
    ...(message.spawned_npc_names ?? []).map((name) => ({ label: 'New character', name, color: 'text-[#D99B3E]' })),
    ...(message.spawned_location_names ?? []).map((name) => ({ label: 'Discovered', name, color: 'text-[#8FB59A]' })),
    ...(message.moved_to ? [{ label: 'Moved to', name: message.moved_to, color: 'text-[#8FB59A]' }] : []),
    ...(message.threads_opened ?? []).map((name) => ({ label: 'Story thread opened', name, color: 'text-[#B9AEE6]' })),
    ...(message.threads_resolved ?? []).map((name) => ({ label: 'Story thread resolved', name, color: 'text-[#B9AEE6]' })),
  ];
  if (notes.length === 0) return null;
  return (
    <div className="mt-3 border-t border-[#202028] pt-2 text-xs">
      <button
        type="button"
        className="text-[#7C786F] hover:text-[#CFCBC0]"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? '▾' : '▸'} Story notes ({notes.length})
      </button>
      {open && (
        <ul className="mt-1.5 space-y-0.5">
          {notes.map((n, i) => (
            <li key={i} className="text-[#9C988D]">
              {n.label}: <span className={n.color}>&ldquo;{n.name}&rdquo;</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
