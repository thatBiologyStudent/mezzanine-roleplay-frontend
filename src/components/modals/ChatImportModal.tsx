import { useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Loader2, X } from 'lucide-react';
import { db } from '../../db';
import {
  convertSpeakerLines,
  groupByBudget,
  MESSAGE_WRAP_CHARS,
  needsFormattingFix,
  outputBudgetChars,
  parseJsonlChat,
  parseTextChat,
  replySpeakers,
  textSpeakers,
  type ImportedChat,
} from '../../services/chatImport';
import {
  assistCardFieldWithAI,
  ensureSpeakerSections,
  fixFormattingBatch,
  hasSpeakerSections,
  DEFAULT_SUMMARY_WORDS,
  runRollingSummary,
  speakerSectionsBatch,
  SUMMARY_WORDS_MAX,
  SUMMARY_WORDS_MIN,
} from '../../services/llm/client';
import { openingScenePresence, ROOT_PARENT_KEY } from '../../services/llm/logic';
import { resolveActiveSampling, resolveTaskTextModel } from '../../services/llm/presets';
import { DROP_RING, useFileDrop } from '../../services/platform/fileDrop';
import { pickFile } from '../../services/platform/files';
import type { AppSettings, ChatMessage, ChatSession, StoryCard, UserPersona } from '../../types';
import { useToast } from '../ui/ToastProvider';
import type { AddonSlotHelper } from '../../services/addons/slots';

interface ChatImportModalProps {
  cards: StoryCard[];
  personas: UserPersona[];
  settings: AppSettings;
  onClose: () => void;
  /** `scanBatch`: scan the history for memories and relationships in batches of this many messages. */
  onImported: (chat: ChatSession, scanBatch?: number) => void;
  /** A file dropped on the app window: loaded straight away. */
  initialFile?: File;
  addonHelper?: AddonSlotHelper;
}

const selectCls =
  'mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

/** Persona select value: make a new, blank persona named like the user in the file. */
const NEW_PERSONA = '__new_persona__';

/** Characters per summary step: long replies make 40 messages far too much for one call. */
const SUMMARY_CHUNK_CHARS = 24_000;

function norm(s: string): string {
  return s.trim().toLowerCase();
}

/** Run `fn` over items with a few in flight at once. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, stop: () => boolean) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export function ChatImportModal({ cards, personas, settings, onClose, onImported, initialFile, addonHelper }: ChatImportModalProps) {
  const { notify } = useToast();
  const [fileName, setFileName] = useState('');
  const [rawText, setRawText] = useState('');
  const [isJsonl, setIsJsonl] = useState(false);
  const [textUser, setTextUser] = useState('');
  const [title, setTitle] = useState('');
  const [cardId, setCardId] = useState('');
  const [personaId, setPersonaId] = useState('');
  const [fixFormatting, setFixFormatting] = useState(true);
  const [summarize, setSummarize] = useState(true);
  const [summaryWords, setSummaryWords] = useState(DEFAULT_SUMMARY_WORDS);
  const [scan, setScan] = useState(true);
  const [scanBatch, setScanBatch] = useState(50);
  const [progress, setProgress] = useState<string | null>(null);
  const [addonChat, setAddonChat] = useState<{ chat: ImportedChat; by: string } | null>(null);
  const cancelled = useRef(false);

  const speakers = useMemo(
    () => (rawText && !isJsonl && !addonChat ? textSpeakers(rawText) : []),
    [rawText, isJsonl, addonChat],
  );

  const parsed = useMemo((): { chat: ImportedChat | null; error: string } => {
    if (addonChat) return { chat: addonChat.chat, error: '' };
    if (!rawText) return { chat: null, error: '' };
    try {
      const base = fileName.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
      return {
        chat: isJsonl ? parseJsonlChat(rawText, base) : textUser ? parseTextChat(rawText, textUser, base) : null,
        error: '',
      };
    } catch (err) {
      return { chat: null, error: err instanceof Error ? err.message : String(err) };
    }
  }, [rawText, isJsonl, textUser, fileName, addonChat]);
  const chat = parsed.chat;

  const toFix = useMemo(() => (chat ? chat.messages.filter((m) => needsFormattingFix(m.content)).length : 0), [chat]);

  const selectedCard = cards.find((c) => c.id === cardId);
  /** Who speaks in "Name: …" lines, and what the speaker conversion will do with this card. */
  const speakerPlan = useMemo(() => {
    if (!chat || !selectedCard) return null;
    const cardNames = [selectedCard.name, ...selectedCard.npcs.map((n) => n.name)];
    const userLower = chat.userName.trim().toLowerCase();
    const speakers = replySpeakers(chat.messages, cardNames).filter((n) => n.toLowerCase() !== userLower);
    const mode = selectedCard.type === 'world' ? ('world' as const) : ('character' as const);
    let converted = 0;
    let aiTargets = 0;
    for (const m of chat.messages) {
      if (m.role !== 'assistant') continue;
      if (convertSpeakerLines(m.content, speakers, mode, selectedCard.name).changed) converted++;
      if (mode === 'world' && m.content.includes('"') && !hasSpeakerSections(m.content)) aiTargets++;
    }
    return { speakers, mode, converted, aiTargets };
  }, [chat, selectedCard]);

  const loadFile = async () => {
    const accept = addonHelper?.has('import.format', null) ? '' : '.jsonl,.txt,.json,text/plain,application/json';
    const file = await pickFile(accept);
    if (file) await loadFrom(file);
  };

  const loadFrom = async (file: File) => {
    const text = (await file.text()).replace(/^﻿/, '');
    setFileName(file.name);
    setRawText(text);
    setAddonChat(null);
    let userName = '';
    let characterName = '';
    let fileTitle = file.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
    let claimed: { value: ImportedChat; by: string } | null = null;
    if (addonHelper?.has('import.format', null)) {
      claimed = await addonHelper.first<ImportedChat>(
        'import.format',
        null,
        { fileName: file.name, text },
        (value) => value as ImportedChat,
        { fileName: file.name },
      );
    }
    if (claimed) {
      setAddonChat({ chat: claimed.value, by: claimed.by });
      setIsJsonl(true);
      userName = claimed.value.userName;
      characterName = claimed.value.characterName;
      fileTitle = claimed.value.title || fileTitle;
      setTextUser(userName);
    } else {
      const jsonl = /\.jsonl?$/i.test(file.name) || text.trimStart().startsWith('{');
      setIsJsonl(jsonl);
      if (jsonl) {
        try {
          const c = parseJsonlChat(text, fileTitle);
          userName = c.userName;
          characterName = c.characterName;
          fileTitle = c.title;
        } catch {
          /* shown by the parse step */
        }
      } else {
        const names = textSpeakers(text);
        // You are the speaker who matches a persona; otherwise the second most frequent (the
        // character usually opens and speaks most).
        userName = names.find((n) => personas.some((p) => norm(p.name) === norm(n))) ?? names[1] ?? names[0] ?? '';
        characterName = names.find((n) => n !== userName) ?? '';
        setTextUser(userName);
      }
    }
    setTitle(fileTitle);
    const card =
      cards.find((c) => norm(c.name) === norm(characterName)) ??
      cards.find((c) => characterName && (norm(c.name).includes(norm(characterName)) || norm(characterName).includes(norm(c.name))));
    setCardId(card?.id ?? '');
    pickPersonaFor(userName);
  };

  /** The persona named like the user in the file, or a new one with that name. */
  const pickPersonaFor = (userName: string) => {
    const persona = personas.find((p) => norm(p.name) === norm(userName));
    setPersonaId(persona?.id ?? (userName.trim() ? NEW_PERSONA : settings.default_persona_id || personas[0]?.id || ''));
  };

  /** The model for formatting, its output limit, and how much text one request may hold. */
  const formattingModel = () => {
    const provider = resolveTaskTextModel(settings, 'creation', false);
    const outTokens = provider.maxOutputTokens && provider.maxOutputTokens > 0 ? provider.maxOutputTokens : resolveActiveSampling(settings, false).max_tokens || 4000;
    return { provider, outTokens, budget: outputBudgetChars(outTokens) };
  };

  const runImport = async () => {
    const card = cards.find((c) => c.id === cardId);
    if (!chat || !card) return;
    cancelled.current = false;
    // A new persona is only saved together with the chat, so a cancelled import leaves nothing.
    const newPersona: UserPersona | null =
      personaId === NEW_PERSONA
        ? { id: `persona-${crypto.randomUUID().slice(0, 8)}`, name: chat.userName.trim(), bio: '', created_at: Date.now() }
        : null;
    const persona = newPersona ?? personas.find((p) => p.id === personaId);
    const messages = chat.messages.map((m) => ({ ...m }));
    let fixed = 0;
    let failed = 0;
    let sectioned = 0;
    let sectionFallback = 0;
    const plan = speakerPlan;

    try {
      // Speakers first: "Name: …" lines become the app's form. Markup is fixed afterwards and
      // leaves [Name] lines alone.
      if (plan) {
        const originals = new Map(messages.map((m) => [m, m.content]));
        for (const m of messages) {
          if (m.role !== 'assistant') continue;
          const det = convertSpeakerLines(m.content, plan.speakers, plan.mode, card.name);
          if (det.changed) sectioned++;
          m.content = det.text;
        }
        // Worlds: the model places the sections (narration under [Narrator], unnamed lines to
        // whoever is speaking), with the "Name:" lines as hints. The plain rewrite stays as fallback.
        const aiTargets =
          fixFormatting && plan.mode === 'world'
            ? messages.filter((m) => m.role === 'assistant' && originals.get(m)!.includes('"') && !hasSpeakerSections(originals.get(m)!))
            : [];
        if (aiTargets.length > 0) {
          const { provider, outTokens, budget } = formattingModel();
          const groups = groupByBudget(aiTargets, (m) => originals.get(m)!.length + MESSAGE_WRAP_CHARS, budget);
          let done = 0;
          const step = () => setProgress(`Placing speakers ${done} / ${aiTargets.length} (${groups.length} ${groups.length === 1 ? 'request' : 'requests'})`);
          step();
          await pool(
            groups,
            3,
            async (group) => {
              let results: (string | null)[] = group.map(() => null);
              if (group.length > 1) {
                try {
                  results = await speakerSectionsBatch({
                    baseUrl: provider.baseUrl,
                    apiKey: provider.apiKey,
                    model: provider.model,
                    texts: group.map((m) => originals.get(m)!),
                    names: plan.speakers,
                    maxTokens: outTokens,
                  });
                } catch {
                  /* each message is tried on its own below */
                }
              }
              for (let i = 0; i < group.length && !cancelled.current; i++) {
                const m = group[i];
                const batched = results[i];
                if (batched) {
                  m.content = batched;
                } else {
                  // Alone: a message too long to share a request, or one the group answer missed.
                  try {
                    const r = await ensureSpeakerSections({
                      baseUrl: provider.baseUrl,
                      apiKey: provider.apiKey,
                      model: provider.model,
                      text: originals.get(m)!,
                      names: plan.speakers,
                      nameLines: true,
                      fallback: m.content,
                    });
                    if (r.method === 'heuristic') sectionFallback++;
                    m.content = r.text;
                  } catch {
                    sectionFallback++;
                  }
                }
                done++;
                step();
              }
            },
            () => cancelled.current
          );
          if (cancelled.current) {
            setProgress(null);
            return;
          }
        }
        if (plan.mode === 'world') {
          sectioned = messages.filter((m) => m.role === 'assistant' && hasSpeakerSections(m.content)).length;
        }
      }

      if (fixFormatting && toFix > 0) {
        const { provider, outTokens, budget } = formattingModel();
        const targets = messages.filter((m) => needsFormattingFix(m.content));
        const groups = groupByBudget(targets, (m) => m.content.length + MESSAGE_WRAP_CHARS, budget);
        let done = 0;
        const step = () => setProgress(`Fixing formatting ${done} / ${targets.length} (${groups.length} ${groups.length === 1 ? 'request' : 'requests'})`);
        step();
        await pool(
          groups,
          3,
          async (group) => {
            let results: (string | null)[] = group.map(() => null);
            if (group.length > 1) {
              try {
                results = await fixFormattingBatch({
                  baseUrl: provider.baseUrl,
                  apiKey: provider.apiKey,
                  model: provider.model,
                  texts: group.map((m) => m.content),
                  formattingRules: settings.advanced?.formatting_rules,
                  maxTokens: outTokens,
                });
              } catch {
                /* each message is tried on its own below */
              }
            }
            for (let i = 0; i < group.length && !cancelled.current; i++) {
              const m = group[i];
              let out = results[i];
              if (out === null) {
                try {
                  out = await assistCardFieldWithAI({
                    baseUrl: provider.baseUrl,
                    apiKey: provider.apiKey,
                    model: provider.model,
                    card: { name: card.name, type: card.type },
                    fieldName: m.role === 'user' ? `Chat message written by ${persona?.name ?? 'the user'}` : 'Chat reply',
                    currentValue: m.content,
                    action: 'fix_formatting',
                    formattingRules: settings.advanced?.formatting_rules,
                  });
                } catch {
                  failed++; // keepsWording or the model failed: the message stays as it was
                }
              }
              if (out && out.trim() && out.trim() !== m.content.trim()) {
                fixed++;
                m.content = out.trim();
              }
              done++;
              step();
            }
          },
          () => cancelled.current
        );
        if (cancelled.current) {
          setProgress(null);
          return;
        }
      }

      // Messages in one straight line, the last one active.
      const chatId = `chat-${crypto.randomUUID().slice(0, 10)}`;
      const activeChildren: Record<string, string> = {};
      let parent: string | null = null;
      const rows: ChatMessage[] = messages.map((m) => {
        const id = `msg-${crypto.randomUUID()}`;
        activeChildren[parent ?? ROOT_PARENT_KEY] = id;
        const row: ChatMessage = {
          id,
          chat_id: chatId,
          parent_id: parent,
          role: m.role,
          content: m.content,
          created_at: m.created_at,
          updated_at: m.created_at,
          ...(m.role === 'user' && persona ? { persona_id: persona.id } : {}),
        };
        parent = id;
        return row;
      });

      let summary = '';
      if (summarize && rows.length > 6) {
        const utility = resolveTaskTextModel(settings, 'utility', false);
        const label = (m: ChatMessage) => (m.role === 'user' ? persona?.name || chat.userName : card.name);
        const chunks: string[] = [];
        let cur = '';
        for (const m of rows) {
          const line = `${label(m)}: ${m.content}`;
          if (cur && cur.length + line.length > SUMMARY_CHUNK_CHARS) {
            chunks.push(cur);
            cur = '';
          }
          cur += (cur ? '\n\n' : '') + line;
        }
        if (cur) chunks.push(cur);
        for (let i = 0; i < chunks.length && !cancelled.current; i++) {
          setProgress(`Summarizing the story ${i + 1} / ${chunks.length}`);
          try {
            summary =
              (await runRollingSummary({
                baseUrl: utility.baseUrl,
                apiKey: utility.apiKey,
                model: utility.model,
                previousSummary: summary,
                recentTranscript: chunks[i],
                maxWords: summaryWords,
                maxOutputTokens: utility.maxOutputTokens,
              })) || summary;
          } catch (err) {
            notify({
              type: 'warning',
              title: 'Story summary stopped early',
              description: `${err instanceof Error ? err.message : String(err)}. The chat is imported; you can update the summary later from the chat tools.`,
            });
            break;
          }
        }
        if (cancelled.current) {
          setProgress(null);
          return;
        }
      }

      const now = Date.now();
      const session: ChatSession = {
        id: chatId,
        card_id: card.id,
        title: title.trim() || chat.title,
        persona_id: persona?.id ?? settings.default_persona_id,
        active_leaf_id: parent,
        active_children: activeChildren,
        authors_note: '',
        authors_note_depth: 2,
        scan_depth: 6,
        memory_interval: settings.advanced.default_memory_interval,
        summary_interval: settings.advanced.default_summary_interval,
        // The history is covered by the summary; automatic jobs start from here.
        last_memory_msg_count: rows.length,
        last_summary_msg_count: summary ? rows.length : 0,
        rolling_summary: summary,
        summary_max_words: summaryWords,
        auto_visualize_every: 0,
        spicy_override: 'inherit',
        chat_npcs: [],
        chat_locations: [],
        // Who is here now: whoever the last reply gives a section to or its narration names.
        npc_scene_overrides:
          card.type === 'world'
            ? openingScenePresence(card.npcs, [...rows].reverse().find((r) => r.role === 'assistant')?.content ?? '')
            : {},
        created_at: rows[0]?.created_at ?? now,
        updated_at: now,
      };
      await db.transaction('rw', db.messages, db.chats, db.personas, async () => {
        if (newPersona) await db.personas.put(newPersona);
        await db.messages.bulkPut(rows);
        await db.chats.put(session);
      });
      notify({
        type: 'success',
        title: `Imported "${session.title}"`,
        description: [
          `${rows.length} messages`,
          newPersona ? `new persona "${newPersona.name}"` : '',
          sectioned > 0
            ? plan?.mode === 'world'
              ? `${sectioned} replies split by speaker${sectionFallback > 0 ? ` (${sectionFallback} by name lines only)` : ''}`
              : `name prefix removed in ${sectioned}`
            : '',
          fixFormatting && toFix > 0 ? `formatting fixed in ${fixed}` : '',
          failed > 0 ? `${failed} left as they were` : '',
          summary ? 'story summary written' : '',
        ]
          .filter(Boolean)
          .join(' · '),
      });
      onImported(session, scan ? Math.max(5, scanBatch || 50) : undefined);
      onClose();
    } catch (err) {
      notify({ type: 'error', title: 'Chat import failed', description: err instanceof Error ? err.message : String(err) });
    } finally {
      setProgress(null);
    }
  };

  const busy = progress !== null;
  const { dragging, dropProps } = useFileDrop((files) => void loadFrom(files[0]), { disabled: busy });
  const initialLoaded = useRef(false);
  useEffect(() => {
    if (!initialFile || initialLoaded.current) return;
    initialLoaded.current = true;
    void loadFrom(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  const userCount = chat?.messages.filter((m) => m.role === 'user').length ?? 0;
  const fileLabel = `${fileName || 'Choose a chat file, or drop it here…'}${
    addonChat && addonHelper ? ` · Read by ${addonHelper.name(addonChat.by)}` : ''
  }`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="chat-import-title"
      className="modal-safe fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-6"
      {...dropProps}
    >
      <div className={`flex max-h-[min(90vh,100%)] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl ${dragging ? DROP_RING : ''}`}>
        <div className="flex items-center justify-between border-b border-[#23232B] px-5 py-4">
          <div>
            <h2 id="chat-import-title" className="font-display text-lg font-semibold text-[#ECEAE4]">
              Import Chat
            </h2>
            <p className="text-xs text-[#9C988D]">From SillyTavern or Wyvern (.jsonl), or a plain-text transcript (.txt).</p>
          </div>
          <button
            type="button"
            onClick={() => {
              cancelled.current = true;
              onClose();
            }}
            aria-label="Close chat import"
            className="rounded-lg p-2 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadFile()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[#3A3A46] bg-[#15151B] px-4 py-4 text-sm text-[#ECEAE4] hover:bg-[#1C1C23] disabled:opacity-50"
          >
            <FileUp className="h-4 w-4 text-[#D99B3E]" />
            {dragging ? 'Drop to load this chat' : fileLabel}
          </button>

          {rawText && !isJsonl && (
            <div className="space-y-1.5">
              <label className="block">
                <span className="text-xs font-medium text-[#CFCBC0]">Which name is you?</span>
                <select
                  value={textUser}
                  onChange={(e) => {
                    setTextUser(e.target.value);
                    pickPersonaFor(e.target.value);
                  }}
                  className={selectCls}
                >
                  {speakers.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-[11px] leading-relaxed text-[#706D64]">
                A text transcript cannot show where one reply ends and the next begins when the character
                answers twice in a row, so those are joined. The .jsonl export keeps every message
                separate; use it when you have it.
              </p>
            </div>
          )}

          {parsed.error && <p className="rounded-lg border border-[#3B2228] bg-[#1A1215] p-3 text-xs text-[#F4B8C0]">{parsed.error}</p>}

          {chat && (
            <>
              <p className="rounded-lg border border-[#24242E] bg-[#141419] px-3 py-2 text-xs text-[#CFCBC0]">
                {chat.messages.length} messages ({userCount} yours) · character: {chat.characterName || 'unknown'}
              </p>

              <label className="block">
                <span className="text-xs font-medium text-[#CFCBC0]">Chat title</span>
                <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className={selectCls} />
              </label>

              <label className="block">
                <span className="text-xs font-medium text-[#CFCBC0]">Card</span>
                <select value={cardId} onChange={(e) => setCardId(e.target.value)} className={selectCls}>
                  <option value="">Choose the card this chat belongs to…</option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </select>
                {!cardId && (
                  <span className="mt-1 block text-[11px] text-[#706D64]">
                    No card matches &ldquo;{chat.characterName}&rdquo;. Import the card first, then import the chat.
                  </span>
                )}
              </label>

              <label className="block">
                <span className="text-xs font-medium text-[#CFCBC0]">You play as</span>
                <select value={personaId} onChange={(e) => setPersonaId(e.target.value)} className={selectCls}>
                  {chat.userName.trim() && !personas.some((p) => norm(p.name) === norm(chat.userName)) && (
                    <option value={NEW_PERSONA}>New persona: {chat.userName.trim()}</option>
                  )}
                  {personas.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {personaId === NEW_PERSONA && (
                  <span className="mt-1 block text-[11px] text-[#706D64]">
                    Nobody named &ldquo;{chat.userName.trim()}&rdquo; is among your personas yet. A blank persona with
                    that name is created; fill in the bio later under Personas in the library sidebar (AI Assist can help).
                  </span>
                )}
              </label>

              {speakerPlan && speakerPlan.converted > 0 && (
                <p className="rounded-lg border border-[#24242E] bg-[#141419] px-3 py-2 text-[11px] leading-relaxed text-[#9C988D]">
                  {speakerPlan.mode === 'world'
                    ? `${speakerPlan.converted} replies name their speakers ("Name: …"). They are turned into the app's speaker sections, so each person gets their own block and portrait.`
                    : `${speakerPlan.converted} replies put "${selectedCard?.name}:" in front of the character's lines. That prefix is removed; other people's lines stay as written.`}{' '}
                  Speakers found: {speakerPlan.speakers.slice(0, 8).join(', ')}
                  {speakerPlan.speakers.length > 8 ? ` and ${speakerPlan.speakers.length - 8} more` : ''}.
                </p>
              )}

              {(() => {
                const aiSpeakers = speakerPlan?.mode === 'world' ? speakerPlan.aiTargets : 0;
                const nothing = toFix === 0 && aiSpeakers === 0;
                return (
                  <label className="flex items-start gap-2.5 rounded-lg border border-[#24242E] bg-[#141419] p-3">
                    <input
                      type="checkbox"
                      checked={fixFormatting && !nothing}
                      disabled={nothing}
                      onChange={(e) => setFixFormatting(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0"
                    />
                    <span className="text-xs text-[#CFCBC0]">
                      Convert to the app&apos;s formatting with AI
                      <span className="mt-0.5 block text-[11px] text-[#706D64]">
                        {nothing
                          ? 'Nothing needs the AI: no asterisk markup and no unmarked dialogue.'
                          : [
                              aiSpeakers > 0
                                ? `${aiSpeakers} replies with dialogue get speaker sections placed by the AI (narration under [Narrator], unnamed lines to whoever is talking).`
                                : '',
                              toFix > 0 ? `${toFix} messages with asterisks get their markup fixed to your rules.` : '',
                              (() => {
                                const { provider, outTokens, budget } = formattingModel();
                                return `Uses the card-creation model (${provider.model || 'not set'}, Settings → Default Models). Messages are grouped up to ${budget.toLocaleString()} characters per request, 90% of its ${outTokens.toLocaleString()}-token output limit; a longer message goes alone and none is split.`;
                              })(),
                              'Wording never changes; when the model rewords something, the plain conversion or the original is kept.',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                      </span>
                    </span>
                  </label>
                );
              })()}

              <label className="flex items-start gap-2.5 rounded-lg border border-[#24242E] bg-[#141419] p-3">
                <input
                  type="checkbox"
                  checked={summarize}
                  onChange={(e) => setSummarize(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span className="text-xs text-[#CFCBC0]">
                  Write a story summary of the whole chat
                  <span className="mt-0.5 block text-[11px] text-[#706D64]">
                    So the story remembers what happened before the messages that fit in the prompt. Uses
                    the utility model, in a few steps for long chats. You can change the length later in the Story tab.
                  </span>
                  {summarize && (
                    <span className="mt-2 flex items-center gap-2.5">
                      <input
                        type="range"
                        aria-label="Summary length"
                        min={SUMMARY_WORDS_MIN}
                        max={SUMMARY_WORDS_MAX}
                        step={100}
                        value={summaryWords}
                        onChange={(e) => setSummaryWords(Number(e.target.value))}
                        className="min-w-0 flex-1 accent-[#D99B3E]"
                      />
                      <span className="w-[110px] shrink-0 text-right text-[11px] tabular-nums text-[#9C988D]">
                        up to {summaryWords.toLocaleString()} words
                      </span>
                    </span>
                  )}
                </span>
              </label>

              <div className="flex items-start gap-2.5 rounded-lg border border-[#24242E] bg-[#141419] p-3">
                <input
                  id="chat-import-scan"
                  type="checkbox"
                  checked={scan}
                  onChange={(e) => setScan(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <div className="text-xs text-[#CFCBC0]">
                  <label htmlFor="chat-import-scan">Scan the whole chat for memories and relationships</label>
                  <span className="mt-0.5 block text-[11px] text-[#706D64]">
                    Saves story memories and how each person sees you, going through the chat in batches.
                    Runs in the background after the import with the utility model:{' '}
                    {Math.ceil(chat.messages.length / Math.max(5, scanBatch || 50))} batch(es), two calls each.
                    Bigger batches mean fewer calls but need a model with a large context.
                  </span>
                  <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-[#9C988D]">
                    Messages per batch
                    <input
                      type="number"
                      min={5}
                      max={200}
                      step={5}
                      value={scanBatch}
                      disabled={!scan}
                      onChange={(e) => setScanBatch(Number(e.target.value))}
                      className="w-16 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-1.5 py-0.5 font-mono text-[11px] text-[#ECEAE4] disabled:opacity-50"
                    />
                  </label>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-[#23232B] px-5 py-3.5">
          {busy && (
            <span className="mr-auto inline-flex items-center gap-2 text-xs text-[#9C988D]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {progress}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              if (busy) cancelled.current = true;
              else onClose();
            }}
            className="rounded-lg border border-[#2E2E38] bg-[#1C1C22] px-4 py-2 text-xs font-medium text-[#CFCBC0] hover:bg-[#25252E]"
          >
            {busy ? 'Stop' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={!chat || !cardId || busy}
            onClick={() => void runImport()}
            className="rounded-lg bg-[#D99B3E] px-4 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
          >
            Import
          </button>
        </div>
      </div>
    </div>
  );
}
