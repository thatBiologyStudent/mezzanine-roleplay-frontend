// Extension events: tell background addons what happened in a chat. Event data
// never contains message text — an addon that needs it calls chat.get.
// Pure except for the injected emit (backgroundHost.emitAddonEvent by default).
import type { ChatSession } from '../../types';
import { emitAddonEvent } from './backgroundHost';
import { activeForChat, isExtension, type AddonRunSettings } from './extensions';
import type { AddonInfo } from './types';

/** Events that need memory.read besides chat.read. */
const MEMORY_EVENTS = new Set(['summary.updated', 'memories.changed']);

export function emitExtensionEvent(
  addons: AddonInfo[],
  settings: AddonRunSettings,
  chat: ChatSession | null,
  name: string,
  data: Record<string, unknown>,
  emit: (addon: AddonInfo, name: string, data: unknown) => void = emitAddonEvent,
): void {
  for (const addon of addons) {
    const manifest = addon.manifest;
    if (!isExtension(manifest)) continue;
    // Off for this chat (including the spicy opt-in): no events.
    if (!activeForChat(addon, settings, chat)) continue;
    if (!manifest!.events?.includes(name)) continue;
    if (!addon.grantedPermissions.includes('chat.read')) continue;
    if (MEMORY_EVENTS.has(name) && !addon.grantedPermissions.includes('memory.read')) continue;
    emit(addon, name, data);
  }
}
