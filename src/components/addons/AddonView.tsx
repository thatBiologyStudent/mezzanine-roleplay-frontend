/**
 * The addon view: an addon's page in the centre column on desktop, full screen on
 * phones. Hosts the sandboxed AddonFrame and the header bar (back, title, dev
 * badge, settings menu).
 */
import { useState } from 'react';
import { ArrowLeft, MoreHorizontal, Settings } from 'lucide-react';
import type { AddonInfo } from '../../services/addons/types';
import { AddonFrame } from './AddonFrame';
import { AddonIcon } from './AddonIcon';

export interface AddonViewProps {
  addon: AddonInfo;
  context?: unknown;
  onClose: () => void;
  /** Opens Settings at the Addons tab. */
  onOpenSettings: () => void;
  getOpenChat: () => { chatId: string } | null;
  onDone: (result: unknown) => void;
}

export function AddonView({ addon, context, onClose, onOpenSettings, getOpenChat, onDone }: AddonViewProps) {
  const [title, setTitle] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const isDev = addon.source.kind === 'dev';
  const name = title ?? addon.manifest?.name ?? addon.id;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#0B0B0D] safe-pt safe-pb lg:static lg:z-auto lg:h-full lg:min-w-0 lg:flex-1">
      <header className="flex h-[57px] shrink-0 items-center gap-3 border-b border-[#23232B] bg-[#0F0F13] px-3">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-[#9C988D] transition-colors hover:bg-white/5 hover:text-[#ECEAE4]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </button>
        <div className="flex min-w-0 items-center gap-2">
          <AddonIcon addon={addon} size="h-6 w-6" />
          <span className="truncate text-sm font-medium text-[#ECEAE4]">{name}</span>
          {isDev && (
            <span className="rounded border border-[#D99B3E]/40 px-1 text-[10px] text-[#E5AB52]">dev</span>
          )}
        </div>
        <div className="relative ml-auto">
          <button
            type="button"
            aria-label="Addon menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            className="rounded-lg p-2 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
          >
            <MoreHorizontal className="h-4.5 w-4.5" aria-hidden="true" />
          </button>
          {menuOpen && (
            <>
              <button
                type="button"
                aria-label="Close addon menu"
                className="fixed inset-0 z-10 cursor-default"
                onClick={() => setMenuOpen(false)}
              />
              <div className="absolute right-0 top-full z-20 mt-1 w-44 rounded-lg border border-[#2A2A34] bg-[#17171D] p-1 shadow-xl">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenSettings();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[#CFCBC0] hover:bg-[#202028] hover:text-[#ECEAE4]"
                >
                  <Settings className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
                  Addon settings
                </button>
              </div>
            </>
          )}
        </div>
      </header>
      {isDev && (
        <div className="shrink-0 border-b border-[#23232B] bg-[#101014] px-4 py-1.5 text-[10px] text-[#706D64]">
          Developer mode: network limits are not enforced for pages from your dev server; net.fetch still is.
        </div>
      )}
      <div className="min-h-0 flex-1">
        <AddonFrame
          addon={addon}
          context={context}
          onTitle={setTitle}
          getOpenChat={getOpenChat}
          onDone={onDone}
        />
      </div>
    </div>
  );
}
