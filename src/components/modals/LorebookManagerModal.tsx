import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookMarked,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { db } from '../../db';
import {
  assistLoreEntryWithAI,
  generateLoreEntriesWithAI,
  type LoreAssistAction,
  type LoreEntryDraft,
} from '../../services/llm/client';
import { resolveTaskTextModel } from '../../services/llm/presets';
import { TaskModelSelect } from '../ui/TaskModelSelect';
import { DROP_RING, useFileDrop } from '../../services/platform/fileDrop';
import { pickFile, sanitizeFilename, saveTextFile } from '../../services/platform/files';
import type { AppSettings, ChatSession, Lorebook, LorebookEntry, StoryCard } from '../../types';
import { useToast } from '../ui/ToastProvider';

interface LorebookManagerModalProps {
  lorebooks: Lorebook[];
  activeCard: StoryCard | null;
  activeChat: ChatSession | null;
  settings: AppSettings;
  effectiveSpicy: boolean;
  onClose: () => void;
  /** A lorebook file dropped on the app window: imported once the manager opens. */
  initialFile?: File;
}

type Source = { kind: 'card' } | { kind: 'book'; id: string };

function newEntry(partial: Partial<LorebookEntry> = {}): LorebookEntry {
  return {
    id: `lore-${crypto.randomUUID().slice(0, 8)}`,
    name: '',
    keys: [],
    content: '',
    enabled: true,
    priority: 10,
    constant: false,
    ...partial,
  };
}

/** Accepts FolioRP lorebook JSON, SillyTavern World Info JSON, or a card's character_book. */
function parseLorebookFile(raw: unknown): { name: string; description: string; entries: LorebookEntry[] } {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const data = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<string, unknown>;
  const book = (data.character_book && typeof data.character_book === 'object'
    ? data.character_book
    : data) as Record<string, unknown>;
  const rawEntries = Array.isArray(book.entries)
    ? book.entries
    : book.entries && typeof book.entries === 'object'
      ? Object.values(book.entries as Record<string, unknown>)
      : [];
  const asStrings = (v: unknown) =>
    Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string' && k.trim().length > 0) : [];
  const entries: LorebookEntry[] = [];
  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const keys = asStrings(e.keys ?? e.key);
    const content = typeof e.content === 'string' ? e.content : '';
    if (!content && keys.length === 0) continue;
    entries.push(
      newEntry({
        name:
          (typeof e.name === 'string' && e.name) ||
          (typeof e.comment === 'string' && e.comment) ||
          keys[0] ||
          'Entry',
        keys,
        content,
        enabled: typeof e.enabled === 'boolean' ? e.enabled : e.disable !== true,
        constant: e.constant === true,
        priority:
          typeof e.priority === 'number' ? e.priority : typeof e.order === 'number' ? e.order : 10,
      })
    );
  }
  return {
    name: (typeof book.name === 'string' && book.name) || (typeof data.name === 'string' && data.name) || 'Imported Lorebook',
    description: typeof book.description === 'string' ? book.description : '',
    entries,
  };
}

function toWorldInfoJson(name: string, description: string, entries: LorebookEntry[]) {
  return {
    name,
    description,
    entries: Object.fromEntries(
      entries.map((e, idx) => [
        String(idx),
        {
          uid: idx,
          key: e.keys,
          keysecondary: [],
          comment: e.name ?? '',
          content: e.content,
          constant: e.constant ?? false,
          disable: !e.enabled,
          order: e.priority ?? 10,
        },
      ])
    ),
  };
}

export function LorebookManagerModal({
  lorebooks,
  activeCard,
  activeChat,
  settings,
  effectiveSpicy,
  onClose,
  initialFile,
}: LorebookManagerModalProps) {
  const { notify, confirm } = useToast();
  const [source, setSource] = useState<Source | null>(() =>
    activeCard ? { kind: 'card' } : lorebooks[0] ? { kind: 'book', id: lorebooks[0].id } : null
  );
  const [entries, setEntries] = useState<LorebookEntry[]>([]);
  const [bookName, setBookName] = useState('');
  const [bookDesc, setBookDesc] = useState('');
  const [dirty, setDirty] = useState(false);
  const [filter, setFilter] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const cards = useLiveQuery(() => db.cards.orderBy('name').toArray(), []) ?? [];
  const [linkCardId, setLinkCardId] = useState('');
  const linkCard = cards.find((c) => c.id === linkCardId) ?? null;

  const [writerOpen, setWriterOpen] = useState(false);
  const [writerRequest, setWriterRequest] = useState('');
  const [writerCount, setWriterCount] = useState(4);
  const [writerUseContext, setWriterUseContext] = useState(true);
  const [writerLoading, setWriterLoading] = useState(false);
  const [drafts, setDrafts] = useState<Array<LoreEntryDraft & { selected: boolean }>>([]);
  /** Saved-model id for the lorebook writer ('' = Default Models choice). */
  const [loreModelId, setLoreModelId] = useState('');
  const [assisting, setAssisting] = useState<string | null>(null);

  const selectedBook =
    source?.kind === 'book' ? lorebooks.find((b) => b.id === source.id) ?? null : null;
  const sourceKey = source ? (source.kind === 'card' ? `card:${activeCard?.id}` : `book:${source.id}`) : '';

  // Load the selected source into local draft state (only when the selection changes).
  const loadedKey = useRef('');
  useEffect(() => {
    if (!source || loadedKey.current === sourceKey) return;
    if (source.kind === 'card' && activeCard) {
      setEntries(structuredClone(activeCard.lorebook));
      setBookName(`${activeCard.name} (embedded)`);
      setBookDesc('');
    } else if (source.kind === 'book' && selectedBook) {
      setEntries(structuredClone(selectedBook.entries));
      setBookName(selectedBook.name);
      setBookDesc(selectedBook.description);
    } else {
      return;
    }
    loadedKey.current = sourceKey;
    setDirty(false);
    setDrafts([]);
    setExpandedId(null);
  }, [source, sourceKey, activeCard, selectedBook]);

  // Debounced auto-save of local edits.
  useEffect(() => {
    if (!dirty || !source) return;
    const timer = setTimeout(async () => {
      if (source.kind === 'card' && activeCard) {
        await db.cards.update(activeCard.id, { lorebook: entries, updated_at: Date.now() });
      } else if (source.kind === 'book') {
        await db.lorebooks.update(source.id, {
          name: bookName.trim() || 'Untitled Lorebook',
          description: bookDesc,
          entries,
          updated_at: Date.now(),
        });
      }
      setDirty(false);
    }, 450);
    return () => clearTimeout(timer);
  }, [dirty, entries, bookName, bookDesc, source, activeCard]);

  const edit = (updater: (prev: LorebookEntry[]) => LorebookEntry[]) => {
    setEntries(updater);
    setDirty(true);
  };
  const patchEntry = (id: string, patch: Partial<LorebookEntry>) =>
    edit((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));

  const visibleEntries = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        (e.name ?? '').toLowerCase().includes(q) ||
        e.content.toLowerCase().includes(q) ||
        e.keys.some((k) => k.toLowerCase().includes(q))
    );
  }, [entries, filter]);

  const contextText = useMemo(() => {
    const parts: string[] = [];
    if (activeCard && writerUseContext) {
      parts.push(`${activeCard.type === 'world' ? 'World' : 'Character'}: ${activeCard.name}`);
      if (activeCard.description) parts.push(`Description: ${activeCard.description}`);
      if (activeCard.personality) parts.push(`Rules / personality: ${activeCard.personality}`);
      if (activeCard.scenario) parts.push(`Scenario: ${activeCard.scenario}`);
      const locs = [...(activeCard.locations ?? []), ...(activeChat?.chat_locations ?? [])];
      if (locs.length) parts.push(`Locations: ${locs.map((l) => l.name).join(', ')}`);
      const npcs = [...activeCard.npcs, ...(activeChat?.chat_npcs ?? [])];
      if (npcs.length) parts.push(`NPCs: ${npcs.map((n) => `${n.name} (${n.short_description})`).join('; ')}`);
      if (activeChat?.rolling_summary) parts.push(`Story so far: ${activeChat.rolling_summary}`);
    }
    if (bookDesc.trim()) parts.push(`Lorebook purpose: ${bookDesc.trim()}`);
    return parts.join('\n');
  }, [activeCard, activeChat, writerUseContext, bookDesc]);

  const flushNow = async () => {
    if (!dirty || !source) return;
    if (source.kind === 'card' && activeCard) {
      await db.cards.update(activeCard.id, { lorebook: entries, updated_at: Date.now() });
    } else if (source.kind === 'book') {
      await db.lorebooks.update(source.id, {
        name: bookName.trim() || 'Untitled Lorebook',
        description: bookDesc,
        entries,
        updated_at: Date.now(),
      });
    }
    setDirty(false);
  };

  const selectSource = async (next: Source) => {
    await flushNow();
    loadedKey.current = '';
    setSource(next);
  };

  const handleCreateBook = async () => {
    await flushNow();
    const now = Date.now();
    const book: Lorebook = {
      id: `book-${crypto.randomUUID().slice(0, 10)}`,
      name: 'New Lorebook',
      description: '',
      entries: [],
      created_at: now,
      updated_at: now,
    };
    await db.lorebooks.put(book);
    loadedKey.current = '';
    setSource({ kind: 'book', id: book.id });
    setWriterOpen(true);
  };

  const handleImport = async () => {
    const file = await pickFile('.json,application/json');
    if (file) await importFile(file);
  };

  const importFile = async (file: File) => {
    try {
      const parsed = parseLorebookFile(JSON.parse(await file.text()));
      if (parsed.entries.length === 0) throw new Error('No lore entries found in this file.');
      const now = Date.now();
      const book: Lorebook = {
        id: `book-${crypto.randomUUID().slice(0, 10)}`,
        name: parsed.name,
        description: parsed.description,
        entries: parsed.entries,
        created_at: now,
        updated_at: now,
      };
      await flushNow();
      await db.lorebooks.put(book);
      loadedKey.current = '';
      setSource({ kind: 'book', id: book.id });
      notify({ type: 'success', title: `Imported "${book.name}"`, description: `${book.entries.length} entries.` });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Lorebook import failed',
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleExport = async () => {
    await saveTextFile(
      JSON.stringify(toWorldInfoJson(bookName, bookDesc, entries), null, 2),
      `${sanitizeFilename(bookName || 'lorebook')}.json`,
      'application/json'
    );
    notify({ type: 'success', title: 'Lorebook exported (World Info JSON)' });
  };

  const handleDeleteBook = async () => {
    if (!selectedBook) return;
    const ok = await confirm({
      title: `Delete lorebook "${selectedBook.name}"?`,
      description: 'It is removed from every card and chat it is linked to. This cannot be undone.',
      confirmLabel: 'Delete Lorebook',
      destructive: true,
    });
    if (!ok) return;
    await db.transaction('rw', [db.lorebooks, db.cards, db.chats], async () => {
      await db.lorebooks.delete(selectedBook.id);
      await db.cards.toCollection().modify((c) => {
        if (c.linked_lorebook_ids?.includes(selectedBook.id)) {
          c.linked_lorebook_ids = c.linked_lorebook_ids.filter((id) => id !== selectedBook.id);
        }
      });
      await db.chats.toCollection().modify((c) => {
        if (c.lorebook_ids?.includes(selectedBook.id)) {
          c.lorebook_ids = c.lorebook_ids.filter((id) => id !== selectedBook.id);
        }
      });
    });
    loadedKey.current = '';
    setDirty(false);
    setSource(activeCard ? { kind: 'card' } : null);
  };

  const setCardLink = async (card: StoryCard, on: boolean) => {
    if (!selectedBook) return;
    const ids = new Set(card.linked_lorebook_ids ?? []);
    if (on) ids.add(selectedBook.id);
    else ids.delete(selectedBook.id);
    await db.cards.update(card.id, { linked_lorebook_ids: [...ids], updated_at: Date.now() });
  };

  const toggleLink = async (target: 'card' | 'chat', on: boolean) => {
    if (!selectedBook) return;
    if (target === 'card' && activeCard) {
      await setCardLink(activeCard, on);
    } else if (target === 'chat' && activeChat) {
      const ids = new Set(activeChat.lorebook_ids ?? []);
      if (on) ids.add(selectedBook.id);
      else ids.delete(selectedBook.id);
      await db.chats.update(activeChat.id, { lorebook_ids: [...ids] });
    }
  };

  const handleGenerate = async () => {
    if (!writerRequest.trim()) {
      notify({ type: 'warning', title: 'Describe what the entries should cover first' });
      return;
    }
    setWriterLoading(true);
    try {
      const provider = resolveTaskTextModel(settings, 'lorebook', effectiveSpicy, activeChat, loreModelId);
      const result = await generateLoreEntriesWithAI({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: provider.model,
        maxOutputTokens: provider.maxOutputTokens,
        request: writerRequest.trim(),
        count: writerCount,
        context: contextText,
        existingTitles: entries.map((e) => e.name || e.keys[0] || '').filter(Boolean),
      });
      if (result.length === 0) throw new Error('The model returned no usable entries.');
      setDrafts(result.map((d) => ({ ...d, selected: true })));
    } catch (err) {
      notify({
        type: 'error',
        title: 'AI lorebook writer failed',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setWriterLoading(false);
    }
  };

  const handleAcceptDrafts = () => {
    const chosen = drafts.filter((d) => d.selected);
    if (chosen.length === 0) return;
    edit((prev) => [
      ...prev,
      ...chosen.map((d) => newEntry({ name: d.name, keys: d.keys, content: d.content })),
    ]);
    setDrafts([]);
    notify({ type: 'success', title: `Added ${chosen.length} lore ${chosen.length === 1 ? 'entry' : 'entries'}` });
  };

  const handleAssist = async (entry: LorebookEntry, action: LoreAssistAction) => {
    setAssisting(`${entry.id}:${action}`);
    try {
      const provider = resolveTaskTextModel(settings, 'lorebook', effectiveSpicy, activeChat, loreModelId);
      const out = await assistLoreEntryWithAI({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: provider.model,
        entry,
        action,
        context: contextText,
      });
      patchEntry(entry.id, {
        ...(out.content ? { content: out.content } : {}),
        ...(out.keys && out.keys.length > 0 ? { keys: out.keys } : {}),
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'AI assist failed',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAssisting(null);
    }
  };

  const { dragging, dropProps } = useFileDrop((files) => {
    void (async () => {
      for (const f of files) await importFile(f);
    })();
  });
  const initialImported = useRef(false);
  useEffect(() => {
    if (!initialFile || initialImported.current) return;
    initialImported.current = true;
    void importFile(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  const inputCls =
    'w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="lorebook-manager-title"
      className="modal-safe fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-6"
      {...dropProps}
    >
      <div
        className={`flex h-full max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl ${dragging ? DROP_RING : ''}`}
      >
        <div className="flex items-center justify-between border-b border-[#23232B] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <BookMarked className="h-5 w-5 text-[#D99B3E]" aria-hidden="true" />
            <div>
              <h2 id="lorebook-manager-title" className="font-display text-lg font-semibold text-[#ECEAE4]">
                Lorebook Manager
              </h2>
              <p className="text-xs text-[#9C988D]">
                Keyword-triggered world facts. Write them yourself or let the AI draft them.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={async () => {
              await flushNow();
              onClose();
            }}
            aria-label="Close lorebook manager"
            className="rounded-lg p-2 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Source list */}
          <nav
            aria-label="Lorebooks"
            className="flex shrink-0 flex-col gap-1 border-b border-[#23232B] bg-[#0F0F13] p-3 md:w-60 md:border-r md:border-b-0"
          >
            <div className="mb-1 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={handleCreateBook}
                className="inline-flex items-center justify-center gap-1 rounded-lg bg-[#D99B3E] px-2 py-1.5 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
              <button
                type="button"
                onClick={handleImport}
                title="Import a lorebook JSON (you can also drop files on this window)"
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-[#2A2A34] bg-[#17171D] px-2 py-1.5 text-xs text-[#CFCBC0] hover:text-[#ECEAE4]"
              >
                <Upload className="h-3.5 w-3.5" />
                Import
              </button>
            </div>
            <div className="max-h-40 space-y-1 overflow-y-auto md:max-h-none md:flex-1">
              {activeCard && (
                <button
                  type="button"
                  onClick={() => selectSource({ kind: 'card' })}
                  className={`block w-full rounded-lg px-2.5 py-2 text-left text-xs ${
                    source?.kind === 'card' ? 'bg-[#1F1A12] text-[#F6E8CC]' : 'text-[#CFCBC0] hover:bg-[#17171D]'
                  }`}
                >
                  <span className="block truncate font-medium">{activeCard.name}</span>
                  <span className="text-[11px] text-[#9C988D]">
                    Embedded in card · {activeCard.lorebook.length}
                  </span>
                </button>
              )}
              <p className="px-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-[#706D64]">
                Standalone
              </p>
              {lorebooks.length === 0 && (
                <p className="px-1 text-[11px] text-[#706D64]">None yet.</p>
              )}
              {lorebooks.map((book) => {
                const linkedCard = activeCard?.linked_lorebook_ids?.includes(book.id);
                const linkedChat = activeChat?.lorebook_ids?.includes(book.id);
                return (
                  <button
                    key={book.id}
                    type="button"
                    onClick={() => selectSource({ kind: 'book', id: book.id })}
                    className={`block w-full rounded-lg px-2.5 py-2 text-left text-xs ${
                      source?.kind === 'book' && source.id === book.id
                        ? 'bg-[#1F1A12] text-[#F6E8CC]'
                        : 'text-[#CFCBC0] hover:bg-[#17171D]'
                    }`}
                  >
                    <span className="block truncate font-medium">{book.name}</span>
                    <span className="text-[11px] text-[#9C988D]">
                      {book.entries.length} entries
                      {linkedCard ? ' · card' : ''}
                      {linkedChat ? ' · chat' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Editor */}
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {!source ? (
              <div className="rounded-xl border border-dashed border-[#262630] p-8 text-center text-xs text-[#9C988D]">
                Create or import a lorebook to begin.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {source.kind === 'book' ? (
                      <input
                        type="text"
                        value={bookName}
                        onChange={(e) => {
                          setBookName(e.target.value);
                          setDirty(true);
                        }}
                        aria-label="Lorebook name"
                        className="min-w-0 flex-1 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-display text-sm font-semibold text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                      />
                    ) : (
                      <h3 className="flex-1 font-display text-sm font-semibold text-[#ECEAE4]">{bookName}</h3>
                    )}
                    <span className="text-[11px] text-[#706D64]">{dirty ? 'Saving…' : 'Saved'}</span>
                    <button
                      type="button"
                      onClick={handleExport}
                      className="inline-flex items-center gap-1 rounded-md border border-[#2A2A34] bg-[#17171D] px-2.5 py-1 text-xs text-[#CFCBC0] hover:text-[#ECEAE4]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Export
                    </button>
                    {source.kind === 'book' && (
                      <button
                        type="button"
                        onClick={handleDeleteBook}
                        aria-label="Delete lorebook"
                        className="rounded-md p-1.5 text-[#706D64] hover:bg-white/5 hover:text-[#E36574]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {source.kind === 'book' ? (
                    <>
                      <textarea
                        rows={2}
                        value={bookDesc}
                        onChange={(e) => {
                          setBookDesc(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="What this lorebook covers (also guides the AI writer)…"
                        className={inputCls}
                      />
                      <div className="flex flex-wrap gap-4 text-xs text-[#CFCBC0]">
                        {activeCard ? (
                          <label className="inline-flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={Boolean(selectedBook && activeCard.linked_lorebook_ids?.includes(selectedBook.id))}
                              onChange={(e) => toggleLink('card', e.target.checked)}
                            />
                            Link to card "{activeCard.name}" (all its chats, included in export)
                          </label>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              value={linkCardId}
                              onChange={(e) => setLinkCardId(e.target.value)}
                              disabled={cards.length === 0}
                              aria-label="Card to link this lorebook to"
                              className="rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none disabled:opacity-40"
                            >
                              <option value="">Link to card…</option>
                              {cards.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                            {linkCard && selectedBook && (
                              <label className="inline-flex items-center gap-1.5">
                                <input
                                  type="checkbox"
                                  checked={Boolean(linkCard.linked_lorebook_ids?.includes(selectedBook.id))}
                                  onChange={(e) => setCardLink(linkCard, e.target.checked)}
                                />
                                Link to card "{linkCard.name}" (all its chats, included in export)
                              </label>
                            )}
                          </div>
                        )}
                        <label className={`inline-flex items-center gap-1.5 ${activeChat ? '' : 'opacity-40'}`}>
                          <input
                            type="checkbox"
                            disabled={!activeChat}
                            checked={Boolean(selectedBook && activeChat?.lorebook_ids?.includes(selectedBook.id))}
                            onChange={(e) => toggleLink('chat', e.target.checked)}
                          />
                          Active in this chat only
                        </label>
                      </div>
                    </>
                  ) : (
                    <p className="text-[11px] text-[#9C988D]">
                      Entries embedded in the card are exported with it (character_book).
                    </p>
                  )}
                </div>

                {/* AI Writer */}
                <section className="rounded-lg border border-[#2E2A20] bg-[#15130F]">
                  <button
                    type="button"
                    onClick={() => setWriterOpen((v) => !v)}
                    aria-expanded={writerOpen}
                    className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-[#F6E8CC]"
                  >
                    {writerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    <Sparkles className="h-3.5 w-3.5 text-[#D99B3E]" />
                    AI Lorebook Writer
                  </button>
                  {writerOpen && (
                    <div className="space-y-2.5 border-t border-[#2E2A20] px-3.5 py-3">
                      <textarea
                        rows={3}
                        value={writerRequest}
                        onChange={(e) => setWriterRequest(e.target.value)}
                        placeholder="e.g. The three merchant guilds of the harbor, their leaders, rivalries and secret dealings"
                        className={inputCls}
                      />
                      <TaskModelSelect
                        settings={settings}
                        task="lorebook"
                        spicy={effectiveSpicy}
                        chat={activeChat}
                        value={loreModelId}
                        onChange={setLoreModelId}
                      />
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[#CFCBC0]">
                        <label className="inline-flex items-center gap-1.5">
                          Entries
                          <input
                            type="number"
                            min={1}
                            max={12}
                            value={writerCount}
                            onChange={(e) => setWriterCount(Math.min(12, Math.max(1, Number(e.target.value) || 1)))}
                            className="w-14 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2 py-1 font-mono text-xs text-[#ECEAE4]"
                          />
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={writerUseContext}
                            onChange={(e) => setWriterUseContext(e.target.checked)}
                          />
                          Use current card &amp; story as context
                        </label>
                        <button
                          type="button"
                          disabled={writerLoading}
                          onClick={handleGenerate}
                          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[#D99B3E] px-3 py-1.5 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-50"
                        >
                          {writerLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                          {writerLoading ? 'Writing…' : 'Draft Entries'}
                        </button>
                      </div>

                      {drafts.length > 0 && (
                        <div className="space-y-2">
                          {drafts.map((d, idx) => (
                            <label
                              key={idx}
                              className="flex gap-2.5 rounded-md border border-[#2A2A34] bg-[#101014] p-2.5"
                            >
                              <input
                                type="checkbox"
                                checked={d.selected}
                                onChange={(e) =>
                                  setDrafts((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, selected: e.target.checked } : x))
                                  )
                                }
                                className="mt-0.5"
                              />
                              <span className="min-w-0">
                                <span className="block text-xs font-semibold text-[#ECEAE4]">{d.name || 'Untitled'}</span>
                                <span className="block font-mono text-[11px] text-[#9C988D]">{d.keys.join(' · ')}</span>
                                <span className="mt-1 block text-xs leading-relaxed text-[#CFCBC0]">{d.content}</span>
                              </span>
                            </label>
                          ))}
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setDrafts([])}
                              className="rounded-md px-2.5 py-1 text-xs text-[#9C988D] hover:bg-white/5"
                            >
                              Discard
                            </button>
                            <button
                              type="button"
                              onClick={handleAcceptDrafts}
                              className="rounded-md bg-[#D99B3E] px-3 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
                            >
                              Add {drafts.filter((d) => d.selected).length} to Lorebook
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </section>

                {/* Entries */}
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xs font-semibold text-[#ECEAE4]">Entries ({entries.length})</h3>
                  <div className="relative ml-auto">
                    <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[#706D64]" />
                    <input
                      type="search"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      placeholder="Filter…"
                      aria-label="Filter entries"
                      className="w-40 rounded-md border border-[#2A2A34] bg-[#0E0E12] py-1 pr-2 pl-6 text-xs text-[#ECEAE4]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const entry = newEntry();
                      edit((prev) => [...prev, entry]);
                      setExpandedId(entry.id);
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#18181F] px-2.5 py-1 text-xs font-medium text-[#D99B3E] hover:bg-[#22222C]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Entry
                  </button>
                </div>

                {visibleEntries.length === 0 ? (
                  <p className="text-xs text-[#706D64]">No entries{filter ? ' match the filter' : ' yet'}.</p>
                ) : (
                  <ul className="space-y-2">
                    {visibleEntries.map((entry) => {
                      const open = expandedId === entry.id;
                      return (
                        <li key={entry.id} className="rounded-lg border border-[#24242E] bg-[#141419]">
                          <div className="flex items-center gap-2 px-3 py-2">
                            <button
                              type="button"
                              onClick={() => setExpandedId(open ? null : entry.id)}
                              aria-expanded={open}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              {open ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#9C988D]" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#9C988D]" />
                              )}
                              <span className="truncate text-xs font-medium text-[#ECEAE4]">
                                {entry.name || entry.keys[0] || 'Untitled entry'}
                              </span>
                              <span className="truncate font-mono text-[11px] text-[#706D64]">
                                {entry.constant ? 'always on' : entry.keys.join(' · ')}
                              </span>
                            </button>
                            <label className="inline-flex items-center gap-1 text-[11px] text-[#9C988D]">
                              <input
                                type="checkbox"
                                checked={entry.enabled}
                                onChange={(e) => patchEntry(entry.id, { enabled: e.target.checked })}
                              />
                              On
                            </label>
                            <button
                              type="button"
                              onClick={() => edit((prev) => prev.filter((e) => e.id !== entry.id))}
                              aria-label={`Delete entry ${entry.name || ''}`}
                              className="rounded p-1 text-[#706D64] hover:text-[#E36574]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          {open && (
                            <div className="space-y-2 border-t border-[#202028] px-3 py-3">
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <input
                                  type="text"
                                  value={entry.name ?? ''}
                                  onChange={(e) => patchEntry(entry.id, { name: e.target.value })}
                                  placeholder="Entry title"
                                  className={inputCls}
                                />
                                <input
                                  type="text"
                                  defaultValue={entry.keys.join(', ')}
                                  key={entry.keys.join('|')}
                                  onBlur={(e) =>
                                    patchEntry(entry.id, {
                                      keys: e.target.value
                                        .split(',')
                                        .map((k) => k.trim())
                                        .filter(Boolean),
                                    })
                                  }
                                  placeholder="Trigger keywords, comma-separated"
                                  className={`${inputCls} font-mono text-[11px]`}
                                />
                              </div>
                              <textarea
                                rows={4}
                                value={entry.content}
                                onChange={(e) => patchEntry(entry.id, { content: e.target.value })}
                                placeholder="Fact injected into the prompt when a keyword appears…"
                                className={inputCls}
                              />
                              <div className="flex flex-wrap items-center gap-3 text-xs text-[#CFCBC0]">
                                <label className="inline-flex items-center gap-1.5" title="Inject every turn regardless of keywords">
                                  <input
                                    type="checkbox"
                                    checked={entry.constant ?? false}
                                    onChange={(e) => patchEntry(entry.id, { constant: e.target.checked })}
                                  />
                                  Always on
                                </label>
                                <label className="inline-flex items-center gap-1.5">
                                  Priority
                                  <input
                                    type="number"
                                    value={entry.priority ?? 10}
                                    onChange={(e) => patchEntry(entry.id, { priority: Number(e.target.value) || 0 })}
                                    className="w-14 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2 py-0.5 font-mono text-xs text-[#ECEAE4]"
                                  />
                                </label>
                                <span className="ml-auto flex items-center gap-1">
                                  {(
                                    [
                                      ['expand', 'Expand'],
                                      ['condense', 'Condense'],
                                      ['suggest_keys', 'Suggest Keys'],
                                    ] as Array<[LoreAssistAction, string]>
                                  ).map(([action, label]) => (
                                    <button
                                      key={action}
                                      type="button"
                                      disabled={assisting !== null}
                                      onClick={() => handleAssist(entry, action)}
                                      className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#17171D] px-2 py-1 text-[11px] text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
                                    >
                                      {assisting === `${entry.id}:${action}` ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Wand2 className="h-3 w-3" />
                                      )}
                                      {label}
                                    </button>
                                  ))}
                                </span>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
