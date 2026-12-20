import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Download,
  Globe2,
  MapPin,
  Image as ImageIcon,
  Loader2,
  Plus,
  Trash2,
  Upload,
  User,
  Wand2,
  X,
  Brush,
  BookMarked,
  ChevronDown,
  Puzzle,
} from 'lucide-react';
import { db, saveMediaBlob } from '../../db';
import { exportCardAsJson, exportCardAsPng } from '../../services/backup';
import {
  buildPortraitPrompt,
  generateImageWithProfile,
  type PortraitSetting,
  type PortraitSubject,
} from '../../services/image';
import {
  assistCardFieldWithAI,
  ensureSpeakerSections,
  type WizardCardDraft,
  type FieldAssistAction,
} from '../../services/llm/client';
import { resolveActiveImageProfile, resolveCardArtStyle, resolveTaskTextModel } from '../../services/llm/presets';
import { WizardChatPanel } from './WizardChatPanel';
import { characterToWorldBrief } from '../../services/llm/wizardChat';
import { pickFile } from '../../services/platform/files';
import type {
  AppSettings,
  CardType,
  LorebookEntry,
  MessageStyle,
  StoryCard,
  StoryTime,
  WorldLocation,
  WorldNpc,
} from '../../types';
import { AvatarImage } from '../ui/AvatarImage';
import { FileDropTarget } from '../ui/FileDropTarget';
import { KeywordsInput } from '../ui/KeywordsInput';
import { locationKeywords, npcKeywords, DEFAULT_STORY_TIME, MONTH_NAMES, WEEKDAY_NAMES, convertCardLorebookToStandalone } from '../../services/llm/logic';
import { useToast } from '../ui/ToastProvider';
import { findPromptConflicts, removeConflicts, type PromptConflict } from '../../services/llm/promptConflicts';
import { PromptConflictReview } from './PromptConflictReview';
import type { CardActionEntry } from '../../services/addons/contributions';
import type { AddonSlotHelper } from '../../services/addons/slots';

interface CardEditorModalProps {
  initialCard: StoryCard | null;
  initialType?: CardType;
  settings: AppSettings;
  effectiveSpicy: boolean;
  onSave: (card: StoryCard, isNew: boolean) => Promise<void>;
  onDelete?: (card: StoryCard) => Promise<void>;
  onClose: () => void;
  /** Actions contributed by enabled addons for this card's type (existing cards only). */
  addonActions?: CardActionEntry[];
  onAddonAction?: (action: CardActionEntry) => void;
  addonHelper?: AddonSlotHelper;
}

function createEmptyCard(type: CardType): StoryCard {
  const now = Date.now();
  return {
    id: `card-${crypto.randomUUID().slice(0, 10)}`,
    type,
    name: '',
    description: '',
    personality: '',
    scenario: '',
    first_message: '',
    mes_example: '',
    system_prompt: '',
    visual_tags: '',
    lorebook: [],
    npcs: [],
    locations: [],
    tags: [],
    created_at: now,
    updated_at: now,
  };
}

export function CardEditorModal({
  initialCard,
  initialType = 'character',
  settings,
  effectiveSpicy,
  onSave,
  onDelete,
  onClose,
  addonActions,
  onAddonAction,
  addonHelper,
}: CardEditorModalProps) {
  const { notify, confirm } = useToast();
  const isNew = !initialCard;

  const [draft, setDraft] = useState<StoryCard>(() =>
    initialCard ? structuredClone(initialCard) : createEmptyCard(initialType)
  );
  const [tagsInput, setTagsInput] = useState(() => (initialCard?.tags ?? []).join(', '));
  const lorebooks = useLiveQuery(() => db.lorebooks.orderBy('name').toArray(), []) ?? [];
  const cards = useLiveQuery(() => db.cards.orderBy('name').toArray(), []) ?? [];
  const [linkPick, setLinkPick] = useState('');
  const [cardLinkPick, setCardLinkPick] = useState('');
  const [checkingConflicts, setCheckingConflicts] = useState(false);
  const [conflicts, setConflicts] = useState<PromptConflict[] | null>(null);
  const formattingRules = settings.advanced.formatting_rules.trim();

  const handleCheckConflicts = async () => {
    setCheckingConflicts(true);
    try {
      const model = resolveTaskTextModel(settings, 'utility', false);
      const found = await findPromptConflicts({ ...model, card: draft, rules: formattingRules });
      if (found.length === 0) {
        notify({ type: 'success', title: 'No conflicts found', description: 'Nothing in this card fights your Formatting Rules.' });
      } else {
        setConflicts(found);
      }
    } catch (err) {
      notify({
        type: 'error',
        title: 'Conflict check failed',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCheckingConflicts(false);
    }
  };

  const [showWizard, setShowWizard] = useState(isNew);
  /** Saved-model id for the wizard and field assist ('' = Default Models choice). */
  const [creationModelId, setCreationModelId] = useState('');
  /** Undo points saved before each wizard build or edit. */
  const undoStackRef = useRef<Array<{ draft: StoryCard; tags: string }>>([]);
  const [undoCount, setUndoCount] = useState(0);

  const [assistingField, setAssistingField] = useState<string | null>(null);
  const [openAssistMenu, setOpenAssistMenu] = useState<string | null>(null);
  const [generatingPortrait, setGeneratingPortrait] = useState(false);
  const [generatingNpcId, setGeneratingNpcId] = useState<string | null>(null);

  const isWorld = draft.type === 'world';

  const wizardCard: WizardCardDraft = {
    name: draft.name,
    description: draft.description,
    personality: draft.personality,
    scenario: draft.scenario,
    first_message: draft.first_message,
    alternate_greetings: draft.alternate_greetings ?? [],
    alternate_greeting_scenarios: draft.alternate_greeting_scenarios,
    mes_example: draft.mes_example,
    system_prompt: draft.system_prompt,
    visual_tags: draft.visual_tags,
    tags: draft.tags,
    npcs: (draft.npcs ?? []).map((n) => ({
      name: n.name,
      short_description: n.short_description,
      visual_tags: n.visual_tags,
    })),
    locations: (draft.locations ?? []).map((l) => ({ name: l.name, description: l.description })),
  };
  /** A conversion gives the draft a fresh id, so saving creates a new card and keeps the original. */
  const effectiveIsNew = !initialCard || draft.id !== initialCard.id;
  const [convertRequest, setConvertRequest] = useState<{ id: number; brief: string; intro: string } | null>(null);

  const handleConvertToWorld = async () => {
    const sourceName = draft.name.trim() || 'this character';
    const ok = await confirm({
      title: `Turn "${sourceName}" into a World card?`,
      description:
        'The AI reads this card and writes a new World / RPG card from it: setting, rules, opening scene, NPCs and locations. The portrait and lorebook are copied. The original character card stays as it is, and Undo in the wizard brings it back here.',
      confirmLabel: 'Convert',
    });
    if (!ok) return;
    snapshotForUndo();
    const brief = characterToWorldBrief({ ...draft, tags: tagsInput.split(',').map((t) => t.trim()).filter(Boolean) });
    const now = Date.now();
    setDraft((prev) => ({
      ...prev,
      id: `card-${crypto.randomUUID().slice(0, 10)}`,
      type: 'world',
      description: '',
      personality: '',
      scenario: '',
      first_message: '',
      mes_example: '',
      system_prompt: '',
      npcs: [],
      locations: [],
      created_at: now,
      updated_at: now,
    }));
    setShowWizard(true);
    setConvertRequest({ id: now, brief, intro: `Turning “${sourceName}” into a world…` });
  };

  const cardHasContent = Boolean(draft.name.trim() || draft.description.trim() || draft.first_message.trim());

  const snapshotForUndo = () => {
    undoStackRef.current = [...undoStackRef.current.slice(-19), { draft: structuredClone(draft), tags: tagsInput }];
    setUndoCount(undoStackRef.current.length);
  };

  const undoWizard = () => {
    const last = undoStackRef.current.pop();
    setUndoCount(undoStackRef.current.length);
    if (!last) return;
    setDraft(last.draft);
    setTagsInput(last.tags);
    notify({ type: 'info', title: 'Reverted the last wizard change' });
  };

  /** Write wizard output into the editor. NPCs/locations keep id and portrait when the name matches. */
  const applyWizardDraft = (generated: WizardCardDraft) => {
    const now = Date.now();
    const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    setDraft((prev) => {
      const npcs: WorldNpc[] = (generated.npcs ?? [])
        .filter((n) => n && typeof n.name === 'string' && n.name.trim())
        .map((n) => {
          const existing = prev.npcs?.find((p) => sameName(p.name, n.name));
          return {
            ...(existing ?? {
              id: `npc-${crypto.randomUUID().slice(0, 8)}`,
              active_in_scene: true,
              created_at: now,
            }),
            name: n.name.trim(),
            short_description: n.short_description ?? '',
            visual_tags: n.visual_tags ?? '',
          };
        });
      const locations: WorldLocation[] = (generated.locations ?? [])
        .filter((l) => l && typeof l.name === 'string' && l.name.trim())
        .map((l) => {
          const existing = prev.locations?.find((p) => sameName(p.name, l.name));
          return {
            ...(existing ?? { id: `loc-${crypto.randomUUID().slice(0, 8)}`, created_at: now }),
            name: l.name.trim(),
            description: typeof l.description === 'string' ? l.description : '',
          };
        });
      return {
        ...prev,
        name: generated.name || prev.name,
        description: generated.description || prev.description,
        personality: generated.personality || prev.personality,
        scenario: generated.scenario || prev.scenario,
        first_message: generated.first_message || prev.first_message,
        alternate_greetings: generated.alternate_greetings ?? prev.alternate_greetings,
        alternate_greeting_scenarios: generated.alternate_greeting_scenarios ?? prev.alternate_greeting_scenarios,
        mes_example: generated.mes_example || prev.mes_example,
        system_prompt: generated.system_prompt || prev.system_prompt,
        visual_tags: generated.visual_tags || prev.visual_tags,
        tags: generated.tags.length > 0 ? generated.tags : prev.tags,
        npcs: npcs.length > 0 ? npcs : prev.npcs,
        locations: locations.length > 0 ? locations : prev.locations ?? [],
      };
    });
    if (generated.tags.length > 0) {
      setTagsInput(generated.tags.join(', '));
    }
  };

  type AssistedField = keyof Pick<
    StoryCard,
    'description' | 'personality' | 'scenario' | 'first_message' | 'mes_example' | 'system_prompt' | 'visual_tags'
  >;
  type AssistAction = FieldAssistAction | 'speaker_tags';

  /** Scene text (openings, example scene): gets Fix Formatting, and speaker sections on worlds. */
  const isSceneField = (key: string) =>
    key === 'first_message' || key === 'mes_example' || key.startsWith('alt-');

  /** Run an AI assist on one piece of card text and hand the result to `apply`. */
  const runAssist = async (
    key: string,
    label: string,
    text: string,
    action: AssistAction,
    apply: (output: string) => void
  ) => {
    setOpenAssistMenu(null);
    setAssistingField(key);
    try {
      const provider = resolveTaskTextModel(settings, 'creation', effectiveSpicy, null, creationModelId);
      const speakerSections = draft.type === 'world' && isSceneField(key);
      const npcNames = (draft.npcs ?? []).map((n) => n.name);
      if (action === 'speaker_tags') {
        const result = await ensureSpeakerSections({
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
          model: provider.model,
          text,
          names: npcNames,
        });
        apply(result.text);
        notify({
          type: result.method === 'heuristic' ? 'warning' : 'success',
          title:
            result.method === 'already'
              ? `${label} already has speaker tags`
              : result.method === 'model'
                ? 'Speaker tags added'
                : 'Speaker tags guessed',
          description:
            result.method === 'heuristic'
              ? 'The model changed the text, so the tags were placed by a simple rule. Check who speaks where.'
              : 'Save the card to keep it.',
        });
        return;
      }
      const builtin = () =>
        assistCardFieldWithAI({
          baseUrl: provider.baseUrl,
          apiKey: provider.apiKey,
          model: provider.model,
          card: draft,
          fieldName: label,
          currentValue: text,
          action,
          formattingRules: settings.advanced?.formatting_rules,
        });
      let outputBy: string | null = null;
      let output: string;
      if (addonHelper) {
        const result = await addonHelper.run<string>(
          'card.assist',
          null,
          {
            target: 'card',
            card: {
              name: draft.name,
              type: draft.type,
              description: draft.description,
              personality: draft.personality,
              scenario: draft.scenario,
              first_mes: draft.first_message,
            },
            fieldName: label,
            currentValue: text,
            action,
            formattingRules: settings.advanced?.formatting_rules ?? null,
          },
          builtin,
          (value) => value as string,
        );
        output = result.value;
        outputBy = result.by;
      } else {
        output = await builtin();
      }
      if (!output.trim()) throw new Error('The model returned nothing. Your text was left unchanged.');
      const formattingUnchanged = action === 'fix_formatting' && output.trim() === text.trim();
      if (speakerSections && action !== 'extract_visual') {
        output = (
          await ensureSpeakerSections({
            baseUrl: provider.baseUrl,
            apiKey: provider.apiKey,
            model: provider.model,
            text: output,
            names: npcNames,
          })
        ).text;
      }
      apply(output);
      if (formattingUnchanged) {
        notify({
          type: 'warning',
          title: 'The formatting was not changed',
          description: 'The model kept the old markup. Try again, or pick a stronger model for card creation.',
        });
      } else {
        notify({
          type: 'success',
          title: `Updated ${label}${outputBy && addonHelper ? ` (by ${addonHelper.name(outputBy)})` : ''}`,
          description: 'Save the card to keep it.',
        });
      }
    } catch (err) {
      notify({
        type: 'error',
        title: `AI Assist failed for ${label}`,
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAssistingField(null);
    }
  };

  const handleFieldAssist = (fieldKey: AssistedField, fieldLabel: string, action: AssistAction) =>
    runAssist(fieldKey, fieldLabel, draft[fieldKey] ?? '', action, (output) =>
      setDraft((prev) =>
        action === 'extract_visual' ? { ...prev, visual_tags: output } : { ...prev, [fieldKey]: output }
      )
    );

  const handleAltAssist = (idx: number, action: AssistAction) =>
    runAssist(
      `alt-${idx}`,
      `Opening ${idx + 2}`,
      draft.alternate_greetings?.[idx] ?? '',
      action,
      (output) =>
        setDraft((prev) => ({
          ...prev,
          alternate_greetings: (prev.alternate_greetings ?? []).map((g, i) => (i === idx ? output : g)),
        }))
    );

  /** Scenario text of one alternative opening; pads the list so it stays aligned by index. */
  const setGreetingScenario = (idx: number, value: string) =>
    setDraft((prev) => {
      const scenarios = (prev.alternate_greeting_scenarios ?? []).slice();
      while (scenarios.length < (prev.alternate_greetings ?? []).length) scenarios.push('');
      scenarios[idx] = value;
      return { ...prev, alternate_greeting_scenarios: scenarios };
    });

  /** Menu entries for a field; world scenes get Add Speaker Tags. Fix Formatting has its own button. */
  const assistOptions = (key: string): Array<{ id: AssistAction; label: string }> => {
    const scene = isSceneField(key);
    return [
      ...(scene && draft.type === 'world' ? [{ id: 'speaker_tags' as const, label: 'Add Speaker Tags' }] : []),
      { id: 'expand', label: 'Expand with Detail' },
      { id: 'condense', label: 'Condense for Tokens' },
      { id: 'rewrite_tone', label: 'Rewrite Literary Tone' },
      ...(key.startsWith('alt-') ? [] : [{ id: 'extract_visual' as const, label: 'Extract Visual Tags' }]),
    ];
  };

  const renderAssistButton = (key: string, onPick: (action: AssistAction) => void) => {
    const busy = assistingField === key;
    const menuOpen = openAssistMenu === key;
    return (
      <div className="relative flex flex-wrap items-center justify-end gap-1.5">
        {isSceneField(key) && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onPick('fix_formatting')}
            title="Fix the asterisks, quotes and emphasis to match your formatting rules. The wording stays the same."
            className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#17171D] px-2 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
          >
            <Brush className="h-3 w-3" aria-hidden="true" />
            Fix Formatting
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => setOpenAssistMenu(menuOpen ? null : key)}
          className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#17171D] px-2 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" aria-hidden="true" />}
          AI Assist
          <ChevronDown className={`h-3 w-3 transition-transform ${menuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {menuOpen && (
          <div className="absolute right-0 top-full z-20 mt-1 w-44 rounded-lg border border-[#2E2E38] bg-[#17171E] p-1 shadow-xl">
            {assistOptions(key).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onPick(opt.id)}
                className="block w-full rounded-md px-2.5 py-1.5 text-left text-xs text-[#ECEAE4] hover:bg-[#262632]"
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const handleUploadAvatar = async (dropped?: File) => {
    const file = dropped ?? (await pickFile('image/*'));
    if (!file) return;
    const blobId = await saveMediaBlob(file);
    setDraft((prev) => ({
      ...prev,
      avatar_blob_id: blobId,
      fallback_avatar_url: undefined,
    }));
    notify({ type: 'success', title: 'Avatar uploaded to local storage' });
  };

  /** Have the scene-prompt model write a proper portrait prompt; warn when it falls back. */
  const portraitPrompt = async (subject: PortraitSubject, setting: PortraitSetting | null) => {
    const { prompt, fallbackReason } = await buildPortraitPrompt({
      promptModel: resolveTaskTextModel(settings, 'scene_prompt', effectiveSpicy),
      imageProfile: resolveActiveImageProfile(settings, effectiveSpicy),
      subject,
      setting,
      artStyle: resolveCardArtStyle(settings, draft),
    });
    if (fallbackReason) {
      notify({ type: 'warning', title: 'Used a simple portrait prompt', description: fallbackReason });
    }
    return prompt;
  };

  const handleGenerateAvatar = async () => {
    if (!draft.visual_tags.trim() && !draft.description.trim()) {
      notify({ type: 'warning', title: 'Add Visual Tags or Description first' });
      return;
    }
    setGeneratingPortrait(true);
    try {
      const imgProfile = resolveActiveImageProfile(settings, effectiveSpicy);
      const promptText = await portraitPrompt(
        {
          name: draft.name || 'Unnamed',
          kind: isWorld ? 'world' : 'character',
          visualTags: draft.visual_tags,
          description: draft.description,
          personality: isWorld ? '' : draft.personality,
        },
        null
      );
      const res = await generateImageWithProfile(imgProfile, { prompt: promptText });
      const blobId = await saveMediaBlob(res.blob);
      setDraft((prev) => ({
        ...prev,
        avatar_blob_id: blobId,
        fallback_avatar_url: undefined,
      }));
      notify({ type: 'success', title: 'Portrait generated and stored locally' });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Portrait generation failed',
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGeneratingPortrait(false);
    }
  };

  const handleUploadNpcPortrait = async (npc: WorldNpc, dropped?: File) => {
    const file = dropped ?? (await pickFile('image/*'));
    if (!file) return;
    const blobId = await saveMediaBlob(file);
    setDraft((prev) => ({
      ...prev,
      npcs: prev.npcs.map((n) =>
        n.id === npc.id ? { ...n, avatar_blob_id: blobId, fallback_avatar_url: undefined } : n
      ),
    }));
    notify({ type: 'success', title: `Portrait set for ${npc.name || 'NPC'}` });
  };

  const handleGenerateNpcPortrait = async (npc: WorldNpc) => {
    if (!npc.visual_tags.trim() && !npc.short_description.trim()) {
      notify({ type: 'warning', title: 'Add visual tags or a description for this NPC first' });
      return;
    }
    setGeneratingNpcId(npc.id);
    try {
      const imgProfile = resolveActiveImageProfile(settings, effectiveSpicy);
      const promptText = await portraitPrompt(
        { name: npc.name, kind: 'npc', visualTags: npc.visual_tags, description: npc.short_description },
        { name: draft.name, visualTags: draft.visual_tags, description: draft.description }
      );
      const res = await generateImageWithProfile(imgProfile, { prompt: promptText });
      const blobId = await saveMediaBlob(res.blob);
      setDraft((prev) => ({
        ...prev,
        npcs: prev.npcs.map((n) =>
          n.id === npc.id ? { ...n, avatar_blob_id: blobId, fallback_avatar_url: undefined } : n
        ),
      }));
      notify({ type: 'success', title: `Portrait generated for ${npc.name}` });
    } catch (err) {
      notify({
        type: 'error',
        title: `Portrait failed for ${npc.name}`,
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGeneratingNpcId(null);
    }
  };

  const linkedLorebookIds = draft.linked_lorebook_ids ?? [];
  const linkableLorebooks = lorebooks.filter((b) => !linkedLorebookIds.includes(b.id));

  const linkLorebook = (id: string) => {
    if (!lorebooks.some((b) => b.id === id)) return;
    setDraft((prev) => ({
      ...prev,
      linked_lorebook_ids: [...(prev.linked_lorebook_ids ?? []), id],
    }));
    setLinkPick('');
  };

  const unlinkLorebook = (id: string) =>
    setDraft((prev) => ({
      ...prev,
      linked_lorebook_ids: (prev.linked_lorebook_ids ?? []).filter((x) => x !== id),
    }));

  /** Move the draft's embedded lorebook into a new standalone book. The book is inserted
   * into db.lorebooks immediately; the emptied lorebook and the new link ride the draft
   * together and save with the card (cancelling the modal leaves the book behind). */
  const convertToStandaloneLorebook = async () => {
    if (draft.lorebook.length === 0) return;
    const { book, card } = convertCardLorebookToStandalone(draft, `book-${crypto.randomUUID().slice(0, 10)}`);
    try {
      await db.lorebooks.put(book);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not create the standalone lorebook',
        description: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    setDraft(card);
    notify({
      type: 'success',
      title: `Moved ${book.entries.length} entries to "${book.name}"`,
      description: 'Save the card to keep the move.',
    });
  };

  const linkedCardIds = draft.linked_card_ids ?? [];
  const linkableCards = cards.filter((c) => c.id !== draft.id && !linkedCardIds.includes(c.id));

  /** Linking shares the target card's lorebook live; warn first: deleting the linked card
   * cuts the link and the entries with it — a standalone lorebook would survive that. */
  const linkCard = async (id: string) => {
    if (id === draft.id) return;
    const target = cards.find((c) => c.id === id);
    if (!target) return;
    const selfName = draft.name.trim() || 'this card';
    const ok = await confirm({
      title: `Link "${target.name}"'s lorebook to ${selfName}?`,
      description: `Linking ${selfName}'s prompts to "${target.name}"'s lorebook. If card "${target.name}" is ever deleted, ${selfName} loses these entries — they live on "${target.name}", not in a standalone lorebook. Consider using 'Convert to standalone lorebook' on "${target.name}" first.`,
      confirmLabel: 'Link',
    });
    if (!ok) return;
    setDraft((prev) => ({
      ...prev,
      linked_card_ids: [...(prev.linked_card_ids ?? []), id],
    }));
    setCardLinkPick('');
  };

  const unlinkCard = (id: string) =>
    setDraft((prev) => ({
      ...prev,
      linked_card_ids: (prev.linked_card_ids ?? []).filter((x) => x !== id),
    }));

  const handleAddLoreEntry = () => {
    const entry: LorebookEntry = {
      id: `lore-${crypto.randomUUID().slice(0, 8)}`,
      name: '',
      keys: [],
      content: '',
      enabled: true,
      priority: 10,
    };
    setDraft((prev) => ({ ...prev, lorebook: [...prev.lorebook, entry] }));
  };

  const handleAddLocation = () => {
    const loc: WorldLocation = {
      id: `loc-${crypto.randomUUID().slice(0, 8)}`,
      name: '',
      description: '',
      created_at: Date.now(),
    };
    setDraft((prev) => ({ ...prev, locations: [...(prev.locations ?? []), loc] }));
  };

  const patchLocation = (id: string, patch: Partial<WorldLocation>) =>
    setDraft((prev) => ({
      ...prev,
      locations: (prev.locations ?? []).map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));

  const handleAddNpc = () => {
    const npc: WorldNpc = {
      id: `npc-${crypto.randomUUID().slice(0, 8)}`,
      name: '',
      short_description: '',
      visual_tags: '',
      active_in_scene: true,
      created_at: Date.now(),
    };
    setDraft((prev) => ({ ...prev, npcs: [...prev.npcs, npc] }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) {
      notify({ type: 'warning', title: 'Please enter a name for this card.' });
      return;
    }
    const cleanTags = tagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    // Empty greetings are dropped on save; their scenarios go with the same indices.
    const keptGreetings = (draft.alternate_greetings ?? [])
      .map((g, i) => ({ g, i }))
      .filter(({ g }) => g.trim());
    const keptScenarios = keptGreetings.map(({ i }) => (draft.alternate_greeting_scenarios ?? [])[i] ?? '');
    const finalized: StoryCard = {
      ...draft,
      name: draft.name.trim(),
      tags: cleanTags,
      alternate_greetings: keptGreetings.map(({ g }) => g),
      updated_at: Date.now(),
    };
    if (keptScenarios.some((s) => s.trim())) {
      finalized.alternate_greeting_scenarios = keptScenarios;
    } else {
      delete finalized.alternate_greeting_scenarios;
    }
    try {
      await onSave(finalized, effectiveIsNew);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not save the card',
        description: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    onClose();
  };

  const handleDeleteCard = async () => {
    if (!initialCard || !onDelete) return;
    const ok = await confirm({
      title: `Delete "${initialCard.name}"?`,
      description: 'All chats and memories linked to this card will also be permanently removed.',
      confirmLabel: 'Delete Card',
      destructive: true,
    });
    if (!ok) return;
    await onDelete(initialCard);
    onClose();
  };

  const renderAssistedTextarea = (
    fieldKey: keyof Pick<
      StoryCard,
      | 'description'
      | 'personality'
      | 'scenario'
      | 'first_message'
      | 'mes_example'
      | 'system_prompt'
      | 'visual_tags'
    >,
    label: string,
    placeholder: string,
    rows = 3,
    mono = false
  ) => {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`card-field-${fieldKey}`} className="text-xs font-medium text-[#CFCBC0]">
            {label}
          </label>
          {renderAssistButton(fieldKey, (action) => handleFieldAssist(fieldKey, label, action))}
        </div>
        <textarea
          id={`card-field-${fieldKey}`}
          rows={rows}
          value={draft[fieldKey]}
          onChange={(e) => setDraft((prev) => ({ ...prev, [fieldKey]: e.target.value }))}
          placeholder={placeholder}
          className={`w-full rounded-lg border border-[#282832] bg-[#0E0E12] p-2.5 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none ${
            mono ? 'font-mono text-[11px]' : ''
          }`}
        />
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="card-editor-title"
      className="modal-safe fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-xs"
    >
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[min(92vh,100%)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23232B] px-5 py-4">
          <div className="flex items-center gap-3">
            <h2
              id="card-editor-title"
              className="font-display text-lg font-semibold text-[#ECEAE4]"
            >
              {effectiveIsNew ? 'Create Story Card' : `Edit ${draft.name || 'Card'}`}
            </h2>
            <div
              role="radiogroup"
              aria-label="Card Type"
              className="inline-flex rounded-lg bg-[#191920] p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={draft.type === 'character'}
                onClick={() => setDraft((prev) => ({ ...prev, type: 'character' }))}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  draft.type === 'character'
                    ? 'bg-[#D99B3E] text-[#0B0B0D]'
                    : 'text-[#9C988D] hover:text-[#ECEAE4]'
                }`}
              >
                <User className="h-3.5 w-3.5" />
                Character
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={draft.type === 'world'}
                onClick={() => setDraft((prev) => ({ ...prev, type: 'world' }))}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  draft.type === 'world'
                    ? 'bg-[#D99B3E] text-[#0B0B0D]'
                    : 'text-[#9C988D] hover:text-[#ECEAE4]'
                }`}
              >
                <Globe2 className="h-3.5 w-3.5" />
                World / RPG
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!isNew && addonActions && addonActions.length > 0 && (
              <>
                {addonActions.map((action) => (
                  <button
                    key={`${action.addonId}-${action.contributionId}`}
                    type="button"
                    onClick={() => {
                      onClose();
                      onAddonAction?.(action);
                    }}
                    title={action.label}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B2B35] bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#CFCBC0] transition-colors hover:text-[#ECEAE4]"
                  >
                    {action.iconUrl ? (
                      <img src={action.iconUrl} alt="" className="h-3.5 w-3.5 rounded object-cover" />
                    ) : (
                      <Puzzle className="h-3.5 w-3.5 text-[#D99B3E]" />
                    )}
                    {action.label}
                  </button>
                ))}
              </>
            )}
            {!isWorld && cardHasContent && (
              <button
                type="button"
                onClick={() => void handleConvertToWorld()}
                title="Have the AI turn this character card into a World / RPG card"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#2B2B35] bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#CFCBC0] transition-colors hover:text-[#ECEAE4]"
              >
                <Globe2 className="h-3.5 w-3.5 text-[#D99B3E]" />
                Convert to World
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowWizard((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                showWizard
                  ? 'border-[#D99B3E] bg-[#211B11] text-[#F6E8CC]'
                  : 'border-[#2B2B35] bg-[#18181F] text-[#CFCBC0] hover:text-[#ECEAE4]'
              }`}
            >
              <Wand2 className="h-3.5 w-3.5 text-[#D99B3E]" />
              AI Creation Wizard
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close card editor"
              className="rounded-lg p-1.5 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <div hidden={!showWizard}>
            <WizardChatPanel
              settings={settings}
              effectiveSpicy={effectiveSpicy}
              cardType={draft.type}
              card={wizardCard}
              hasContent={cardHasContent}
              modelId={creationModelId}
              onModelChange={setCreationModelId}
              onApply={applyWizardDraft}
              onSnapshot={snapshotForUndo}
              onUndo={undoWizard}
              canUndo={undoCount > 0}
              onHide={() => setShowWizard(false)}
              autoBuild={convertRequest}
            />
          </div>

          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <div className="flex flex-col items-center gap-2">
              <FileDropTarget onFile={(f) => void handleUploadAvatar(f)} ringClass="rounded-xl">
                <AvatarImage
                  blobId={draft.avatar_blob_id}
                  fallbackUrl={draft.fallback_avatar_url}
                  name={draft.name || 'New'}
                  sizeClass="h-24 w-24"
                  roundedClass="rounded-xl"
                />
              </FileDropTarget>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleUploadAvatar()}
                  className="inline-flex items-center gap-1 rounded-md border border-[#2A2A34] bg-[#18181F] px-2.5 py-1 text-[11px] text-[#CFCBC0] hover:text-[#ECEAE4]"
                >
                  <Upload className="h-3 w-3" />
                  Upload
                </button>
                <button
                  type="button"
                  disabled={generatingPortrait}
                  onClick={handleGenerateAvatar}
                  className="inline-flex items-center gap-1 rounded-md border border-[#3A3021] bg-[#1F1A12] px-2.5 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#2A2216] disabled:opacity-50"
                >
                  {generatingPortrait ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ImageIcon className="h-3 w-3" />
                  )}
                  Generate
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-3">
              <label className="block">
                <span className="text-xs font-medium text-[#CFCBC0]">Art Style (portraits & this card&apos;s chats)</span>
                <select
                  value={draft.art_style_id ?? ''}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, art_style_id: e.target.value || undefined }))
                  }
                  aria-label="Art style for this card"
                  className="mt-1 w-full rounded-lg border border-[#282832] bg-[#0E0E12] px-3 py-2 text-sm text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                >
                  <option value="">
                    Default ({settings.art_styles.find((s) => s.id === settings.advanced.default_art_style_id)?.label ?? 'None'})
                  </option>
                  {(settings.art_styles ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs font-medium text-[#CFCBC0]">
                    {isWorld ? 'World Name' : 'Character Name'}
                  </span>
                  <input
                    type="text"
                    required
                    value={draft.name}
                    onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder={isWorld ? 'The Ashfall Reach' : 'Aria Vance'}
                    className="mt-1 w-full rounded-lg border border-[#282832] bg-[#0E0E12] px-3 py-2 text-sm text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-[#CFCBC0]">Tags (comma-separated)</span>
                  <input
                    type="text"
                    value={tagsInput}
                    onChange={(e) => setTagsInput(e.target.value)}
                    placeholder="Noir, Mystery, Archivist"
                    className="mt-1 w-full rounded-lg border border-[#282832] bg-[#0E0E12] px-3 py-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                  />
                </label>
              </div>

              {renderAssistedTextarea(
                'visual_tags',
                'Visual Appearance Tags (used for Portrait & Scene Generation)',
                'dark wavy hair, brass round spectacles, charcoal wool coat, warm amber desk lamp, painterly chiaroscuro',
                3,
                true
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {renderAssistedTextarea(
              'description',
              isWorld ? 'World Premise' : 'Description',
              isWorld
                ? 'Core setting premise, geography, factions, and atmosphere…'
                : 'Appearance, background, occupation, and notable traits…',
              4
            )}
            {renderAssistedTextarea(
              'personality',
              isWorld ? 'World Rules & Core Lore' : 'Personality',
              isWorld
                ? 'Magic/technology limits, lethality, social laws, and tone rules…'
                : 'Temperament, speech patterns, quirks, and motivations…',
              4
            )}
          </div>

          {renderAssistedTextarea(
            'scenario',
            isWorld ? 'Scenario / Opening Situation' : 'Scenario',
            isWorld
              ? 'Where the story opens and what is at stake (list places in Locations below)…'
              : 'Where the story opens and what tension is unfolding…',
            3
          )}

          {renderAssistedTextarea(
            'first_message',
            isWorld ? 'Opening Scene' : 'First Message (Greeting)',
            'Use {{user}} and {{char}} macros if desired…',
            4
          )}

          <section aria-label="Alternate openings" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-[#CFCBC0]">
                  {isWorld ? 'Alternate Opening Scenes' : 'Alternate Greetings'}
                  {(draft.alternate_greetings?.length ?? 0) > 0 && (
                    <span className="ml-1.5 text-[#706D64]">{draft.alternate_greetings!.length}</span>
                  )}
                </p>
                <p className="text-[11px] text-[#706D64]">
                  Other ways to start. New chats let you swipe between them on the first message.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraft((prev) => {
                    const greetings = [...(prev.alternate_greetings ?? []), ''];
                    const scenarios = (prev.alternate_greeting_scenarios ?? []).slice();
                    while (scenarios.length < greetings.length) scenarios.push('');
                    return { ...prev, alternate_greetings: greetings, alternate_greeting_scenarios: scenarios };
                  })
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#2A2A34] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#CFCBC0] hover:text-[#ECEAE4]"
              >
                <Plus className="h-3 w-3" />
                Add
              </button>
            </div>
            {(draft.alternate_greetings ?? []).map((greeting, idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="flex items-start gap-2">
                  <textarea
                    value={greeting}
                    rows={3}
                    aria-label={`Alternate opening ${idx + 2}`}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        alternate_greetings: (prev.alternate_greetings ?? []).map((g, i) =>
                          i === idx ? e.target.value : g
                        ),
                      }))
                    }
                    placeholder={`Opening ${idx + 2}…`}
                    className="min-w-0 flex-1 rounded-lg border border-[#2A2A34] bg-[#0E0E12] p-2.5 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none"
                  />
                  <div className="flex shrink-0 flex-col items-end gap-1">
                  {renderAssistButton(`alt-${idx}`, (action) => handleAltAssist(idx, action))}
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        alternate_greetings: (prev.alternate_greetings ?? []).filter((_, i) => i !== idx),
                        alternate_greeting_scenarios: (prev.alternate_greeting_scenarios ?? []).filter((_, i) => i !== idx),
                      }))
                    }
                    aria-label={`Remove alternate opening ${idx + 2}`}
                    className="rounded p-1.5 text-[#706D64] hover:bg-white/5 hover:text-[#E36574]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  </div>
                </div>
                <textarea
                  value={draft.alternate_greeting_scenarios?.[idx] ?? ''}
                  rows={2}
                  aria-label={`Scenario for alternate opening ${idx + 2}`}
                  onChange={(e) => setGreetingScenario(idx, e.target.value)}
                  placeholder="Optional: replaces the card's scenario when a chat starts with this opening"
                  className="w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] p-2 text-[11px] leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none"
                />
              </div>
            ))}
          </section>

          {isWorld ? (
            <div className="space-y-1">
              {renderAssistedTextarea(
                'mes_example',
                'Example Scene',
                'A short sample scene in the style you want: narration, NPCs speaking, how replies should read…',
                4
              )}
              <p className="text-[11px] text-[#706D64]">
                Shows the model the writing style only; it is not part of the story. Exported as example dialogue.
              </p>
            </div>
          ) : (
            renderAssistedTextarea(
              'mes_example',
              'Example Dialogue',
              '<START>\n{{user}}: ...\n{{char}}: ...',
              3,
              true
            )
          )}

          <section className="space-y-1.5 border-t border-[#23232B] pt-4">
            <label htmlFor="card-message-style" className="text-xs font-semibold text-[#ECEAE4]">
              Message Style
            </label>
            <select
              id="card-message-style"
              value={draft.message_style ?? 'prose'}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  message_style: e.target.value === 'prose' ? undefined : (e.target.value as MessageStyle),
                }))
              }
              className="w-full rounded-lg border border-[#282832] bg-[#0E0E12] px-2.5 py-2 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
            >
              <option value="prose">Prose (default)</option>
              <option value="texting">Text messages: chat bubbles on a phone screen</option>
              <option value="journal">Journal pages</option>
              <option value="letters">Letters</option>
              <option value="radio">Radio log</option>
              <option value="terminal">Terminal</option>
            </select>
            <p className="text-[11px] text-[#706D64]">
              How replies look in the chat. Text messages read <code>**Name 14:24**</code> headers and{' '}
              <code>&gt; </code> lines as bubbles; pair it with custom prompts that ask for that format.
            </p>
          </section>

          <section className="space-y-2 border-t border-[#23232B] pt-4">
            <label className="flex items-start gap-2.5">
              <input
                type="checkbox"
                checked={Boolean(draft.story_start)}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    story_start: e.target.checked ? (prev.story_start ?? { ...DEFAULT_STORY_TIME }) : undefined,
                  }))
                }
                className="mt-0.5 h-4 w-4 accent-[#D99B3E]"
              />
              <span className="text-xs font-semibold text-[#ECEAE4]">Story start time</span>
            </label>
            {draft.story_start && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label className="block">
                  <span className="block text-[10px] text-[#706D64]">Month</span>
                  <select
                    value={MONTH_NAMES.includes(draft.story_start.month) ? draft.story_start.month : MONTH_NAMES[0]}
                    onChange={(e) => setDraft((prev) => ({ ...prev, story_start: prev.story_start ? { ...prev.story_start, month: e.target.value } : undefined }))}
                    className="mt-0.5 w-full rounded-md border border-[#282832] bg-[#0E0E12] px-2 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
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
                    value={draft.story_start.day}
                    onChange={(e) => setDraft((prev) => ({ ...prev, story_start: prev.story_start ? { ...prev.story_start, day: Math.max(1, Number(e.target.value) || 1) } : undefined }))}
                    className="mt-0.5 w-full rounded-md border border-[#282832] bg-[#0E0E12] px-2 py-1.5 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                  />
                </label>
                <label className="block">
                  <span className="block text-[10px] text-[#706D64]">Weekday</span>
                  <select
                    value={WEEKDAY_NAMES.includes(draft.story_start.weekday) ? draft.story_start.weekday : WEEKDAY_NAMES[0]}
                    onChange={(e) => setDraft((prev) => ({ ...prev, story_start: prev.story_start ? { ...prev.story_start, weekday: e.target.value } : undefined }))}
                    className="mt-0.5 w-full rounded-md border border-[#282832] bg-[#0E0E12] px-2 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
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
                    value={draft.story_start.time}
                    onChange={(e) =>
                      setDraft((prev) => {
                        if (!prev.story_start || !e.target.value) return prev;
                        const st: StoryTime = { ...prev.story_start, time: e.target.value };
                        return { ...prev, story_start: { ...st, label: `${st.month} - Day ${st.day} - ${st.weekday} - ${st.time}` } };
                      })
                    }
                    className="mt-0.5 w-full rounded-md border border-[#282832] bg-[#0E0E12] px-2 py-1.5 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                  />
                </label>
              </div>
            )}
            <p className="text-[11px] text-[#706D64]">
              Where the story clock starts for new chats on this card. Unset ={' '}
              {DEFAULT_STORY_TIME.label}. The AI advances it each reply and the chat headers show it.
            </p>
          </section>

          <section className="space-y-3 border-t border-[#23232B] pt-4">
            <div className="flex items-start gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(draft.custom_prompts)}
                aria-labelledby="card-custom-prompts-label"
                onClick={() => setDraft((prev) => ({ ...prev, custom_prompts: !prev.custom_prompts }))}
                className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${
                  draft.custom_prompts ? 'bg-[#D99B3E]' : 'bg-[#3A3A44]'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#0B0B0D] transition-all ${
                    draft.custom_prompts ? 'left-[1.125rem]' : 'left-0.5'
                  }`}
                />
              </button>
              <div className="min-w-0">
                <p id="card-custom-prompts-label" className="text-xs font-semibold text-[#ECEAE4]">
                  Custom system prompt &amp; final instructions
                </p>
                <p className="text-[11px] text-[#706D64]">
                  {draft.custom_prompts
                    ? `This ${isWorld ? 'world' : 'character'}'s prompts replace the app's formatting rules, prose rules${
                        isWorld ? ', speaker format' : ''
                      } and final instructions. For cards that need an exact output format.`
                    : 'Off: the app’s own rules apply (formatting, prose, final reminder). The fields below are added to them.'}
                </p>
                {!draft.custom_prompts && formattingRules && (
                  <button
                    type="button"
                    disabled={checkingConflicts}
                    onClick={handleCheckConflicts}
                    title="Let the AI look through the prompts, description and lorebook for formatting instructions that fight your Formatting Rules."
                    className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-[#2B2B35] bg-[#17171D] px-2.5 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
                  >
                    {checkingConflicts ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" aria-hidden="true" />}
                    {checkingConflicts ? 'Checking…' : 'Check for conflicting instructions'}
                  </button>
                )}
              </div>
            </div>
            {conflicts && (
              <PromptConflictReview
                card={draft}
                conflicts={conflicts}
                onDone={(remove) => {
                  setConflicts(null);
                  if (remove.length === 0) return;
                  setDraft((prev) => removeConflicts(prev, remove));
                  notify({
                    type: 'success',
                    title: `Removed ${remove.length} conflicting instruction${remove.length > 1 ? 's' : ''}`,
                    description: 'Save the card to keep it.',
                  });
                }}
              />
            )}

            {renderAssistedTextarea(
              'system_prompt',
              draft.custom_prompts
                ? 'System Prompt'
                : isWorld
                  ? 'Narrator / GM Style Instructions'
                  : 'System Prompt Override (Optional)',
              draft.custom_prompts
                ? 'The full rules for this card: who the AI plays, the output format, what it must never do…'
                : isWorld
                  ? 'Instruct the GM on pacing, POV (second person), combat/skill fairness…'
                  : 'Optional voice or formatting instructions specific to this character…',
              draft.custom_prompts ? 6 : 3
            )}

            {(
              <div className="space-y-1.5">
                <label htmlFor="card-field-post_history" className="text-xs font-medium text-[#CFCBC0]">
                  Final Instructions
                </label>
                <textarea
                  id="card-field-post_history"
                  rows={4}
                  value={draft.post_history_instructions ?? ''}
                  onChange={(e) => setDraft((prev) => ({ ...prev, post_history_instructions: e.target.value }))}
                  placeholder="Sent after the chat history, right before each reply: a short reminder of the format and rules."
                  className="w-full rounded-lg border border-[#282832] bg-[#0E0E12] p-2.5 text-xs leading-relaxed text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none"
                />
                <p className="text-[11px] text-[#706D64]">
                  Called &ldquo;post-history instructions&rdquo; in other apps. {'{{char}}'} and {'{{user}}'} work here.
                  {!draft.custom_prompts && ' Sent before the app’s own final instructions and formatting reminder, so those win on formatting.'}
                </p>
              </div>
            )}
          </section>

          {isWorld && (
            <section className="space-y-3 border-t border-[#23232B] pt-4">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                  <MapPin className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                  Locations ({(draft.locations ?? []).length})
                </h3>
                <button
                  type="button"
                  onClick={handleAddLocation}
                  className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#18181F] px-2.5 py-1 text-xs font-medium text-[#D99B3E] hover:bg-[#22222C]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Location
                </button>
              </div>
              <p className="text-[11px] text-[#706D64]">
                Prewritten places, exported with the card. Places the AI discovers during play are
                saved to that chat only.
              </p>
              {(draft.locations ?? []).map((loc) => (
                <div
                  key={loc.id}
                  className="space-y-2 rounded-lg border border-[#24242E] bg-[#141419] p-3"
                >
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={loc.name}
                      onChange={(e) => patchLocation(loc.id, { name: e.target.value })}
                      placeholder="Location name"
                      className="flex-1 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          locations: (prev.locations ?? []).filter((l) => l.id !== loc.id),
                        }))
                      }
                      aria-label={`Remove location ${loc.name || 'entry'}`}
                      className="rounded p-1 text-[#706D64] hover:text-[#E36574]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={loc.description}
                    onChange={(e) => patchLocation(loc.id, { description: e.target.value })}
                    placeholder="Look, atmosphere, who is found here, secrets…"
                    className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] p-2 text-xs text-[#ECEAE4]"
                  />
                  <KeywordsInput
                    value={loc.keywords}
                    automatic={locationKeywords({ name: loc.name })}
                    onChange={(keywords) => patchLocation(loc.id, { keywords })}
                  />
                </div>
              ))}
            </section>
          )}

          {isWorld && (
            <section className="space-y-3 border-t border-[#23232B] pt-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#ECEAE4]">
                  Prewritten NPCs ({draft.npcs.length})
                </h3>
                <button
                  type="button"
                  onClick={handleAddNpc}
                  className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#18181F] px-2.5 py-1 text-xs font-medium text-[#D99B3E] hover:bg-[#22222C]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add NPC
                </button>
              </div>

              {draft.npcs.length > 0 && (
                <div className="space-y-2.5">
                  {draft.npcs.map((npc) => (
                    <div
                      key={npc.id}
                      className="flex flex-col gap-3 rounded-lg border border-[#24242E] bg-[#141419] p-3 sm:flex-row"
                    >
                      <div className="flex flex-col items-center gap-1.5">
                        <FileDropTarget onFile={(f) => void handleUploadNpcPortrait(npc, f)}>
                          <AvatarImage
                            blobId={npc.avatar_blob_id}
                            fallbackUrl={npc.fallback_avatar_url}
                            name={npc.name || 'NPC'}
                            sizeClass="h-14 w-14"
                          />
                        </FileDropTarget>
                        <button
                          type="button"
                          disabled={generatingNpcId === npc.id}
                          onClick={() => handleGenerateNpcPortrait(npc)}
                          className="inline-flex items-center gap-1 text-[11px] text-[#D99B3E] hover:underline disabled:opacity-50"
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
                          onClick={() => void handleUploadNpcPortrait(npc)}
                          aria-label={`Upload a portrait for ${npc.name || 'this NPC'}`}
                          className="inline-flex items-center gap-1 text-[11px] text-[#CFCBC0] hover:text-[#ECEAE4] hover:underline"
                        >
                          <Upload className="h-3 w-3" />
                          Upload
                        </button>
                      </div>
                      <div className="flex-1 space-y-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={npc.name}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                npcs: prev.npcs.map((item) =>
                                  item.id === npc.id ? { ...item, name: e.target.value } : item
                                ),
                              }))
                            }
                            placeholder="NPC Name"
                            className="flex-1 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4]"
                          />
                          <label className="inline-flex items-center gap-1.5 text-xs text-[#CFCBC0] whitespace-nowrap">
                            <input
                              type="checkbox"
                              checked={npc.active_in_scene}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  npcs: prev.npcs.map((item) =>
                                    item.id === npc.id
                                      ? { ...item, active_in_scene: e.target.checked }
                                      : item
                                  ),
                                }))
                              }
                            />
                            In Scene
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((prev) => ({
                                ...prev,
                                npcs: prev.npcs.filter((item) => item.id !== npc.id),
                              }))
                            }
                            aria-label={`Remove NPC ${npc.name || 'entry'}`}
                            className="rounded p-1 text-[#706D64] hover:text-[#E36574]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={npc.short_description}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              npcs: prev.npcs.map((item) =>
                                item.id === npc.id
                                  ? { ...item, short_description: e.target.value }
                                  : item
                              ),
                            }))
                          }
                          placeholder="Short description / role"
                          className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4]"
                        />
                        <input
                          type="text"
                          value={npc.visual_tags}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              npcs: prev.npcs.map((item) =>
                                item.id === npc.id
                                  ? { ...item, visual_tags: e.target.value }
                                  : item
                              ),
                            }))
                          }
                          placeholder="Visual tags for portrait generation"
                          className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-[11px] text-[#ECEAE4]"
                        />
                        <KeywordsInput
                          value={npc.keywords}
                          automatic={npcKeywords({ name: npc.name })}
                          onChange={(keywords) =>
                            setDraft((prev) => ({
                              ...prev,
                              npcs: prev.npcs.map((item) => (item.id === npc.id ? { ...item, keywords } : item)),
                            }))
                          }
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <section className="space-y-3 border-t border-[#23232B] pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[#ECEAE4]">
                Lorebook Entries ({draft.lorebook.length})
              </h3>
              <button
                type="button"
                onClick={handleAddLoreEntry}
                className="inline-flex items-center gap-1 rounded-md border border-[#2B2B35] bg-[#18181F] px-2.5 py-1 text-xs font-medium text-[#D99B3E] hover:bg-[#22222C]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Lore Entry
              </button>
            </div>

            {draft.lorebook.map((entry) => (
              <div
                key={entry.id}
                className="space-y-2 rounded-lg border border-[#24242E] bg-[#141419] p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={entry.name ?? ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        lorebook: prev.lorebook.map((l) =>
                          l.id === entry.id ? { ...l, name: e.target.value } : l
                        ),
                      }))
                    }
                    placeholder="Entry Title"
                    className="flex-1 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4]"
                  />
                  <input
                    type="text"
                    value={entry.keys.join(', ')}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        lorebook: prev.lorebook.map((l) =>
                          l.id === entry.id
                            ? {
                                ...l,
                                keys: e.target.value
                                  .split(',')
                                  .map((k) => k.trim())
                                  .filter(Boolean),
                              }
                            : l
                        ),
                      }))
                    }
                    placeholder="Trigger keywords (comma-separated)"
                    className="flex-1 rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 font-mono text-[11px] text-[#ECEAE4]"
                  />
                  <label className="inline-flex items-center gap-1.5 text-xs text-[#CFCBC0]">
                    <input
                      type="checkbox"
                      checked={entry.enabled}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          lorebook: prev.lorebook.map((l) =>
                            l.id === entry.id ? { ...l, enabled: e.target.checked } : l
                          ),
                        }))
                      }
                    />
                    Enabled
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        lorebook: prev.lorebook.filter((l) => l.id !== entry.id),
                      }))
                    }
                    aria-label={`Delete lorebook entry ${entry.name || 'item'}`}
                    className="rounded p-1 text-[#706D64] hover:text-[#E36574]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={entry.content}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      lorebook: prev.lorebook.map((l) =>
                        l.id === entry.id ? { ...l, content: e.target.value } : l
                      ),
                    }))
                  }
                  placeholder="World fact or secret injected whenever keywords match…"
                  className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] p-2 text-xs text-[#ECEAE4]"
                />
              </div>
            ))}
          </section>

          <section className="space-y-3 border-t border-[#23232B] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#ECEAE4]">
                <BookMarked className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                Linked lorebooks ({linkedLorebookIds.length})
              </h3>
              <button
                type="button"
                disabled={draft.lorebook.length === 0}
                onClick={() => void convertToStandaloneLorebook()}
                title="Move this card's embedded lorebook entries into a new standalone lorebook linked to the card. Prompts and exports stay the same."
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#2B2B35] bg-[#17171D] px-2 py-1 text-[11px] font-medium text-[#D99B3E] hover:bg-[#22222C] disabled:opacity-50"
              >
                Convert to standalone lorebook
              </button>
            </div>
            {linkedLorebookIds.length > 0 && (
              <ul className="space-y-1.5">
                {linkedLorebookIds.map((id) => {
                  const book = lorebooks.find((b) => b.id === id);
                  return (
                    <li
                      key={id}
                      className="flex items-center gap-2 rounded-lg border border-[#24242E] bg-[#141419] px-3 py-2"
                    >
                      <span className="min-w-0 flex-1 truncate text-xs text-[#ECEAE4]">
                        {book?.name ?? 'Missing lorebook'}
                      </span>
                      <span className="text-[11px] text-[#9C988D]">
                        {book ? `${book.entries.length} entries` : 'deleted'}
                      </span>
                      <button
                        type="button"
                        onClick={() => unlinkLorebook(id)}
                        aria-label={`Unlink ${book?.name ?? 'lorebook'}`}
                        className="rounded p-0.5 text-[#706D64] hover:text-[#E36574]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {linkableLorebooks.length > 0 && (
              <div className="flex items-center gap-1.5">
                <select
                  value={linkPick}
                  onChange={(e) => setLinkPick(e.target.value)}
                  aria-label="Link a standalone lorebook"
                  className="min-w-0 flex-1 rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                >
                  <option value="">Link a lorebook…</option>
                  {linkableLorebooks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.entries.length} entries)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!linkPick}
                  onClick={() => linkLorebook(linkPick)}
                  className="rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
                >
                  Link
                </button>
              </div>
            )}
            <div className="space-y-1.5 border-t border-[#23232B] pt-3">
              <h4 className="text-xs font-semibold text-[#ECEAE4]">Linked cards ({linkedCardIds.length})</h4>
              {linkedCardIds.length > 0 && (
                <ul className="space-y-1.5">
                  {linkedCardIds.map((id) => {
                    const linked = cards.find((c) => c.id === id);
                    // Entries this link merges: the linked card's embedded entries plus
                    // the standalone books it links itself.
                    const entryCount = linked
                      ? linked.lorebook.length +
                        (linked.linked_lorebook_ids ?? []).reduce(
                          (sum, bookId) => sum + (lorebooks.find((b) => b.id === bookId)?.entries.length ?? 0),
                          0
                        )
                      : 0;
                    return (
                      <li
                        key={id}
                        className="flex items-center gap-2 rounded-lg border border-[#24242E] bg-[#141419] px-3 py-2"
                      >
                        <span className="min-w-0 flex-1 truncate text-xs text-[#ECEAE4]">
                          {linked?.name ?? 'Missing card'}
                        </span>
                        <span className="text-[11px] text-[#9C988D]">
                          {linked ? `${entryCount} entries` : 'deleted'}
                        </span>
                        <button
                          type="button"
                          onClick={() => unlinkCard(id)}
                          aria-label={`Unlink ${linked?.name ?? 'card'}`}
                          className="rounded p-0.5 text-[#706D64] hover:text-[#E36574]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {linkableCards.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <select
                    value={cardLinkPick}
                    onChange={(e) => setCardLinkPick(e.target.value)}
                    aria-label="Link a card's lorebook"
                    className="min-w-0 flex-1 rounded-md border border-[#2A2A34] bg-[#141419] px-2 py-1 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none"
                  >
                    <option value="">Link a card's lorebook…</option>
                    {linkableCards.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.lorebook.length} entries)
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!cardLinkPick}
                    onClick={() => void linkCard(cardLinkPick)}
                    className="rounded-md bg-[#D99B3E] px-2.5 py-1 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-40"
                  >
                    Link
                  </button>
                </div>
              )}
              <p className="text-[11px] leading-relaxed text-[#9C988D]">
                Linked cards' lorebook entries — embedded ones and those of standalone books the linked card links — are merged into this card's prompts and exports, live — edits to the linked card apply automatically.
              </p>
            </div>
            <p className="text-[11px] leading-relaxed text-[#9C988D]">
              {lorebooks.length === 0
                ? 'No standalone lorebooks yet — create them in the Lorebook Manager.'
                : "Linked lorebooks are merged into prompts for all this card's chats and included in exports."}
            </p>
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#23232B] bg-[#0F0F13] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            {!effectiveIsNew && onDelete && (
              <button
                type="button"
                onClick={handleDeleteCard}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#3B2228] px-3 py-1.5 text-xs font-medium text-[#E36574] hover:bg-[#C83E4D] hover:text-white"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
            {!isNew && (
              <>
                <button
                  type="button"
                  onClick={() => exportCardAsPng(draft, 'v2')}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#2A2A34] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#CFCBC0] hover:text-[#ECEAE4]"
                >
                  <Download className="h-3 w-3" />
                  V2 PNG
                </button>
                <button
                  type="button"
                  onClick={() => exportCardAsPng(draft, 'v3')}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#2A2A34] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#CFCBC0] hover:text-[#ECEAE4]"
                >
                  <Download className="h-3 w-3" />
                  V3 PNG
                </button>
                <button
                  type="button"
                  onClick={() => exportCardAsJson(draft, 'v3')}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#2A2A34] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#CFCBC0] hover:text-[#ECEAE4]"
                >
                  <Download className="h-3 w-3" />
                  JSON
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#2B2B35] bg-[#18181F] px-4 py-2 text-xs font-medium text-[#CFCBC0] hover:bg-[#22222C]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#D99B3E] px-5 py-2 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
            >
              {effectiveIsNew ? 'Create Card' : 'Save Changes'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
