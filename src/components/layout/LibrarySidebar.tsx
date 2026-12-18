import { useMemo, useState } from 'react';
import {
  BookMarked,
  ChevronDown,
  Compass,
  Globe2,
  MessageSquarePlus,
  MessagesSquare,
  Plus,
  Puzzle,
  Search,
  Sparkles,
  Trash2,
  Upload,
  User,
  UserCircle2,
  X,
} from 'lucide-react';
import type { CardType, ChatSession, StoryCard } from '../../types';
import type { NewCardEntry } from '../../services/addons/contributions';
import { AvatarImage } from '../ui/AvatarImage';
import { windowDragRegion } from './WindowTitleBar';
import { CommunityLinks } from './CommunityLinks';

export interface SidebarAddon {
  id: string;
  name: string;
  iconUrl?: string;
}

/** localStorage key for the Addons section collapse state — per device, never synced. */
const ADDONS_EXPANDED_KEY = 'foliorp.sidebarAddonsExpanded';

interface LibrarySidebarProps {
  cards: StoryCard[];
  chats: ChatSession[];
  activeCardId: string | null;
  activeChatId: string | null;
  onSelectCard: (cardId: string) => void;
  onSelectChat: (chatId: string) => void;
  onNewChat: (cardId: string) => void;
  onDeleteChat: (chat: ChatSession) => void;
  onDeleteCard: (card: StoryCard) => void;
  onCreateCard: (initialType: CardType) => void;
  onImportCard: () => void;
  onImportChat: () => void;
  onOpenLorebooks: () => void;
  onOpenPersonas: () => void;
  onOpenCardex: () => void;
  /** Enabled addons with a page contribution, for the Addons section. */
  addons?: SidebarAddon[];
  activeAddonId?: string | null;
  onOpenAddon?: (id: string) => void;
  /** New Card menu entries contributed by addons (empty = today's button). */
  addonNewCards?: NewCardEntry[];
  onAddonNewCard?: (entry: NewCardEntry) => void;
  /** The "What's new" button at the bottom: the app version, and a dot for a while after an update. */
  appVersion: string;
  whatsNewDot: boolean;
  onOpenWhatsNew: () => void;
  onCloseMobile?: () => void;
}

export function LibrarySidebar({
  cards,
  chats,
  activeCardId,
  activeChatId,
  onSelectCard,
  onSelectChat,
  onNewChat,
  onDeleteChat,
  onDeleteCard,
  onCreateCard,
  onImportCard,
  onImportChat,
  onOpenLorebooks,
  onOpenPersonas,
  onOpenCardex,
  addons,
  activeAddonId,
  onOpenAddon,
  addonNewCards,
  onAddonNewCard,
  appVersion,
  whatsNewDot,
  onOpenWhatsNew,
  onCloseMobile,
}: LibrarySidebarProps) {
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'all' | CardType>('all');
  const [newCardMenuOpen, setNewCardMenuOpen] = useState(false);
  const hasAddonNewCards = (addonNewCards?.length ?? 0) > 0;
  // Addons section collapse state, persisted per device like the other small UI
  // prefs (foliorp.* localStorage keys). Default: expanded.
  const [addonsExpanded, setAddonsExpanded] = useState(() => {
    try {
      return localStorage.getItem(ADDONS_EXPANDED_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const toggleAddonsExpanded = () =>
    setAddonsExpanded((v) => {
      try {
        localStorage.setItem(ADDONS_EXPANDED_KEY, v ? '0' : '1');
      } catch {
        // Ignore: the choice just won't persist.
      }
      return !v;
    });

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Latest card first: the most recent chat activity decides the order.
    const lastActivity = new Map<string, number>();
    for (const chat of chats) {
      const known = lastActivity.get(chat.card_id);
      if (known === undefined || chat.updated_at > known) lastActivity.set(chat.card_id, chat.updated_at);
    }
    return cards
      .filter((card) => {
        if (filterType !== 'all' && card.type !== filterType) return false;
        if (!q) return true;
        return (
          card.name.toLowerCase().includes(q) ||
          card.description.toLowerCase().includes(q) ||
          card.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        const aAt = Math.max(lastActivity.get(a.id) ?? 0, a.updated_at);
        const bAt = Math.max(lastActivity.get(b.id) ?? 0, b.updated_at);
        return bAt - aAt;
      });
  }, [cards, chats, filterType, search]);

  const activeCard = cards.find((c) => c.id === activeCardId) ?? null;
  const activeCardChats = useMemo(
    () =>
      chats
        .filter((c) => c.card_id === activeCardId)
        .sort((a, b) => b.updated_at - a.updated_at),
    [chats, activeCardId]
  );

  return (
    <aside
      aria-label="Library and Sessions"
      className="flex h-full w-full flex-col border-r border-[#23232B] bg-[#101014] safe-pt safe-pb safe-pl"
    >
      <div {...windowDragRegion} className="flex items-center justify-between border-b border-[#23232B] px-4 py-3.5">
        <div {...windowDragRegion} className="flex items-center gap-2.5 min-w-0">
          <img src="/mezzanine-logo.png" alt="" aria-hidden="true" className="h-7 w-auto shrink-0" />
          <span className="font-display text-lg font-semibold tracking-tight text-[#ECEAE4] whitespace-nowrap">
            Mezzanine
          </span>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close library drawer"
            className="rounded-lg p-2 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="space-y-2.5 border-b border-[#23232B] px-3.5 py-3">
        <div className="flex items-center gap-2">
          {hasAddonNewCards ? (
            <div className="relative flex flex-1">
              <button
                type="button"
                onClick={() => onCreateCard(filterType === 'world' ? 'world' : 'character')}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-l-lg bg-[#D99B3E] px-3 py-2 text-xs font-semibold text-[#0B0B0D] transition-colors hover:bg-[#E5AB52] whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                New Card
              </button>
              <button
                type="button"
                aria-label="New card options"
                aria-expanded={newCardMenuOpen}
                onClick={() => setNewCardMenuOpen((v) => !v)}
                className="rounded-r-lg border-l border-[#0B0B0D]/25 bg-[#D99B3E] px-2 py-2 text-[#0B0B0D] transition-colors hover:bg-[#E5AB52]"
              >
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              {newCardMenuOpen && (
                <>
                  <button
                    type="button"
                    aria-label="Close menu"
                    className="fixed inset-0 z-20 cursor-default"
                    onClick={() => setNewCardMenuOpen(false)}
                  />
                  <div className="absolute left-0 top-full z-30 mt-1 w-56 rounded-lg border border-[#2A2A34] bg-[#17171D] p-1 shadow-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setNewCardMenuOpen(false);
                        onCreateCard('character');
                        onCloseMobile?.();
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#CFCBC0] transition-colors hover:bg-[#23232B]"
                    >
                      <User className="h-3.5 w-3.5 text-[#9C988D]" aria-hidden="true" />
                      Blank character
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNewCardMenuOpen(false);
                        onCreateCard('world');
                        onCloseMobile?.();
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#CFCBC0] transition-colors hover:bg-[#23232B]"
                    >
                      <Globe2 className="h-3.5 w-3.5 text-[#9C988D]" aria-hidden="true" />
                      Blank world
                    </button>
                    <div className="my-1 border-t border-[#23232B]" />
                    {addonNewCards!.map((entry) => (
                      <button
                        type="button"
                        key={`${entry.addonId}-${entry.contributionId}`}
                        onClick={() => {
                          setNewCardMenuOpen(false);
                          onAddonNewCard?.(entry);
                          onCloseMobile?.();
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#CFCBC0] transition-colors hover:bg-[#23232B]"
                      >
                        {entry.iconUrl ? (
                          <img src={entry.iconUrl} alt="" className="h-4 w-4 rounded object-cover" />
                        ) : (
                          <Puzzle className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                        )}
                        <span className="truncate">{entry.label}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onCreateCard(filterType === 'world' ? 'world' : 'character')}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#D99B3E] px-3 py-2 text-xs font-semibold text-[#0B0B0D] transition-colors hover:bg-[#E5AB52] whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New Card
            </button>
          )}
          <button
            type="button"
            onClick={onImportCard}
            aria-label="Import character card PNG or JSON"
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#2A2A34] bg-[#17171D] px-3 py-2 text-xs font-medium text-[#CFCBC0] transition-colors hover:bg-[#202028] hover:text-[#ECEAE4] whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              onOpenCardex();
              onCloseMobile?.();
            }}
            title="Search and import cards from cardex.zip"
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#2A2A34] bg-[#17171D] px-2 py-1.5 text-xs font-medium text-[#CFCBC0] transition-colors hover:bg-[#202028] hover:text-[#ECEAE4]"
          >
            <Compass className="h-3.5 w-3.5 shrink-0 text-[#D99B3E]" aria-hidden="true" />
            Browse
          </button>
          <button
            type="button"
            onClick={() => {
              onImportChat();
              onCloseMobile?.();
            }}
            title="Import a chat from SillyTavern, Wyvern or a text transcript"
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#2A2A34] bg-[#17171D] px-2 py-1.5 text-xs font-medium text-[#CFCBC0] transition-colors hover:bg-[#202028] hover:text-[#ECEAE4] whitespace-nowrap"
          >
            <MessagesSquare className="h-3.5 w-3.5 shrink-0 text-[#D99B3E]" aria-hidden="true" />
            Import Chat
          </button>
          <button
            type="button"
            onClick={() => {
              onOpenLorebooks();
              onCloseMobile?.();
            }}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#2A2A34] bg-[#17171D] px-2 py-1.5 text-xs font-medium text-[#CFCBC0] transition-colors hover:bg-[#202028] hover:text-[#ECEAE4]"
          >
            <BookMarked className="h-3.5 w-3.5 shrink-0 text-[#D99B3E]" aria-hidden="true" />
            Lorebooks
          </button>
          <button
            type="button"
            onClick={() => {
              onOpenPersonas();
              onCloseMobile?.();
            }}
            title="Who you play: names, bios, avatars"
            className="flex items-center justify-center gap-1.5 rounded-lg border border-[#2A2A34] bg-[#17171D] px-2 py-1.5 text-xs font-medium text-[#CFCBC0] transition-colors hover:bg-[#202028] hover:text-[#ECEAE4] whitespace-nowrap"
          >
            <UserCircle2 className="h-3.5 w-3.5 shrink-0 text-[#D99B3E]" aria-hidden="true" />
            Personas
          </button>
        </div>

        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#706D64]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search cards or worlds…"
            aria-label="Search cards or worlds"
            className="w-full rounded-lg border border-[#24242E] bg-[#141419] py-1.5 pr-3 pl-8 text-xs text-[#ECEAE4] placeholder-[#706D64] focus:border-[#D99B3E]/70 focus:outline-none"
          />
        </div>

        <div
          role="tablist"
          aria-label="Filter cards by type"
          className="grid grid-cols-3 gap-1 rounded-lg bg-[#16161C] p-0.5"
        >
          {(['all', 'character', 'world'] as const).map((tab) => {
            const label = tab === 'all' ? 'All' : tab === 'character' ? 'Characters' : 'Worlds';
            const selected = filterType === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setFilterType(tab)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  selected
                    ? 'bg-[#24242E] text-[#ECEAE4]'
                    : 'text-[#9C988D] hover:text-[#ECEAE4]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 py-2.5">
        <div className="mb-1.5 flex items-center justify-between px-1.5">
          <span className="text-[11px] font-medium text-[#9C988D]">Library</span>
          <span className="font-mono text-[11px] text-[#706D64] tabular-nums">
            {filteredCards.length}
          </span>
        </div>

        {filteredCards.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#26262E] px-3 py-5 text-center">
            <p className="text-xs text-[#9C988D]">No matching cards found.</p>
          </div>
        ) : (
          <ul className="space-y-1">
            {filteredCards.map((card) => {
              const isSelected = card.id === activeCardId;
              const chatCount = chats.filter((c) => c.card_id === card.id).length;
              return (
                <li key={card.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectCard(card.id);
                      onCloseMobile?.();
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg py-2 pr-10 pl-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#1D1D24] text-[#ECEAE4]'
                        : 'text-[#CFCBC0] hover:bg-[#16161C]'
                    }`}
                  >
                    <AvatarImage
                      blobId={card.avatar_blob_id}
                      fallbackUrl={card.fallback_avatar_url}
                      name={card.name}
                      sizeClass="h-9 w-9"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-[#ECEAE4]">
                          {card.name}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#9C988D]">
                        {card.type === 'world' ? (
                          <Globe2 className="h-3 w-3 shrink-0 text-[#D99B3E]" aria-hidden="true" />
                        ) : (
                          <User className="h-3 w-3 shrink-0 text-[#9C988D]" aria-hidden="true" />
                        )}
                        <span>{card.type === 'world' ? 'World' : 'Character'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {chatCount} {chatCount === 1 ? 'chat' : 'chats'}
                        </span>
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteCard(card)}
                    aria-label={`Delete ${card.name}`}
                    title={`Delete ${card.name}`}
                    className={`absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1.5 text-[#706D64] transition-opacity hover:bg-white/5 hover:text-[#E36574] focus:opacity-100 pointer-coarse:opacity-100 ${
                      isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {activeCard && (
        <div className="flex max-h-[38%] flex-col border-t border-[#23232B] bg-[#0D0D11]">
          <div className="flex items-center justify-between px-3.5 py-2.5">
            <span className="truncate text-xs font-medium text-[#CFCBC0]">
              Sessions · {activeCard.name}
            </span>
            <button
              type="button"
              onClick={() => onNewChat(activeCard.id)}
              aria-label={`New chat with ${activeCard.name}`}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#1C1C22] whitespace-nowrap"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
              New Chat
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2.5">
            {activeCardChats.length === 0 ? (
              <p className="px-2 py-2 text-xs text-[#706D64]">No sessions yet.</p>
            ) : (
              <ul className="space-y-0.5">
                {activeCardChats.map((chat) => {
                  const isCurrent = chat.id === activeChatId;
                  return (
                    <li key={chat.id} className="group flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectChat(chat.id);
                          onCloseMobile?.();
                        }}
                        className={`min-w-0 flex-1 rounded-md px-2.5 py-1.5 text-left transition-colors ${
                          isCurrent
                            ? 'bg-[#1D1D24] text-[#ECEAE4]'
                            : 'text-[#9C988D] hover:bg-[#15151B] hover:text-[#ECEAE4]'
                        }`}
                      >
                        <div className="truncate text-xs font-medium">{chat.title}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[#706D64]">
                          {chat.forked_from_chat_id && (
                            <>
                              <span>Forked</span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          <span className="tabular-nums">
                            {new Date(chat.updated_at).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                            })}
                          </span>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteChat(chat)}
                        aria-label={`Delete chat ${chat.title}`}
                        className="rounded p-1.5 text-[#706D64] opacity-0 transition-opacity hover:bg-white/5 hover:text-[#E36574] group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
      {addons && addons.length > 0 && (
        <div className="border-t border-[#23232B] px-2.5 py-2">
          <button
            type="button"
            onClick={toggleAddonsExpanded}
            aria-expanded={addonsExpanded}
            aria-controls="sidebar-addons-panel"
            className="mb-1 flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-medium uppercase tracking-wide text-[#9C988D] transition-colors hover:bg-[#15151B] hover:text-[#ECEAE4]"
          >
            <span className="truncate">
              Addons · {addons.length}
            </span>
            <ChevronDown
              className={`ml-auto h-3.5 w-3.5 shrink-0 transition-transform ${addonsExpanded ? '' : '-rotate-90'}`}
              aria-hidden="true"
            />
          </button>
          <div id="sidebar-addons-panel">
            {addonsExpanded ? (
              // Capped at about five rows; a longer list scrolls instead of
              // pushing the footer down.
              <ul className="max-h-[9.5rem] space-y-0.5 overflow-y-auto">
                {addons.map((addon) => (
                  <li key={addon.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenAddon?.(addon.id);
                        onCloseMobile?.();
                      }}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                        addon.id === activeAddonId
                          ? 'bg-[#1D1D24] text-[#ECEAE4]'
                          : 'text-[#CFCBC0] hover:bg-[#15151B] hover:text-[#ECEAE4]'
                      }`}
                    >
                      {addon.iconUrl ? (
                        <img src={addon.iconUrl} alt="" className="h-4 w-4 shrink-0 rounded object-cover" />
                      ) : (
                        <Puzzle className="h-4 w-4 shrink-0 text-[#D99B3E]" aria-hidden="true" />
                      )}
                      <span className="truncate text-xs font-medium">{addon.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              // Collapsed: one compact wrapping row of icon-only buttons.
              <div className="flex flex-wrap gap-1">
                {addons.map((addon) => (
                  <button
                    key={addon.id}
                    type="button"
                    title={addon.name}
                    aria-label={addon.name}
                    onClick={() => {
                      onOpenAddon?.(addon.id);
                      onCloseMobile?.();
                    }}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                      addon.id === activeAddonId
                        ? 'bg-[#1D1D24] text-[#ECEAE4]'
                        : 'text-[#CFCBC0] hover:bg-[#15151B] hover:text-[#ECEAE4]'
                    }`}
                  >
                    {addon.iconUrl ? (
                      <img src={addon.iconUrl} alt="" className="h-4 w-4 rounded object-cover" />
                    ) : (
                      <Puzzle className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="border-t border-[#23232B] px-2.5 py-1.5">
        <button
          type="button"
          onClick={onOpenWhatsNew}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11px] text-[#9C988D] transition-colors hover:bg-[#15151B] hover:text-[#ECEAE4]"
        >
          <span className="relative">
            <Sparkles className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
            {whatsNewDot && (
              <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-[#E5AA50]" aria-hidden="true" />
            )}
          </span>
          <span>What&apos;s new{whatsNewDot && <span className="sr-only"> (recently updated)</span>}</span>
          <span className="ml-auto tabular-nums text-[#706D64]">v{appVersion}</span>
        </button>
        <CommunityLinks appVersion={appVersion} />
      </div>
    </aside>
  );
}
