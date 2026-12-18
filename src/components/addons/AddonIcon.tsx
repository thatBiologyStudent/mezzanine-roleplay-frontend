/** An addon's icon: the manifest icon served by the protocol, or a Puzzle tile. */
import { Puzzle } from 'lucide-react';
import { addonUrl } from '../../services/addons/api';
import type { AddonInfo } from '../../services/addons/types';

export function addonIconUrl(addon: AddonInfo): string | undefined {
  const icon = addon.manifest?.icon;
  if (!icon || addon.source.kind === 'dev') return undefined;
  try {
    return addonUrl(addon.id, icon);
  } catch {
    return undefined;
  }
}

export function AddonIcon({ addon, size = 'h-9 w-9' }: { addon: AddonInfo; size?: string }) {
  const src = addonIconUrl(addon);
  if (src) {
    return <img src={src} alt="" aria-hidden="true" className={`${size} shrink-0 rounded-lg object-cover`} />;
  }
  return (
    <span
      className={`${size} flex shrink-0 items-center justify-center rounded-lg border border-[#2A2A34] bg-[#17171D]`}
    >
      <Puzzle className="h-4 w-4 text-[#D99B3E]" aria-hidden="true" />
    </span>
  );
}
