import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { ChatMessage } from '../../types';
import { estimateTokens } from '../../services/llm/logic';
import { getSentPrompt, sentPromptText } from '../../services/llm/promptLog';
import { promptBreakdown, type BreakdownRow } from '../../services/llm/tokenBreakdown';
import { copyText } from '../../services/platform/clipboard';

const GROUP_COLOR: Record<BreakdownRow['group'], string> = {
  prompt: 'bg-[#D99B3E]',
  history: 'bg-[#6F8FB8]',
  after: 'bg-[#B9AEE6]',
};

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <div className="h-1.5 w-full rounded-full bg-[#1E1E26]">
      <div className={`h-1.5 rounded-full ${color}`} style={{ width: `${max > 0 ? Math.max(1.5, (value / max) * 100) : 0}%` }} />
    </div>
  );
}

const fmt = (n: number) => n.toLocaleString();

/** Where a message's tokens went: the prompt behind a reply, section by section, and the output. */
export function TokenBreakdownDialog({ message, onClose }: { message: ChatMessage; onClose: () => void }) {
  const [showPrompt, setShowPrompt] = useState(false);
  const [copied, setCopied] = useState('');
  const sent = message.role === 'assistant' ? getSentPrompt(message.id) : undefined;
  const rows = sent ? promptBreakdown(sent.messages) : [];
  const promptTotal = rows.reduce((sum, r) => sum + r.tokens, 0);
  const max = Math.max(1, ...rows.map((r) => r.tokens));
  const usage = message.usage;
  const replyTokens = estimateTokens(message.content);
  const thinkingTokens = estimateTokens(message.reasoning ?? '');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="token-breakdown-title"
      className="modal-safe fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-3 sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="flex max-h-[min(88vh,100%)] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[#282832] bg-[#121216] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#23232B] px-5 py-3.5">
          <div>
            <h2 id="token-breakdown-title" className="font-display text-base font-semibold text-[#ECEAE4]">
              Token breakdown
            </h2>
            <p className="text-[11px] text-[#9C988D]">
              {sent ? `${sent.model} · ${new Date(sent.sentAt).toLocaleString()}` : message.role === 'user' ? 'Your message' : 'This reply'}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-[#9C988D] hover:text-[#ECEAE4]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {usage && (
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-[#262630] bg-[#15151B] p-2.5">
                <div className="text-[10px] tracking-wide text-[#8F8C84] uppercase">Prompt (provider count)</div>
                <div className="text-base font-semibold text-[#ECEAE4] tabular-nums">{fmt(usage.prompt_tokens)}</div>
                {usage.cached_tokens ? <div className="text-[10px] text-[#8FB59A]">{fmt(usage.cached_tokens)} cached</div> : null}
              </div>
              <div className="rounded-lg border border-[#262630] bg-[#15151B] p-2.5">
                <div className="text-[10px] tracking-wide text-[#8F8C84] uppercase">Output (provider count)</div>
                <div className="text-base font-semibold text-[#ECEAE4] tabular-nums">{fmt(usage.completion_tokens)}</div>
                {usage.reasoning_tokens ? <div className="text-[10px] text-[#9C988D]">{fmt(usage.reasoning_tokens)} thinking</div> : null}
              </div>
            </div>
          )}

          {rows.length > 0 && (
            <section>
              <div className="mb-1.5 flex items-baseline justify-between">
                <h3 className="font-semibold text-[#ECEAE4]">Prompt</h3>
                <span className="text-[#9C988D] tabular-nums">≈ {fmt(promptTotal)} tokens</span>
              </div>
              <ul className="space-y-1.5">
                {rows.map((r, i) => (
                  <li key={i}>
                    <div className="flex justify-between gap-3 text-[#CFCBC0]">
                      <span className="truncate">{r.label}</span>
                      <span className="shrink-0 text-[#9C988D] tabular-nums">
                        {fmt(r.tokens)} · {Math.round((r.tokens / Math.max(1, promptTotal)) * 100)}%
                      </span>
                    </div>
                    <Bar value={r.tokens} max={max} color={GROUP_COLOR[r.group]} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="mb-1.5 font-semibold text-[#ECEAE4]">{message.role === 'user' ? 'Message' : 'Output'}</h3>
            <div className="flex justify-between text-[#CFCBC0]">
              <span>{message.role === 'user' ? 'Text' : 'Reply text'}</span>
              <span className="text-[#9C988D] tabular-nums">≈ {fmt(replyTokens)}</span>
            </div>
            {thinkingTokens > 0 && (
              <div className="flex justify-between text-[#CFCBC0]">
                <span>Thinking</span>
                <span className="text-[#9C988D] tabular-nums">≈ {fmt(thinkingTokens)}</span>
              </div>
            )}
          </section>

          <p className="text-[11px] leading-relaxed text-[#706D64]">
            ≈ figures are estimates (about 3.8 characters per token).
            {usage ? ' Provider counts are exact.' : ''}
            {message.role === 'assistant' && !sent
              ? ' The full prompt is kept for the last 12 replies on this device only, so this one has no prompt breakdown.'
              : ''}
          </p>

          {sent && (
            <div className="space-y-2">
              <div className="flex gap-3">
                <button type="button" onClick={() => setShowPrompt((v) => !v)} className="text-[11px] text-[#D99B3E] hover:underline">
                  {showPrompt ? 'Hide full prompt' : 'Show full prompt'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setCopied((await copyText(sentPromptText(sent))) ? 'Copied' : 'Copy failed');
                    setTimeout(() => setCopied(''), 2000);
                  }}
                  className="text-[11px] text-[#9C988D] hover:text-[#ECEAE4]"
                >
                  {copied || 'Copy full prompt'}
                </button>
              </div>
              {showPrompt && (
                <pre className="max-h-80 overflow-auto rounded-lg border border-[#24242D] bg-[#0C0C0F] p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[#CFCBC0]">
                  {sentPromptText(sent)}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
