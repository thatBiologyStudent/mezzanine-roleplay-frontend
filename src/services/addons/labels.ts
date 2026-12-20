/**
 * Plain-word labels for addon permissions and sources, shared by the Settings
 * panel, the consent panel and the dev host. Pure: unit-tested.
 */
import type { AddonInfo, AddonSource } from './types';

/**
 * Every permission the manifest validator accepts (src-tauri/src/addons/manifest.rs
 * KNOWN_PERMISSIONS). Unknown names fall back to the raw name.
 */
const PERMISSION_LABELS: Record<string, string> = {
  'cards.read': 'Read your character and world cards',
  'cards.write': 'Create and change cards',
  'lorebooks.read': 'Read your standalone lorebooks',
  'lorebooks.write': 'Create and change standalone lorebooks',
  'llm.chat': 'Use your text AI connection',
  'images.generate': 'Use your image connection',
  'chat.read': 'Read the chat you have open',
  'personas.read': 'Read your personas',
  'memory.read': 'Read what the AI remembers',
  'memory.write': 'Change what the AI remembers',
  'pipeline.provide': 'Take over parts of how your chats run',
  'prompt.write': 'Can change what is sent to the AI',
};

/** Permissions that can change app or prompt behaviour need a visible warning colour. */
const RISKY_PERMISSIONS = new Set(['pipeline.provide', 'prompt.write']);

/** True when a permission should be shown with the install dialog's warning styling. */
export function permissionIsRisky(permission: string): boolean {
  return RISKY_PERMISSIONS.has(permission);
}

/** Plain words for a permission; unknown permissions show their raw name. */
export function permissionLabel(permission: string): string {
  return PERMISSION_LABELS[permission] ?? permission;
}

/**
 * Plain words for a pipeline slot a background addon provides
 * (src-tauri/src/addons/manifest.rs KNOWN_SLOTS). Unknown slots show the raw name.
 */
export const SLOT_LABELS: Record<string, string> = {
  summary: 'Story summary',
  'memory.extract': 'Saving memories',
  'memory.recall': 'Choosing memories for a reply',
  'memory.embed': 'Memory meaning scores',
  'memory.keywords': 'Memory keywords',
  relations: 'Relationships and progress',
  'scene.prompt': 'Scene image prompts',
  threads: 'Story threads',
  'storyPlan.create': 'Writing the story plan',
  'storyPlan.check': 'Story plan progress',
  clock: 'In-story clock',
  discovery: 'Finding new characters and places',
  presence: 'Who is in the scene',
  'prompt.block': 'Prompt blocks',
  'lorebook.match': 'Choosing lorebook entries',
  'speaker.pick': 'Who speaks next',
  impersonate: 'Writing your message for you',
  'scene.trigger': 'When to make a scene picture',
  'backdrop.prompt': 'Backdrop image prompts',
  'reply.post': 'Polishing replies',
  'prompt.final': 'Final prompt check',
  'card.assist': 'Card editor AI help',
  'world.convert': 'Turning a chat into a world',
  'import.format': 'Chat import formats',
};

/** Plain words for a slot; unknown slots show their raw name. */
export function slotLabel(slot: string): string {
  return SLOT_LABELS[slot] ?? slot;
}

/**
 * Plain words for a pipeline event an extension listens to
 * (src-tauri/src/addons/manifest.rs KNOWN_EVENTS). Unknown events show the raw name.
 */
export const EVENT_LABELS: Record<string, string> = {
  'chat.opened': 'chat opened',
  'message.added': 'message added',
  'reply.finished': 'reply finished',
  'message.edited': 'message edited',
  'message.deleted': 'message deleted',
  'chat.rewound': 'chat rewound',
  'summary.updated': 'summary updated',
  'memories.changed': 'memories changed',
};

/** Plain words for an event; unknown events show their raw name. */
export function eventLabel(event: string): string {
  return EVENT_LABELS[event] ?? event;
}

/** "GitHub · owner/repo", "File", "Developer · url". */
export function sourceLabel(source: AddonSource): string {
  switch (source.kind) {
    case 'github':
      return `GitHub · ${source.owner}/${source.repo}`;
    case 'dev':
      return `Developer · ${source.url}`;
    case 'file':
      return 'File';
  }
}

/** The source label for an installed addon record. */
export function addonSourceLabel(addon: AddonInfo): string {
  return sourceLabel(addon.source);
}
