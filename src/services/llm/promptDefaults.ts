import type { AdvancedPromptSettings, PromptBlockId, PromptBlockSetting } from '../../types';

export const PROMPT_BLOCK_META: Record<
  PromptBlockId,
  { label: string; description: string; locked?: boolean; worldOnly?: boolean }
> = {
  main: { label: 'Main Prompt', description: 'Card system prompt, or the main template below.' },
  card: { label: 'Card Definition', description: 'Description, personality / rules, scenario, examples.' },
  world_npcs: { label: 'World NPCs', description: 'Prewritten + chat NPCs, split by in-scene state.', worldOnly: true },
  world_locations: { label: 'World Locations', description: 'Prewritten + discovered locations.', worldOnly: true },
  persona: { label: 'User Persona', description: 'Active persona bio.' },
  formatting: { label: 'Formatting Rules', description: 'Action / thought / speech conventions.' },
  prose_rules: { label: 'Prose Rules', description: 'Style guidance for the writing itself.' },
  spicy: { label: 'Spicy Directive', description: 'Spicy profile appendix (only when Spicy Mode is on).' },
  addons: { label: 'Addon blocks', description: 'Contributions from background extensions.' },
  summary: {
    label: 'Story Summary',
    description: 'Rolling summary. Always included whenever a summary exists.',
    locked: true,
  },
  lore: { label: 'Lorebook', description: 'Keyword-triggered and constant lore entries.' },
  memories: { label: 'Memories', description: 'Pinned and keyword-matched memories.' },
  custom: { label: 'Custom Instructions', description: 'Free-form block from the field below.' },
  tag_rules: { label: 'Structured Tag Rules', description: 'NPC / location / speaker / scene-image tag instructions.' },
};

export const DEFAULT_BLOCK_ORDER: PromptBlockSetting[] = [
  { id: 'main', enabled: true },
  { id: 'card', enabled: true },
  { id: 'world_locations', enabled: true },
  { id: 'world_npcs', enabled: true },
  { id: 'persona', enabled: true },
  { id: 'formatting', enabled: true },
  { id: 'prose_rules', enabled: true },
  { id: 'custom', enabled: true },
  { id: 'spicy', enabled: true },
  { id: 'addons', enabled: true },
  { id: 'summary', enabled: true },
  { id: 'lore', enabled: true },
  { id: 'memories', enabled: true },
  { id: 'tag_rules', enabled: true },
];

export const DEFAULT_ADVANCED_SETTINGS: AdvancedPromptSettings = {
  character_main_prompt:
    'You are roleplaying as {{char}} in an immersive interactive narrative with {{user}}. Stay in character, never speak or act for {{user}}, and advance the scene organically.',
  world_main_prompt:
    'You are the Game Master and narrator for the interactive world "{{char}}". Describe the environment vividly, portray NPCs consistently, and react naturally to {{user}}\'s choices. Never speak or act for {{user}}.',
  group_main_prompt:
    'You are the narrator of a group roleplay with {{user}}. Portray every character listed below consistently and in their own distinct voice; let them react to each other as well as to {{user}}. Never speak or act for {{user}}.',
  regeneration_instruction:
    "The user rejected your previous draft of this reply and asked for a new one. Their feedback: {{reason}}\nWrite a fresh reply that fixes this. Do not reuse the rejected draft's wording or repeat its mistakes.",
  formatting_rules:
    'Format every reply with these conventions:\n- Plain, unmarked text is physical action and narration.\n- Text wrapped in single asterisks (*like this*) is a character\'s private, unspoken thoughts.\n- Text wrapped in double quotes ("like this") is spoken dialogue.\nNever use asterisks for actions. Never use backticks or code blocks.\nThese rules apply even if the opening message or earlier replies are formatted differently.',
  prose_rules:
    'Write in vivid, grounded prose with concrete sensory detail. Vary sentence rhythm. Avoid purple prose, clichés, and repeating phrases from earlier replies. Keep replies focused: end on a beat that invites {{user}} to respond.',
  custom_instructions: '',
  post_history_instructions: '',
  final_instructions_placement: 'system_end',
  response_length_enabled: true,
  response_words_min: 250,
  response_words_max: 450,
  world_npc_instruction:
    'Whenever you introduce a brand-new named NPC for the first time in the story, append a single structured tag on a new line at the very end of your response using this exact format:\n<new_npc name="Full Name" desc="Concise 1-sentence role and demeanor" visual="comma-separated appearance tags for portrait generation" />',
  world_location_instruction:
    'Whenever the story reaches a brand-new named location that is not already listed among the known locations, append a single structured tag on a new line at the very end of your response:\n<new_location name="Location Name" desc="Concise 1-2 sentence description of the place and its atmosphere" />',
  world_speaker_instruction:
    'Structure your reply into speaker sections. Start each section with the speaking or acting character\'s exact name in square brackets on its own line, e.g.\n[Kaelen Orlov]\nHe taps the chart. "We leave at slack tide."\nUse [Narrator] for pure scene narration. Never write a section for {{user}}.',
  scene_image_instruction:
    'When this reply shows a moment worth a picture (arriving somewhere new, a dramatic reveal, a character\'s first appearance, a striking sight), append on a new line at the very end:\n<scene_image prompt="concise visual description of the moment: subjects, setting, lighting, mood" />\nThe app draws it and spaces pictures out itself. Skip it for routine talk.',
  block_order: DEFAULT_BLOCK_ORDER,
  default_memory_interval: 8,
  default_summary_interval: 12,
  ai_scene_visualization: false,
  ai_scene_min_gap: 3,
  show_backdrops: true,
  auto_backdrops: false,
  banned_phrases: '',
  banned_mode: 'fix',
  consolidate_maintenance: true,
  semantic_memory: false,
  max_history_messages: 0,
  default_art_style_id: 'none',
};

/** Merge stored advanced settings with defaults so new fields / blocks appear after upgrades. */
/**
 * Earlier default texts. Settings store the whole text, so a saved, unchanged old default is
 * swapped for the current one; anything the user edited stays as it is.
 */
const PREVIOUS_DEFAULTS: Partial<Record<keyof AdvancedPromptSettings, string[]>> = {
  formatting_rules: [
    'Format every reply with these conventions:\n- Plain, unmarked text is physical action and narration.\n- Text wrapped in single asterisks (*like this*) is a character\'s private, unspoken thoughts.\n- Text wrapped in double quotes ("like this") is spoken dialogue.\nNever use asterisks for actions.\nThese rules apply even if the opening message or earlier replies are formatted differently.',
  ],
  scene_image_instruction: [
    'Only when this reply contains a striking, visually important moment (a new location, a dramatic reveal, a key character entrance), append on a new line at the very end:\n<scene_image prompt="concise visual description of the moment: subjects, setting, lighting, mood" />\nDo this rarely; most replies must NOT include it.',
  ],
};

export function normalizeAdvancedSettings(
  stored: Partial<AdvancedPromptSettings> | undefined
): AdvancedPromptSettings {
  const merged: AdvancedPromptSettings = { ...DEFAULT_ADVANCED_SETTINGS, ...(stored ?? {}) };
  for (const [key, olds] of Object.entries(PREVIOUS_DEFAULTS) as Array<[keyof AdvancedPromptSettings, string[]]>) {
    const value = merged[key];
    if (typeof value === 'string' && olds.some((o) => o.trim() === value.trim())) {
      (merged as unknown as Record<string, unknown>)[key] = DEFAULT_ADVANCED_SETTINGS[key];
    }
  }
  const seen = new Set<PromptBlockId>();
  const order: PromptBlockSetting[] = [];
  for (const block of stored?.block_order ?? []) {
    if (!PROMPT_BLOCK_META[block.id] || seen.has(block.id)) continue;
    seen.add(block.id);
    order.push({ id: block.id, enabled: PROMPT_BLOCK_META[block.id].locked ? true : block.enabled });
  }
  for (const block of DEFAULT_BLOCK_ORDER) {
    if (!seen.has(block.id)) order.push({ ...block });
  }
  merged.block_order = order;
  return merged;
}
