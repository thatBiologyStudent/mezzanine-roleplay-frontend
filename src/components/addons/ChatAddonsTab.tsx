// The inspector's Addons tab: one card per installed extension with a three-way
// per-chat on/off switch (follow the global switch / on here / off here) and,
// while effectively on, the slots it handles and its chat-scoped settings.
// Writes go through onUpdateChat (chat.addon_overrides); nothing is written on
// render, and overrides of uninstalled addons are simply ignored.
import type { AppSettings, ChatSession } from '../../types';
import { notifyAddonSettingsChanged } from '../../services/addons/backgroundHost';
import { activeForChat, effectiveSettings, resolveSlotProvider, spicyAllowed } from '../../services/addons/extensions';
import { slotLabel } from '../../services/addons/labels';
import { isEffectiveSpicyMode } from '../../services/llm/presets';
import type { AddonInfo } from '../../services/addons/types';
import { AddonIcon } from './AddonIcon';
import { AddonSettingsForm } from './AddonSettingsForm';

const card = 'rounded-lg border border-[#23232B] bg-[#101014] p-3';
const hint = 'mt-1 text-xs leading-relaxed text-[#9C988D]';

/** Three-way per-chat switch: follow the global flag, or force on/off for this chat. */
function ChatToggle({
  addon,
  value,
  onPick,
  disabled = false,
}: {
  addon: AddonInfo;
  value: boolean | undefined;
  onPick: (value: boolean | undefined) => void;
  disabled?: boolean;
}) {
  const options: Array<{ value: boolean | undefined; label: string }> = [
    { value: undefined, label: addon.enabled ? 'Default (On)' : 'Default (Off)' },
    { value: true, label: 'On in this chat' },
    { value: false, label: 'Off in this chat' },
  ];
  return (
    <div className="mt-2 inline-flex rounded-lg border border-[#2E2E38] bg-[#0D0D11] p-0.5">
      {options.map((o) => (
        <button
          key={o.label}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onPick(o.value)}
          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
            disabled ? 'cursor-not-allowed opacity-50' : ''
          } ${value === o.value ? 'bg-[#252530] text-[#ECEAE4]' : 'text-[#9C988D] hover:text-[#ECEAE4]'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ChatAddonsTab({
  extensions,
  settings,
  chat,
  onUpdateChat,
  onOpenAddonSettings,
}: {
  /** Installed extensions only (isExtension). Also enough for resolveSlotProvider:
   *  only extensions can be slot candidates. */
  extensions: AddonInfo[];
  settings: AppSettings;
  chat: ChatSession;
  onUpdateChat: (patch: Partial<ChatSession>) => void;
  onOpenAddonSettings?: () => void;
}) {
  /** Write one extension's chat override, deleting the key when nothing is left. */
  const patchOverride = (addonId: string, patch: (current: { enabled?: boolean; values?: Record<string, unknown> }) => { enabled?: boolean; values?: Record<string, unknown> }) => {
    const overrides = { ...(chat.addon_overrides ?? {}) };
    const next = patch({ ...(overrides[addonId] ?? {}) });
    if (next.enabled === undefined && (next.values === undefined || Object.keys(next.values).length === 0)) {
      delete overrides[addonId];
    } else {
      overrides[addonId] = next;
    }
    onUpdateChat({ addon_overrides: overrides });
  };

  return (
    <div className="space-y-3">
      {extensions.map((addon) => {
        const manifest = addon.manifest!;
        const override = chat.addon_overrides?.[addon.id];
        const on = activeForChat(addon, settings, chat);
        // Spicy chat + no opt-in: the addon is off here no matter the switch.
        const spicyBlocked = isEffectiveSpicyMode(settings, chat) && !spicyAllowed(addon.id, settings);
        const chatSettings = (manifest.settings ?? []).filter((d) => d.scope === 'chat');
        const handles = (manifest.slots ?? []).map((slot, i) => {
          const provider = resolveSlotProvider(slot, extensions, settings, chat);
          const other = provider && provider.addon.id !== addon.id ? provider.addon : null;
          return (
            <span key={slot}>
              {i > 0 ? ', ' : ''}
              <span className={other ? 'text-[#706D64]' : undefined}>
                {slotLabel(slot)}
                {other ? ` (${other.manifest?.name ?? other.id} is in charge)` : ''}
              </span>
            </span>
          );
        });
        return (
          <div key={addon.id} className={card}>
            <div className="flex items-center gap-2.5">
              <AddonIcon addon={addon} size="h-7 w-7" />
              <span className="text-sm font-medium text-[#ECEAE4]">{manifest.name}</span>
              {!addon.enabled && <span className="text-[11px] text-[#C83E4D]">off globally</span>}
            </div>

            <ChatToggle
              addon={addon}
              value={override?.enabled}
              onPick={(value) => patchOverride(addon.id, (current) => ({ ...current, enabled: value }))}
              disabled={spicyBlocked}
            />

            {spicyBlocked && (
              <p className="mt-2 text-[11px] text-[#9C988D]">Off in spicy chats. Allow it in Settings → Addons.</p>
            )}

            {on && handles.length > 0 && (
              <p className="mt-2 text-[11px] text-[#9C988D]">Handles: {handles}</p>
            )}

            {on && chatSettings.length > 0 && (
              <div className="mt-2 rounded-lg border border-[#23232B] bg-[#0D0D11] p-2.5">
                <AddonSettingsForm
                  decls={chatSettings}
                  scopeFilter="chat"
                  values={override?.values ?? {}}
                  defaults={effectiveSettings(manifest, settings.addon_extensions?.values?.[addon.id])}
                  onChange={(id, value) => {
                    patchOverride(addon.id, (current) => {
                      const values = { ...(current.values ?? {}) };
                      if (value === undefined) delete values[id];
                      else values[id] = value;
                      return { ...current, values };
                    });
                    notifyAddonSettingsChanged(addon.id, chat.id);
                  }}
                />
              </div>
            )}

            <p className={hint}>
              Global settings:{' '}
              {onOpenAddonSettings ? (
                <button
                  type="button"
                  className="font-medium text-[#D99B3E] hover:underline"
                  onClick={onOpenAddonSettings}
                >
                  Settings → Addons
                </button>
              ) : (
                'Settings → Addons'
              )}
            </p>
          </div>
        );
      })}
    </div>
  );
}
