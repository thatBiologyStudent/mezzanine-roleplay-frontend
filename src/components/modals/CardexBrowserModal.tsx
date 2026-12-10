import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Download, Info, Loader2, Search, X } from 'lucide-react';
import { CardexCardDetailView } from './CardexCardDetailView';
import { isTouchPrimary } from '../../utils/device';
import {
  CARDEX_SOURCES,
  cardexAbsolute,
  downloadCardexCard,
  searchCardex,
  type CardexItem,
  type CardexSearchParams,
} from '../../services/cardex';
import { useToast } from '../ui/ToastProvider';

interface CardexBrowserModalProps {
  /** Allow NSFW results (follows Spicy Mode by default). */
  allowNsfw: boolean;
  /** Imports the downloaded file; resolves to the imported card name. */
  onImportFile: (file: File, cover?: Blob) => Promise<string>;
  onClose: () => void;
}

export function CardexBrowserModal({ allowNsfw, onImportFile, onClose }: CardexBrowserModalProps) {
  const { notify } = useToast();
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState<CardexSearchParams>({
    q: '',
    nsfw: 'exclude',
    sort: 'popular',
    tags: [],
  });
  const [nsfw, setNsfw] = useState<CardexSearchParams['nsfw']>('exclude');
  const [sort, setSort] = useState<CardexSearchParams['sort']>('popular');
  const [source, setSource] = useState('');
  const [tagsInput, setTagsInput] = useState('');

  const [items, setItems] = useState<CardexItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [detailItem, setDetailItem] = useState<CardexItem | null>(null);
  const requestId = useRef(0);

  const runSearch = useCallback(
    async (params: CardexSearchParams, append: boolean) => {
      const id = ++requestId.current;
      setLoading(true);
      setError(null);
      if (!append) {
        setItems([]);
        setHasMore(false);
      }
      try {
        const res = await searchCardex(params);
        if (id !== requestId.current) return;
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } catch (err) {
        if (id !== requestId.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void runSearch(submitted, false);
  }, [submitted, runSearch]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    setSubmitted({
      q: query,
      nsfw,
      sort,
      source: source || undefined,
      tags: tagsInput
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    });
  };

  const handleImport = async (item: CardexItem) => {
    setImporting(item.version);
    try {
      const { file, cover } = await downloadCardexCard(item);
      const name = await onImportFile(file, cover);
      setImported((prev) => new Set(prev).add(item.version));
      notify({ type: 'success', title: `Imported "${name}" from cardex` });
    } catch (err) {
      notify({
        type: 'error',
        title: `Could not import "${item.name}"`,
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImporting(null);
    }
  };

  const selectCls =
    'rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cardex-title"
      className="modal-safe fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-xs sm:p-6"
    >
      <div className="flex h-full max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-[#23232B] px-5 py-3.5">
          <div>
            <h2 id="cardex-title" className="font-display text-lg font-semibold text-[#ECEAE4]">
              Browse cardex
            </h2>
            <p className="text-xs text-[#9C988D]">
              Search millions of archived character cards and import them in one click. Data from{' '}
              <a href="https://cardex.zip/" target="_blank" rel="noreferrer" className="text-[#D99B3E] hover:underline">
                cardex.zip
              </a>
              .
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cardex browser"
            className="rounded-lg p-2 text-[#9C988D] hover:bg-white/5 hover:text-[#ECEAE4]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          hidden={detailItem !== null}
          className="space-y-2 border-b border-[#23232B] bg-[#0F0F13] px-5 py-3">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#706D64]" />
              <input
                type="search"
                autoFocus={!isTouchPrimary()}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search names, descriptions, creators…"
                aria-label="Search cardex"
                className="w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] py-2 pr-3 pl-9 text-sm text-[#ECEAE4] placeholder-[#6B6860] focus:border-[#D99B3E] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-[#D99B3E] px-4 text-xs font-semibold text-[#0B0B0D] hover:bg-[#E5AB52]"
            >
              Search
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={sort} onChange={(e) => setSort(e.target.value as CardexSearchParams['sort'])} aria-label="Sort" className={selectCls}>
              <option value="popular">Most popular</option>
              <option value="relevance">Best match</option>
              <option value="newest">Newest</option>
            </select>
            <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source site" className={selectCls}>
              <option value="">All sources</option>
              {CARDEX_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              value={nsfw}
              onChange={(e) => setNsfw(e.target.value as CardexSearchParams['nsfw'])}
              aria-label="NSFW filter"
              className={selectCls}
            >
              <option value="exclude">SFW only</option>
              {allowNsfw && <option value="include">Include NSFW</option>}
              {allowNsfw && <option value="only">NSFW only</option>}
            </select>
            <input
              type="text"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder="Tags, comma-separated (e.g. fantasy, female)"
              aria-label="Required tags"
              className={`${selectCls} min-w-[220px] flex-1`}
            />
            {!allowNsfw && (
              <span className="text-[11px] text-[#706D64]">NSFW results unlock with Spicy Mode.</span>
            )}
          </div>
        </form>

        <div className="relative min-h-0 flex-1">
        <div className="h-full overflow-y-auto px-5 py-4">
          {error && (
            <div className="mb-3 rounded-lg border border-[#3B2228] bg-[#1A1215] p-3 text-xs text-[#F4B8C0]">
              {error}
              <button
                type="button"
                onClick={() => void runSearch(submitted, false)}
                className="ml-2 rounded border border-[#5A3038] px-2 py-0.5 font-semibold text-[#F4B8C0] hover:bg-[#2A1A1F]"
              >
                Retry
              </button>
            </div>
          )}
          {!loading && !error && items.length === 0 && (
            <p className="py-10 text-center text-xs text-[#9C988D]">No cards found.</p>
          )}
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item) => {
              const thumb = cardexAbsolute(item.thumbnail_url);
              const done = imported.has(item.version);
              return (
                <li key={item.version} className="flex gap-3 rounded-lg border border-[#24242E] bg-[#141419] p-3">
                  <button
                    type="button"
                    onClick={() => setDetailItem(item)}
                    aria-label={`View details for ${item.name}`}
                    className="h-28 w-20 shrink-0 overflow-hidden rounded-md border border-[#2B2B35] bg-[#0E0E12] hover:border-[#D99B3E]"
                  >
                    {thumb && (
                      <img
                        src={thumb}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className={`h-full w-full object-cover ${item.nsfw && !allowNsfw ? 'blur-md' : ''}`}
                      />
                    )}
                  </button>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setDetailItem(item)}
                        className="line-clamp-2 text-left text-sm font-semibold text-[#ECEAE4] hover:text-[#D99B3E]"
                      >
                        {item.name}
                      </button>
                      {item.nsfw && (
                        <span className="shrink-0 rounded bg-[#28161A] px-1 py-px text-[9px] font-semibold text-[#F2B8C0]">
                          NSFW
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[#9C988D]">
                      {item.creator?.name ? `by ${item.creator.name}` : 'unknown creator'}
                      {item.creator?.source ? ` · ${item.creator.source}` : ''}
                      {item.token_count ? ` · ${item.token_count.toLocaleString()} tok` : ''}
                    </p>
                    <p className="mt-1 line-clamp-3 text-[11px] leading-relaxed text-[#CFCBC0]">{item.tagline}</p>
                    {item.tags.length > 0 && (
                      <p className="mt-1 truncate text-[10px] text-[#706D64]">{item.tags.slice(0, 6).join(' · ')}</p>
                    )}
                    <div className="mt-auto flex items-center gap-2 pt-2">
                      <button
                        type="button"
                        disabled={importing !== null || done}
                        onClick={() => handleImport(item)}
                        className="inline-flex items-center gap-1 rounded-md bg-[#D99B3E] px-2.5 py-1 text-[11px] font-semibold text-[#0B0B0D] hover:bg-[#E5AB52] disabled:opacity-60"
                      >
                        {importing === item.version ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : done ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        {importing === item.version ? 'Downloading…' : done ? 'Imported' : 'Import'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDetailItem(item)}
                        className="inline-flex items-center gap-1 text-[11px] text-[#9C988D] hover:text-[#ECEAE4]"
                      >
                        <Info className="h-3 w-3" />
                        Details
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-center py-4">
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin text-[#D99B3E]" aria-label="Loading" />
            ) : (
              hasMore && (
                <button
                  type="button"
                  onClick={() => void runSearch({ ...submitted, cursor }, true)}
                  className="rounded-lg border border-[#2C2C36] bg-[#18181F] px-4 py-2 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C]"
                >
                  Load more
                </button>
              )
            )}
          </div>
        </div>
        {detailItem && (
          <CardexCardDetailView
            item={detailItem}
            allowNsfw={allowNsfw}
            importing={importing === detailItem.version}
            imported={imported.has(detailItem.version)}
            importDisabled={importing !== null}
            onImport={() => void handleImport(detailItem)}
            onBack={() => setDetailItem(null)}
          />
        )}
        </div>
      </div>
    </div>
  );
}
