import { useEffect, useState } from 'react';
import { ArrowLeft, BookOpen, Check, Download, ExternalLink, Heart, Loader2, MessageSquare } from 'lucide-react';
import { cardexAbsolute, fetchCardexCardDetail, type CardexCardDetail, type CardexItem } from '../../services/cardex';

interface CardexCardDetailViewProps {
  item: CardexItem;
  allowNsfw: boolean;
  importing: boolean;
  imported: boolean;
  importDisabled: boolean;
  onImport: () => void;
  onBack: () => void;
}

type Tab = 'overview' | 'greetings' | 'lorebook';

function Section({ title, text }: { title: string; text: string }) {
  if (!text) return null;
  return (
    <section className="space-y-1.5">
      <h4 className="text-[11px] font-semibold tracking-wide text-[#9C988D] uppercase">{title}</h4>
      <p className="text-xs leading-relaxed whitespace-pre-wrap break-words text-[#DAD6CB]">{text}</p>
    </section>
  );
}

export function CardexCardDetailView({
  item,
  allowNsfw,
  importing,
  imported,
  importDisabled,
  onImport,
  onBack,
}: CardexCardDetailViewProps) {
  const [detail, setDetail] = useState<CardexCardDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [tab, setTab] = useState<Tab>('overview');
  const [greeting, setGreeting] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setError(null);
    fetchCardexCardDetail(item.slug)
      .then((d) => !cancelled && setDetail(d))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      cancelled = true;
    };
  }, [item.slug, reloadKey]);

  // Escape returns to the results list.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onBack();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onBack]);

  const blur = (detail?.nsfw ?? item.nsfw) && !allowNsfw;
  const cover = detail?.coverUrl ?? cardexAbsolute(item.thumbnail_url);
  const tabBtn = (id: Tab, label: string, count?: number) => (
    <button
      type="button"
      onClick={() => setTab(id)}
      className={`rounded-md px-3 py-1.5 text-xs font-medium ${
        tab === id ? 'bg-[#26262F] text-[#ECEAE4]' : 'text-[#9C988D] hover:text-[#ECEAE4]'
      }`}
    >
      {label}
      {count !== undefined && <span className="ml-1 text-[#706D64]">{count}</span>}
    </button>
  );

  return (
    <div className="absolute inset-0 flex flex-col bg-[#121216]">
      <div className="flex items-center gap-2 border-b border-[#23232B] px-4 py-2.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#CFCBC0] hover:bg-white/5 hover:text-[#ECEAE4]"
        >
          <ArrowLeft className="h-4 w-4" /> Back to results
        </button>
        <div className="flex-1" />
        <button
          type="button"
          disabled={importDisabled || imported}
          onClick={onImport}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#D99B3E] px-3.5 py-1.5 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-60"
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : imported ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {importing ? 'Downloading…' : imported ? 'Imported' : 'Import'}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="flex flex-col gap-5 p-5 sm:flex-row">
          <div className="mx-auto w-48 shrink-0 sm:mx-0 sm:w-56">
            <div className="aspect-[3/4] overflow-hidden rounded-lg border border-[#2B2B35] bg-[#0E0E12]">
              {cover && (
                <img
                  src={cover}
                  alt=""
                  referrerPolicy="no-referrer"
                  className={`h-full w-full object-cover ${blur ? 'blur-xl' : ''}`}
                />
              )}
            </div>
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-start gap-2">
              <h3 className="font-display text-xl font-semibold text-[#ECEAE4]">{detail?.name ?? item.name}</h3>
              {(detail?.nsfw ?? item.nsfw) && (
                <span className="mt-1 shrink-0 rounded bg-[#28161A] px-1.5 py-px text-[10px] font-semibold text-[#F2B8C0]">
                  NSFW
                </span>
              )}
            </div>
            <p className="text-xs text-[#9C988D]">
              {detail?.creator || item.creator?.name ? `by ${detail?.creator || item.creator?.name}` : 'unknown creator'}
              {detail?.sourceLabel ? ` · ${detail.sourceLabel}` : ''}
              {detail?.createdAt ? ` · ${new Date(detail.createdAt).toLocaleDateString()}` : ''}
            </p>
            <div className="flex flex-wrap gap-3 text-[11px] text-[#9C988D]">
              {(detail?.tokenBudget ?? item.token_count) != null && (
                <span>{(detail?.tokenBudget ?? item.token_count)!.toLocaleString()} tokens</span>
              )}
              {detail?.favorites != null && (
                <span className="inline-flex items-center gap-1">
                  <Heart className="h-3 w-3" /> {detail.favorites.toLocaleString()}
                </span>
              )}
              {detail?.chats != null && (
                <span className="inline-flex items-center gap-1">
                  <MessageSquare className="h-3 w-3" /> {detail.chats.toLocaleString()} chats
                </span>
              )}
              {detail && detail.lorebookTotal > 0 && (
                <span className="inline-flex items-center gap-1">
                  <BookOpen className="h-3 w-3" /> {detail.lorebookTotal} lore entries
                </span>
              )}
            </div>
            {(detail?.tags ?? item.tags).length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {(detail?.tags ?? item.tags).map((t) => (
                  <span key={t} className="rounded-full border border-[#2A2A34] px-2 py-0.5 text-[10px] text-[#CFCBC0]">
                    {t}
                  </span>
                ))}
              </div>
            )}
            {item.tagline && <p className="pt-1 text-xs leading-relaxed text-[#CFCBC0] italic">{item.tagline}</p>}
            {detail?.sourceUrl && (
              <a
                href={detail.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 pt-1 text-[11px] text-[#706D64] hover:text-[#ECEAE4]"
              >
                <ExternalLink className="h-3 w-3" /> Original on {detail.sourceLabel ?? 'source site'}
              </a>
            )}
          </div>
        </div>

        <div className="border-t border-[#23232B] px-5 pt-3 pb-6">
          {error ? (
            <div className="space-y-2 rounded-lg border border-[#3B2228] bg-[#1A1215] p-3 text-xs text-[#F4B8C0]">
              <p>{error}</p>
              <button
                type="button"
                onClick={() => setReloadKey((k) => k + 1)}
                className="rounded-md border border-[#4A2A31] px-2.5 py-1 text-[11px] text-[#F4B8C0] hover:bg-white/5"
              >
                Try again
              </button>
            </div>
          ) : !detail ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-5 w-5 animate-spin text-[#D99B3E]" aria-label="Loading details" />
            </div>
          ) : (
            <>
              <div className="mb-4 flex gap-1">
                {tabBtn('overview', 'Overview')}
                {tabBtn('greetings', 'Greetings', detail.greetings.length)}
                {tabBtn('lorebook', 'Lorebook', detail.lorebookTotal)}
              </div>
              <div className={blur ? 'select-none blur-sm' : ''}>
                {tab === 'overview' && (
                  <div className="space-y-5">
                    <Section title="Creator's notes" text={detail.creatorNotes} />
                    <Section title="Description" text={detail.description} />
                    <Section title="Personality" text={detail.personality} />
                    <Section title="Scenario" text={detail.scenario} />
                    <Section title="Example dialogue" text={detail.exampleDialogue} />
                    {!detail.creatorNotes && !detail.description && !detail.personality && !detail.scenario && (
                      <p className="text-xs text-[#9C988D]">This card has no visible definition.</p>
                    )}
                  </div>
                )}
                {tab === 'greetings' &&
                  (detail.greetings.length === 0 ? (
                    <p className="text-xs text-[#9C988D]">No greetings.</p>
                  ) : (
                    <div className="space-y-3">
                      {detail.greetings.length > 1 && (
                        <div className="flex flex-wrap gap-1">
                          {detail.greetings.map((_, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setGreeting(i)}
                              className={`rounded-md px-2.5 py-1 text-[11px] ${
                                greeting === i
                                  ? 'bg-[#D99B3E] font-semibold text-[#0B0B0D]'
                                  : 'border border-[#2A2A34] text-[#CFCBC0] hover:bg-white/5'
                              }`}
                            >
                              {i === 0 ? 'First message' : `Alt ${i}`}
                            </button>
                          ))}
                        </div>
                      )}
                      <p className="rounded-lg border border-[#24242E] bg-[#141419] p-4 text-xs leading-relaxed whitespace-pre-wrap break-words text-[#DAD6CB]">
                        {detail.greetings[Math.min(greeting, detail.greetings.length - 1)]}
                      </p>
                    </div>
                  ))}
                {tab === 'lorebook' &&
                  (detail.lorebook.length === 0 ? (
                    <p className="text-xs text-[#9C988D]">This card has no lorebook.</p>
                  ) : (
                    <ul className="space-y-2">
                      {detail.lorebook.map((entry, i) => (
                        <li key={i} className="rounded-lg border border-[#24242E] bg-[#141419] p-3">
                          <p className="flex flex-wrap items-baseline gap-x-2 text-xs font-semibold text-[#ECEAE4]">
                            {entry.name || `Entry ${i + 1}`}
                            <span className="text-[11px] font-normal text-[#D99B3E]">
                              {entry.constant ? 'Always on' : entry.keys.length ? entry.keys.join(', ') : 'No keys'}
                            </span>
                          </p>
                          {entry.content && (
                            <p className="mt-1.5 text-xs leading-relaxed whitespace-pre-wrap break-words text-[#DAD6CB]">
                              {entry.content}
                            </p>
                          )}
                        </li>
                      ))}
                      {detail.lorebookTotal > detail.lorebook.length && (
                        <p className="text-[11px] text-[#706D64]">
                          Showing {detail.lorebook.length} of {detail.lorebookTotal}. Import the card to get them all.
                        </p>
                      )}
                    </ul>
                  ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
