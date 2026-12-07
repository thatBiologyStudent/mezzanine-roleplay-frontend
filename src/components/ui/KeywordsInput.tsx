import { useEffect, useState } from 'react';

/**
 * Comma-separated trigger words for an NPC or location. Saved when the field is left, so typing
 * a comma does not jump around. `automatic` lists the words that trigger anyway (name parts).
 */
export function KeywordsInput({
  value,
  automatic,
  onChange,
}: {
  value: string[] | undefined;
  automatic: string[];
  onChange: (keywords: string[]) => void;
}) {
  const joined = (value ?? []).join(', ');
  const [text, setText] = useState(joined);
  useEffect(() => setText(joined), [joined]);
  const commit = () => {
    const seen = new Set<string>();
    const next = text
      .split(',')
      .map((k) => k.trim())
      .filter((k) => k && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase()));
    if (next.join(', ') !== joined) onChange(next);
    else setText(joined);
  };
  const auto = [...new Set(automatic.map((a) => a.trim()).filter(Boolean))];
  return (
    <div className="space-y-1">
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        placeholder="Keywords, comma-separated (e.g. bar, the pub)"
        className="w-full rounded-md border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-[11px] text-[#ECEAE4]"
      />
      <p className="text-[10.5px] leading-snug text-[#706D64]">
        Full entry goes into the prompt when one of these comes up in recent messages
        {auto.length > 0 ? `, as do: ${auto.join(', ')}` : ''}. Otherwise only the first sentence is sent.
      </p>
    </div>
  );
}
