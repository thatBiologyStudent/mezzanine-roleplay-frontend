import { useEffect, useRef, useState } from 'react';
import { Bug, ExternalLink, Github } from 'lucide-react';
import { RELEASE_REPO } from '../../services/updates';

export const DISCORD_INVITE = 'https://discord.gg/xmERHKqrb5';
export const ISSUES_PAGE = `https://github.com/${RELEASE_REPO}/issues`;

/** lucide-react has no brand icons, so the Discord mark is drawn here. */
function DiscordIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.44.86-.61 1.25a18.3 18.3 0 0 0-5.49 0 12.6 12.6 0 0 0-.62-1.25.08.08 0 0 0-.08-.04 19.7 19.7 0 0 0-4.89 1.52.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.06 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.23-1.99a.08.08 0 0 0-.04-.11 13.1 13.1 0 0 1-1.87-.89.08.08 0 0 1-.01-.13l.37-.29a.07.07 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 0 1 .08.01l.37.29a.08.08 0 0 1-.01.13 12.3 12.3 0 0 1-1.87.89.08.08 0 0 0-.04.11c.36.7.77 1.36 1.23 1.99a.08.08 0 0 0 .08.03 19.8 19.8 0 0 0 6-3.03.08.08 0 0 0 .03-.05c.5-5.18-.84-9.67-3.55-13.66a.06.06 0 0 0-.03-.03ZM8.02 15.33c-1.18 0-2.16-1.09-2.16-2.42s.96-2.42 2.16-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.33-.96 2.42-2.16 2.42Zm7.98 0c-1.18 0-2.16-1.09-2.16-2.42s.96-2.42 2.16-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.33-.95 2.42-2.16 2.42Z" />
    </svg>
  );
}

type Panel = 'discord' | 'bug' | null;

const linkClass =
  'flex items-start gap-2.5 rounded-md border border-[#2A2A33] bg-[#15151B] px-2.5 py-2 text-left transition-colors hover:border-[#D99B3E]/60 hover:bg-[#1B1B22]';

/**
 * Discord and bug-report buttons for the bottom of the library sidebar. Each opens a small
 * panel above the buttons; the links open in the system browser (see installExternalLinkHandler).
 */
export function CommunityLinks({ appVersion }: { appVersion: string }) {
  const [open, setOpen] = useState<Panel>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // the Android back gesture closes this panel instead of something behind it
      setOpen(null);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggle = (panel: Exclude<Panel, null>) => setOpen((cur) => (cur === panel ? null : panel));
  const tabClass = (panel: Exclude<Panel, null>) =>
    `flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] transition-colors hover:bg-[#15151B] hover:text-[#ECEAE4] ${
      open === panel ? 'bg-[#15151B] text-[#ECEAE4]' : 'text-[#9C988D]'
    }`;

  return (
    <div ref={rootRef} className="relative">
      {open && (
        <div
          role="dialog"
          aria-label={open === 'discord' ? 'Discord server' : 'Report a bug'}
          className="absolute bottom-full left-0 right-0 z-30 mb-1.5 rounded-lg border border-[#2A2A33] bg-[#101015] p-3 shadow-xl shadow-black/50"
        >
          {open === 'discord' ? (
            <>
              <p className="text-[12px] font-semibold text-[#ECEAE4]">Join the Discord</p>
              <p className="mt-1 text-[11px] leading-relaxed text-[#9C988D]">
                One server for all my apps: news about new versions, help with setup, bug reports and feature ideas,
                and a place to share your stories.
              </p>
              <a href={DISCORD_INVITE} target="_blank" rel="noopener noreferrer" className={`${linkClass} mt-2.5 items-center`}>
                <DiscordIcon className="h-4 w-4 shrink-0 text-[#8C96F5]" />
                <span className="text-[12px] text-[#ECEAE4]">Open the invite</span>
                <ExternalLink className="ml-auto h-3 w-3 text-[#706D64]" aria-hidden="true" />
              </a>
            </>
          ) : (
            <>
              <p className="text-[12px] font-semibold text-[#ECEAE4]">Report a bug</p>
              <p className="mt-1 text-[11px] leading-relaxed text-[#9C988D]">
                Say what you did, what happened and what you expected. You&apos;re on v{appVersion}.
              </p>
              <div className="mt-2.5 space-y-1.5">
                <a href={ISSUES_PAGE} target="_blank" rel="noopener noreferrer" className={linkClass}>
                  <Github className="mt-0.5 h-4 w-4 shrink-0 text-[#ECEAE4]" aria-hidden="true" />
                  <span>
                    <span className="block text-[12px] text-[#ECEAE4]">GitHub issues</span>
                    <span className="block text-[10.5px] leading-snug text-[#706D64]">Needs a GitHub account</span>
                  </span>
                </a>
                <a href={DISCORD_INVITE} target="_blank" rel="noopener noreferrer" className={linkClass}>
                  <DiscordIcon className="mt-0.5 h-4 w-4 shrink-0 text-[#8C96F5]" />
                  <span>
                    <span className="block text-[12px] text-[#ECEAE4]">Discord</span>
                    <span className="block text-[10.5px] leading-snug text-[#706D64]">
                      Post in the bug-reports forum, and ask follow-up questions there
                    </span>
                  </span>
                </a>
              </div>
            </>
          )}
        </div>
      )}
      <div className="flex gap-1">
        <button type="button" onClick={() => toggle('discord')} aria-expanded={open === 'discord'} className={tabClass('discord')}>
          <DiscordIcon className="h-3.5 w-3.5 text-[#8C96F5]" />
          Discord
        </button>
        <button type="button" onClick={() => toggle('bug')} aria-expanded={open === 'bug'} className={tabClass('bug')}>
          <Bug className="h-3.5 w-3.5 text-[#D99B3E]" aria-hidden="true" />
          Report a bug
        </button>
      </div>
    </div>
  );
}
