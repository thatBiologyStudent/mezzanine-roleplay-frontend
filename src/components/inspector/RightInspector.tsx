import { useState } from 'react';
import { SavedTextarea } from '../ui/SavedTextarea';
import {
  ArrowUpToLine,
  BookMarked,
  Brain,
  Check,
  CircleSlash,
  Heart,
  ListTodo,
  RotateCcw,
  Download,
  Edit3,
  FileText,
  Globe2,
  Flame,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
  X,
  Upload,
} from 'lucide-react';
import { StoryPlanPanel, type StoryPlanView } from './StoryPlanPanel';
import { ChatAddonsTab } from '../addons/ChatAddonsTab';
import { HandledBy, addonName, type SlotOwnerInfo } from '../addons/HandledBy';
import type {
  ArtStyle,
  AppSettings,
  ChatSession,
  StoryThread,
  StoryTime,
  UserPersona,
  Lorebook,
  MemoryEntry,
  SpicyOverride,
  StoryCard,
  WorldLocation,
  WorldNpc,
} from '../../types';
import type { AddonInfo } from '../../services/addons/types';
import {
  cardRelationKey,
  getChatLocations,
  getChatRoster,
  linkedCardLoreEntries,
  isThreadForgotten,
  threadLimits,
  HOSTILITY_NAMES,
  PACING_NAMES,
  MONTH_NAMES,
  WEEKDAY_NAMES,
  DEFAULT_STORY_TIME,
  DEFAULT_MEMORY_LIMIT,
  type MemoryRecall,
  type RecallEntry,
} from '../../services/llm/logic';
import type { EmbedderState } from '../../services/memory/semantic';
import { useBlobUrl } from '../../hooks/useBlobUrl';
import { AvatarImage } from '../ui/AvatarImage';
import { FileDropTarget } from '../ui/FileDropTarget';
import { DEFAULT_SUMMARY_WORDS, SUMMARY_WORDS_MAX, SUMMARY_WORDS_MIN } from '../../services/llm/client';
import { WindowControls, usesCustomTitleBar, windowDragRegion } from '../layout/WindowTitleBar';

const customTitleBar = usesCustomTitleBar();
// Next to the window buttons there is less room: five tabs in the 328px
// inspector must fit without clipping, so the custom title bar uses tighter
// padding and a slightly smaller text size.
const tabPad = customTitleBar ? 'flex-auto px-1' : 'px-1.5';
const tabText = customTitleBar ? 'text-[11px]' : 'text-xs';

export type InspectorTab = 'card' | 'story' | 'memory' | 'notes' | 'addons';

interface RightInspectorProps {
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  card: StoryCard | null;
  /** The world card when one participates (group chats), otherwise the primary card. */
  sceneCard: StoryCard | null;
  allCards: StoryCard[];
  chat: ChatSession | null;
  lorebooks: Lorebook[];
  memories: MemoryEntry[];
  branchLength: number;
  matchedMemoryIds: string[];
  matchedLoreIds: string[];
  effectiveSpicy: boolean;
  /** Selectable art styles (Settings → Images); the chat's pick overrides the default. */
  artStyles: ArtStyle[];
  defaultArtStyleId: string;
  isExtractingMemory: boolean;
  isUpdatingSummary: boolean;
  generatingNpcId: string | null;
  onEditCard: () => void;
  onExportCard: (format: 'v2_png' | 'v3_png' | 'v3_json') => void;
  onToggleNpcActive: (npcId: string, source: 'card' | 'chat') => void;
  onAddNpc: (draft: { name: string; short_description: string; visual_tags: string }) => void;
  onDeleteNpc: (npc: WorldNpc) => void;
  onPromoteNpc: (npc: WorldNpc) => void;
  onGenerateNpcPortrait: (npc: WorldNpc, source: 'card' | 'chat') => void;
  onUploadNpcPortrait: (npc: WorldNpc, source: 'card' | 'chat', dropped?: File) => void;
  onAddLocation: (draft: { name: string; description: string }) => void;
  onDeleteLocation: (loc: WorldLocation) => void;
  onPromoteLocation: (loc: WorldLocation) => void;
  onOpenLorebooks: () => void;
  onUpdateChat: (patch: Partial<ChatSession>) => void;
  onAddMemory: (content: string, keywords: string[], pinned: boolean) => void;
  onUpdateMemory: (id: string, patch: Partial<MemoryEntry>) => void;
  onDeleteMemory: (id: string) => void;
  isFixingKeywords: boolean;
  /** Why each memory goes with the next reply. */
  memoryRecall: MemoryRecall;
  /** Meaning-based recall setting, and the state of its model. */
  semanticMemory: boolean;
  embedder: EmbedderState;
  onToggleSemanticMemory: (enabled: boolean) => void;
  onFixMemoryKeywords: () => void;
  onRunMemoryExtractionNow: () => void;
  onRunSummaryNow: () => void;
  onExportMarkdown: () => void;
  /** The persona you are playing in this chat. */
  persona: UserPersona;
  isUpdatingRelations: boolean;
  onRunRelationsNow: () => void;
  /** Your persona's progress note on the scene card. */
  onUpdateProgress: (text: string) => void;
  generatingBackgroundId: string | null;
  onGenerateBackground: (location: WorldLocation, source: 'card' | 'chat') => void;
  onCloseMobile?: () => void;
  /** Story tab: the chat's story plan and where the branch on screen stands in it. */
  storyPlan: StoryPlanView | null;
  canSkipPlanStep: boolean;
  onPlanQuestions: () => Promise<string[]>;
  onCreatePlan: (questions: string[], answers: string | null) => Promise<void>;
  onSkipPlanStep: () => void;
  onPushPlanStep: () => void;
  onDropPlan: () => void;
  /** Character chats only: copy this chat onto a new world card. */
  onConvertToWorld?: () => void;
  /** Installed extensions (isExtension) for the Addons tab; empty hides the tab. */
  extensions: AddonInfo[];
  /** App settings, for effective global values in the per-chat settings form. */
  appSettings: AppSettings;
  /** Who handles each pipeline slot for this chat (undefined = built-in). */
  slotOwners: Partial<Record<string, SlotOwnerInfo>>;
  /** Addon id -> display name, for "by X" badges. */
  addonNames?: Record<string, string>;
  /** Open Settings on the Addons tab (the tab's footer link). */
  onOpenAddonSettings?: () => void;
}

export function RightInspector({
  activeTab,
  onChangeTab,
  card,
  sceneCard,
  allCards,
  chat,
  lorebooks,
  memories,
  branchLength,
  matchedMemoryIds,
  matchedLoreIds,
  effectiveSpicy,
  artStyles,
  defaultArtStyleId,
  isExtractingMemory,
  isUpdatingSummary,
  generatingNpcId,
  onEditCard,
  onExportCard,
  onToggleNpcActive,
  onAddNpc,
  onDeleteNpc,
  onPromoteNpc,
  onGenerateNpcPortrait,
  onUploadNpcPortrait,
  onAddLocation,
  onDeleteLocation,
  onPromoteLocation,
  onOpenLorebooks,
  onUpdateChat,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  isFixingKeywords,
  memoryRecall,
  semanticMemory,
  embedder,
  onToggleSemanticMemory,
  onFixMemoryKeywords,
  onRunMemoryExtractionNow,
  onRunSummaryNow,
  onExportMarkdown,
  persona,
  isUpdatingRelations,
  onRunRelationsNow,
  onUpdateProgress,
  generatingBackgroundId,
  onGenerateBackground,
  onCloseMobile,
  storyPlan,
  canSkipPlanStep,
  onPlanQuestions,
  onCreatePlan,
  onSkipPlanStep,
  onPushPlanStep,
  onDropPlan,
  onConvertToWorld,
  extensions,
  appSettings,
  slotOwners,
  addonNames,
  onOpenAddonSettings,
}: RightInspectorProps) {
  const [threadDraft, setThreadDraft] = useState('');
  const [editingStoryTime, setEditingStoryTime] = useState(false);
  const [storyTimeDraft, setStoryTimeDraft] = useState<StoryTime | null>(null);
  const [showClosedThreads, setShowClosedThreads] = useState(false);
  const [addingNpc, setAddingNpc] = useState(false);
  const [npcName, setNpcName] = useState('');
  const [npcDesc, setNpcDesc] = useState('');
  const [npcVisual, setNpcVisual] = useState('');

  const [addingMem, setAddingMem] = useState(false);
  const summaryWords = chat?.summary_max_words ?? DEFAULT_SUMMARY_WORDS;
  const [memContent, setMemContent] = useState('');
  const [memKeywords, setMemKeywords] = useState('');
  const [memPinned, setMemPinned] = useState(false);
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editMemContent, setEditMemContent] = useState('');
  const [editMemKeywords, setEditMemKeywords] = useState('');

  const [addingLoc, setAddingLoc] = useState(false);
  const [locName, setLocName] = useState('');
  const [locDesc, setLocDesc] = useState('');

  const matchedSet = new Set(matchedMemoryIds);
  const recallById = new Map(memoryRecall.log.map((r) => [r.id, r]));
  const memoryById = new Map(memories.map((m) => [m.id, m]));
  const matchedLoreSet = new Set(matchedLoreIds);
  // The Addons tab shows only when at least one extension is installed (enabled or not:
  // the user may switch one on for just this chat). Apps never count.
  const showAddonsTab = extensions.length > 0;
  const worldCard = sceneCard?.type === 'world' ? sceneCard : null;
  const roster = worldCard ? getChatRoster(worldCard, chat) : [];
  const locations = worldCard ? getChatLocations(worldCard, chat) : [];
  const memberCards = (chat?.member_card_ids ?? [])
    .filter((id) => id !== card?.id)
    .map((id) => allCards.find((c) => c.id === id))
    .filter((c): c is StoryCard => Boolean(c));
  const castCards = card ? [card, ...memberCards] : [];
  const castHasWorld = castCards.some((c) => c.type === 'world');
  const addableCards = allCards.filter((c) => !castCards.some((m) => m.id === c.id));
  const [memberPick, setMemberPick] = useState('');
  const linkedIds = new Set([
    ...castCards.flatMap((c) => c.linked_lorebook_ids ?? []),
    ...(chat?.lorebook_ids ?? []),
  ]);
  const linkedBooks = lorebooks.filter((b) => linkedIds.has(b.id));
  const ownLoreEntries = [...castCards.flatMap((c) => c.lorebook), ...linkedBooks.flatMap((b) => b.entries)];
  const cardsById = new Map(allCards.map((c) => [c.id, c]));
  const booksById = new Map(lorebooks.map((b) => [b.id, b]));
  const allLoreEntries = [
    ...ownLoreEntries,
    ...linkedCardLoreEntries(castCards, (id) => cardsById.get(id), ownLoreEntries, (id) => booksById.get(id)),
  ];

  const handleSubmitLocation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!locName.trim()) return;
    onAddLocation({ name: locName.trim(), description: locDesc.trim() });
    setLocName('');
    setLocDesc('');
    setAddingLoc(false);
  };

  const handleSubmitNpc = (e: React.FormEvent) => {
    e.preventDefault();
    if (!npcName.trim()) return;
    onAddNpc({
      name: npcName.trim(),
      short_description: npcDesc.trim(),
      visual_tags: npcVisual.trim(),
    });
    setNpcName('');
    setNpcDesc('');
    setNpcVisual('');
    setAddingNpc(false);
  };

  const handleSubmitMemory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!memContent.trim()) return;
    const keys = memKeywords
      .split(',')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    onAddMemory(memContent.trim(), keys, memPinned);
    setMemContent('');
    setMemKeywords('');
    setMemPinned(false);
    setAddingMem(false);
  };

  return (
    <aside
      aria-label="Story Inspector, Memories, and Author's Note"
      className="flex h-full w-full flex-col border-l border-[#23232B] bg-[#101014] safe-pt safe-pb safe-pr"
    >
      <div {...windowDragRegion} className="flex items-center justify-between gap-1.5 border-b border-[#23232B] px-2 py-3">
        <div
          role="tablist"
          aria-label="Inspector sections"
          className={`${customTitleBar ? 'flex gap-0' : showAddonsTab ? 'grid grid-cols-5 gap-0.5' : 'grid grid-cols-4 gap-1'} min-w-0 flex-1 rounded-lg bg-[#16161C] p-0.5`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'card'}
            onClick={() => onChangeTab('card')}
            className={`rounded-md ${tabPad} py-1.5 ${tabText} font-medium transition-colors whitespace-nowrap ${
              activeTab === 'card'
                ? 'bg-[#252530] text-[#ECEAE4]'
                : 'text-[#9C988D] hover:text-[#ECEAE4]'
            }`}
          >
            {card?.type === 'world' ? 'World' : 'Card'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'story'}
            onClick={() => onChangeTab('story')}
            className={`rounded-md ${tabPad} py-1.5 ${tabText} font-medium transition-colors whitespace-nowrap ${
              activeTab === 'story'
                ? 'bg-[#252530] text-[#ECEAE4]'
                : 'text-[#9C988D] hover:text-[#ECEAE4]'
            }`}
          >
            Story
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'memory'}
            onClick={() => onChangeTab('memory')}
            className={`rounded-md ${tabPad} py-1.5 ${tabText} font-medium transition-colors whitespace-nowrap ${
              activeTab === 'memory'
                ? 'bg-[#252530] text-[#ECEAE4]'
                : 'text-[#9C988D] hover:text-[#ECEAE4]'
            }`}
          >
            Memory
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'notes'}
            onClick={() => onChangeTab('notes')}
            className={`rounded-md ${tabPad} py-1.5 ${tabText} font-medium transition-colors whitespace-nowrap ${
              activeTab === 'notes'
                ? 'bg-[#252530] text-[#ECEAE4]'
                : 'text-[#9C988D] hover:text-[#ECEAE4]'
            }`}
          >
            Notes
          </button>
          {showAddonsTab && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'addons'}
              onClick={() => onChangeTab('addons')}
              className={`rounded-md ${tabPad} py-1.5 ${tabText} font-medium transition-colors whitespace-nowrap ${
                activeTab === 'addons'
                  ? 'bg-[#252530] text-[#ECEAE4]'
                  : 'text-[#9C988D] hover:text-[#ECEAE4]'
              }`}
            >
              Addons
            </button>
          )}
        </div>

        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close inspector drawer"
            className="rounded-lg p-1.5 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4] xl:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        )}
        {customTitleBar && <WindowControls />}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4">
        {activeTab === 'card' && card && (
          <div className="space-y-6">
            <div className="flex items-start gap-3">
              <AvatarImage
                blobId={card.avatar_blob_id}
                fallbackUrl={card.fallback_avatar_url}
                name={card.name}
                sizeClass="h-14 w-14"
              />
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-base font-semibold text-[#ECEAE4] truncate">
                  {card.name}
                </h2>
                <p className="mt-0.5 text-xs text-[#9C988D]">
                  {card.type === 'world' ? 'World / RPG Card' : 'Character Card'}
                  {card.tags.length > 0 && ` · ${card.tags.slice(0, 3).join(' · ')}`}
                </p>
                <button
                  type="button"
                  onClick={onEditCard}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-[#2C2C36] bg-[#18181F] px-2.5 py-1 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C]"
                >
                  <Edit3 className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                  Edit Card & AI Assist
                </button>
              </div>
            </div>

            {chat && (
              <div className="rounded-lg border border-[#24242E] bg-[#121217] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                    <Users className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                    Chat Members ({castCards.length})
                  </h3>
                  {castCards.length > 1 && <span className="text-[11px] text-[#9C988D]">Group chat</span>}
                </div>
                <ul className="space-y-1.5">
                  {castCards.map((member) => (
                    <li key={member.id} className="flex items-center gap-2">
                      <AvatarImage
                        blobId={member.avatar_blob_id}
                        fallbackUrl={member.fallback_avatar_url}
                        name={member.name}
                        sizeClass="h-7 w-7"
                      />
                      <span className="min-w-0 flex-1 truncate text-xs text-[#ECEAE4]">{member.name}</span>
                      <span className="text-[10px] uppercase tracking-wide text-[#706D64]">
                        {member.type === 'world' ? 'World' : 'Character'}
                        {member.id === card.id ? ' · host' : ''}
                      </span>
                      {member.id !== card.id && (
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateChat({
                              member_card_ids: (chat.member_card_ids ?? []).filter((id) => id !== member.id),
                            })
                          }
                          aria-label={`Remove ${member.name} from this chat`}
                          className="rounded p-0.5 text-[#706D64] hover:text-[#E36574]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {addableCards.length > 0 && (
                  <div className="mt-2.5 flex items-center gap-1.5">
                    <select
                      value={memberPick}
                      onChange={(e) => setMemberPick(e.target.value)}
                      aria-label="Add a card to this chat"
                      className="min-w-0 flex-1 rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    >
                      <option value="">Add character or world…</option>
                      {addableCards.map((c) => (
                        <option key={c.id} value={c.id} disabled={c.type === 'world' && castHasWorld}>
                          {c.name} ({c.type === 'world' ? 'world' : 'character'})
                          {c.type === 'world' && castHasWorld ? ' · one world per chat' : ''}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!memberPick}
                      onClick={() => {
                        const picked = allCards.find((c) => c.id === memberPick);
                        if (!picked || (picked.type === 'world' && castHasWorld)) return;
                        onUpdateChat({ member_card_ids: [...(chat.member_card_ids ?? []), picked.id] });
                        setMemberPick('');
                      }}
                      className="rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
                    >
                      Add
                    </button>
                  </div>
                )}
                <p className="mt-2 text-[11px] leading-relaxed text-[#706D64]">
                  Mix characters and up to one world. Replies use speaker sections with portraits.
                </p>
              </div>
            )}

            {chat && card.type === 'character' && !castHasWorld && onConvertToWorld && (
              <div className="rounded-lg border border-[#24242E] bg-[#121217] p-3">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                  <Globe2 className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                  Grown into a world?
                </h3>
                <p className="mt-1 text-[11px] leading-relaxed text-[#706D64]">
                  Copy this chat onto a new world card, with {card.nickname?.trim() || card.name} as an NPC and the people and
                  places the story found on the roster. This chat stays as it is.
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-[#706D64]">
                  Made for carrying on this story in the app: the new card gets a premise and rules, but no scenario,
                  opening or example scenes, and the people and places stay with the chat. For a complete world card
                  to share or export, build it in Edit Card & AI Assist instead.
                </p>
                <button
                  type="button"
                  onClick={onConvertToWorld}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-[#2C2C36] bg-[#18181F] px-2.5 py-1 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C]"
                >
                  Turn into a world…
                </button>
              </div>
            )}

            {card.description && (
              <div>
                <h3 className="text-xs font-semibold text-[#CFCBC0]">
                  {card.type === 'world' ? 'World Premise' : 'Description'}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#9C988D]">
                  {card.description}
                </p>
              </div>
            )}

            {card.visual_tags && (
              <div>
                <h3 className="text-xs font-semibold text-[#CFCBC0]">Visual Tags</h3>
                <p className="mt-1 font-mono text-[11px] leading-relaxed text-[#9C988D]">
                  {card.visual_tags}
                </p>
              </div>
            )}

            {worldCard && (
              <div className="border-t border-[#23232B] pt-4">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Users className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
                    <h3 className="text-xs font-semibold text-[#ECEAE4]">
                      NPC Roster ({roster.length})
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAddingNpc((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#1C1C22]"
                  >
                    <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add to Chat
                  </button>
                </div>

                {addingNpc && (
                  <form
                    onSubmit={handleSubmitNpc}
                    className="mb-3 space-y-2 rounded-lg border border-[#2A2A34] bg-[#14141A] p-3"
                  >
                    <input
                      type="text"
                      value={npcName}
                      onChange={(e) => setNpcName(e.target.value)}
                      placeholder="NPC Name"
                      required
                      className="w-full rounded-md border border-[#2B2B35] bg-[#0D0D11] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    />
                    <textarea
                      value={npcDesc}
                      onChange={(e) => setNpcDesc(e.target.value)}
                      placeholder="Short role & demeanor"
                      rows={2}
                      className="w-full rounded-md border border-[#2B2B35] bg-[#0D0D11] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={npcVisual}
                      onChange={(e) => setNpcVisual(e.target.value)}
                      placeholder="Visual tags for portrait generation"
                      className="w-full rounded-md border border-[#2B2B35] bg-[#0D0D11] px-2.5 py-1.5 font-mono text-[11px] text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    />
                    <p className="text-[11px] text-[#706D64]">
                      Added to this chat only. Prewritten NPCs are edited in the Card Editor.
                    </p>
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAddingNpc(false)}
                        className="rounded-md px-2.5 py-1 text-xs text-[#9C988D] hover:bg-white/5"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
                      >
                        Save NPC
                      </button>
                    </div>
                  </form>
                )}

                {roster.length === 0 ? (
                  <p className="text-xs leading-relaxed text-[#706D64]">
                    No NPCs yet. Characters the AI introduces join this chat automatically; they
                    are not written to the world card.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {roster.map(({ npc, source, active }) => (
                      <li
                        key={npc.id}
                        className="rounded-lg border border-[#24242E] bg-[#141419] p-2.5"
                      >
                        <div className="flex items-start gap-2.5">
                          <FileDropTarget onFile={(f) => onUploadNpcPortrait(npc, source, f)} className="shrink-0">
                            <AvatarImage
                              blobId={npc.avatar_blob_id}
                              fallbackUrl={npc.fallback_avatar_url}
                              name={npc.name}
                              sizeClass="h-10 w-10"
                            />
                          </FileDropTarget>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-xs font-semibold text-[#ECEAE4]">
                                  {npc.name}
                                </span>
                                <span
                                  title={
                                    source === 'card'
                                      ? 'Prewritten on the world card (exported with it)'
                                      : 'Met in this chat (not exported with the card)'
                                  }
                                  className={`shrink-0 rounded px-1 py-px text-[9px] font-semibold uppercase tracking-wide ${
                                    source === 'card'
                                      ? 'bg-[#22222B] text-[#9C988D]'
                                      : 'bg-[#1E2A22] text-[#8FB59A]'
                                  }`}
                                >
                                  {source === 'card' ? 'Card' : 'Chat'}
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={() => onToggleNpcActive(npc.id, source)}
                                className={`shrink-0 text-[11px] font-medium ${
                                  active
                                    ? 'text-[#D99B3E]'
                                    : 'text-[#706D64] hover:text-[#CFCBC0]'
                                }`}
                              >
                                {active ? 'In Scene' : 'Offstage'}
                              </button>
                            </div>
                            {npc.short_description && (
                              <p className="mt-1 text-[11px] leading-relaxed text-[#9C988D]">
                                {npc.short_description}
                              </p>
                            )}
                            {chat?.npc_relations?.[npc.id]?.note && (
                              <p className="mt-1 flex gap-1 text-[11px] leading-relaxed text-[#C7A3B0]">
                                <Heart className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>{chat.npc_relations[npc.id].note}</span>
                              </p>
                            )}
                            <div className="mt-2 flex items-center gap-3">
                              <button
                                type="button"
                                disabled={generatingNpcId === npc.id}
                                onClick={() => onGenerateNpcPortrait(npc, source)}
                                className="inline-flex items-center gap-1 text-[11px] text-[#CFCBC0] hover:text-[#D99B3E] disabled:opacity-50"
                              >
                                {generatingNpcId === npc.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ImageIcon className="h-3 w-3" />
                                )}
                                Generate
                              </button>
                              <button
                                type="button"
                                onClick={() => onUploadNpcPortrait(npc, source)}
                                aria-label={`Upload a portrait for ${npc.name}`}
                                className="inline-flex items-center gap-1 text-[11px] text-[#CFCBC0] hover:text-[#D99B3E]"
                              >
                                <Upload className="h-3 w-3" />
                                Upload
                              </button>
                              {source === 'chat' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onPromoteNpc(npc)}
                                    title="Make this a prewritten NPC on the world card"
                                    className="inline-flex items-center gap-1 text-[11px] text-[#CFCBC0] hover:text-[#D99B3E]"
                                  >
                                    <ArrowUpToLine className="h-3 w-3" />
                                    Add to Card
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onDeleteNpc(npc)}
                                    aria-label={`Remove NPC ${npc.name} from this chat`}
                                    className="ml-auto text-[#706D64] hover:text-[#E36574]"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {worldCard && (
              <div className="border-t border-[#23232B] pt-4">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <MapPin className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
                    <h3 className="text-xs font-semibold text-[#ECEAE4]">
                      Locations ({locations.length})
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAddingLoc((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#1C1C22]"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add to Chat
                  </button>
                </div>

                {chat && locations.length > 0 && (
                  <label className="mb-3 block">
                    <span className="text-[11px] text-[#9C988D]">Current location</span>
                    <select
                      value={chat.current_location_id ?? ''}
                      onChange={(e) =>
                        onUpdateChat({ current_location_id: e.target.value || undefined })
                      }
                      className="mt-1 w-full rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    >
                      <option value="">(not set)</option>
                      {locations.map(({ location }) => (
                        <option key={location.id} value={location.id}>
                          {location.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {addingLoc && (
                  <form
                    onSubmit={handleSubmitLocation}
                    className="mb-3 space-y-2 rounded-lg border border-[#2A2A34] bg-[#14141A] p-3"
                  >
                    <input
                      type="text"
                      value={locName}
                      onChange={(e) => setLocName(e.target.value)}
                      placeholder="Location name"
                      required
                      className="w-full rounded-md border border-[#2B2B35] bg-[#0D0D11] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    />
                    <textarea
                      value={locDesc}
                      onChange={(e) => setLocDesc(e.target.value)}
                      placeholder="What it looks like, who is there, what matters about it"
                      rows={2}
                      className="w-full rounded-md border border-[#2B2B35] bg-[#0D0D11] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAddingLoc(false)}
                        className="rounded-md px-2.5 py-1 text-xs text-[#9C988D] hover:bg-white/5"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
                      >
                        Save Location
                      </button>
                    </div>
                  </form>
                )}

                {locations.length === 0 ? (
                  <p className="text-xs leading-relaxed text-[#706D64]">
                    No locations yet. Add prewritten ones in the Card Editor; places the AI
                    discovers appear here for this chat.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {locations.map(({ location, source }) => (
                      <li
                        key={location.id}
                        className={`rounded-lg border p-2.5 ${
                          chat?.current_location_id === location.id
                            ? 'border-[#D99B3E]/50 bg-[#1A1610]'
                            : 'border-[#24242E] bg-[#141419]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-[#ECEAE4]">
                            {location.name}
                          </span>
                          <span
                            className={`shrink-0 rounded px-1 py-px text-[9px] font-semibold uppercase tracking-wide ${
                              source === 'card'
                                ? 'bg-[#22222B] text-[#9C988D]'
                                : 'bg-[#1E2A22] text-[#8FB59A]'
                            }`}
                          >
                            {source === 'card' ? 'Card' : 'Discovered'}
                          </span>
                        </div>
                        {location.description && (
                          <p className="mt-1 text-[11px] leading-relaxed text-[#9C988D]">
                            {location.description}
                          </p>
                        )}
                        <div className="mt-1.5 flex items-center gap-2">
                          <BackdropThumb blobId={location.background_blob_id} name={location.name} />
                          <button
                            type="button"
                            disabled={generatingBackgroundId !== null}
                            onClick={() => onGenerateBackground(location, source)}
                            className="inline-flex items-center gap-1 text-[11px] text-[#CFCBC0] hover:text-[#D99B3E] disabled:opacity-50"
                          >
                            {generatingBackgroundId === location.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <ImageIcon className="h-3 w-3" />
                            )}
                            {location.background_blob_id ? 'New backdrop' : 'Generate backdrop'}
                          </button>
                        </div>
                        {source === 'chat' && (
                          <div className="mt-1.5 flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => onPromoteLocation(location)}
                              className="inline-flex items-center gap-1 text-[11px] text-[#CFCBC0] hover:text-[#D99B3E]"
                            >
                              <ArrowUpToLine className="h-3 w-3" />
                              Add to Card
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteLocation(location)}
                              aria-label={`Remove location ${location.name}`}
                              className="ml-auto text-[#706D64] hover:text-[#E36574]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="border-t border-[#23232B] pt-4">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-semibold text-[#CFCBC0]">
                    Lorebook ({allLoreEntries.length})
                  </h3>
                  <HandledBy owner={slotOwners['lorebook.match']} />
                </div>
                <span className="font-mono text-[11px] text-[#706D64] tabular-nums">
                  {matchedLoreIds.length} active
                </span>
              </div>
              {linkedBooks.length > 0 && (
                <p className="mb-2 text-[11px] text-[#9C988D]">
                  Linked: {linkedBooks.map((b) => b.name).join(' · ')}
                </p>
              )}
              {allLoreEntries.length === 0 ? (
                <p className="text-xs text-[#706D64]">
                  No lore yet. Write entries or let the AI draft them in the Lorebook Manager.
                </p>
              ) : (
                <ul className="max-h-64 space-y-2 overflow-y-auto pr-1">
                  {allLoreEntries.map((entry) => {
                    const active = matchedLoreSet.has(entry.id);
                    return (
                      <li
                        key={entry.id}
                        className="border-b border-[#1E1E26] pb-2 last:border-b-0"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-[#ECEAE4]">
                            {entry.name || entry.keys[0] || 'Entry'}
                          </span>
                          <span
                            className={`text-[11px] ${
                              active ? 'text-[#D99B3E]' : 'text-[#706D64]'
                            }`}
                          >
                            {!entry.enabled
                              ? 'Disabled'
                              : entry.constant
                                ? 'Constant'
                                : active
                                  ? 'Triggered'
                                  : 'Idle'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#706D64]">
                          {entry.keys.join(' · ')}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
              <button
                type="button"
                onClick={onOpenLorebooks}
                className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#16161C] px-3 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#202029]"
              >
                <BookMarked className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                Open Lorebook Manager
              </button>
            </div>

            <div className="border-t border-[#23232B] pt-4">
              <h3 className="mb-2 text-xs font-semibold text-[#CFCBC0]">
                Export Interoperable Card
              </h3>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => onExportCard('v2_png')}
                  className="flex items-center justify-center gap-1 rounded-md border border-[#2A2A34] bg-[#16161C] px-2 py-1.5 text-[11px] font-medium text-[#CFCBC0] hover:bg-[#202029] hover:text-[#ECEAE4]"
                >
                  <Download className="h-3 w-3" />
                  V2 PNG
                </button>
                <button
                  type="button"
                  onClick={() => onExportCard('v3_png')}
                  className="flex items-center justify-center gap-1 rounded-md border border-[#2A2A34] bg-[#16161C] px-2 py-1.5 text-[11px] font-medium text-[#CFCBC0] hover:bg-[#202029] hover:text-[#ECEAE4]"
                >
                  <Download className="h-3 w-3" />
                  V3 PNG
                </button>
                <button
                  type="button"
                  onClick={() => onExportCard('v3_json')}
                  className="flex items-center justify-center gap-1 rounded-md border border-[#2A2A34] bg-[#16161C] px-2 py-1.5 text-[11px] font-medium text-[#CFCBC0] hover:bg-[#202029] hover:text-[#ECEAE4]"
                >
                  <Download className="h-3 w-3" />
                  JSON
                </button>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'story' && chat && (
          <div className="space-y-5">
            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                Story Time &amp; Pacing
                <HandledBy owner={slotOwners['clock']} />
              </h3>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={chat.story_time_enabled !== false}
                  onChange={(e) => onUpdateChat({ story_time_enabled: e.target.checked })}
                  className="mt-0.5 h-3.5 w-3.5 accent-[#D99B3E]"
                />
                <span className="text-[11px] leading-relaxed text-[#9C988D]">
                  Track in-story time in message headers
                  {chat.current_story_time ? ` (now: ${chat.current_story_time.label})` : ''}. Off shows the
                  real clock instead. The AI ends each reply with a <code>&lt;story_time/&gt;</code> tag; when it is
                  missing or doesn't fit the reply, a short check reads the reply and sets the clock.
                </span>
              </label>
              {chat.story_time_enabled !== false && (
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-[#9C988D]">
                      Clock now:{' '}
                      <span className="font-mono text-[#CFCBC0]">
                        {chat.current_story_time?.label ?? DEFAULT_STORY_TIME.label}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setStoryTimeDraft(chat.current_story_time ?? { ...DEFAULT_STORY_TIME });
                        setEditingStoryTime((v) => !v);
                      }}
                      className="rounded-md px-2 py-0.5 text-[11px] font-medium text-[#D99B3E] hover:bg-[#1C1C22]"
                    >
                      {editingStoryTime ? 'Close' : 'Edit clock'}
                    </button>
                  </div>
                  {editingStoryTime && storyTimeDraft && (
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <label className="block">
                        <span className="block text-[10px] text-[#706D64]">Month</span>
                        <select
                          value={MONTH_NAMES.includes(storyTimeDraft.month) ? storyTimeDraft.month : MONTH_NAMES[0]}
                          onChange={(e) => setStoryTimeDraft({ ...storyTimeDraft, month: e.target.value })}
                          className="mt-0.5 w-full rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                        >
                          {MONTH_NAMES.map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="block text-[10px] text-[#706D64]">Day</span>
                        <input
                          type="number"
                          min={1}
                          max={31}
                          value={storyTimeDraft.day}
                          onChange={(e) => setStoryTimeDraft({ ...storyTimeDraft, day: Math.max(1, Number(e.target.value) || 1) })}
                          className="mt-0.5 w-full rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1.5 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                        />
                      </label>
                      <label className="block">
                        <span className="block text-[10px] text-[#706D64]">Weekday</span>
                        <select
                          value={WEEKDAY_NAMES.includes(storyTimeDraft.weekday) ? storyTimeDraft.weekday : WEEKDAY_NAMES[0]}
                          onChange={(e) => setStoryTimeDraft({ ...storyTimeDraft, weekday: e.target.value })}
                          className="mt-0.5 w-full rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                        >
                          {WEEKDAY_NAMES.map((w) => (
                            <option key={w} value={w}>{w}</option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="block text-[10px] text-[#706D64]">Time (24h)</span>
                        <input
                          type="time"
                          value={storyTimeDraft.time}
                          onChange={(e) => e.target.value && setStoryTimeDraft({ ...storyTimeDraft, time: e.target.value })}
                          className="mt-0.5 w-full rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1.5 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                        />
                      </label>
                      <div className="col-span-2 flex justify-end gap-1.5 sm:col-span-4">
                        <button
                          type="button"
                          onClick={() => setEditingStoryTime(false)}
                          className="rounded-md px-2.5 py-1 text-xs text-[#9C988D] hover:bg-white/5"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const st = { ...storyTimeDraft, label: `${storyTimeDraft.month} - Day ${storyTimeDraft.day} - ${storyTimeDraft.weekday} - ${storyTimeDraft.time}` };
                            onUpdateChat({ current_story_time: st });
                            setEditingStoryTime(false);
                          }}
                          className="rounded-md bg-[#D99B3E] px-3 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
                        >
                          Set clock
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
              <label className="block">
                <span className="block text-[11px] text-[#9C988D]">
                  Pacing: how fast the AI moves through the plot
                </span>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="range"
                    min={1}
                    max={5}
                    step={1}
                    value={chat.pacing ?? 3}
                    onChange={(e) => onUpdateChat({ pacing: Number(e.target.value) })}
                    aria-label="Story pacing"
                    className="flex-1 accent-[#D99B3E]"
                  />
                  <span className="w-16 text-right font-mono text-[11px] text-[#CFCBC0]">
                    {PACING_NAMES[(chat.pacing ?? 3) - 1]}
                  </span>
                </div>
              </label>
              <label className="block">
                <span className="block text-[11px] text-[#9C988D]">
                  World attitude: how the world treats you (middle = model default)
                </span>
                <div className="mt-1 flex items-center gap-2">
                  <span className="w-14 shrink-0 text-[10px] text-[#E36574]">Hostile</span>
                  <input
                    type="range"
                    min={-2}
                    max={2}
                    step={1}
                    value={chat.hostility ?? 0}
                    onChange={(e) => onUpdateChat({ hostility: Number(e.target.value) })}
                    aria-label="World hostility"
                    className="flex-1 accent-[#D99B3E]"
                  />
                  <span className="w-20 shrink-0 text-right font-mono text-[11px] text-[#CFCBC0]">
                    {HOSTILITY_NAMES[(chat.hostility ?? 0) + 2]}
                  </span>
                  <span className="w-12 shrink-0 text-right text-[10px] text-[#8FB59A]">Gentle</span>
                </div>
              </label>
            </div>
            <StoryPlanPanel
              key={chat.id}
              view={storyPlan}
              canSkip={canSkipPlanStep}
              onAskQuestions={onPlanQuestions}
              onCreate={onCreatePlan}
              onSkip={onSkipPlanStep}
              onPush={onPushPlanStep}
              onDrop={onDropPlan}
              owner={slotOwners['storyPlan.create']}
              planByAddon={chat.story_plan?.by_addon}
              addonNames={addonNames}
            />
            {(() => {
              const threads = chat.threads ?? [];
              const open = threads.filter((t) => t.status === 'open');
              const closed = threads.filter((t) => t.status !== 'open');
              const setThreads = (next: StoryThread[]) => onUpdateChat({ threads: next });
              const patchThread = (id: string, patch: Partial<StoryThread>) =>
                setThreads(threads.map((t) => (t.id === id ? { ...t, ...patch, updated_at: Date.now() } : t)));
              const row = (t: StoryThread) => {
                const forgotten = isThreadForgotten(t, branchLength);
                return (
                  <li key={t.id} className="rounded-lg border border-[#24242E] bg-[#141419] p-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`min-w-0 text-xs ${t.status === 'open' ? 'text-[#ECEAE4]' : 'text-[#706D64] line-through'}`}
                      >
                        {t.title}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1 py-px text-[9px] font-semibold uppercase tracking-wide ${
                          t.status === 'resolved'
                            ? 'bg-[#1E2A22] text-[#8FB59A]'
                            : t.status === 'dropped' || t.status === 'faded'
                              ? 'bg-[#22222B] text-[#706D64]'
                              : t.pinned
                                ? 'bg-[#2A2013] text-[#D99B3E]'
                                : forgotten
                                  ? 'bg-[#2A1A1D] text-[#E39AA4]'
                                  : 'bg-[#1C2230] text-[#9DB4E0]'
                        }`}
                      >
                        {t.status === 'open' ? (t.pinned ? 'Pinned' : forgotten ? 'Forgotten' : 'Open') : t.status}
                      </span>
                    </div>
                    {t.by_addon && (
                      <p className="mt-1 text-[10px] text-[#706D64]">by {addonName(addonNames, t.by_addon)}</p>
                    )}
                    <div className="mt-1.5 flex items-center gap-3 text-[11px]">
                      {t.status === 'open' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => patchThread(t.id, { pinned: !t.pinned, touched_at_msg: branchLength })}
                            title="Pinned threads are brought back into the story soon"
                            className="inline-flex items-center gap-1 text-[#CFCBC0] hover:text-[#D99B3E]"
                          >
                            {t.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
                            {t.pinned ? 'Unpin' : 'Pin'}
                          </button>
                          <button
                            type="button"
                            onClick={() => patchThread(t.id, { status: 'resolved', pinned: false })}
                            className="inline-flex items-center gap-1 text-[#CFCBC0] hover:text-[#8FB59A]"
                          >
                            <Check className="h-3 w-3" />
                            Resolve
                          </button>
                          <button
                            type="button"
                            onClick={() => patchThread(t.id, { status: 'dropped', pinned: false })}
                            title="Drop: the AI stops tracking it"
                            className="inline-flex items-center gap-1 text-[#CFCBC0] hover:text-[#E36574]"
                          >
                            <CircleSlash className="h-3 w-3" />
                            Drop
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => patchThread(t.id, { status: 'open', touched_at_msg: branchLength })}
                          className="inline-flex items-center gap-1 text-[#CFCBC0] hover:text-[#D99B3E]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reopen
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setThreads(threads.filter((x) => x.id !== t.id))}
                        aria-label={`Delete thread ${t.title}`}
                        className="ml-auto text-[#706D64] hover:text-[#E36574]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </li>
                );
              };
              return (
                <div className="space-y-3">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                    <ListTodo className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
                    Story Threads ({open.length} open)
                    <HandledBy owner={slotOwners['threads']} />
                  </h3>
                  <p className="text-[11px] leading-relaxed text-[#706D64]">
                    Plot hooks the AI opens, settles and drops on its own. The most recently active ones go into the
                    prompt; pin one to have it woven back in. Threads untouched for a while show as forgotten, later
                    they fade (you can reopen them).
                  </p>
                  {(() => {
                    const limits = threadLimits(chat);
                    const numberField = (
                      label: string,
                      title: string,
                      value: number,
                      min: number,
                      max: number,
                      onChange: (v: number) => void
                    ) => (
                      <label className="flex items-center justify-between gap-2 text-[11px] text-[#CFCBC0]" title={title}>
                        <span>{label}</span>
                        <input
                          type="number"
                          min={min}
                          max={max}
                          value={value}
                          onChange={(e) => {
                            const v = Math.round(Number(e.target.value));
                            if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
                          }}
                          className="w-14 rounded-md border border-[#2A2A34] bg-[#141419] px-1.5 py-0.5 text-right text-xs tabular-nums text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                        />
                      </label>
                    );
                    return (
                      <div className="space-y-1.5 rounded-lg border border-[#24242E] bg-[#121217] p-2.5">
                        {numberField(
                          'Threads the AI sees',
                          'Open threads that go into the prompt: the most recently active ones. Pinned threads always go in on top.',
                          limits.shown,
                          1,
                          Math.min(10, limits.maxOpen),
                          (v) => onUpdateChat({ thread_prompt_count: v })
                        )}
                        {numberField(
                          'Max open threads',
                          'Most threads open at once. Past it, the least active unpinned thread fades; when the list is full the AI is told to settle one first.',
                          limits.maxOpen,
                          1,
                          15,
                          (v) => onUpdateChat({ thread_max_open: v })
                        )}
                      </div>
                    );
                  })()}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const title = threadDraft.trim();
                      if (!title) return;
                      const now = Date.now();
                      setThreads([
                        ...threads,
                        {
                          id: `thr-${crypto.randomUUID().slice(0, 8)}`,
                          title,
                          status: 'open',
                          touched_at_msg: branchLength,
                          created_at: now,
                          updated_at: now,
                        },
                      ]);
                      setThreadDraft('');
                    }}
                    className="flex gap-1.5"
                  >
                    <input
                      type="text"
                      value={threadDraft}
                      onChange={(e) => setThreadDraft(e.target.value)}
                      placeholder="Add a thread, e.g. Find the lighthouse key"
                      aria-label="New story thread"
                      className="min-w-0 flex-1 rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!threadDraft.trim()}
                      className="rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
                    >
                      Add
                    </button>
                  </form>
                  {open.length === 0 ? (
                    <p className="text-xs text-[#706D64]">No open threads yet.</p>
                  ) : (
                    <ul className="space-y-2">{open.map(row)}</ul>
                  )}
                  {closed.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowClosedThreads((v) => !v)}
                        className="text-[11px] text-[#9C988D] hover:text-[#ECEAE4]"
                      >
                        {showClosedThreads ? 'Hide' : 'Show'} resolved, dropped & faded ({closed.length})
                      </button>
                      {showClosedThreads && <ul className="mt-2 space-y-2">{closed.map(row)}</ul>}
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="space-y-2 border-t border-[#23232B] pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                    <Heart className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
                    How People See {persona.name}
                  </h3>
                  <HandledBy owner={slotOwners['relations']} />
                </div>
                <button
                  type="button"
                  disabled={isUpdatingRelations}
                  onClick={onRunRelationsNow}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#1C1C22] disabled:opacity-50"
                >
                  {isUpdatingRelations ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Update now
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-[#706D64]">
                Private notes on trust, grudges and debts. Updated with each memory scan; a note is only sent to
                the AI while that person is in the scene. You can edit them.
              </p>
              {(() => {
                const people = [
                  ...castCards
                    .filter((c) => c.type === 'character')
                    .map((c) => ({ key: cardRelationKey(c.id), name: c.name })),
                  ...roster.map((r) => ({ key: r.npc.id, name: r.npc.name })),
                ].filter((p) => chat.npc_relations?.[p.key] || castCards.some((c) => cardRelationKey(c.id) === p.key));
                if (people.length === 0) {
                  return <p className="text-xs text-[#706D64]">No impressions yet. They form as you play.</p>;
                }
                return (
                  <ul className="space-y-2">
                    {people.map((p) => (
                      <li key={p.key}>
                        <label className="block">
                          <span className="text-[11px] font-semibold text-[#CFCBC0]">{p.name}</span>
                          <SavedTextarea
                            rows={2}
                            value={chat.npc_relations?.[p.key]?.note ?? ''}
                            onSave={(text) =>
                              onUpdateChat({
                                npc_relations: {
                                  ...(chat.npc_relations ?? {}),
                                  [p.key]: { note: text, updated_at: Date.now() },
                                },
                              })
                            }
                            placeholder={`How ${p.name} sees ${persona.name}…`}
                            className="mt-1 w-full rounded-md border border-[#2A2A34] bg-[#141419] p-2 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none"
                          />
                        </label>
                      </li>
                    ))}
                  </ul>
                );
              })()}
            </div>

            {sceneCard && (
              <div className="space-y-2 border-t border-[#23232B] pt-4">
                <label htmlFor="persona-progress" className="block text-xs font-semibold text-[#ECEAE4]">
                  {persona.name}&apos;s Progress in {sceneCard.name}
                </label>
                <p className="text-[11px] leading-relaxed text-[#706D64]">
                  Kept per persona on this {sceneCard.type === 'world' ? 'world' : 'card'} and carried into new
                  chats. New chats with this card start as the persona you last played.
                </p>
                <SavedTextarea
                  id="persona-progress"
                  rows={4}
                  value={sceneCard.persona_progress?.[persona.id] ?? ''}
                  onSave={onUpdateProgress}
                  placeholder="Standing, achievements, allies, goals… (filled in automatically as you play)"
                  className="w-full rounded-lg border border-[#262630] bg-[#141419] p-2.5 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#706D64] focus:border-[#D99B3E] focus:outline-none"
                />
              </div>
            )}
          </div>
        )}

        {activeTab === 'memory' && chat && (
          <div className="space-y-5">
            <div className="space-y-3 border-b border-[#23232B] pb-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                  <Brain className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
                  Memory & Summary Engine
                </h3>
                <HandledBy owner={slotOwners['memory.extract']} />
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                {(
                  [
                    ['Scan depth', 'How many recent messages memories are matched against', chat.scan_depth, 1, 40, (v: number) => onUpdateChat({ scan_depth: Math.max(1, v || 1) })],
                    ['Max recall', 'Most memories sent with a reply, best matches first (pinned ones always go and are not counted)', chat.memory_limit ?? DEFAULT_MEMORY_LIMIT, 0, 40, (v: number) => onUpdateChat({ memory_limit: Math.max(0, Math.min(40, v || 0)) })],
                    ['Memory scan', 'Scan for new memories every this many messages (0 = off)', chat.memory_interval, 0, 50, (v: number) => onUpdateChat({ memory_interval: Math.max(0, v || 0) })],
                    ['Summary', 'Update the story summary every this many messages (0 = off)', chat.summary_interval, 0, 60, (v: number) => onUpdateChat({ summary_interval: Math.max(0, v || 0) })],
                  ] as const
                ).map(([label, hint, value, min, max, set]) => {
                  // An addon owning memory.recall picks the memories itself: the
                  // Max recall limit no longer applies, so the control is greyed out.
                  const recallOwned = label === 'Max recall' && slotOwners['memory.recall'] !== undefined;
                  const control = (
                    <label className="flex items-center justify-between gap-2" title={hint}>
                      <span className="truncate text-[11px] text-[#9C988D]">{label}</span>
                      <input
                        type="number"
                        min={min}
                        max={max}
                        value={value}
                        onChange={(e) => set(Number(e.target.value))}
                        aria-label={label}
                        className="w-12 shrink-0 rounded-md border border-[#2A2A34] bg-[#141419] px-1.5 py-1 text-right font-mono text-xs text-[#ECEAE4] tabular-nums focus:border-[#D99B3E] focus:outline-none"
                      />
                    </label>
                  );
                  return recallOwned ? (
                    <div key={label} className="opacity-50 pointer-events-none" aria-disabled="true">
                      {control}
                      <p className="mt-0.5 text-[10px] text-[#706D64]">The addon picks which memories go in.</p>
                    </div>
                  ) : (
                    <div key={label}>{control}</div>
                  );
                })}
              </div>
              <p className="text-[10px] text-[#706D64]">Memory scan and summary run every that many messages; 0 turns them off.</p>

              <label className="flex items-start gap-2 rounded-md border border-[#23232B] bg-[#141419] px-2.5 py-2 text-[11px] text-[#CFCBC0]">
                <input
                  type="checkbox"
                  checked={semanticMemory}
                  onChange={(e) => onToggleSemanticMemory(e.target.checked)}
                  className="mt-0.5 rounded border-[#343442] bg-[#0D0D11]"
                />
                <span className="min-w-0 flex-1">
                  <span className="font-medium text-[#ECEAE4]">Recall by meaning</span>{' '}
                  <span className="text-[#706D64]">(experimental, all chats)</span>
                  <span className="block text-[#706D64]">
                    {!semanticMemory
                      ? 'Off: memories are found by shared words and keywords only.'
                      : embedder.status === 'ready'
                        ? 'Model ready: memories are also found by what they mean.'
                        : embedder.status === 'failed'
                          ? `Model could not load (${embedder.error}). Using words only; retry in Settings → Advanced.`
                          : 'Loading model… using words only until it is ready.'}
                  </span>
                </span>
              </label>

              <p className="text-[11px] leading-relaxed text-[#706D64]">
                {(() => {
                  const remaining = (interval: number, last: number) => {
                    const base = last > branchLength ? 0 : last;
                    return Math.max(0, interval - (branchLength - base));
                  };
                  const memPart =
                    chat.memory_interval > 0
                      ? `Memory scan in ${remaining(chat.memory_interval, chat.last_memory_msg_count)} msg`
                      : 'Memory scan off';
                  const sumPart =
                    chat.summary_interval > 0
                      ? `summary in ${remaining(chat.summary_interval, chat.last_summary_msg_count)} msg`
                      : 'summary off';
                  return `${memPart} · ${sumPart}. Runs automatically after replies.`;
                })()}
              </p>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isExtractingMemory}
                  onClick={onRunMemoryExtractionNow}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#17171D] px-2.5 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222B] disabled:opacity-50"
                >
                  {isExtractingMemory ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5 text-[#D99B3E]" />
                  )}
                  Extract Now
                </button>
                <button
                  type="button"
                  disabled={isUpdatingSummary}
                  onClick={onRunSummaryNow}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#17171D] px-2.5 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222B] disabled:opacity-50"
                >
                  {isUpdatingSummary ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-[#D99B3E]" />
                  )}
                  Summarize
                </button>
              </div>
            </div>

            <div className="space-y-1.5 border-b border-[#23232B] pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="rolling-summary-input" className="block text-xs font-semibold text-[#CFCBC0]">
                  Rolling Story Summary
                </label>
                <HandledBy owner={slotOwners['summary']} />
                {chat.summary_by && (
                  <span className="text-[11px] text-[#706D64]">
                    Written by {addonNames?.[chat.summary_by] ?? chat.summary_by}
                  </span>
                )}
              </div>
              <SavedTextarea
                id="rolling-summary-input"
                value={chat.rolling_summary ?? ''}
                onSave={(text) => onUpdateChat({ rolling_summary: text })}
                rows={4}
                placeholder="Story So Far summary — always injected into the prompt when present…"
                className="w-full rounded-lg border border-[#262630] bg-[#141419] p-2.5 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#706D64] focus:border-[#D99B3E] focus:outline-none"
              />
              <div className="flex items-center justify-between text-[11px] text-[#706D64]">
                <span>{chat.rolling_summary.trim() ? `${chat.rolling_summary.trim().split(/\s+/).length} words` : 'No summary yet'}</span>
                <span>About {Math.round((summaryWords * 1.35) / 100) * 100} tokens in every prompt at full length</span>
              </div>
              {/* An addon owning the summary slot decides the length; the slider stays
                  as the fallback for when the addon's call falls back. */}
              <div className={slotOwners['summary'] ? 'opacity-50 pointer-events-none' : ''} aria-disabled={slotOwners['summary'] ? true : undefined}>
                <label htmlFor="summary-length" className="flex items-center gap-2.5 pt-1 text-xs text-[#CFCBC0]">
                  <span className="shrink-0">Length</span>
                  <input
                    id="summary-length"
                    type="range"
                    min={SUMMARY_WORDS_MIN}
                    max={SUMMARY_WORDS_MAX}
                    step={100}
                    value={summaryWords}
                    onChange={(e) => onUpdateChat({ summary_max_words: Number(e.target.value) })}
                    className="min-w-0 flex-1 accent-[#D99B3E]"
                  />
                  <span className="w-[76px] shrink-0 text-right tabular-nums">up to {summaryWords.toLocaleString()} words</span>
                </label>
                {slotOwners['summary'] && <p className="pt-1 text-[11px] text-[#706D64]">The addon decides the length.</p>}
              </div>
              <p className="text-[11px] leading-relaxed text-[#706D64]">
                The summary keeps events in order and gets longer as the story does. Past this length the oldest parts are
                condensed first. Takes effect at the next update.
              </p>
            </div>

            <div>
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-xs font-semibold text-[#ECEAE4]">
                  Memories ({memories.length})
                </span>
                <div className="flex items-center gap-1">
                  <HandledBy owner={slotOwners['memory.keywords']} />
                  <button
                    type="button"
                    onClick={onFixMemoryKeywords}
                    disabled={isFixingKeywords || memories.length === 0}
                    title="Re-extract distinctive, non-shared trigger keywords for all memories with the utility model"
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#9C988D] hover:bg-[#1C1C22] hover:text-[#D99B3E] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isFixingKeywords ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    {isFixingKeywords ? 'Fixing…' : 'Fix Keywords'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddingMem((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#D99B3E] hover:bg-[#1C1C22]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Memory
                  </button>
                </div>
              </div>

              {addingMem && (
                <form
                  onSubmit={handleSubmitMemory}
                  className="mb-3 space-y-2 rounded-lg border border-[#2C2C36] bg-[#14141A] p-3"
                >
                  <textarea
                    value={memContent}
                    onChange={(e) => setMemContent(e.target.value)}
                    placeholder="Key plot fact, relationship shift, or inventory item…"
                    rows={3}
                    required
                    aria-label="New memory content"
                    className="w-full rounded-md border border-[#2A2A34] bg-[#0D0D11] p-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={memKeywords}
                    onChange={(e) => setMemKeywords(e.target.value)}
                    placeholder="Trigger keywords (comma-separated)"
                    aria-label="Memory trigger keywords"
                    className="w-full rounded-md border border-[#2A2A34] bg-[#0D0D11] px-2.5 py-1.5 font-mono text-[11px] text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                  />
                  <label className="flex items-center gap-2 text-xs text-[#CFCBC0]">
                    <input
                      type="checkbox"
                      checked={memPinned}
                      onChange={(e) => setMemPinned(e.target.checked)}
                      className="rounded border-[#343442] bg-[#0D0D11]"
                    />
                    Pin memory (always inject into prompt)
                  </label>
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAddingMem(false)}
                      className="rounded-md px-2.5 py-1 text-xs text-[#9C988D] hover:bg-white/5"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded-md bg-[#D99B3E] px-3 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
                    >
                      Save Memory
                    </button>
                  </div>
                </form>
              )}

              {memories.length > 0 && (
                <RecallLog recall={memoryRecall} memoryById={memoryById} slotOwners={slotOwners} />
              )}

              {memories.length === 0 ? (
                <p className="text-xs leading-relaxed text-[#706D64]">
                  No memories yet. Memories are extracted automatically every {chat.memory_interval}{' '}
                  messages or can be added manually above.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {memories.map((mem) => {
                    const isMatched = matchedSet.has(mem.id);
                    const isEditingThis = editingMemId === mem.id;
                    return (
                      <li
                        key={mem.id}
                        className="rounded-lg border border-[#23232C] bg-[#141419] p-3"
                      >
                        {isEditingThis ? (
                          <div className="space-y-2">
                            <textarea
                              value={editMemContent}
                              onChange={(e) => setEditMemContent(e.target.value)}
                              rows={3}
                              className="w-full rounded-md border border-[#2E2E38] bg-[#0D0D11] p-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                            />
                            <input
                              type="text"
                              value={editMemKeywords}
                              onChange={(e) => setEditMemKeywords(e.target.value)}
                              className="w-full rounded-md border border-[#2E2E38] bg-[#0D0D11] px-2 py-1 font-mono text-[11px] text-[#ECEAE4]"
                            />
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingMemId(null)}
                                className="rounded px-2 py-1 text-xs text-[#9C988D] hover:bg-white/5"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onUpdateMemory(mem.id, {
                                    content: editMemContent.trim(),
                                    keywords: editMemKeywords
                                      .split(',')
                                      .map((k) => k.trim().toLowerCase())
                                      .filter(Boolean),
                                  });
                                  setEditingMemId(null);
                                }}
                                className="rounded bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#0B0B0D]"
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                              <span
                                className={
                                  mem.pinned
                                    ? 'font-medium text-[#D99B3E]'
                                    : isMatched
                                      ? 'font-medium text-emerald-400'
                                      : 'text-[#706D64]'
                                }
                              >
                                {mem.pinned
                                  ? 'Pinned · Always Active'
                                  : isMatched
                                    ? `Recalled · ${recallReason(recallById.get(mem.id))}`
                                    : 'Dormant'}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => onUpdateMemory(mem.id, { pinned: !mem.pinned })}
                                  aria-label={mem.pinned ? 'Unpin memory' : 'Pin memory'}
                                  className="rounded p-1 text-[#9C988D] hover:bg-white/5 hover:text-[#D99B3E]"
                                >
                                  {mem.pinned ? (
                                    <PinOff className="h-3.5 w-3.5 text-[#D99B3E]" />
                                  ) : (
                                    <Pin className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMemId(mem.id);
                                    setEditMemContent(mem.content);
                                    setEditMemKeywords(mem.keywords.join(', '));
                                  }}
                                  aria-label="Edit memory"
                                  className="rounded p-1 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onDeleteMemory(mem.id)}
                                  aria-label="Delete memory"
                                  className="rounded p-1 text-[#706D64] hover:bg-white/5 hover:text-[#E36574]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                            <p className="text-xs leading-relaxed text-[#E2DFD6]">{mem.content}</p>
                            {mem.keywords.length > 0 && (
                              <p className="mt-1.5 font-mono text-[11px] text-[#706D64]">
                                {mem.keywords.join(' · ')}
                              </p>
                            )}
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}

        {activeTab === 'notes' && chat && (
          <div className="space-y-5">
            <div className="space-y-2">
              <label
                htmlFor="authors-note-textarea"
                className="block text-xs font-semibold text-[#ECEAE4]"
              >
                Author&apos;s Note
              </label>
              <p className="text-[11px] leading-relaxed text-[#9C988D]">
                Injected silently into the message list at depth N turns from the bottom to guide
                pacing, atmosphere, or immediate plot beats.
              </p>
              <SavedTextarea
                id="authors-note-textarea"
                value={chat.authors_note ?? ''}
                onSave={(text) => onUpdateChat({ authors_note: text })}
                rows={5}
                placeholder="e.g., Maintain slow-burn tension; let rain intensify outside the skylight…"
                className="w-full rounded-lg border border-[#262630] bg-[#141419] p-2.5 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#706D64] focus:border-[#D99B3E] focus:outline-none"
              />
              <label className="flex items-center justify-between pt-1">
                <span className="text-xs text-[#CFCBC0]">Injection Depth (turns from bottom)</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={chat.authors_note_depth}
                  onChange={(e) =>
                    onUpdateChat({
                      authors_note_depth: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-16 rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1 text-right font-mono text-xs text-[#ECEAE4] tabular-nums focus:border-[#D99B3E] focus:outline-none"
                />
              </label>
            </div>

            <div className="space-y-2 border-t border-[#23232B] pt-4">
              <h3 className="text-xs font-semibold text-[#ECEAE4]">
                Auto-Visualize Scenes
              </h3>
              <label className="flex items-center justify-between gap-3">
                <span className="text-xs text-[#9C988D]">
                  Generate every N assistant replies (0 = manual)
                </span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={chat.auto_visualize_every}
                  onChange={(e) =>
                    onUpdateChat({
                      auto_visualize_every: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-16 rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1 text-right font-mono text-xs text-[#ECEAE4] tabular-nums focus:border-[#D99B3E] focus:outline-none"
                />
              </label>
            </div>

            <div className="space-y-2 border-t border-[#23232B] pt-4">
              <h3 className="text-xs font-semibold text-[#ECEAE4]">Art Style (images)</h3>
              <select
                value={chat.art_style_id ?? ''}
                onChange={(e) =>
                  onUpdateChat({ art_style_id: e.target.value || undefined })
                }
                aria-label="Art style for images in this chat"
                className="w-full rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
              >
                <option value="">
                  Default ({artStyles.find((s) => s.id === defaultArtStyleId)?.label ?? 'None'})
                </option>
                {artStyles.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] leading-relaxed text-[#706D64]">
                Appended to every scene image prompt in this chat. Add or edit styles in Settings →
                Images → Art Styles.
              </p>
            </div>

            <div className="space-y-2.5 border-t border-[#23232B] pt-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                  <Flame
                    className={`h-3.5 w-3.5 ${effectiveSpicy ? 'text-[#E36574]' : 'text-[#9C988D]'}`}
                    aria-hidden="true"
                  />
                  Per-Chat Spicy Mode
                </h3>
                <span
                  className={`text-[11px] font-medium ${
                    effectiveSpicy ? 'text-[#E36574]' : 'text-[#9C988D]'
                  }`}
                >
                  {effectiveSpicy ? 'Spicy Active' : 'SFW Active'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#16161C] p-0.5">
                {(['inherit', 'on', 'off'] as SpicyOverride[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onUpdateChat({ spicy_override: mode })}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors ${
                      chat.spicy_override === mode
                        ? mode === 'on'
                          ? 'bg-[#C83E4D] text-white'
                          : 'bg-[#252530] text-[#ECEAE4]'
                        : 'text-[#9C988D] hover:text-[#ECEAE4]'
                    }`}
                  >
                    {mode === 'inherit' ? 'Inherit' : mode === 'on' ? 'Force On' : 'Force Off'}
                  </button>
                ))}
              </div>
              <p className="text-[11px] leading-relaxed text-[#706D64]">
                Switches both Text and Image generation to your Spicy Mode profiles without
                altering SFW defaults.
              </p>
            </div>

            <div className="border-t border-[#23232B] pt-4">
              <h3 className="mb-2 text-xs font-semibold text-[#CFCBC0]">Transcript</h3>
              <button
                type="button"
                onClick={onExportMarkdown}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#2C2C36] bg-[#16161C] px-3 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#202029]"
              >
                <Download className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                Export Story as Markdown (.md)
              </button>
            </div>
          </div>
        )}

        {activeTab === 'addons' &&
          (chat ? (
            <ChatAddonsTab
              extensions={extensions}
              settings={appSettings}
              chat={chat}
              onUpdateChat={onUpdateChat}
              onOpenAddonSettings={onOpenAddonSettings}
            />
          ) : (
            <p className="text-xs text-[#706D64]">Open a chat to set per-chat addon options.</p>
          ))}
      </div>
    </aside>
  );
}

function BackdropThumb({ blobId, name }: { blobId?: string; name: string }) {
  const url = useBlobUrl(blobId);
  if (!url) return null;
  return <img src={url} alt={`${name} backdrop`} className="h-8 w-14 rounded border border-[#2B2B35] object-cover" />;
}

/** Short reason a memory was recalled, for its card: "by meaning", "by words · keyword", … */
function recallReason(entry: RecallEntry | undefined): string {
  if (!entry) return 'in scan window';
  const kw = entry.keywordHit ? ' · keyword' : '';
  const score = entry.score !== undefined ? ` · score ${entry.score.toFixed(2)}` : '';
  switch (entry.via) {
    case 'pinned':
      return 'pinned';
    case 'addon':
      return entry.reason ? `addon pick · ${entry.reason}` : 'chosen by addon';
    case 'meaning':
      return `by meaning${score}`;
    case 'both':
      return `by words + meaning${score}${kw}`;
    default:
      return `by words${score}${kw}`;
  }
}

/** What the next reply gets from memory and why, so it is visible that recall (and the model) is working. */
function RecallLog({
  recall,
  memoryById,
  slotOwners,
}: {
  recall: MemoryRecall;
  memoryById: Map<string, MemoryEntry>;
  slotOwners: Partial<Record<string, SlotOwnerInfo>>;
}) {
  const recalled = recall.log.filter((r) => r.via !== 'pinned');
  const byMeaning = recalled.filter((r) => r.via === 'meaning' || r.via === 'both').length;
  // An addon extension chose these memories (memory.recall slot): no word/meaning ranking.
  const fromAddon = recall.log.some((r) => r.via === 'addon');
  // The recall log's header names who picks the memories: the memory.recall owner,
  // or the memory.embed owner when no recall addon is in charge.
  const recallOwner = slotOwners['memory.recall'] ?? slotOwners['memory.embed'];
  return (
    <details open className="mb-3 rounded-lg border border-[#23232B] bg-[#121217] px-3 py-2 text-[11px]">
      <summary className="cursor-pointer select-none text-[#9C988D]">
        Recall log · next reply gets {recall.log.length} {recall.log.length === 1 ? 'memory' : 'memories'}{' '}
        <HandledBy owner={recallOwner} />
        {fromAddon ? ' · addon pick' : recall.usedMeaning ? ` · ${byMeaning} by meaning` : ' · words only'}
      </summary>
      {recall.log.length === 0 ? (
        <p className="mt-1.5 text-[#706D64]">Nothing in the recent messages matches a memory.</p>
      ) : (
        <>
          <p className="mt-1 text-[#706D64]">
            {fromAddon
              ? 'Chosen by an addon extension, not by word or meaning ranking.'
              : `Best first. Score = ${recall.usedMeaning ? 'half word match (share of the best one) + half meaning (how far its similarity rises above this chat\'s typical memory, up to the best one).' : 'word match as a share of the best one.'} Memories under 40% of the best score are left out. Green: the meaning model counted it.`}
          </p>
          <ul className="mt-1.5 space-y-1.5">
            {recall.log.map((r) => {
              const content = memoryById.get(r.id)?.content ?? '';
              const meaningCounted = r.via === 'meaning' || r.via === 'both';
              return (
                <li key={r.id} className="leading-snug">
                  <div className="flex items-baseline gap-2 font-mono tabular-nums">
                    {r.via === 'pinned' ? (
                      <span className="text-[#D99B3E]">pinned</span>
                    ) : r.via === 'addon' ? (
                      <span className="text-[#9C988D]" title={r.reason}>
                        chosen by addon
                      </span>
                    ) : (
                      <>
                        <span className={meaningCounted ? 'font-semibold text-emerald-400' : 'font-semibold text-[#CFCBC0]'}>
                          {(r.score ?? 0).toFixed(2)}
                        </span>
                        <span className={r.via === 'meaning' ? 'text-[#5E5B54]' : 'text-[#9C988D]'}>
                          words {(r.words ?? 0).toFixed(2)}
                        </span>
                        {r.similarity !== undefined && (
                          <span className={meaningCounted ? 'text-emerald-400/80' : 'text-[#5E5B54]'}>
                            meaning {r.similarity.toFixed(2)}
                          </span>
                        )}
                        {r.keywordHit && <span className="text-[#9C988D]">keyword</span>}
                      </>
                    )}
                  </div>
                  <div className="truncate text-[#CFCBC0]" title={content}>
                    {content}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {recall.overLimit > 0 && (
        <p className="mt-1.5 text-[#706D64]">
          {recall.overLimit} more {fromAddon ? 'chosen' : 'matched'} but did not fit under Max Recall.
        </p>
      )}
    </details>
  );
}
