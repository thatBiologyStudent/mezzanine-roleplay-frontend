import React from 'react';

/** Colour sets for the message styles: dark page, paper (journal, letters), terminal, radio. */
export type ProseTone = 'default' | 'paper' | 'terminal' | 'radio';

interface ToneColors {
  action: string;
  thought: string;
  speech: string;
  strong: string;
  quoteBorder: string;
}

const TONES: Record<ProseTone, ToneColors> = {
  default: { action: '#E6E3DA', thought: '#8F8C84', speech: '#EE9A4D', strong: '#F4F2EC', quoteBorder: '#3A3A46' },
  paper: { action: '#2B2418', thought: '#6B5E48', speech: '#7A2E1D', strong: '#140F08', quoteBorder: '#B9A988' },
  terminal: { action: '#7CE38B', thought: '#4C9A58', speech: '#C3F7CA', strong: '#E4FFE8', quoteBorder: '#2F5F37' },
  radio: { action: '#E8C27A', thought: '#A98A52', speech: '#FFE0A3', strong: '#FFF1D2', quoteBorder: '#6B5530' },
};

interface ProseRendererProps {
  content: string;
  isStreaming?: boolean;
  tone?: ProseTone;
}

export function ProseRenderer({ content, isStreaming, tone = 'default' }: ProseRendererProps) {
  const blocks = splitCodeBlocks(content);
  const colors = TONES[tone];
  const renderInlineTokens = (text: string) => renderTokens(text, colors);

  return (
    <div className="space-y-3 text-[15px] leading-[1.72]" style={{ color: colors.action }}>
      {blocks.map((block, idx) => {
        if (block.type === 'code' && !block.lang) {
          // Roleplay models wrap thoughts or asides in bare ``` fences: show them as thoughts,
          // not as a scrolling code box.
          return (
            <p
              key={idx}
              data-prose="thought"
              className="whitespace-pre-wrap break-words italic"
              style={{ color: colors.thought }}
            >
              {block.text.trim()}
            </p>
          );
        }
        if (block.type === 'code') {
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-lg border border-[#282832] bg-[#0D0D11] p-3 font-mono text-xs leading-relaxed text-[#CFCBC0]"
            >
              <code>{block.text}</code>
            </pre>
          );
        }

        const paragraphs = block.text
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean);

        return (
          <React.Fragment key={idx}>
            {paragraphs.map((para, pIdx) => {
              const caret = isStreaming && idx === blocks.length - 1 && pIdx === paragraphs.length - 1 && (
                <span aria-hidden="true" className="ml-1 inline-block h-4 w-1.5 align-middle bg-[#D99B3E]" />
              );
              const runs = splitQuoteRuns(para);
              if (runs.length === 1 && !runs[0].quote) {
                return (
                  <p key={pIdx} className="whitespace-pre-wrap break-words">
                    {renderInlineTokens(para)}
                    {caret}
                  </p>
                );
              }
              return (
                <div key={pIdx} className="space-y-1">
                  {runs.map((run, rIdx) =>
                    run.quote ? (
                      <blockquote
                        key={rIdx}
                        className="whitespace-pre-wrap break-words border-l-2 pl-3"
                        style={{ borderColor: colors.quoteBorder }}
                      >
                        {renderInlineTokens(run.text)}
                        {rIdx === runs.length - 1 && caret}
                      </blockquote>
                    ) : (
                      <p key={rIdx} className="whitespace-pre-wrap break-words">
                        {renderInlineTokens(run.text)}
                        {rIdx === runs.length - 1 && caret}
                      </p>
                    )
                  )}
                </div>
              );
            })}
          </React.Fragment>
        );
      })}
      {!content && isStreaming && (
        <p className="text-sm italic text-[#9C988D]">Composing response…</p>
      )}
    </div>
  );
}

export function splitCodeBlocks(text: string): Array<{ type: 'text' | 'code'; text: string; lang?: string }> {
  const parts: Array<{ type: 'text' | 'code'; text: string; lang?: string }> = [];
  // A language name ("```js") only counts when the line ends right after it; otherwise
  // "```I can do this all night```" would lose its first word.
  const regex = /```(?:([\w-]*)\n)?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', text: text.slice(lastIndex, match.index) });
    }
    parts.push({ type: 'code', text: match[2], ...(match[1] ? { lang: match[1] } : {}) });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return parts;
}


/** Group a paragraph's lines into quoted (`> `) and plain runs, in order. */
export function splitQuoteRuns(text: string): Array<{ quote: boolean; text: string }> {
  const runs: Array<{ quote: boolean; text: string }> = [];
  for (const line of text.split('\n')) {
    const m = /^\s*>\s?(.*)$/.exec(line);
    const quote = m !== null;
    const content = m ? m[1] : line;
    const last = runs[runs.length - 1];
    if (last && last.quote === quote) last.text += `\n${content}`;
    else runs.push({ quote, text: content });
  }
  return runs;
}

/** Roleplay text colours: plain text = action, *asterisks* = thoughts, "quotes" = speech. */
export const PROSE_COLORS = {
  action: '#E6E3DA',
  thought: '#8F8C84',
  speech: '#EE9A4D',
};

const TOKEN_REGEX = /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|"[^"\n]+"|\u201C[^\u201D\n]+\u201D)/g;

function renderTokens(text: string, colors: ToneColors): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;
  TOKEN_REGEX.lastIndex = 0;

  while ((match = TOKEN_REGEX.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('***') && token.endsWith('***') && token.length > 6) {
      nodes.push(
        <strong key={keyIdx++} className="font-semibold italic" style={{ color: colors.strong }}>
          {token.slice(3, -3)}
        </strong>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={keyIdx++} className="font-semibold" style={{ color: colors.strong }}>
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={keyIdx++} data-prose="thought" className="italic" style={{ color: colors.thought }}>
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      // In roleplay, `backticks` are a model's stand-in for italics, not code.
      nodes.push(
        <em key={keyIdx++} data-prose="thought" className="italic" style={{ color: colors.thought }}>
          {token.slice(1, -1)}
        </em>
      );
    } else {
      nodes.push(
        <span key={keyIdx++} data-prose="speech" style={{ color: colors.speech }}>
          {token}
        </span>
      );
    }
    lastIndex = TOKEN_REGEX.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}
