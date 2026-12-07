import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

interface ModelComboboxProps {
  value: string;
  onChange: (value: string) => void;
  /** Model IDs to offer (e.g. from a provider fetch). Free text is always allowed. */
  options: string[];
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * Text input with a searchable dropdown of known model IDs. Replaces <datalist>, which
 * Android WebView does not show.
 */
export function ModelCombobox({ value, onChange, options, placeholder, ariaLabel, className }: ModelComboboxProps) {
  const [open, setOpen] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const visible = useMemo(() => {
    const q = filtering ? value.trim().toLowerCase() : '';
    return (q ? options.filter((o) => o.toLowerCase().includes(q)) : options).slice(0, 400);
  }, [options, value, filtering]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const hasOptions = options.length > 0;

  return (
    <div ref={wrapRef} className="relative mt-1">
      <div className="flex">
        <input
          type="text"
          value={value}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={ariaLabel}
          placeholder={placeholder}
          onChange={(e) => {
            onChange(e.target.value);
            setFiltering(true);
            if (hasOptions) setOpen(true);
          }}
          className={
            className ??
            `w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-2 font-mono text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none ${
              hasOptions ? 'rounded-r-none' : ''
            }`
          }
        />
        {hasOptions && (
          <button
            type="button"
            aria-label={`Show ${options.length} models`}
            onClick={() => {
              setFiltering(false);
              setOpen((o) => !o);
            }}
            className="flex shrink-0 items-center gap-1 rounded-r-lg border border-l-0 border-[#2A2A34] bg-[#16161C] px-2.5 text-[11px] text-[#CFCBC0] hover:bg-[#1F1F27]"
          >
            {options.length}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
      {open && hasOptions && (
        <ul
          id={listId}
          role="listbox"
          className="absolute right-0 left-0 z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border border-[#2C2C36] bg-[#141419] py-1 shadow-2xl"
        >
          {visible.length === 0 ? (
            <li className="px-3 py-2 text-[11px] text-[#706D64]">No match. The typed ID is used as-is.</li>
          ) : (
            visible.map((opt) => (
              <li key={opt} role="option" aria-selected={opt === value}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(opt);
                    setOpen(false);
                    setFiltering(false);
                  }}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-[11px] hover:bg-[#1F1F27] ${
                    opt === value ? 'text-[#D99B3E]' : 'text-[#CFCBC0]'
                  }`}
                >
                  <span className="min-w-0 flex-1 break-all">{opt}</span>
                  {opt === value && <Check className="h-3 w-3 shrink-0" />}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
