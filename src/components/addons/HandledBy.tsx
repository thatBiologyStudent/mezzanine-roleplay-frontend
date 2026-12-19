// A small muted pill marking a built-in control whose job an addon extension
// has taken over (a pipeline slot provider). Renders nothing without an owner.
export interface SlotOwnerInfo {
  id: string;
  name: string;
}

export function HandledBy({ owner }: { owner?: SlotOwnerInfo | null }) {
  if (!owner) return null;
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-[#2E2E38] bg-[#1C1C23] px-2 py-0.5 text-[10px] font-medium text-[#9C988D]">
      Handled by {owner.name}
    </span>
  );
}

/** Display name for a "by X" badge: the installed addon's name, or the id's last segment (reverse-domain) when uninstalled. */
export function addonName(names: Record<string, string> | undefined, id: string | undefined): string | undefined {
  if (!id) return undefined;
  return names?.[id] ?? id.split('.').pop() ?? id;
}
