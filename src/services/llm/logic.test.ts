import test from 'node:test';
import assert from 'node:assert/strict';
import {
  firstSentence,
  keywordHit,
  locationKeywords,
  npcKeywords,
  openingScenePresence,
  assemblePromptMessages,
  buildForkedChatMessages,
  buildGreetingMessages,
  FORMATTING_REMINDER,
  unwrapAsteriskNarration,
  getActiveBranchMessages,
  getSiblingsForMessage,
  matchMemories,
  lorebookEntriesFromIds,
  linkedCardLoreEntries,
  convertCardLorebookToStandalone,
  rankMemories,
  parseAndStripNewNpcTags,
  parseStructuredTags,
  ROOT_PARENT_KEY,
  splitSpeakerSegments,
  stripStructuredTagsForDisplay,
} from './logic';
import { DEFAULT_ADVANCED_SETTINGS } from './promptDefaults';
import { injectComfyWorkflowParams } from '../image';
import { DEFAULT_COMFY_WORKFLOW } from '../../db';
import type { ChatMessage, ChatSession, Lorebook, MemoryEntry, StoryCard, UserPersona } from '../../types';

test('parseAndStripNewNpcTags extracts multiple NPCs and cleanly strips tags from prose', () => {
  const prose = `The tavern door groans open as a lantern-keeper steps inside.\n\n"Storm's coming," she warns.\n\n<new_npc name="Maren Voss" desc="Stern harbor lantern-keeper with a scarred brow" visual="woman 40s, oilskin coat, brass lantern, dark sea mist" />\n<new_npc desc="Mute dockside courier" name='Pip' visual='young courier, wool cap, satchel' />`;

  const { cleanContent, spawnedNpcs } = parseAndStripNewNpcTags(prose);
  assert.equal(spawnedNpcs.length, 2);
  assert.equal(spawnedNpcs[0].name, 'Maren Voss');
  assert.equal(spawnedNpcs[0].desc, 'Stern harbor lantern-keeper with a scarred brow');
  assert.equal(spawnedNpcs[0].visual, 'woman 40s, oilskin coat, brass lantern, dark sea mist');
  assert.equal(spawnedNpcs[1].name, 'Pip');
  assert.equal(cleanContent.includes('<new_npc'), false);
  assert.ok(cleanContent.includes('"Storm\'s coming," she warns.'));
});

test('multi-branch chat tree traversal, sibling swiping, and forking preserve lineage', () => {
  const msgs: ChatMessage[] = [
    { id: 'm1', chat_id: 'c1', parent_id: null, role: 'assistant', content: 'Greeting', created_at: 1, updated_at: 1 },
    { id: 'm2', chat_id: 'c1', parent_id: 'm1', role: 'user', content: 'Hello', created_at: 2, updated_at: 2 },
    { id: 'm3a', chat_id: 'c1', parent_id: 'm2', role: 'assistant', content: 'Reply A', created_at: 3, updated_at: 3 },
    { id: 'm3b', chat_id: 'c1', parent_id: 'm2', role: 'assistant', content: 'Reply B', created_at: 4, updated_at: 4 },
  ];

  const branchA = getActiveBranchMessages(msgs, { [ROOT_PARENT_KEY]: 'm1', m1: 'm2', m2: 'm3a' });
  assert.deepEqual(branchA.map((m) => m.id), ['m1', 'm2', 'm3a']);

  const { siblings, index } = getSiblingsForMessage(msgs, msgs[3]);
  assert.equal(siblings.length, 2);
  assert.equal(index, 1);

  let counter = 0;
  const forked = buildForkedChatMessages(branchA, 'm2', 'c2', () => `fork-${++counter}`);
  assert.equal(forked.clonedMessages.length, 2);
  assert.equal(forked.clonedMessages[0].parent_id, null);
  assert.equal(forked.clonedMessages[1].parent_id, 'fork-1');
  assert.equal(forked.activeLeafId, 'fork-2');
});

test('matchMemories respects per-chat scan_depth and always includes pinned memories', () => {
  const msgs: ChatMessage[] = [
    { id: '1', chat_id: 'c1', parent_id: null, role: 'user', content: 'We found a silver dagger in the cellar.', created_at: 1, updated_at: 1 },
    { id: '2', chat_id: 'c1', parent_id: '1', role: 'assistant', content: 'The weather clears over the harbor.', created_at: 2, updated_at: 2 },
    { id: '3', chat_id: 'c1', parent_id: '2', role: 'user', content: 'Let us inspect the brass compass.', created_at: 3, updated_at: 3 },
  ];
  const memories: MemoryEntry[] = [
    { id: 'mem-dagger', chat_id: 'c1', content: 'Player owns silver dagger', keywords: ['dagger', 'cellar'], pinned: false, source: 'auto', created_at: 1, updated_at: 1 },
    { id: 'mem-compass', chat_id: 'c1', content: 'Compass points to drowned vault', keywords: ['compass'], pinned: false, source: 'auto', created_at: 2, updated_at: 2 },
    { id: 'mem-pinned', chat_id: 'c1', content: 'Always remember the harbor curfew', keywords: ['unrelated'], pinned: true, source: 'manual', created_at: 3, updated_at: 3 },
  ];

  // scan_depth = 2 only sees messages 2 and 3 (so dagger is outside window, compass & pinned match)
  const shallow = matchMemories(memories, msgs, 2);
  assert.deepEqual(shallow.map((m) => m.id).sort(), ['mem-compass', 'mem-pinned']);

  // scan_depth = 5 sees all messages
  const deep = matchMemories(memories, msgs, 5);
  assert.equal(deep.length, 3);
});

test('matchMemories matches on word boundaries, not substrings', () => {
  const msgs: ChatMessage[] = [
    { id: '1', chat_id: 'c1', parent_id: null, role: 'user', content: 'The keyboard clattered. Monkeys ate the bananas.', created_at: 1, updated_at: 1 },
  ];
  const memories: MemoryEntry[] = [
    // "key" must not match "keyboard"; "monkey" matches the plural "monkeys"
    { id: 'm1', chat_id: 'c1', content: 'A key', keywords: ['key'], pinned: false, source: 'auto', created_at: 1, updated_at: 1 },
    { id: 'm2', chat_id: 'c1', content: 'Monkeys', keywords: ['monkey'], pinned: false, source: 'auto', created_at: 1, updated_at: 1 },
    { id: 'm3', chat_id: 'c1', content: 'Banana', keywords: ['banana'], pinned: false, source: 'auto', created_at: 1, updated_at: 1 },
  ];
  const hit = matchMemories(memories, msgs, 5).map((m) => m.id).sort();
  assert.deepEqual(hit, ['m2', 'm3']);
});

test('matchMemories matches phrase keywords on their meaningful words, in any word form', () => {
  const msgs: ChatMessage[] = [
    { id: '1', chat_id: 'c1', parent_id: null, role: 'assistant', content: "He refuses to sleep again. When he's finally asleep, the dreams start, and bad things happen.", created_at: 1, updated_at: 1 },
  ];
  const mem = (id: string, keywords: string[]): MemoryEntry => ({ id, chat_id: 'c1', content: id, keywords, pinned: false, source: 'auto', created_at: 1, updated_at: 1 });
  const memories = [
    mem('asleep', ["when he's asleep"]),
    mem('refusing', ['refusing sleep']),
    mem('long', ['bad things happen to men']), // 3 of 4 meaningful words: still a match
    mem('filler', ["he's", 'when']), // only filler words: never matches
    mem('absent', ['silver locket']),
  ];
  const hit = matchMemories(memories, msgs, 5).map((m) => m.id).sort();
  assert.deepEqual(hit, ['asleep', 'long', 'refusing']);
});

const memo = (id: string, content: string, keywords: string[] = [], pinned = false): MemoryEntry => ({
  id, chat_id: 'c1', content, keywords, pinned, source: 'auto', created_at: 1, updated_at: 1,
});
const said = (...lines: string[]): ChatMessage[] =>
  lines.map((content, i) => ({ id: `m${i}`, chat_id: 'c1', parent_id: i ? `m${i - 1}` : null, role: i % 2 ? 'assistant' : 'user', content, created_at: i, updated_at: i }));

test('memories are recalled by their text even when their keywords miss', () => {
  const memories = [
    memo('button', "Tam's mother left a silver button as a token for her sister in Aunmouth.", ['token of passage']),
    memo('bees', 'The bees stay at the waystation for the next keeper.', ['apiary']),
  ];
  const hit = matchMemories(memories, said('Marius checks the silver button is still in his pocket.'), 4).map((m) => m.id);
  assert.deepEqual(hit, ['button']);
});

test('a name every memory shares does not recall them all', () => {
  const memories = [
    memo('a', 'Marius promised Tam they would not travel alone.'),
    memo('b', 'Marius carries five crowns from Torvald.'),
    memo('c', 'Marius has aching superviolet eyes after drafting.'),
    memo('d', 'Marius owes Bera for the ride south.'),
  ];
  assert.deepEqual(matchMemories(memories, said('Marius sits down by the fire.'), 4), []);
  // ...but a distinctive word still finds its memory.
  assert.deepEqual(matchMemories(memories, said('Marius counts his crowns by the fire.'), 4).map((m) => m.id), ['b']);
});

test('recall is capped at the limit, best matches first, pinned on top', () => {
  const memories = [
    memo('pin', 'The harbor curfew is at dusk.', [], true),
    memo('stove', 'Tam fell asleep by the stove after the porridge.'),
    memo('loft', 'Daggot laid a winter blanket in the loft.'),
    memo('honey', 'Bera keeps a honey crock for the porridge.'),
    memo('rain', 'The rain turned the road to mud near the loft.'),
    memo('chain', 'The lamp hangs on a blue chain near the stove.'),
    memo('far', 'Torvald rolled north to the border post.'),
    memo('best', 'Daggot lit the lamp at dusk with the four lamp words; Tam will judge the lamp tomorrow.', ['lamp words']),
  ];
  const msgs = said('By the stove, after honey and porridge, Tam asks Daggot to say the lamp words before he climbs to the loft.');
  const ranked = rankMemories(memories, msgs, 4);
  assert.equal(ranked[0].memory.id, 'best');
  const hit = matchMemories(memories, msgs, 4, 3).map((m) => m.id);
  assert.equal(hit.length, 4);
  assert.ok(hit.includes('pin') && hit.includes('best') && !hit.includes('far'));
  assert.deepEqual(matchMemories(memories, msgs, 4, 0).map((m) => m.id), ['pin']);
});

test('assemblePromptMessages injects Rolling Summary, Author Note at depth N, World NPCs, and Spicy appendix', () => {
  const card: StoryCard = {
    id: 'w1',
    type: 'world',
    name: 'Ashfall',
    description: 'Cliffs',
    personality: 'Grounded',
    scenario: 'Tavern',
    first_message: 'Opening',
    mes_example: '',
    system_prompt: 'GM style',
    visual_tags: 'cliffs',
    lorebook: [],
    npcs: [
      { id: 'n1', name: 'Kaelen', short_description: 'Cartographer', visual_tags: 'compass', active_in_scene: true, created_at: 1 },
    ],
    tags: [],
    created_at: 1,
    updated_at: 1,
  };
  const chat: ChatSession = {
    id: 'c1',
    card_id: 'w1',
    title: 'Test',
    persona_id: 'p1',
    active_leaf_id: 'm3',
    active_children: {},
    authors_note: 'Build suspense gradually.',
    authors_note_depth: 1,
    scan_depth: 4,
    memory_interval: 8,
    summary_interval: 12,
    last_memory_msg_count: 0,
    last_summary_msg_count: 0,
    rolling_summary: 'Hero arrived before slack tide.',
    auto_visualize_every: 0,
    spicy_override: 'on',
    created_at: 1,
    updated_at: 1,
  };
  const persona: UserPersona = { id: 'p1', name: 'Rowan', bio: 'Courier', created_at: 1 };
  const branch: ChatMessage[] = [
    { id: 'm1', chat_id: 'c1', parent_id: null, role: 'assistant', content: 'Bell tolls.', created_at: 1, updated_at: 1 },
    { id: 'm2', chat_id: 'c1', parent_id: 'm1', role: 'user', content: 'I check the chart.', created_at: 2, updated_at: 2 },
    { id: 'm3', chat_id: 'c1', parent_id: 'm2', role: 'assistant', content: 'Kaelen nods.', created_at: 3, updated_at: 3 },
  ];

  const result = assemblePromptMessages({
    card,
    chat,
    branchMessages: branch,
    memories: [],
    persona,
    contextBudget: 4096,
    maxTokens: 512,
    spicyAppendix: 'Explicit mature prose allowed.',
  });

  // System prompt contains rolling summary, active NPC, <new_npc> rule, and spicy appendix
  const sys = result.messages[0].content;
  assert.ok(sys.includes('Hero arrived before slack tide.'));
  assert.ok(sys.includes('Kaelen: Cartographer'));
  assert.ok(sys.includes('<new_npc'));
  assert.ok(sys.includes('Explicit mature prose allowed.'));

  // Author's note injected at depth 1 from bottom of the history; the formatting reminder comes last.
  const noteMsg = result.messages[result.messages.length - 3];
  assert.equal(noteMsg.role, 'system');
  assert.ok(noteMsg.content.includes('Build suspense gradually.'));
  assert.equal(result.messages[result.messages.length - 2].content, 'Kaelen nods.');
  const last = result.messages[result.messages.length - 1];
  assert.equal(last.role, 'system');
  assert.ok(last.content.includes(FORMATTING_REMINDER));
});

test('injectComfyWorkflowParams injects positive prompt, negative prompt, and seed into mapped nodes', () => {
  const injected = injectComfyWorkflowParams(
    DEFAULT_COMFY_WORKFLOW,
    {
      positive_node_id: '6',
      positive_field: 'text',
      negative_node_id: '7',
      negative_field: 'text',
      seed_node_id: '3',
      seed_field: 'seed',
    },
    'moonlit archive, brass spectacles',
    'blurry, watermark',
    987654
  ) as Record<string, { inputs: Record<string, unknown> }>;

  assert.equal(injected['6'].inputs.text, 'moonlit archive, brass spectacles');
  assert.equal(injected['7'].inputs.text, 'blurry, watermark');
  assert.equal(injected['3'].inputs.seed, 987654);
});

test('parseStructuredTags extracts NPCs, locations and an AI scene image request', () => {
  const raw = [
    '[Narrator]',
    'The gate groans open.',
    '<new_npc name="Maren Voss" desc="Harbor lantern-keeper" visual="woman 40s, oilskin coat" />',
    '<new_location name="Salt Wharf" desc="Fog-choked docks lined with rotting pilings" />',
    '<scene_image prompt="lantern-lit wharf in heavy fog, a woman raising a brass lantern" />',
  ].join('\n');
  const parsed = parseStructuredTags(raw);
  assert.equal(parsed.spawnedNpcs[0].name, 'Maren Voss');
  assert.equal(parsed.spawnedLocations[0].name, 'Salt Wharf');
  assert.ok(parsed.sceneImagePrompt?.includes('lantern-lit wharf'));
  assert.equal(/<(new_npc|new_location|scene_image)/.test(parsed.cleanContent), false);
  assert.ok(parsed.cleanContent.startsWith('[Narrator]'));
});

test('stripStructuredTagsForDisplay hides half-streamed tags', () => {
  assert.equal(stripStructuredTagsForDisplay('He nods.\n<new_npc name="Pi'), 'He nods.');
  assert.equal(stripStructuredTagsForDisplay('He nods.\n<sce'), 'He nods.');
  assert.equal(stripStructuredTagsForDisplay('a < b and c'), 'a < b and c');
});

test('splitSpeakerSegments groups text under [Name] markers', () => {
  const segs = splitSpeakerSegments(
    'Rain hammers the roof.\n\n[Narrator]\nThe door opens.\n\n[Kaelen Orlov]\n"We leave at dawn." *If we live that long.*'
  );
  assert.equal(segs.length, 3);
  assert.equal(segs[0].speaker, null);
  assert.equal(segs[1].speaker, 'Narrator');
  assert.equal(segs[2].speaker, 'Kaelen Orlov');
  assert.ok(segs[2].text.startsWith('"We leave'));
});

test('prompt assembly: chat NPCs/locations included, summary always present, block order respected', () => {
  const card: StoryCard = {
    id: 'w1', type: 'world', name: 'Ashfall', description: 'Cliffs.', personality: '', scenario: '',
    first_message: '', mes_example: '', system_prompt: '', visual_tags: '', lorebook: [
      { id: 'l1', keys: [], content: 'The bells never stop.', enabled: true, constant: true },
    ],
    npcs: [{ id: 'n1', name: 'Kaelen', short_description: 'Cartographer', visual_tags: '', active_in_scene: true, created_at: 0 }],
    locations: [{ id: 'loc1', name: 'Lantern Steps', description: 'Stairs.', created_at: 0 }],
    tags: [], created_at: 0, updated_at: 0,
  };
  const chat = {
    id: 'c1', card_id: 'w1', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: 'They met at the tavern.',
    auto_visualize_every: 0, spicy_override: 'inherit', created_at: 0, updated_at: 0,
    chat_npcs: [{ id: 'n2', name: 'Maren', short_description: 'Lantern-keeper', visual_tags: '', active_in_scene: false, created_at: 0 }],
    chat_locations: [{ id: 'loc2', name: 'Salt Wharf', description: 'Docks.', created_at: 0 }],
    npc_scene_overrides: { n1: false },
  } as ChatSession;
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  const advanced = {
    ...DEFAULT_ADVANCED_SETTINGS,
    // Even an explicitly disabled summary block must still be injected.
    block_order: DEFAULT_ADVANCED_SETTINGS.block_order.map((b) => (b.id === 'summary' ? { ...b, enabled: false } : b)),
    post_history_instructions: 'Stay in present tense.',
  };
  const res = assemblePromptMessages({
    card, chat, branchMessages: [], memories: [], persona, contextBudget: 8000, maxTokens: 400, advanced,
  });
  const sys = res.messages[0].content;
  assert.ok(sys.includes('They met at the tavern.'));
  assert.ok(sys.includes('Salt Wharf'));
  assert.ok(sys.includes('Lantern Steps'));
  assert.ok(sys.includes('## Elsewhere (not in the current scene)'));
  assert.ok(sys.includes('- Kaelen: Cartographer'));
  assert.ok(sys.includes('- Maren: Lantern-keeper'));
  assert.ok(sys.includes('The bells never stop.'));
  assert.ok(sys.indexOf('## Formatting Rules') > sys.indexOf('## World Premise'));
  assert.ok(res.messages[res.messages.length - 1].content.startsWith('Stay in present tense.'));
});

test('custom prompts: the card replaces the app formatting rules and final instructions', () => {
  const card: StoryCard = {
    id: 'b', type: 'character', name: 'Brian', description: 'A survivor.', personality: '', scenario: '',
    first_message: '', mes_example: '', system_prompt: 'Text messages only, as {{char}}.', visual_tags: '', lorebook: [],
    npcs: [], tags: [], created_at: 0, updated_at: 0,
    post_history_instructions: 'REMINDER: never write for {{user}}.', custom_prompts: true,
  };
  const chat = {
    id: 'c', card_id: 'b', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0,
  } as ChatSession;
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  const advanced = {
    ...DEFAULT_ADVANCED_SETTINGS,
    formatting_rules: 'Use *asterisks* for actions.',
    prose_rules: 'Vivid prose.',
    post_history_instructions: 'Stay in present tense.',
  };
  const run = (c: StoryCard) =>
    assemblePromptMessages({ card: c, chat, branchMessages: [], memories: [], persona, contextBudget: 8000, maxTokens: 400, advanced }).messages;

  const custom = run(card);
  assert.ok(custom[0].content.startsWith('Text messages only, as Brian.'));
  assert.ok(!custom[0].content.includes('## Formatting Rules'));
  assert.ok(!custom[0].content.includes('## Prose Rules'));
  assert.ok(custom[custom.length - 1].content.startsWith('REMINDER: never write for Rowan.'));
  // The app's reply length still applies; the app's formatting reminder does not.
  assert.ok(custom[custom.length - 1].content.includes('Length: write about'));
  assert.ok(!custom[custom.length - 1].content.includes('Formatting Rules'));

  const off = run({ ...card, custom_prompts: false });
  assert.ok(off[0].content.includes('## Formatting Rules'));
  assert.ok(off[off.length - 1].content.startsWith('Stay in present tense.'));
  assert.ok(off[off.length - 1].content.includes(FORMATTING_REMINDER));
  // The card's final instructions still apply, before the app's formatting reminder.
  const last = off[off.length - 1].content;
  assert.ok(last.includes('REMINDER: never write for Rowan.'));
  assert.ok(last.indexOf('REMINDER: never write') < last.indexOf(FORMATTING_REMINDER));
});

test('unwrapAsteriskNarration fixes replies wrapped in asterisks, leaves real thoughts', () => {
  assert.equal(
    unwrapAsteriskNarration('*She sets the folder down.*\n\n"Goodnight."\n\n*She turns toward the lane.*'),
    'She sets the folder down.\n\n"Goodnight."\n\nShe turns toward the lane.'
  );
  assert.equal(
    unwrapAsteriskNarration('*She sets the folder down.\n\n"Goodnight," she says.\n\nShe turns away.*'),
    'She sets the folder down.\n\n"Goodnight," she says.\n\nShe turns away.'
  );
  assert.equal(
    unwrapAsteriskNarration('[Rosanne Weeks]\n*She smiles.*\n*She waves.*\n<move_to name="Lane" />'),
    '[Rosanne Weeks]\nShe smiles.\nShe waves.\n<move_to name="Lane" />'
  );
  const normal = 'She sets the folder down.\n\n*He has no idea.*\n\n"Goodnight."\n\nShe turns away.';
  assert.equal(unwrapAsteriskNarration(normal), normal);
  const inline = '*She smiles.* "Hi." *She waves.*\n\n*She leaves.* "Bye."';
  assert.equal(unwrapAsteriskNarration(inline), inline);
});

test('group chat assembly: world scene + character members, responder and regeneration feedback', () => {
  const base = {
    personality: '', scenario: '', first_message: '', mes_example: '', system_prompt: '', visual_tags: '',
    npcs: [], tags: [], created_at: 0, updated_at: 0,
  };
  const world: StoryCard = { ...base, id: 'w', type: 'world', name: 'Ashfall', description: 'Cliffs.', lorebook: [] };
  const aria: StoryCard = {
    ...base, id: 'a', type: 'character', name: 'Aria Vance', description: 'An archivist.',
    lorebook: [{ id: 'la', keys: [], content: 'Aria owns a brass key.', enabled: true, constant: true }],
  };
  const chat = {
    id: 'c', card_id: 'a', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0, member_card_ids: ['w'],
  } as ChatSession;
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  const res = assemblePromptMessages({
    card: world, groupCards: [aria], chat, branchMessages: [], memories: [], persona,
    contextBudget: 8000, maxTokens: 400, respondAs: 'Aria Vance', regenReason: 'Too long; she spoke for me.',
  });
  const sys = res.messages[0].content;
  assert.ok(sys.includes('## World Premise'));
  assert.ok(sys.includes('## Character: Aria Vance'));
  assert.ok(sys.includes('Aria owns a brass key.'));
  assert.ok(sys.includes('[Narrator]') || sys.includes('square brackets'));
  const tail = res.messages.slice(-2).map((m) => m.content).join('\n');
  assert.ok(tail.includes('write it as Aria Vance'));
  assert.ok(tail.includes('Too long; she spoke for me.'));
});

test('NPC and location keywords: name parts, place words and own keywords, whole words only', () => {
  assert.deepEqual(npcKeywords({ name: 'Dr. Julian Ward' }), ['Dr. Julian Ward', 'julian', 'ward']);
  assert.ok(keywordHit(npcKeywords({ name: 'Lyndon Hunt' }), 'I saw Hunt at the library.'));
  assert.ok(keywordHit(npcKeywords({ name: 'Izabelle Wilde', keywords: ['Izzy'] }), 'Izzy waved.'));
  assert.ok(!keywordHit(npcKeywords({ name: 'Aron Rhodes' }), 'A rhododendron grows there.'));
  assert.deepEqual(locationKeywords({ name: 'Gas Station & Corner Grocer' }), ['Gas Station & Corner Grocer', 'Station', 'Grocer']);
  assert.deepEqual(locationKeywords({ name: "Anchor's Rest" }), ["Anchor's Rest", 'Rest']);
  const pub = { name: "Anchor's Rest", keywords: ['bar', 'the pub'] };
  assert.ok(keywordHit(locationKeywords(pub), 'Meet me at the bar later.'));
  assert.ok(keywordHit(locationKeywords(pub), 'Two bars in town.'));
  assert.ok(!keywordHit(locationKeywords(pub), 'He leaned on the barn door.'));
  assert.ok(keywordHit(locationKeywords(pub), "We'll go to Anchor's Rest."));
});

test('first sentence keeps the short form of an entry', () => {
  assert.equal(firstSentence('Lyndon Hunt is the head librarian. He hides things.'), 'Lyndon Hunt is the head librarian.');
  assert.ok(firstSentence('word '.repeat(80)).endsWith('…'));
});

test('presence ignores people only named in dialogue or thoughts', () => {
  const npcs = ['Rosanne Weeks', 'Phil Rothwell', 'Aron Rhodes'].map((name, i) => ({
    id: `n${i}`, name, short_description: '', visual_tags: '', active_in_scene: true, created_at: 0,
  }));
  const greeting = '[Narrator]\nRosanne knocked.\n[Rosanne Weeks]\n"Phil Rothwell was by the steps. Aron\'s trawler is out."\n*Phil again.*';
  assert.deepEqual(openingScenePresence(npcs, greeting), { n0: true, n1: false, n2: false });
});

test('messages sent per request caps the chat history, newest kept', () => {
  const card: StoryCard = {
    id: 'b', type: 'character', name: 'Brian', description: 'A survivor.', personality: '', scenario: '',
    first_message: '', mes_example: '', system_prompt: '', visual_tags: '', lorebook: [],
    npcs: [], tags: [], created_at: 0, updated_at: 0,
  };
  const chat = {
    id: 'c', card_id: 'b', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0,
  } as ChatSession;
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  const branch: ChatMessage[] = ['first line', 'second line', 'third line', 'fourth line', 'fifth line'].map((content, i) => ({
    id: `m${i}`, chat_id: 'c', parent_id: i ? `m${i - 1}` : null, role: i % 2 ? 'user' : 'assistant',
    content, created_at: i, updated_at: i,
  }));
  const sent = (max: number) =>
    assemblePromptMessages({
      card, chat, branchMessages: branch, memories: [], persona, contextBudget: 8000, maxTokens: 400,
      advanced: { ...DEFAULT_ADVANCED_SETTINGS, max_history_messages: max },
    }).messages.map((m) => m.content).join('\n');

  const capped = sent(2);
  assert.ok(capped.includes('fourth line') && capped.includes('fifth line'));
  assert.ok(!capped.includes('third line') && !capped.includes('first line'));
  const all = sent(0);
  for (const line of ['first line', 'third line', 'fifth line']) assert.ok(all.includes(line), line);
});

test('buildGreetingMessages sets greeting_index before empty greetings are filtered out', () => {
  let n = 0;
  const msgs = buildGreetingMessages(
    { name: 'Ashfall', first_message: 'Main', alternate_greetings: ['Alt one', '   ', 'Alt three'] },
    'c1',
    'Rowan',
    1000,
    () => `m${++n}`
  );
  assert.deepEqual(msgs.map((m) => m.content), ['Main', 'Alt one', 'Alt three']);
  assert.deepEqual(
    msgs.map((m) => m.greeting_index),
    [0, 1, 3],
    'the empty alternate in the middle does not shift the numbers'
  );
});

function scenarioPromptCard(): StoryCard {
  return {
    id: 'b', type: 'character', name: 'Brian', description: 'A survivor.', personality: '',
    scenario: 'CARD SCENARIO', first_message: 'Main opening',
    alternate_greetings: ['Alt one opening', 'Alt two for {{user}}'],
    alternate_greeting_scenarios: ['', 'ALT TWO SCENARIO'],
    mes_example: '', system_prompt: '', visual_tags: '', lorebook: [],
    npcs: [], tags: [], created_at: 0, updated_at: 0,
  };
}

function scenarioPromptChat(): ChatSession {
  return {
    id: 'c', card_id: 'b', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: '', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0,
  } as ChatSession;
}

function scenarioPromptSys(root: ChatMessage): string {
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  return assemblePromptMessages({
    card: scenarioPromptCard(),
    chat: scenarioPromptChat(),
    branchMessages: [root],
    memories: [],
    persona,
    contextBudget: 8000,
    maxTokens: 400,
  }).messages[0].content;
}

test('assemblePromptMessages uses the opening scenario of the root greeting (greeting_index 2)', () => {
  const sys = scenarioPromptSys({
    id: 'm1', chat_id: 'c', parent_id: null, role: 'assistant', content: 'Alt two for Rowan',
    greeting_index: 2, created_at: 1, updated_at: 1,
  });
  assert.ok(sys.includes('ALT TWO SCENARIO'));
  assert.ok(!sys.includes('CARD SCENARIO'), 'the card scenario is replaced');
});

test('assemblePromptMessages falls back to the card scenario when the opening scenario is empty', () => {
  const sys = scenarioPromptSys({
    id: 'm1', chat_id: 'c', parent_id: null, role: 'assistant', content: 'Alt one opening',
    greeting_index: 1, created_at: 1, updated_at: 1,
  });
  assert.ok(sys.includes('CARD SCENARIO'));
  assert.ok(!sys.includes('ALT TWO SCENARIO'));
});

test('assemblePromptMessages matches an old chat without greeting_index by the root content', () => {
  const sys = scenarioPromptSys({
    id: 'm1', chat_id: 'c', parent_id: null, role: 'assistant', content: 'Alt two for Rowan',
    created_at: 1, updated_at: 1,
  });
  assert.ok(sys.includes('ALT TWO SCENARIO'), 'matched after {{user}} macro replacement');
  assert.ok(!sys.includes('CARD SCENARIO'));
});

test('assemblePromptMessages honours lore overrides and renders addon blocks at their ordered position', () => {
  const card: StoryCard = {
    id: 'w', type: 'world', name: 'World', description: '', personality: '', scenario: '',
    first_message: '', mes_example: '', system_prompt: '', visual_tags: '',
    lorebook: [
      { id: 'l1', keys: ['alpha'], content: 'First lore', enabled: true },
      { id: 'l2', keys: ['beta'], content: 'Second lore', enabled: true },
      { id: 'l3', keys: ['gamma'], content: 'Third lore', enabled: true },
    ],
    npcs: [], locations: [], tags: [], created_at: 0, updated_at: 0,
  };
  const chat = {
    id: 'c', card_id: 'w', title: 't', persona_id: 'p', active_leaf_id: null, active_children: {},
    authors_note: '', authors_note_depth: 2, scan_depth: 4, memory_interval: 8, summary_interval: 12,
    last_memory_msg_count: 0, last_summary_msg_count: 0, rolling_summary: 'Summary', auto_visualize_every: 0,
    spicy_override: 'inherit', created_at: 0, updated_at: 0,
  } as ChatSession;
  const persona: UserPersona = { id: 'p', name: 'Rowan', bio: '', created_at: 0 };
  const branch: ChatMessage[] = [
    { id: 'm', chat_id: 'c', parent_id: null, role: 'user', content: 'alpha beta gamma', created_at: 1, updated_at: 1 },
  ];
  const advanced = {
    ...DEFAULT_ADVANCED_SETTINGS,
    block_order: [
      { id: 'main' as const, enabled: true },
      { id: 'addons' as const, enabled: true },
      { id: 'summary' as const, enabled: true },
      { id: 'lore' as const, enabled: true },
    ],
  };
  const result = assemblePromptMessages({
    card, chat, branchMessages: branch, memories: [], persona, contextBudget: 8000, maxTokens: 400, advanced,
    loreMatchOverride: { ids: ['l3', 'unknown', 'l1', 'l3'] },
    addonBlocks: [
      { addonId: 'a', name: 'Addon A', text: 'Block A' },
      { addonId: 'b', name: 'Addon B', text: 'Block B' },
    ],
  });
  const sys = result.messages[0].content;
  assert.deepEqual(result.matchedLoreIds, ['l3', 'l1']);
  assert.ok(sys.indexOf('## Addon A') < sys.indexOf('## Story So Far'));
  assert.ok(sys.indexOf('## Addon B') < sys.indexOf('## Story So Far'));
  assert.ok(sys.indexOf('Third lore') < sys.indexOf('First lore'));
  assert.ok(!sys.includes('unknown'));
  assert.deepEqual(lorebookEntriesFromIds(card.lorebook, ['l2', 'l2', 'missing']), [card.lorebook[1]]);

  const disabled = assemblePromptMessages({
    card, chat, branchMessages: branch, memories: [], persona, contextBudget: 8000, maxTokens: 400,
    advanced: { ...advanced, block_order: advanced.block_order.map((block) =>
      block.id === 'addons' ? { ...block, enabled: false } : block
    ) },
    addonBlocks: [{ addonId: 'a', name: 'Addon A', text: 'Block A' }],
  });
  assert.ok(!disabled.messages[0].content.includes('## Addon A'));
});

const linkedLoreCard = (id: string, entryIds: string[], linkedCardIds?: string[], linkedLorebookIds?: string[]): StoryCard =>
  ({
    id,
    type: 'character',
    name: id,
    description: '',
    personality: '',
    scenario: '',
    first_message: '',
    mes_example: '',
    system_prompt: '',
    visual_tags: '',
    lorebook: entryIds.map((eid) => ({ id: eid, keys: [eid], content: `content-${eid}`, enabled: true })),
    npcs: [],
    tags: [],
    created_at: 0,
    updated_at: 0,
    ...(linkedCardIds ? { linked_card_ids: linkedCardIds } : {}),
    ...(linkedLorebookIds ? { linked_lorebook_ids: linkedLorebookIds } : {}),
  }) as StoryCard;

const loreBook = (id: string, entryIds: string[]): Lorebook => ({
  id,
  name: id,
  description: '',
  entries: entryIds.map((eid) => ({ id: eid, keys: [eid], content: `content-${eid}`, enabled: true })),
  created_at: 0,
  updated_at: 0,
});

test('linkedCardLoreEntries merges entries from directly linked cards only', () => {
  // A links C, but B only links A: C's entries must not reach B (no transitive links).
  const c = linkedLoreCard('c', ['c1']);
  const a = linkedLoreCard('a', ['a1', 'a2'], ['c']);
  const b = linkedLoreCard('b', ['b1'], ['a']);
  const all = new Map([a, b, c].map((card) => [card.id, card]));
  const out = linkedCardLoreEntries([b], (id) => all.get(id));
  assert.deepEqual(out.map((e) => e.id), ['a1', 'a2']);
});

test('linkedCardLoreEntries dedupes by entry id against the cards own lorebook and already-gathered entries', () => {
  const a = linkedLoreCard('a', ['shared', 'a1']);
  const b = linkedLoreCard('b', ['shared', 'b1'], ['a']);
  const all = new Map([a, b].map((card) => [card.id, card]));
  const standalone = [{ id: 'b1', keys: [], content: 'x', enabled: true }];
  const out = linkedCardLoreEntries([b], (id) => all.get(id), standalone);
  assert.deepEqual(out.map((e) => e.id), ['a1']);
});

test('linkedCardLoreEntries skips self-references and missing cards', () => {
  const b = linkedLoreCard('b', ['b1'], ['b', 'missing']);
  const all = new Map([b].map((card) => [card.id, card]));
  const out = linkedCardLoreEntries([b], (id) => all.get(id));
  assert.deepEqual(out, []);
});

test('linkedCardLoreEntries keeps cycles safe: links are followed one level only', () => {
  const a = linkedLoreCard('a', ['a1'], ['b']);
  const b = linkedLoreCard('b', ['b1'], ['a']);
  const all = new Map([a, b].map((card) => [card.id, card]));
  const outForB = linkedCardLoreEntries([b], (id) => all.get(id));
  assert.deepEqual(outForB.map((e) => e.id), ['a1']);
  const outForA = linkedCardLoreEntries([a], (id) => all.get(id));
  assert.deepEqual(outForA.map((e) => e.id), ['b1']);
});

test('linkedCardLoreEntries dedupes entries shared by two linked cards', () => {
  const a = linkedLoreCard('a', ['shared']);
  const c = linkedLoreCard('c', ['shared', 'c1']);
  const b = linkedLoreCard('b', ['b1'], ['a', 'c']);
  const all = new Map([a, b, c].map((card) => [card.id, card]));
  const out = linkedCardLoreEntries([b], (id) => all.get(id));
  assert.deepEqual(out.map((e) => e.id), ['shared', 'c1']);
});

test("linkedCardLoreEntries gathers the standalone books a linked card links itself (e.g. after convert)", () => {
  // A's entries live in book-a, which A links; B links A.
  const a = linkedLoreCard('a', ['a1'], undefined, ['book-a']);
  const b = linkedLoreCard('b', ['b1'], ['a']);
  const all = new Map([a, b].map((card) => [card.id, card]));
  const books = new Map([['book-a', loreBook('book-a', ['book-a1'])]]);
  const out = linkedCardLoreEntries([b], (id) => all.get(id), [], (id) => books.get(id));
  assert.deepEqual(out.map((e) => e.id), ['a1', 'book-a1']);
});

test("linkedCardLoreEntries dedupes a linked card's book entries against embedded and already-gathered entries", () => {
  const a = linkedLoreCard('a', ['shared', 'a1'], undefined, ['book-a']);
  const b = linkedLoreCard('b', ['b1'], ['a']);
  const all = new Map([a, b].map((card) => [card.id, card]));
  // 'shared' sits in both A's embedded lorebook and book-a (gathered once); 'b1' is
  // already gathered (B's own lorebook + alreadyGathered) and is skipped everywhere.
  const books = new Map([['book-a', loreBook('book-a', ['shared', 'book-a1', 'b1'])]]);
  const already = [{ id: 'b1', keys: [], content: 'x', enabled: true }];
  const out = linkedCardLoreEntries([b], (id) => all.get(id), already, (id) => books.get(id));
  assert.deepEqual(out.map((e) => e.id), ['shared', 'a1', 'book-a1']);
});

test("linkedCardLoreEntries still follows direct card links only: the linked card's own links and their books do not leak", () => {
  // B links A, A links C and links book-c: neither C's entries nor C's book reach B.
  const c = linkedLoreCard('c', ['c1'], undefined, ['book-c']);
  const a = linkedLoreCard('a', ['a1'], ['c'], ['book-a']);
  const b = linkedLoreCard('b', ['b1'], ['a']);
  const all = new Map([a, b, c].map((card) => [card.id, card]));
  const books = new Map([
    ['book-a', loreBook('book-a', ['book-a1'])],
    ['book-c', loreBook('book-c', ['book-c1'])],
  ]);
  const out = linkedCardLoreEntries([b], (id) => all.get(id), [], (id) => books.get(id));
  assert.deepEqual(out.map((e) => e.id), ['a1', 'book-a1']);
});

test('linkedCardLoreEntries skips missing books a linked card links', () => {
  const a = linkedLoreCard('a', ['a1'], undefined, ['missing-book']);
  const b = linkedLoreCard('b', ['b1'], ['a']);
  const all = new Map([a, b].map((card) => [card.id, card]));
  const out = linkedCardLoreEntries([b], (id) => all.get(id), [], () => undefined);
  assert.deepEqual(out.map((e) => e.id), ['a1']);
});

test('convertCardLorebookToStandalone moves the embedded lorebook into a linked standalone book', () => {
  const card = {
    ...linkedLoreCard('card-1', ['e1', 'e2']),
    name: 'Aria Vance',
    linked_lorebook_ids: ['existing-book'],
    lorebook: [
      { id: 'e1', keys: ['aria'], content: 'content-e1', enabled: true, priority: 20, constant: true, name: 'Aria' },
      { id: 'e2', keys: ['e2'], content: 'content-e2', enabled: false },
    ],
  } as StoryCard;
  const { book, card: next } = convertCardLorebookToStandalone(card, 'book-new', 123);
  assert.equal(book.id, 'book-new');
  assert.equal(book.name, 'Aria Vance lorebook');
  assert.equal(book.description, '');
  assert.equal(book.created_at, 123);
  assert.equal(book.updated_at, 123);
  // Entries are copied with ids and all fields preserved, as new objects.
  assert.deepEqual(book.entries, card.lorebook);
  assert.notEqual(book.entries[0], card.lorebook[0]);
  // The card keeps an empty embedded lorebook and gains the link; existing links stay.
  assert.deepEqual(next.lorebook, []);
  assert.deepEqual(next.linked_lorebook_ids, ['existing-book', 'book-new']);
  // Everything else on the card is untouched.
  assert.equal(next.id, 'card-1');
  assert.equal(next.name, 'Aria Vance');
});

test('convertCardLorebookToStandalone names the book after an unnamed card', () => {
  const card = linkedLoreCard('card-2', ['e1']);
  card.name = '   ';
  const { book } = convertCardLorebookToStandalone(card, 'book-new', 0);
  assert.equal(book.name, 'Untitled card lorebook');
});
