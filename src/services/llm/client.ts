import type { CardType, SamplingParams, StoryCard } from '../../types';
import { platformFetch, readHttpErrorDetail } from '../platform/http';
import { splitSpeakerSegments, type OpenAIMessage } from './logic';

export function trimTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function buildHeaders(apiKey: string, baseUrl: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  if (baseUrl.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = typeof window !== 'undefined' ? window.location.origin : 'https://foliorp.local';
    headers['X-Title'] = 'Mezzanine';
  }
  return headers;
}

export interface ModelCatalogEntry {
  id: string;
  context_length?: number;
  max_output_tokens?: number;
  /** Only known when the provider lists supported parameters (OpenRouter and alikes). */
  supports_reasoning?: boolean;
}

function positiveInt(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

/** Fetch a provider's model list, keeping context/output limits when the provider reports them. */
export async function fetchModelCatalog(baseUrl: string, apiKey: string): Promise<ModelCatalogEntry[]> {
  const cleanBase = trimTrailingSlash(baseUrl);
  if (!cleanBase) {
    throw new Error('Base URL is required before fetching models.');
  }
  const url = `${cleanBase}/models`;
  const headers = buildHeaders(apiKey, cleanBase);
  const host = hostOf(cleanBase);
  if (host === 'api.anthropic.com' && apiKey.trim()) {
    // Anthropic's OpenAI-compatible endpoint takes Bearer for chat, but /models wants
    // these headers too (the preset is not passed here, so detect by host).
    headers['x-api-key'] = apiKey.trim();
    headers['anthropic-version'] = '2023-06-01';
  }
  const res = await platformFetch(url, {
    method: 'GET',
    headers,
    timeoutMs: 20000,
  });

  if (!res.ok) {
    const detail = await readHttpErrorDetail(res);
    throw new Error(`Failed to fetch models (${res.status}): ${detail}`);
  }

  type RawModel = {
    id?: string;
    name?: string;
    context_length?: unknown;
    context_window?: unknown;
    max_context_length?: unknown;
    max_output_tokens?: unknown;
    max_completion_tokens?: unknown;
    top_provider?: { context_length?: unknown; max_completion_tokens?: unknown };
    supported_parameters?: unknown;
  };
  const json = (await res.json()) as { data?: RawModel[]; models?: RawModel[] };
  const list = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];

  const byId = new Map<string, ModelCatalogEntry>();
  for (const item of list) {
    let id = item.id || item.name || '';
    // Gemini's OpenAI-compatible /models returns ids prefixed with "models/"; the chat
    // endpoint wants the bare model name.
    if (host === 'generativelanguage.googleapis.com' && id.startsWith('models/')) {
      id = id.slice('models/'.length);
    }
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      id,
      context_length: positiveInt(
        item.context_length ?? item.context_window ?? item.max_context_length ?? item.top_provider?.context_length
      ),
      max_output_tokens: positiveInt(
        item.max_output_tokens ?? item.max_completion_tokens ?? item.top_provider?.max_completion_tokens
      ),
      ...(Array.isArray(item.supported_parameters)
        ? {
            supports_reasoning: item.supported_parameters.some(
              (p) => p === 'reasoning' || p === 'reasoning_effort' || p === 'include_reasoning'
            ),
          }
        : {}),
    });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export async function fetchAvailableModels(baseUrl: string, apiKey: string): Promise<string[]> {
  return (await fetchModelCatalog(baseUrl, apiKey)).map((m) => m.id);
}

export interface StreamCompletionOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: OpenAIMessage[];
  sampling: SamplingParams;
  /** The model rejects sampling controls (temperature, top_p, penalties…): send none of them. */
  omitSampling?: boolean;
  signal?: AbortSignal;
  onToken: (delta: string, fullText: string) => void;
  /** The model's thinking so far (reasoning fields or a leading <think> block). */
  onReasoning?: (fullReasoning: string) => void;
  /** Token counts the provider reported for this request (not every provider sends them). */
  onUsage?: (usage: TokenUsage) => void;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens?: number;
  cached_tokens?: number;
}

/** Reads an OpenAI-style `usage` object; null when it has no counts. */
export function readUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const u = raw as {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    completion_tokens_details?: { reasoning_tokens?: unknown } | null;
    prompt_tokens_details?: { cached_tokens?: unknown } | null;
  };
  if (typeof u.prompt_tokens !== 'number' || typeof u.completion_tokens !== 'number') return null;
  const reasoning = u.completion_tokens_details?.reasoning_tokens;
  const cached = u.prompt_tokens_details?.cached_tokens;
  return {
    prompt_tokens: u.prompt_tokens,
    completion_tokens: u.completion_tokens,
    ...(typeof reasoning === 'number' && reasoning > 0 ? { reasoning_tokens: reasoning } : {}),
    ...(typeof cached === 'number' && cached > 0 ? { cached_tokens: cached } : {}),
  };
}

/** Request fields for a reasoning effort: OpenRouter's `reasoning` object, else `reasoning_effort`. */
export function reasoningBody(baseUrl: string, effort: SamplingParams['reasoning_effort']): Record<string, unknown> {
  if (!effort) return {};
  if (/openrouter\.ai/i.test(baseUrl)) {
    return { reasoning: effort === 'none' ? { enabled: false } : { effort } };
  }
  return { reasoning_effort: effort };
}

/**
 * Split streamed content into thinking and answer: a leading <think>…</think> block is thinking;
 * an unclosed one means the model is still thinking.
 */
export function splitThinking(text: string): { reasoning: string; content: string } {
  const m = /^\s*<think>([\s\S]*?)(<\/think>|$)/i.exec(text);
  if (!m) return { reasoning: '', content: text };
  return { reasoning: m[1].trim(), content: m[2] ? text.slice(m[0].length).replace(/^\s+/, '') : '' };
}

export async function streamChatCompletion(options: StreamCompletionOptions): Promise<string> {
  const { baseUrl, apiKey, model, messages, sampling, omitSampling, signal, onToken, onReasoning, onUsage } = options;
  const cleanBase = trimTrailingSlash(baseUrl);
  if (!cleanBase) throw new Error('Provider Base URL is not configured.');
  if (!model.trim()) throw new Error('No model selected. Configure a model in Settings.');

  const url = `${cleanBase}/chat/completions`;
  const body: Record<string, unknown> = {
    model: model.trim(),
    messages,
    stream: true,
    // max_tokens and stream_options stay: they are request shaping, not sampling controls.
    ...(omitSampling
      ? {}
      : {
          temperature: sampling.temperature,
          top_p: sampling.top_p,
          presence_penalty: sampling.presence_penalty,
          frequency_penalty: sampling.frequency_penalty,
        }),
    max_tokens: sampling.max_tokens,
    ...reasoningBody(cleanBase, omitSampling ? undefined : sampling.reasoning_effort),
    // OpenAI only reports token counts in a stream when asked; OpenRouter always does.
    ...(/api\.openai\.com/i.test(cleanBase) ? { stream_options: { include_usage: true } } : {}),
  };

  if (!omitSampling && sampling.min_p > 0) {
    body.min_p = sampling.min_p;
  }

  const res = await platformFetch(url, {
    method: 'POST',
    headers: buildHeaders(apiKey, cleanBase),
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const detail = await readHttpErrorDetail(res);
    throw new Error(`LLM request failed (${res.status}): ${detail}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.body || contentType.includes('application/json')) {
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; reasoning_content?: string; reasoning?: string }; text?: string }>;
      usage?: unknown;
    };
    const usage = readUsage(data.usage);
    if (usage) onUsage?.(usage);
    const msg = data.choices?.[0]?.message;
    const split = splitThinking(msg?.content ?? data.choices?.[0]?.text ?? '');
    const thinking = [msg?.reasoning_content ?? msg?.reasoning ?? '', split.reasoning].filter(Boolean).join('\n\n');
    if (thinking) onReasoning?.(thinking);
    onToken(split.content, split.content);
    return split.content;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let rawText = '';
  let fullText = '';
  let fieldReasoning = '';
  let tagReasoning = '';
  const reportReasoning = () => {
    const all = [fieldReasoning, tagReasoning].filter(Boolean).join('\n\n');
    if (all) onReasoning?.(all);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') {
        return fullText;
      }
      try {
        const parsed = JSON.parse(payload) as {
          usage?: unknown;
          choices?: Array<{
            delta?: { content?: string; reasoning_content?: string; reasoning?: string };
            message?: { content?: string };
            text?: string;
          }>;
        };
        const usage = readUsage(parsed.usage);
        if (usage) onUsage?.(usage);
        const delta =
          parsed.choices?.[0]?.delta?.content ??
          parsed.choices?.[0]?.text ??
          parsed.choices?.[0]?.message?.content ??
          '';
        const thinkDelta = parsed.choices?.[0]?.delta?.reasoning_content ?? parsed.choices?.[0]?.delta?.reasoning;
        if (typeof thinkDelta === 'string' && thinkDelta) {
          fieldReasoning += thinkDelta;
          reportReasoning();
        }
        if (delta) {
          rawText += delta;
          const split = splitThinking(rawText);
          if (split.reasoning !== tagReasoning) {
            tagReasoning = split.reasoning;
            reportReasoning();
          }
          if (split.content !== fullText) {
            const added = split.content.startsWith(fullText) ? split.content.slice(fullText.length) : split.content;
            fullText = split.content;
            onToken(added, fullText);
          }
        }
      } catch {
        // Ignore partial non-JSON SSE heartbeat frames
      }
    }
  }

  return fullText;
}

export async function completeText(params: Parameters<typeof completeTextWithReason>[0]): Promise<string> {
  const { text, finishReason } = await completeTextWithReason(params);
  lastFinishReason = finishReason;
  return text;
}

/** Like completeText, but returns this call's own finish_reason (safe when calls overlap). */
export async function completeTextWithReason(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: OpenAIMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Long generations (cards, lore batches) need more time than the default. */
  timeoutMs?: number;
  /** Ask reasoning models to think less; dropped and retried if the provider rejects it. */
  reasoningEffort?: SamplingParams['reasoning_effort'];
  /**
   * The model rejects sampling controls (temperature, reasoning effort): send max_tokens
   * only, like streamChatCompletion does with omitSampling.
   */
  omitSampling?: boolean;
}): Promise<{ text: string; finishReason: string | null }> {
  const cleanBase = trimTrailingSlash(params.baseUrl);
  if (!cleanBase) throw new Error('Provider Base URL is not configured.');
  if (!params.model.trim()) throw new Error('No model selected in Settings.');
  const who = `${params.model.trim()} @ ${hostOf(cleanBase)}`;

  const url = `${cleanBase}/chat/completions`;
  const send = (effort: SamplingParams['reasoning_effort']) =>
    platformFetch(url, {
      method: 'POST',
      headers: buildHeaders(params.apiKey, cleanBase),
      body: JSON.stringify({
        model: params.model.trim(),
        messages: params.messages,
        stream: false,
        ...(params.omitSampling ? {} : { temperature: params.temperature ?? 0.5 }),
        max_tokens: params.maxTokens ?? 900,
        ...reasoningBody(cleanBase, params.omitSampling ? undefined : effort),
      }),
      signal: params.signal,
      timeoutMs: params.timeoutMs ?? 90000,
    });
  let res = await send(params.reasoningEffort);
  if (params.reasoningEffort && (res.status === 400 || res.status === 422)) res = await send(undefined);

  if (!res.ok) {
    const detail = await readHttpErrorDetail(res);
    const hint =
      res.status === 401 || res.status === 403
        ? ' Check the API key for this provider (Settings → Providers / Spicy Mode).'
        : '';
    throw new Error(`${who} returned ${res.status}: ${detail}${hint}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string }; text?: string; finish_reason?: string }>;
  };
  const choice = json.choices?.[0];
  const text = stripReasoning(choice?.message?.content ?? choice?.text ?? '');
  return { text, finishReason: choice?.finish_reason ?? null };
}

/** finish_reason of the most recent completeText call ("length" = cut off by the token limit). */
let lastFinishReason: string | null = null;

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Reasoning models may prepend <think>…</think>; it is never part of the answer. */
export function stripReasoning(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
}

/**
 * Close a JSON document that was cut off mid-way: finish an open string, drop a dangling
 * key or comma, and close open arrays/objects. Returns null when nothing can be salvaged.
 */
export function repairTruncatedJson(text: string): string | null {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') {
      stack.pop();
      if (stack.length === 0) return text.slice(0, i + 1);
    }
  }
  if (stack.length === 0) return null;
  let body = (inString ? (escaped ? text.slice(0, -1) : text) + '"' : text).replace(/\s+$/, '');
  // Drop a half-written literal (tr, fals, 12e) unless it is already complete.
  body = body.replace(/([:,[])\s*([A-Za-z0-9.+-]+)$/, (m, p1: string, lit: string) =>
    /^(true|false|null|-?\d+(\.\d+)?)$/.test(lit) ? m : p1
  );
  // A key whose value never arrived: `, "key":` or `{"key":`.
  body = body.replace(/([{,])\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, '$1');
  // In an object, a trailing bare string is a key without its value.
  if (stack[stack.length - 1] === '}') body = body.replace(/([{,])\s*"(?:[^"\\]|\\.)*"\s*$/, '$1');
  body = body.replace(/,\s*$/, '');
  return body + [...stack].reverse().join('');
}

/** Parse JSON from a model reply, salvaging replies that were cut off by the token limit. */
export function parseModelJson<T = unknown>(raw: string): T {
  const block = extractJsonBlock(stripReasoning(raw));
  try {
    return JSON.parse(block) as T;
  } catch (firstErr) {
    // The commonest slip: a trailing comma before } or ] (only outside strings).
    const noTrailingCommas = block.replace(/("(?:[^"\\]|\\.)*")|,\s*([}\]])/g, (m, str: string, close: string) =>
      str ?? close
    );
    if (noTrailingCommas !== block) {
      try {
        return JSON.parse(noTrailingCommas) as T;
      } catch {
        // fall through
      }
    }
    const start = block.search(/[[{]/);
    const repaired = start >= 0 ? repairTruncatedJson(block.slice(start)) : null;
    if (repaired) {
      try {
        return JSON.parse(repaired) as T;
      } catch {
        // fall through
      }
    }
    const cutOff = lastFinishReason === 'length';
    throw new Error(
      cutOff
        ? 'The model ran out of output tokens before finishing. Raise "Max output" for this model in Settings → Models, or pick a model with a larger output limit.'
        : `The model did not return valid JSON (${firstErr instanceof Error ? firstErr.message : String(firstErr)}). Try again or pick a stronger model for this task.`
    );
  }
}

function extractJsonBlock(input: string): string {
  let text = input;
  // Bare JSON first: its strings may hold ``` themselves (quoted card text), which is not a fence.
  const bare = text.trim();
  if (/^[[{]/.test(bare)) {
    try {
      JSON.parse(bare);
      return bare;
    } catch {
      // fall through to fence / brace extraction
    }
  }
  const fenced = text.match(/^\s*```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i) ?? text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const openFence = text.match(/```(?:json)?\s*([\s\S]*)$/i);
  if (openFence) text = openFence[1];
  const startArr = text.indexOf('[');
  const startObj = text.indexOf('{');
  const start =
    startArr >= 0 && (startObj < 0 || startArr < startObj) ? startArr : startObj;
  if (start >= 0) {
    const end = Math.max(text.lastIndexOf(']'), text.lastIndexOf('}'));
    if (end > start) return text.slice(start, end + 1);
  }
  return text.trim();
}

export interface ExtractedMemoryDraft {
  content: string;
  keywords: string[];
}

export async function runMemoryExtraction(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  recentTranscript: string;
  existingMemoriesSummary: string;
  /** The model's configured output cap; raises the floor so thinking models aren't cut off. */
  maxOutputTokens?: number;
}): Promise<ExtractedMemoryDraft[]> {
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.3,
    maxTokens: Math.max(1500, params.maxOutputTokens ?? 0),
    messages: [
      {
        role: 'system',
        content:
          'Extract 1 to 3 concrete, durable story memories (plot facts, relationship shifts, secrets revealed, or inventory/location changes) from the transcript that are NOT already recorded. Return ONLY a JSON array of objects: [{"content": "concise factual memory", "keywords": ["kw1", "kw2", "kw3", "kw4"]}]. Each memory must have 3-5 lowercase trigger keywords that are DISTINCTIVE: proper names, unique items, places, titles. Keywords are 1-2 words that will literally appear in later story text: names, places, objects, or a distinctive word for the topic (e.g. "asleep", "insomnia", "locket"). Never descriptive phrases or summaries ("when he\'s asleep", "bad things happen to men"): they never appear word for word. Never common words (the, and, she, he, said, room, door), and avoid sharing a keyword with another memory. Return [] if nothing significant changed.',
      },
      {
        role: 'user',
        content: `Existing memories:\n${params.existingMemoriesSummary || '(none)'}\n\nRecent transcript:\n${params.recentTranscript}`,
      },
    ],
  });

  const parsed = parseModelJson(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is { content?: unknown; keywords?: unknown } => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      content: typeof item.content === 'string' ? item.content.trim() : '',
      keywords: Array.isArray(item.keywords)
        ? item.keywords
            .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
            .map((k) => k.trim().toLowerCase())
            .slice(0, 6)
        : [],
    }))
    .filter((m) => m.content.length > 0 && m.keywords.length > 0);
}

export interface KeywordFixResult {
  id: string;
  keywords: string[];
}

/**
 * One batched request that re-proposes distinctive trigger keywords for existing memories,
 * so old entries with common-word or shared keywords can be repaired in a single call.
 */
export async function runKeywordFixScan(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  memories: { id: string; content: string }[];
  /** The model's configured output cap; raises the floor so thinking models aren't cut off. */
  maxOutputTokens?: number;
}): Promise<KeywordFixResult[]> {
  if (params.memories.length === 0) return [];
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.3,
    maxTokens: Math.max(2500, params.maxOutputTokens ?? 0),
    messages: [
      {
        role: 'system',
        content:
          'You repair trigger keywords for story memories. For EACH memory below, propose 3-5 lowercase trigger keywords that are DISTINCTIVE: proper names, unique items, places, titles. Never common words (the, and, she, he, said, room, door, hand), and avoid sharing a keyword between two different memories. Keywords are 1-2 words that will literally appear in later story text: names, places, objects, or a distinctive word for the topic (e.g. "asleep", "insomnia", "locket"). Never descriptive phrases or summaries ("when he\'s asleep", "bad things happen to men"): they never appear word for word. Return ONLY a JSON array: [{"id": "<exact id from the list>", "keywords": ["kw1", "kw2", "kw3"]}]. Use the exact ids given, one entry per memory. If a memory is too vague for any distinctive keyword, give it an empty keywords array.',
      },
      {
        role: 'user',
        content: `Memories:\n${params.memories.map((m) => `[${m.id}] ${m.content}`).join('\n')}`,
      },
    ],
  });

  const parsed = parseModelJson(raw);
  if (!Array.isArray(parsed)) return [];
  const validIds = new Set(params.memories.map((m) => m.id));
  return parsed
    .filter((item): item is { id?: unknown; keywords?: unknown } => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id.trim() : '',
      keywords: Array.isArray(item.keywords)
        ? item.keywords
            .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
            .map((k) => k.trim().toLowerCase())
            .slice(0, 6)
        : [],
    }))
    .filter((r) => validIds.has(r.id) && r.keywords.length > 0);
}

/** Default and range of the Story tab's summary length slider, in words. */
export const DEFAULT_SUMMARY_WORDS = 800;
export const SUMMARY_WORDS_MIN = 200;
export const SUMMARY_WORDS_MAX = 3000;

export async function runRollingSummary(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  previousSummary: string;
  recentTranscript: string;
  /** Longest the summary may grow, in words. */
  maxWords?: number;
  /** The model's configured output cap; raises the floor so thinking models aren't cut off. */
  maxOutputTokens?: number;
}): Promise<string> {
  const words = Math.min(SUMMARY_WORDS_MAX, Math.max(SUMMARY_WORDS_MIN, params.maxWords || DEFAULT_SUMMARY_WORDS));
  const { text: summary, finishReason } = await completeTextWithReason({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.35,
    // About 1.4 tokens per word, plus generous room for models that think before answering
    // (their thinking counts against the same limit).
    maxTokens: Math.max(Math.ceil(words * 1.4) + 6000, params.maxOutputTokens ?? 0),
    timeoutMs: 240000,
    messages: [
      {
        role: 'system',
        content: `You keep the "Story So Far" record of an interactive story. Update the previous summary with the new events: keep everything from it that still matters, in the order it happened, and add the new events after it. Keep names, places, relationships and how they changed, promises, secrets, injuries, items, decisions, and open threads. Use short paragraphs, roughly one per scene or day.

Length: at most about ${words} words. While the record fits, keep detail; when it would grow past that, condense the oldest events first and keep recent ones detailed. Never drop an open thread or anything still affecting the story. Output ONLY the updated summary.`,
      },
      {
        role: 'user',
        content: `Previous summary (${countWords(params.previousSummary)} words):\n${params.previousSummary || '(none yet)'}\n\nNew events:\n${params.recentTranscript}\n\nWrite the updated summary in at most ${words} words.`,
      },
    ],
  });
  // A summary cut off by the token limit would replace a complete one: keep the old one instead.
  if (finishReason === 'length') {
    throw new Error('The summary was cut off by the model\'s output limit; the previous summary was kept. Try a model with a larger output limit for summaries.');
  }
  return enforceSummaryLength(summary, words, params, params.maxOutputTokens);
}

export function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

/**
 * The summary's paragraphs, for per-paragraph length budgets. Paragraphs are split on line breaks;
 * one long block is cut into chunks of a few sentences so it can still be budgeted.
 */
export function splitSummaryParagraphs(summary: string): string[] {
  const paras = summary
    .split(/\n\s*\n|\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paras.length > 1) return paras;
  const sentences = splitSentences(summary.trim());
  if (sentences.length <= 1) return paras;
  const chunks: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && countWords(current) + countWords(sentence) > 110) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * A word budget per paragraph that adds up to `target`: the oldest paragraphs are cut hardest,
 * the newest kept closest to their length, and no paragraph is asked to grow.
 */
export function paragraphBudgets(paragraphs: string[], target: number): number[] {
  const counts = paragraphs.map(countWords);
  const n = counts.length;
  if (n === 0) return [];
  // Older (earlier) paragraphs weigh 0.75, the newest 1.25: cut the past harder, but not to nothing.
  const weighted = counts.map((c, i) => c * (n === 1 ? 1 : 0.75 + (0.5 * i) / (n - 1)));
  const scale = target / Math.max(1, weighted.reduce((a, b) => a + b, 0));
  return weighted.map((w, i) => Math.min(counts[i], Math.max(8, Math.floor(w * scale))));
}

/**
 * Last resort when the model still overshoots: drop trailing sentences from the oldest paragraphs
 * (each keeps at least its first sentence), then whole oldest paragraphs, until the summary fits.
 */
export function trimSummaryToWords(summary: string, words: number): string {
  const paras = splitSummaryParagraphs(summary).map(
    (p) => (splitSentences(p).length ? splitSentences(p) : [p])
  );
  const total = () => paras.reduce((sum, sentences) => sum + countWords(sentences.join(' ')), 0);
  for (let i = 0; i < paras.length && total() > words; i++) {
    while (paras[i].length > 1 && total() > words) paras[i].pop();
  }
  while (paras.length > 1 && total() > words) paras.shift();
  return paras.map((sentences) => sentences.join(' ')).join('\n\n');
}

/**
 * Sentences of a text, for cutting by sentence. Unlike a plain split on ". ", it never breaks inside
 * quoted speech ("Mama first. That was the order."), keeps a closing quote with its sentence, and
 * keeps all-caps inscriptions whole (WREN OF THE HOLLOW. KEEPER).
 */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inDouble = false;
  let inSingle = false;
  const isLetter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  const allCapsWord = (w: string) => /^\p{Lu}{2,}$/u.test(w);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const prev = text[i - 1];
    const next = text[i + 1];
    if (c === '“') inDouble = true;
    else if (c === '”') inDouble = false;
    else if (c === '"') inDouble = !inDouble;
    else if (c === "'" || c === '‘' || c === '’') {
      // An apostrophe inside a word (he's, Tam's) is not a quote.
      if (isLetter(prev) && isLetter(next)) continue;
      if (!inSingle && !isLetter(prev) && isLetter(next)) inSingle = true;
      else if (inSingle && !isLetter(next)) inSingle = false;
    }
    if (!/[.!?…]/.test(c)) continue;
    // Take the whole run of end punctuation and any closing quotes/brackets after it.
    let j = i + 1;
    while (j < text.length && /[.!?…]/.test(text[j])) j++;
    while (j < text.length && /["'”’)\]]/.test(text[j])) {
      if (text[j] === '"' || text[j] === '”') inDouble = false;
      if (text[j] === "'" || text[j] === '’') inSingle = false;
      j++;
    }
    if (j < text.length && !/\s/.test(text[j])) continue;
    if (inDouble || inSingle) {
      i = j - 1;
      continue;
    }
    const before = text.slice(start, i).split(/\s+/).pop() ?? '';
    const after = text.slice(j).trimStart().split(/[\s,;:]+/)[0] ?? '';
    if (allCapsWord(before) && allCapsWord(after.replace(/[^\p{L}]/gu, ''))) {
      i = j - 1;
      continue;
    }
    const sentence = text.slice(start, j).trim();
    if (sentence) out.push(sentence);
    start = j;
    i = j - 1;
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** A paragraph's sentences, punctuation kept. */
function sentencesOf(paragraph: string): string[] {
  const sentences = splitSentences(paragraph);
  return sentences.length ? sentences : [paragraph];
}

/**
 * Backstop for paragraphs the model would not shorten: drop trailing sentences from those furthest
 * over their budget first (each keeps its first sentence), then fall back to trimming the oldest part.
 */
export function trimToBudgets(paragraphs: string[], budgets: number[], words: number): string {
  const paras = paragraphs.map(sentencesOf);
  const count = (i: number) => countWords(paras[i].join(' '));
  const total = () => paras.reduce((sum, _, i) => sum + count(i), 0);
  const order = paras.map((_, i) => i).sort((a, b) => count(b) - budgets[b] - (count(a) - budgets[a]));
  for (const i of order) {
    while (total() > words && paras[i].length > 1 && count(i) > budgets[i]) paras[i].pop();
  }
  const joined = paras.map((sentences) => sentences.join(' ')).join('\n\n');
  return countWords(joined) > words ? trimSummaryToWords(joined, words) : joined;
}

/**
 * Models treat a word limit as a suggestion, and summaries creep longer with every update.
 * Over the limit, each paragraph gets a word budget, fixed from the starting text so later passes
 * never squeeze the same paragraph again. Each pass (up to three) sends only the paragraphs still
 * over budget; whatever is still over at the end is trimmed from those paragraphs.
 */
export async function enforceSummaryLength(
  summary: string,
  words: number,
  model: { baseUrl: string; apiKey: string; model: string },
  maxOutputTokens?: number
): Promise<string> {
  const paras = splitSummaryParagraphs(summary.trim());
  const total = () => countWords(paras.join(' '));
  if (total() <= words) return summary.trim();
  // Aim a little under the limit: models overshoot by roughly a tenth.
  const budgets = paragraphBudgets(paras, Math.floor(words * 0.85));
  for (let attempt = 0; attempt < 3 && total() > words; attempt++) {
    const over = paras.map((_, i) => i).filter((i) => countWords(paras[i]) > budgets[i]);
    if (!over.length) break;
    const numbered = over
      .map((i, k) => `[${k + 1}] (${countWords(paras[i])} words → about ${budgets[i]})\n${paras[i]}`)
      .join('\n\n');
    let rewrites: string[] | null = null;
    try {
      const { text, finishReason } = await completeTextWithReason({
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        model: model.model,
        temperature: 0.2,
        maxTokens: Math.max(Math.ceil(words * 1.4) + 6000, maxOutputTokens ?? 0),
        timeoutMs: 240000,
        reasoningEffort: 'low',
        messages: [
          {
            role: 'system',
            content: `You shorten paragraphs of a story summary. Each numbered paragraph shows a target length; rewrite it to roughly that size. Do not count words or draft repeatedly: estimate, write each paragraph once, and move on. Being a little over is fine; the app trims any excess.
When a paragraph cannot keep everything at its target, keep what matters most (names, deaths, open threads, promises, secrets, what still affects the story) and drop the rest: scenery, exact quotes, repetition, feelings already clear, resolved minor details. Terse, note-like sentences are fine. Every paragraph must still tell its own events: never merge, reorder, skip or empty one.

Reply with JSON only: {"paragraphs": ["rewritten paragraph 1", "rewritten paragraph 2", ...]} with exactly ${over.length} entries, in order.`,
          },
          { role: 'user', content: numbered },
        ],
      });
      // A reply that ran out of tokens (often a reasoning model stuck counting) won't do better on retry.
      if (finishReason === 'length') break;
      const parsed = parseModelJson<{ paragraphs?: unknown }>(text);
      // A reply with the wrong number of paragraphs can't be matched back safely: whole events would vanish.
      if (Array.isArray(parsed.paragraphs) && parsed.paragraphs.length === over.length) {
        rewrites = parsed.paragraphs.map((p) => (typeof p === 'string' ? p.trim() : ''));
      }
    } catch {
      // A failed call: stop here, the trim below still guarantees the limit.
      break;
    }
    if (!rewrites) continue;
    over.forEach((i, k) => {
      const next = rewrites![k];
      if (next && countWords(next) < countWords(paras[i])) paras[i] = next;
    });
  }
  if (total() <= words) return paras.join('\n\n');
  // Still over: let the model pick which sentences matter least; the app deletes them, so it can't overshoot.
  const picked = await cutLeastImportantSentences(paras, words, model, maxOutputTokens);
  const result = picked ?? paras.join('\n\n');
  return countWords(result) > words ? trimToBudgets(splitSummaryParagraphs(result), paragraphBudgets(splitSummaryParagraphs(result), Math.floor(words * 0.85)), words) : result;
}

/**
 * Removes the sentences listed in `remove` (1-based, numbered across all paragraphs in order).
 * Every paragraph keeps at least one sentence; unknown numbers are ignored.
 */
export function removeSentences(paragraphs: string[], remove: Iterable<number>): string {
  const drop = new Set(remove);
  let n = 0;
  return paragraphs
    .map((p) => {
      const sentences = sentencesOf(p).map((text) => ({ text, no: ++n }));
      const kept = sentences.filter((x) => !drop.has(x.no));
      return (kept.length ? kept : sentences.slice(0, 1)).map((x) => x.text).join(' ');
    })
    .join('\n\n');
}

/**
 * One utility call: every sentence numbered, the model lists the least important ones adding up to the
 * overshoot. Picking what matters is easy for models even when shortening to a target is not.
 * Returns null when the call fails or the reply can't be used.
 */
async function cutLeastImportantSentences(
  paragraphs: string[],
  words: number,
  model: { baseUrl: string; apiKey: string; model: string },
  maxOutputTokens?: number
): Promise<string | null> {
  const total = countWords(paragraphs.join(' '));
  const need = total - words;
  let n = 0;
  const numbered = paragraphs
    .map((p, i) => `Paragraph ${i + 1}:\n` + sentencesOf(p).map((x) => `S${++n} (${n === 1 ? 'keep' : `${countWords(x)}w`}) ${x}`).join('\n'))
    .join('\n\n');
  try {
    const { text, finishReason } = await completeTextWithReason({
      baseUrl: model.baseUrl,
      apiKey: model.apiKey,
      model: model.model,
      temperature: 0.2,
      // The answer is a short list; the cap only leaves room for some thinking, never a 20k runaway.
      maxTokens: Math.min(8000, Math.max(4000, maxOutputTokens ?? 0)),
      timeoutMs: 180000,
      reasoningEffort: 'low',
      messages: [
        {
          role: 'system',
          content: `You edit the "Story So Far" record of an interactive story. Every sentence is numbered, with its word count. The record is ${total} words and must lose at least ${need} words, so choose which sentences to delete; the app deletes them, you do not rewrite anything.
Delete the least important sentences first: scenery and mood, exact quotes, small talk, repeated information, resolved minor details, and anything already covered by a later sentence or the open-threads list. Keep deaths, who someone is when first met, promises, secrets, debts, injuries, items that still matter, decisions, and anything still affecting the story. S1 opens the story (who, where) and is never deleted. Don't delete a sentence the next kept sentence depends on: if a sentence starts with he, she, they, him or "this", the sentence it refers back to stays. Prefer cutting from older, already-settled events over the newest scene. Pick sentences whose word counts add up to at least ${need}.

Reply with JSON only: {"delete": [sentence numbers]}`,
        },
        { role: 'user', content: numbered },
      ],
    });
    if (finishReason === 'length') return null;
    const parsed = parseModelJson<{ delete?: unknown }>(text);
    if (!Array.isArray(parsed.delete)) return null;
    const ids = parsed.delete
      .map((x) => (typeof x === 'string' ? Number(x.replace(/^S/i, '')) : x))
      // S1 opens the story: never cut, whatever the model says.
      .filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x > 1);
    if (!ids.length) return null;
    return removeSentences(paragraphs, ids);
  } catch {
    return null;
  }
}

export interface CharacterStateUpdate {
  /** New "how they see the user" note per person name (only people whose view changed). */
  relations: Record<string, string>;
  /** Updated progress note for the user's persona, or '' when unchanged. */
  progress: string;
}

/**
 * After a stretch of play: how each person in the scene now sees the user (trust, grudges, debts),
 * and where the user's own story stands in this world. One utility call.
 */
export async function runCharacterStateUpdate(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  userName: string;
  worldName: string;
  people: Array<{ name: string; previous: string }>;
  previousProgress: string;
  recentTranscript: string;
  /** The model's configured output cap; raises the floor so thinking models aren't cut off. */
  maxOutputTokens?: number;
}): Promise<CharacterStateUpdate> {
  const peopleBlock = params.people.length
    ? params.people.map((p) => `- ${p.name}: ${p.previous || '(no impression yet)'}`).join('\n')
    : '(none)';
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.3,
    // Room for thinking models; the notes themselves are short.
    maxTokens: Math.max(4000, params.maxOutputTokens ?? 0),
    timeoutMs: 180000,
    messages: [
      {
        role: 'system',
        content: `You keep private notes for an interactive story about how its characters see ${params.userName}, and about ${params.userName}'s own progress.
For each listed person who interacted with or heard about ${params.userName} in the new events, write their current view of ${params.userName} in at most 2 short sentences: trust or distrust, feelings, grudges, debts, promises, what they know about ${params.userName}. Merge with their previous impression; keep what still holds. Skip people whose view did not change.
Also update ${params.userName}'s progress in "${params.worldName}" in at most 4 short sentences: standing, achievements, possessions or allies gained, current goals. Keep it '' if nothing changed.
Reply with JSON only: {"relations": {"Exact Name": "note"}, "progress": "text or empty"}`,
      },
      {
        role: 'user',
        content: `People and their previous impressions:\n${peopleBlock}\n\nPrevious progress of ${params.userName}:\n${
          params.previousProgress || '(none yet)'
        }\n\nNew events:\n${params.recentTranscript}`,
      },
    ],
  });
  const parsed = parseModelJson<{ relations?: unknown; progress?: unknown }>(raw);
  const relations: Record<string, string> = {};
  if (parsed.relations && typeof parsed.relations === 'object') {
    for (const [name, note] of Object.entries(parsed.relations as Record<string, unknown>)) {
      // A note cut off mid-sentence (output limit) is worse than the previous one: skip it.
      if (typeof note === 'string' && note.trim() && (lastFinishReason !== 'length' || /[.!?"')\]]$/.test(note.trim()))) {
        relations[name] = note.trim();
      }
    }
  }
  return { relations, progress: typeof parsed.progress === 'string' ? parsed.progress.trim() : '' };
}

export interface MaintenanceScanResult {
  memories: ExtractedMemoryDraft[];
  relations: Record<string, string>;
  progress: string;
  summary: string;
}

/**
 * One utility call for everything the per-turn maintenance does: extract plot memories,
 * update how each person sees the user and the user's progress, and roll the story summary
 * forward. Each section is coerced independently, so one broken or missing section costs
 * only itself.
 */
export async function runMaintenanceScan(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  userName: string;
  worldName: string;
  people: Array<{ name: string; previous: string }>;
  existingMemories: string;
  previousProgress: string;
  previousSummary: string;
  recentTranscript: string;
  /** Longest the summary may grow, in words. */
  summaryMaxWords?: number;
  /** The model's configured output cap; raises the floor so thinking models aren't cut off. */
  maxOutputTokens?: number;
}): Promise<MaintenanceScanResult> {
  const words = Math.min(
    SUMMARY_WORDS_MAX,
    Math.max(SUMMARY_WORDS_MIN, params.summaryMaxWords || DEFAULT_SUMMARY_WORDS)
  );
  const peopleBlock = params.people.length
    ? params.people.map((p) => `- ${p.name}: ${p.previous || '(no impression yet)'}`).join('\n')
    : '(none)';
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.3,
    maxTokens: Math.max(Math.ceil(words * 1.4) + 6000, params.maxOutputTokens ?? 0),
    timeoutMs: 240000,
    messages: [
      {
        role: 'system',
        content: `You maintain the record of an interactive story. From the new events below, do four jobs and reply with JSON only, exactly this shape:
{"memories": [{"content": "concise factual memory", "keywords": ["kw1", "kw2", "kw3"]}], "relations": {"Exact Name": "note"}, "progress": "text", "summary": "text"}

1. memories: 1-3 durable story memories (plot facts, relationship shifts, secrets revealed, inventory or location changes) that are NOT already recorded. Each with 3-5 lowercase DISTINCTIVE trigger keywords: proper names, unique items or places, 1-2 words each that will literally appear in later story text. Never descriptive phrases, never common words, and avoid a keyword shared with another memory. [] when nothing significant changed.
2. relations: how each listed person now sees ${params.userName} (trust or distrust, feelings, grudges, debts, promises, what they know) in at most 2 short sentences, merged with their previous impression. Only people whose view changed.
3. progress: ${params.userName}'s standing, achievements, possessions and current goals in "${params.worldName}" in at most 4 short sentences; "" when nothing changed.
4. summary: the updated "Story So Far" record, at most ${words} words. Keep everything that still matters in the order it happened, add the new events, condense the oldest events first when it would grow past that, and never drop an open thread.`,
      },
      {
        role: 'user',
        content: `Existing memories:
${params.existingMemories || '(none)'}

People and their previous impressions of ${params.userName}:
${peopleBlock}

Previous progress of ${params.userName}:
${params.previousProgress || '(none yet)'}

Previous "Story So Far" (${countWords(params.previousSummary)} words; the updated one must stay within ${words} words, so condense older parts as you add):
${params.previousSummary || '(none yet)'}

New events:
${params.recentTranscript}`,
      },
    ],
  });
  const result = coerceMaintenanceScan(parseModelJson<Record<string, unknown>>(raw));
  if (result.summary) result.summary = await enforceSummaryLength(result.summary, words, params, params.maxOutputTokens);
  return result;
}

export function coerceMaintenanceScan(parsed: Record<string, unknown>): MaintenanceScanResult {
  const memories: ExtractedMemoryDraft[] = (Array.isArray(parsed.memories) ? parsed.memories : [])
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      content: typeof item.content === 'string' ? item.content.trim() : '',
      keywords: Array.isArray(item.keywords)
        ? item.keywords
            .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
            .map((k) => k.trim().toLowerCase())
            .slice(0, 6)
        : [],
    }))
    .filter((m) => m.content.length > 0 && m.keywords.length > 0);
  const relations: Record<string, string> = {};
  if (parsed.relations && typeof parsed.relations === 'object') {
    for (const [name, note] of Object.entries(parsed.relations as Record<string, unknown>)) {
      if (typeof note === 'string' && note.trim()) relations[name] = note.trim();
    }
  }
  return {
    memories,
    relations,
    progress: typeof parsed.progress === 'string' ? parsed.progress.trim() : '',
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
  };
}

export interface WizardCardDraft {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  first_message: string;
  /** Other ways to open the story; edited by number in the refine plan. */
  alternate_greetings?: string[];
  /** Per-opening scenarios, aligned by index with alternate_greetings; '' = card's scenario. */
  alternate_greeting_scenarios?: string[];
  mes_example: string;
  system_prompt: string;
  visual_tags: string;
  tags: string[];
  npcs?: Array<{ name: string; short_description: string; visual_tags: string }>;
  locations?: Array<{ name: string; description: string }>;
}

export interface LoreEntryDraft {
  name: string;
  keys: string[];
  content: string;
}

function coerceLoreDrafts(parsed: unknown): LoreEntryDraft[] {
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)
      ? ((parsed as { entries: unknown[] }).entries)
      : [];
  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      name: typeof item.name === 'string' ? item.name.trim() : '',
      keys: Array.isArray(item.keys)
        ? item.keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map((k) => k.trim())
        : [],
      content: typeof item.content === 'string' ? item.content.trim() : '',
    }))
    .filter((e) => e.content.length > 0);
}

/** AI lorebook writer: draft new keyword-triggered entries from a request and optional world context. */
export async function generateLoreEntriesWithAI(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  request: string;
  count: number;
  context: string;
  existingTitles: string[];
  maxOutputTokens?: number;
}): Promise<LoreEntryDraft[]> {
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.8,
    maxTokens: Math.max(400 * Math.max(1, params.count) + 600, Math.min(params.maxOutputTokens ?? 0, 8000)),
    timeoutMs: 180000,
    messages: [
      {
        role: 'system',
        content:
          'You are a meticulous worldbuilding lorebook writer for interactive fiction. Write self-contained lore entries that are injected into an AI narrator\'s context when their trigger keywords appear in the story. Each entry: a short title, 2-6 lowercase trigger keywords (names, aliases, distinctive nouns a player would actually type), and 2-5 dense, factual sentences in present tense with concrete, playable details (no meta commentary, no second person). Never duplicate existing entries. Output ONLY a JSON array: [{"name":"Title","keys":["kw1","kw2"],"content":"..."}]',
      },
      {
        role: 'user',
        content: `Request: ${params.request}\nNumber of entries: ${params.count}\n\nExisting entry titles (do not repeat): ${
          params.existingTitles.join(', ') || '(none)'
        }\n\nWorld / character context:\n${params.context || '(none provided)'}`,
      },
    ],
  });
  return coerceLoreDrafts(parseModelJson(raw));
}

export type LoreAssistAction = 'expand' | 'condense' | 'suggest_keys';

/** AI assist for a single lorebook entry. Returns updated content and/or keys. */
export async function assistLoreEntryWithAI(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  entry: { name?: string; keys: string[]; content: string };
  action: LoreAssistAction;
  context: string;
}): Promise<{ content?: string; keys?: string[] }> {
  const directive: Record<LoreAssistAction, string> = {
    expand:
      'Expand this lore entry with concrete, playable details that stay consistent with the context. 3-6 sentences, present tense, factual. Output ONLY the entry text.',
    condense:
      'Condense this lore entry to its essential facts in 1-3 sentences to save tokens. Output ONLY the entry text.',
    suggest_keys:
      'Suggest 3-6 lowercase trigger keywords (names, aliases, distinctive nouns) for this lore entry. Output ONLY a JSON array of strings.',
  };
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.6,
    maxTokens: 1500,
    messages: [
      { role: 'system', content: directive[params.action] },
      {
        role: 'user',
        content: `Title: ${params.entry.name || '(untitled)'}\nKeys: ${params.entry.keys.join(', ') || '(none)'}\nContent:\n${
          params.entry.content || '(empty)'
        }\n\nContext:\n${params.context || '(none)'}`,
      },
    ],
  });
  if (params.action === 'suggest_keys') {
    const parsed = parseModelJson(raw);
    return {
      keys: Array.isArray(parsed)
        ? parsed.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map((k) => k.trim().toLowerCase())
        : [],
    };
  }
  return { content: raw.trim() };
}

export async function generateCardWithAI(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  cardType: CardType;
  /** What the card should be: a premise, or the wizard chat transcript. */
  brief: string;
  npcCount?: WizardCount;
  locationCount?: WizardCount;
  /** The model's output cap, when known. */
  maxOutputTokens?: number;
}): Promise<WizardCardDraft> {
  const isWorld = params.cardType === 'world';
  const schemaDesc = isWorld
    ? '{"name":"World Name","description":"World premise & atmosphere","personality":"World rules, magic/tech limits, and core lore","scenario":"Opening situation and current tension","first_message":"Immersive opening scene (second person)","mes_example":"","system_prompt":"Narrator/GM style guidance","visual_tags":"comma-separated landscape/aesthetic image tags","tags":["tag1","tag2"],"npcs":[{"name":"NPC Name","short_description":"1-sentence role","visual_tags":"comma-separated appearance tags"}],"locations":[{"name":"Location Name","description":"1-2 sentence description"}]}'
    : '{"name":"Character Name","description":"Physical & background description","personality":"Core traits, voice, motivations","scenario":"Current setting and tension","first_message":"Rich opening greeting addressing {{user}}","mes_example":"<START>\\n{{user}}: ...\\n{{char}}: ...","system_prompt":"Character voice & pacing instructions","visual_tags":"comma-separated appearance tags for portrait generation","tags":["tag1","tag2"]}';

  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.8,
    maxTokens: Math.max(2000, params.maxOutputTokens ?? 6000),
    timeoutMs: 180000,
    messages: [
      {
        role: 'system',
        content: `You are an expert interactive fiction designer. Output ONLY valid JSON matching this exact schema (no markdown fences, no commentary): ${schemaDesc}\nKeep each field focused (description/personality/scenario: one or two paragraphs; first_message: at most four paragraphs).${isWorld ? ` ${countInstruction(params.npcCount, params.locationCount, true)}\nfirst_message: ${WORLD_GREETING_FORMAT}` : ''} Escape line breaks inside strings as \\n.`,
      },
      {
        role: 'user',
        content: `Create a ${isWorld ? 'World / RPG' : 'Character'} card.\n${params.brief}`,
      },
    ],
  });

  const parsed = parseModelJson<Partial<WizardCardDraft>>(raw);
  let firstMessage = parsed.first_message || '';
  if (isWorld && firstMessage) {
    const names = (Array.isArray(parsed.npcs) ? parsed.npcs : []).map((n) => String(n?.name ?? ''));
    firstMessage = (
      await ensureSpeakerSections({
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        text: firstMessage,
        names,
      })
    ).text;
  }
  return {
    name: parsed.name || 'Untitled Creation',
    description: parsed.description || '',
    personality: parsed.personality || '',
    scenario: parsed.scenario || '',
    first_message: firstMessage,
    mes_example: parsed.mes_example || '',
    system_prompt: parsed.system_prompt || '',
    visual_tags: parsed.visual_tags || '',
    tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
    npcs: Array.isArray(parsed.npcs) ? parsed.npcs : [],
    locations: Array.isArray(parsed.locations) ? parsed.locations : [],
  };
}

/** How many NPCs / locations a world gets: 'auto' lets the model judge from the premise. */
export type WizardCount = 'auto' | number;

const NPC_BATCH = 4;
const LOCATION_BATCH = 5;

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function countInstruction(npcs: WizardCount = 'auto', locations: WizardCount = 'auto', quick: boolean): string {
  const part = (count: WizardCount, noun: string, autoRange: string) =>
    count === 'auto' ? `as many ${noun} as the premise needs (${autoRange})` : `exactly ${count} ${noun}`;
  const autoNote =
    npcs === 'auto' || locations === 'auto'
      ? ' Judge the scale: a single town or one-night story needs few, a sprawling realm or long campaign needs more.'
      : '';
  return `Include ${part(npcs, 'NPCs', quick ? '2-6' : '2-12')} and ${part(locations, 'locations', quick ? '2-6' : '2-10')}.${autoNote}`;
}

export interface StagedWizardProgress {
  step: number;
  total: number;
  label: string;
}

type StagedTextField = 'description' | 'personality' | 'scenario' | 'first_message' | 'mes_example' | 'system_prompt';

const CHARACTER_FIELD_SPECS: Array<{ field: StagedTextField; label: string; instruction: string }> = [
  {
    field: 'description',
    label: 'Description',
    instruction:
      "The character's physical appearance, background and history, and their place in the world. 2-4 paragraphs of prose.",
  },
  {
    field: 'personality',
    label: 'Personality',
    instruction:
      'Core traits, manner of speech and voice, motivations, fears, habits and flaws. 2-3 paragraphs of prose.',
  },
  {
    field: 'scenario',
    label: 'Scenario',
    instruction:
      'Where and when the story begins, the situation between {{char}} and {{user}}, and the current tension. 1-2 paragraphs.',
  },
  {
    field: 'first_message',
    label: 'First message',
    instruction:
      "The opening roleplay message, written as {{char}} in vivid prose with dialogue, addressing {{user}}. 3-6 paragraphs. Never write {{user}}'s actions, thoughts or words.",
  },
  {
    field: 'mes_example',
    label: 'Example dialogue',
    instruction:
      'Two or three short example exchanges showing how {{char}} talks and acts. Each starts with a line <START>, followed by lines beginning "{{user}}:" and "{{char}}:".',
  },
  {
    field: 'system_prompt',
    label: 'System prompt',
    instruction:
      'Instructions for the AI narrator playing {{char}}: voice, pacing, prose style and boundaries. 3-6 sentences, written as instructions.',
  },
];

const WORLD_FIELD_SPECS: Array<{ field: StagedTextField; label: string; instruction: string }> = [
  {
    field: 'description',
    label: 'Description',
    instruction: "The world's premise, history, geography and atmosphere. 2-4 paragraphs of prose.",
  },
  {
    field: 'personality',
    label: 'World rules',
    instruction:
      'How the world works: magic or technology and its limits, factions and powers, social order, customs and core lore. 2-4 paragraphs.',
  },
  {
    field: 'scenario',
    label: 'Scenario',
    instruction: "The situation where {{user}}'s story begins and the tension driving it. 1-2 paragraphs.",
  },
  {
    field: 'first_message',
    label: 'Opening scene',
    instruction:
      "The opening scene, narrated in second person to {{user}}, rich in sensory detail, ending on a moment that invites action. 3-6 paragraphs. Never decide {{user}}'s actions or words.",
  },
  {
    field: 'system_prompt',
    label: 'Narrator style',
    instruction:
      'Instructions for the AI game master: narration style, pacing, how to run NPCs and consequences. 3-6 sentences, written as instructions.',
  },
];

/**
 * World greetings must use the same `[Name]` speaker sections the chat asks for, or the
 * first message shows no name/portrait headers.
 */
export const WORLD_GREETING_FORMAT =
  'Format it in speaker sections: start each section with the exact name of whoever speaks or acts, in square brackets on its own line, then their text. Use [Narrator] for pure narration and the NPCs\' exact names for characters. Example:\n[Narrator]\nFog curls over the harbor as the bell tolls.\n[Kaelen Orlov]\nHe taps the chart. "We leave at slack tide."\nNever write a section for {{user}}. No code blocks or backticks.';

/** True when the text already carries at least one `[Name]` speaker section. */
export function hasSpeakerSections(text: string): boolean {
  return splitSpeakerSegments(text).some((seg) => seg.speaker);
}

/** Models sometimes wrap a thought line in ``` fences; show it as italics instead of a code block. */
function unfenceInlineCode(text: string): string {
  return text.replace(/^```\s*([^`\n]+?)\s*```\s*$/gm, '*$1*').replace(/^```[a-zA-Z]*\s*$/gm, '');
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
}

/** Did the model only insert marker lines, leaving the prose itself intact? */
/** The text without the "Name: " prefixes of these speakers (they turn into [Name] markers). */
function withoutNameLines(text: string, names: string[]): string {
  const known = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
  return text
    .split('\n')
    .map((line) => {
      const m = line.match(/^([^:\n"*]{1,60}):[ \t]+(.*)$/);
      return m && known.has(m[1].trim().toLowerCase()) ? m[2] : line;
    })
    .join('\n');
}

/** Shape of an old-style speaker line: a short prefix, a colon, then spaces/tabs and the text. */
const NAME_LINE_RE = /^([^:\n"*]{1,60}):[ \t]+(.*)$/;

/** Known speakers for prefix matching: the given names plus Narrator. */
function knownSpeakers(names: string[]): string[] {
  return [...names.map((n) => n.trim()).filter(Boolean), 'Narrator'];
}

/**
 * The canonical speaker behind a "Name: " prefix, or null when it matches no known
 * speaker. Matches the full name (case-insensitive) or the first word (3+ letters)
 * of exactly one known name, so "Ilsa:" means Ilsa Harrow when no other known name
 * starts with Ilsa. {{user}} and unknown names never match.
 */
function nameLineSpeaker(prefix: string, names: string[]): string | null {
  const p = prefix.trim().toLowerCase();
  if (!p) return null;
  const known = knownSpeakers(names);
  const full = known.find((n) => n.toLowerCase() === p);
  if (full) return full;
  const firstWord = known.filter((n) => {
    const w = n.split(/\s+/)[0].toLowerCase();
    return w.length >= 3 && w === p;
  });
  return firstWord.length === 1 ? firstWord[0] : null;
}

/** True when any line starts with a known speaker's "Name: " prefix. */
export function hasNameLines(text: string, names: string[]): boolean {
  return text.split('\n').some((line) => {
    const m = line.match(NAME_LINE_RE);
    return m !== null && nameLineSpeaker(m[1], names) !== null;
  });
}

/** The speaker of a line that is only a `[Name]` marker, or null. */
function markerSpeaker(line: string): string | null {
  const m = line.trim().match(/^\[([^\]]+)\]$/);
  return m ? m[1].trim() : null;
}

/**
 * Turn old-style "Name: " speaker prefixes into `[Name]` marker sections. Known
 * speakers are the given names plus Narrator; a prefix matches the full name or the
 * first word (3+ letters) of exactly one known name. Marker lines are kept and set
 * the current speaker; a prefixed line loses its prefix and gets a marker when its
 * speaker changes; plain lines are kept, and leading prose before any speaker gets
 * a [Narrator] marker. {{user}} and unknown names are never touched. Text with no
 * prefix and no marker at all is returned unchanged.
 */
export function nameLinesToSections(text: string, names: string[]): string {
  const lines = text.split('\n');
  if (!hasNameLines(text, names) && !lines.some((l) => markerSpeaker(l) !== null)) return text;
  const out: string[] = [];
  let current: string | null = null;
  const pushMarker = (speaker: string) => {
    if (out.length > 0 && out[out.length - 1].trim() !== '') out.push('');
    out.push(`[${speaker}]`);
  };
  for (const line of lines) {
    const marker = markerSpeaker(line);
    if (marker !== null) {
      out.push(line);
      current = marker;
      continue;
    }
    const m = line.match(NAME_LINE_RE);
    if (m) {
      const speaker = nameLineSpeaker(m[1], names);
      if (speaker === null) {
        // {{user}} and unknown names are never touched.
        out.push(line);
        continue;
      }
      if (current === null || current.toLowerCase() !== speaker.toLowerCase()) {
        pushMarker(speaker);
        current = speaker;
      }
      out.push(m[2]);
      continue;
    }
    if (current === null && line.trim() !== '') {
      pushMarker('Narrator');
      current = 'Narrator';
    }
    out.push(line);
  }
  return out.join('\n');
}

function sameProse(original: string, formatted: string): boolean {
  const before = wordsOf(original);
  const after = wordsOf(
    splitSpeakerSegments(formatted)
      .map((s) => s.text)
      .join('\n')
  );
  if (before.length === 0) return false;
  if (after.length < before.length * 0.95 || after.length > before.length * 1.05) return false;
  const counts = new Map<string, number>();
  for (const w of after) counts.set(w, (counts.get(w) ?? 0) + 1);
  let kept = 0;
  for (const w of before) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      kept++;
      counts.set(w, n - 1);
    }
  }
  return kept >= before.length * 0.95;
}

/** Same words in about the same amount: a reformat that did not rewrite or drop the text. */
export function keepsWording(original: string, reformatted: string): boolean {
  const before = wordsOf(original);
  const after = wordsOf(reformatted);
  if (before.length === 0) return after.length === 0;
  if (after.length < before.length * 0.9 || after.length > before.length * 1.1) return false;
  const counts = new Map<string, number>();
  for (const w of after) counts.set(w, (counts.get(w) ?? 0) + 1);
  let kept = 0;
  for (const w of before) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      kept++;
      counts.set(w, n - 1);
    }
  }
  return kept >= before.length * 0.9;
}

/**
 * Offline fallback. A narration paragraph that opens with an NPC's name ("Ilsa sets her pen
 * down") makes that NPC the actor; dialogue goes to the NPC named outside the quotes, else the
 * actor of the narration just before it, else whoever spoke last. Names inside quotes are
 * people being addressed, so they are ignored. Everything unattributed is [Narrator].
 */
export function heuristicSpeakerSections(text: string, names: string[]): string {
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const firstNameIn = (p: string, within = Infinity): string | null => {
    let best: { name: string; at: number } | null = null;
    for (const name of names) {
      for (const token of [name, name.split(/\s+/)[0]]) {
        if (token.length < 3) continue;
        const m = new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).exec(p);
        if (m && m.index <= within && (!best || m.index < best.at)) best = { name, at: m.index };
      }
    }
    return best?.name ?? null;
  };
  const unquoted = (p: string) => p.replace(/["“][^"”]*["”]/g, ' ');
  /** The NPC a narration paragraph is about: named in its opening words. */
  const actorOf = (p: string) => firstNameIn(p.replace(/^[*_\s]+/, ''), 12);
  const isDialogue = (p: string) => /^["“«]/.test(p);
  const out: string[] = [];
  let current = '';
  paragraphs.forEach((p, i) => {
    let speaker = current;
    if (isDialogue(p)) {
      const prev = i > 0 && !isDialogue(paragraphs[i - 1]) ? paragraphs[i - 1] : '';
      speaker = firstNameIn(unquoted(p)) ?? (prev ? actorOf(prev) : null) ?? current;
      if (!speaker) speaker = 'Narrator';
    } else {
      const actor = actorOf(p);
      if (!current || current === 'Narrator' || (actor && actor !== current)) speaker = 'Narrator';
    }
    if (speaker !== current) {
      out.push(`[${speaker}]`);
      current = speaker;
    }
    out.push(p, '');
  });
  return out.join('\n').trim();
}

const SPEAKER_SECTIONS_PROMPT =
  'You add speaker markers to a roleplay opening scene. Output the scene with a marker line inserted before each section: the speaker\'s exact name in square brackets on its own line, e.g. [Narrator] or [Ilsa Harrow]. A section is one character\'s dialogue together with their own actions around it; scene-setting narration and other characters\' arrivals go under [Narrator]. Use the exact names from the list; a character not on the list keeps the name the scene gives them. Never make a section for {{user}}. Do NOT change, add, drop or reorder any other words. Output only the marked-up scene.';

const SPEAKER_NAME_LINES_RULE =
  ' Some lines start with "Name: " to show who speaks: put that speaker\'s marker there and remove the "Name: " prefix. A character named once keeps speaking in later lines until someone else is clearly speaking or narration takes over; follow the story, not only the prefixes.';

/**
 * Make sure a world greeting is split into `[Name]` speaker sections, so chat shows each NPC's
 * name and portrait. Models often ignore the format request, so this runs as its own small step:
 * the model only inserts marker lines, and the result is checked against the original prose.
 */
export async function ensureSpeakerSections(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  text: string;
  names: string[];
  signal?: AbortSignal;
  /** Imported chats: lines start with "Name: " for whoever speaks. Use them, drop the prefix. Default: auto-detected from the text. */
  nameLines?: boolean;
  /** Used instead of the simple-rule guess when the model fails or changes the wording. */
  fallback?: string;
}): Promise<{ text: string; method: 'already' | 'model' | 'heuristic' }> {
  const source = unfenceInlineCode(params.text).trim();
  const names = params.names.map((n) => n.trim()).filter(Boolean);
  const nameLines = params.nameLines ?? hasNameLines(source, names);
  if (!source) return { text: source, method: 'already' };
  if (hasSpeakerSections(source)) return { text: nameLinesToSections(source, names), method: 'already' };
  const nameLineRule = nameLines ? SPEAKER_NAME_LINES_RULE : '';
  try {
    const raw = await completeText({
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      model: params.model,
      signal: params.signal,
      temperature: 0.2,
      maxTokens: Math.min(8000, Math.ceil(source.length / 2.5) + 400),
      timeoutMs: 150000,
      messages: [
        {
          role: 'system',
          content: SPEAKER_SECTIONS_PROMPT + nameLineRule,
        },
        {
          role: 'user',
          content: `# Character names\n${names.length > 0 ? names.join(', ') : '(none listed)'}\n\n# Scene\n${source}`,
        },
      ],
    });
    const formatted = unfenceInlineCode(cleanFieldText(raw, 'Scene'));
    const compareTo = nameLines ? withoutNameLines(source, names) : source;
    if (hasSpeakerSections(formatted) && sameProse(compareTo, formatted))
      return { text: nameLinesToSections(formatted, names), method: 'model' };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (params.signal?.aborted) throw err;
  }
  const base = params.fallback ?? (nameLines ? source : heuristicSpeakerSections(source, names));
  return { text: nameLinesToSections(base, names), method: 'heuristic' };
}

/** Plain-text field answers sometimes come wrapped in fences, quotes or a "Field:" heading. */
export function cleanFieldText(raw: string, label: string): string {
  let text = stripReasoning(raw).trim();
  text = text.replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
  const heading = new RegExp(`^(?:#+\\s*)?\\**${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**[ \\t]*(?::[ \\t]*\\**[ \\t]*\\n?|\\**[ \\t]*\\n)`, 'i');
  text = text.replace(heading, '').trim();
  if (text.length > 1 && text.startsWith('"') && text.endsWith('"') && !text.slice(1, -1).includes('"')) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Card wizard that writes an outline first, then each field in its own request. Slower and
 * uses more tokens, but each field gets the full output budget and no big JSON can break.
 * `onPartial` receives the draft after every step so the editor can fill in live.
 */
export async function generateCardStaged(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  cardType: CardType;
  /** What the card should be: a premise, or the wizard chat transcript. */
  brief: string;
  npcCount?: WizardCount;
  locationCount?: WizardCount;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  onProgress?: (p: StagedWizardProgress) => void;
  onPartial?: (draft: WizardCardDraft) => void;
}): Promise<{ draft: WizardCardDraft; failed: string[]; castReason: string }> {
  const isWorld = params.cardType === 'world';
  const specs = isWorld ? WORLD_FIELD_SPECS : CHARACTER_FIELD_SPECS;
  const fieldBudget = Math.max(1500, Math.min(params.maxOutputTokens ?? 4000, 8000));
  const conn = { baseUrl: params.baseUrl, apiKey: params.apiKey, model: params.model, signal: params.signal };
  const brief = `Card type: ${isWorld ? 'World / RPG setting' : 'Character'}\n${params.brief}`;
  const designer =
    'You are an expert interactive fiction designer writing a roleplay card. Use {{char}} and {{user}} placeholders where a card would.';

  // Estimate until the outline says how many NPCs and locations there are.
  let total = 1 + specs.length + (isWorld ? 4 : 0);
  let step = 0;
  const progress = (label: string) => params.onProgress?.({ step: ++step, total, label });
  const failed: string[] = [];

  const draft: WizardCardDraft = {
    name: '',
    description: '',
    personality: '',
    scenario: '',
    first_message: '',
    mes_example: '',
    system_prompt: '',
    visual_tags: '',
    tags: [],
    npcs: [],
    locations: [],
  };
  const emit = () => params.onPartial?.({ ...draft, tags: [...draft.tags], npcs: [...(draft.npcs ?? [])], locations: [...(draft.locations ?? [])] });

  // 1. Outline: short, so it cannot run out of tokens.
  progress('Outline');
  const outlineSchema = isWorld
    ? '{"name":"World name","concept":"3-5 sentence concept","tags":["tag"],"visual_tags":"comma-separated landscape/aesthetic image tags","cast_reason":"one sentence on why this many NPCs and locations","npcs":[{"name":"NPC name","role":"one line"}],"locations":[{"name":"Location name","hook":"one line"}]}'
    : '{"name":"Character name","concept":"3-5 sentence concept","tags":["tag"],"visual_tags":"comma-separated appearance tags for a portrait"}';
  const outlineRaw = await completeText({
    ...conn,
    temperature: 0.85,
    maxTokens: Math.max(1500, Math.min(fieldBudget, 3000)),
    timeoutMs: 120000,
    messages: [
      {
        role: 'system',
        content: `${designer} Output ONLY valid JSON matching this schema (no markdown, no commentary): ${outlineSchema}${
          isWorld ? `\n${countInstruction(params.npcCount, params.locationCount, false)} Give each a distinct purpose.` : ''
        }`,
      },
      { role: 'user', content: `Create the outline for this card.\n${brief}` },
    ],
  });
  const outline = parseModelJson<{
    name?: string;
    concept?: string;
    tags?: unknown;
    visual_tags?: string;
    npcs?: Array<{ name?: string; role?: string }>;
    locations?: Array<{ name?: string; hook?: string }>;
  }>(outlineRaw);
  draft.name = String(outline.name ?? '').trim() || 'Untitled Creation';
  draft.tags = Array.isArray(outline.tags) ? outline.tags.map(String).filter(Boolean) : [];
  draft.visual_tags = String(outline.visual_tags ?? '');
  const concept = String(outline.concept ?? '').trim();
  const npcPlan = (Array.isArray(outline.npcs) ? outline.npcs : [])
    .filter((n) => n && typeof n.name === 'string' && n.name.trim())
    .map((n) => ({ name: String(n.name).trim(), role: String(n.role ?? '') }));
  const locPlan = (Array.isArray(outline.locations) ? outline.locations : [])
    .filter((l) => l && typeof l.name === 'string' && l.name.trim())
    .map((l) => ({ name: String(l.name).trim(), hook: String(l.hook ?? '') }));
  draft.npcs = npcPlan.map((n) => ({ name: n.name, short_description: n.role, visual_tags: '' }));
  draft.locations = locPlan.map((l) => ({ name: l.name, description: l.hook }));
  const castReason = String((outline as { cast_reason?: unknown }).cast_reason ?? '').trim();
  const npcChunks = chunk(npcPlan, NPC_BATCH);
  const locChunks = chunk(locPlan, LOCATION_BATCH);
  total = 1 + specs.length + (isWorld ? npcChunks.length + locChunks.length : 0);
  emit();

  const outlineText = [
    `Name: ${draft.name}`,
    concept && `Concept: ${concept}`,
    npcPlan.length > 0 && `NPCs: ${npcPlan.map((n) => `${n.name} (${n.role})`).join('; ')}`,
    locPlan.length > 0 && `Locations: ${locPlan.map((l) => `${l.name} (${l.hook})`).join('; ')}`,
  ]
    .filter(Boolean)
    .join('\n');

  const writtenSoFar = () =>
    specs
      .filter((s) => draft[s.field].trim())
      .map((s) => `## ${s.label}\n${clip(draft[s.field], 2500)}`)
      .join('\n\n');

  const isAbort = (err: unknown) => params.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError');

  // 2. One request per field, each seeing the outline and the fields already written.
  for (const spec of specs) {
    progress(spec.label);
    const written = writtenSoFar();
    const ask = async () =>
      cleanFieldText(
        await completeText({
          ...conn,
          temperature: 0.85,
          maxTokens: fieldBudget,
          timeoutMs: 150000,
          messages: [
            {
              role: 'system',
              content: `${designer} You write one field of the card at a time. Output ONLY the text of the requested field: no heading, no quotes, no commentary. Stay consistent with the outline and the fields already written, and do not repeat their content.`,
            },
            {
              role: 'user',
              content: `${brief}\n\n# Outline\n${outlineText}${
                written ? `\n\n# Fields already written\n${written}` : ''
              }\n\n# Write now: ${spec.label}\n${spec.instruction}${
                isWorld && spec.field === 'first_message'
                  ? `\n${WORLD_GREETING_FORMAT}${
                      npcPlan.length > 0 ? `\nNPC names: ${npcPlan.map((n) => n.name).join(', ')}` : ''
                    }`
                  : ''
              }`,
            },
          ],
        }),
        spec.label
      );
    try {
      let text = '';
      try {
        text = await ask();
      } catch (err) {
        if (isAbort(err)) throw err;
        text = await ask(); // one retry for flaky providers
      }
      draft[spec.field] = text;
      if (!text) failed.push(spec.label);
    } catch (err) {
      if (isAbort(err)) throw err;
      failed.push(spec.label);
    }
    emit();
  }

  // Worlds: the greeting must carry [Name] sections for portraits in chat.
  if (isWorld && draft.first_message) {
    try {
      draft.first_message = (
        await ensureSpeakerSections({ ...conn, text: draft.first_message, names: npcPlan.map((n) => n.name) })
      ).text;
    } catch (err) {
      if (isAbort(err)) throw err;
    }
    emit();
  }

  // 3. Worlds: flesh out NPCs and locations in small JSON batches.
  if (isWorld) {
    const worldSummary = `${brief}\n\n# Outline\n${outlineText}\n\n# Description\n${clip(draft.description, 2000)}\n\n# World rules\n${clip(draft.personality, 2000)}`;
    const npcParts = npcChunks;
    for (let i = 0; i < npcParts.length; i++) {
      progress(`NPCs ${i + 1}/${npcParts.length}`);
      const part = npcParts[i];
      if (part.length === 0) continue;
      try {
        const raw = await completeText({
          ...conn,
          temperature: 0.8,
          maxTokens: fieldBudget,
          timeoutMs: 150000,
          messages: [
            {
              role: 'system',
              content: `${designer} Output ONLY a valid JSON array (no markdown): [{"name":"exact NPC name","short_description":"2-3 sentences: role, personality, what they want","visual_tags":"comma-separated appearance tags"}]`,
            },
            {
              role: 'user',
              content: `${worldSummary}\n\nFlesh out these NPCs:\n${part.map((n) => `- ${n.name}: ${n.role}`).join('\n')}`,
            },
          ],
        });
        const parsed = parseModelJson<unknown>(raw);
        const list = Array.isArray(parsed) ? parsed : [];
        for (const item of list as Array<{ name?: unknown; short_description?: unknown; visual_tags?: unknown }>) {
          const name = String(item?.name ?? '').trim();
          const target = draft.npcs?.find((n) => n.name.toLowerCase() === name.toLowerCase());
          if (!target) continue;
          target.short_description = String(item.short_description ?? target.short_description);
          target.visual_tags = String(item.visual_tags ?? '');
        }
      } catch (err) {
        if (isAbort(err)) throw err;
        failed.push(`NPCs ${i + 1}`);
      }
      emit();
    }

    const locParts = locChunks;
    for (let i = 0; i < locParts.length; i++) {
      progress(`Locations ${i + 1}/${locParts.length}`);
      const part = locParts[i];
      if (part.length === 0) continue;
      try {
        const raw = await completeText({
          ...conn,
          temperature: 0.8,
          maxTokens: fieldBudget,
          timeoutMs: 150000,
          messages: [
            {
              role: 'system',
              content: `${designer} Output ONLY a valid JSON array (no markdown): [{"name":"exact location name","description":"2-4 sentences: look, mood, who is found there, what can happen"}]`,
            },
            {
              role: 'user',
              content: `${worldSummary}\n\nDescribe these locations:\n${part.map((l) => `- ${l.name}: ${l.hook}`).join('\n')}`,
            },
          ],
        });
        const parsed = parseModelJson<unknown>(raw);
        const list = Array.isArray(parsed) ? parsed : [];
        for (const item of list as Array<{ name?: unknown; description?: unknown }>) {
          const name = String(item?.name ?? '').trim();
          const target = draft.locations?.find((l) => l.name.toLowerCase() === name.toLowerCase());
          if (target && item.description) target.description = String(item.description);
        }
      } catch (err) {
        if (isAbort(err)) throw err;
        failed.push(`Locations ${i + 1}`);
      }
      emit();
    }
  }

  return { draft, failed, castReason };
}

export type FieldAssistAction = 'expand' | 'condense' | 'rewrite_tone' | 'extract_visual' | 'fix_formatting';

/** System prompt for Fix Formatting: asterisk actions to plain text, the house rules applied. */
export function fixFormattingInstructions(rules?: string): string {
  return `You convert roleplay text to a house formatting style. The text inside <text> tags was written in another style; most often every action and narration is wrapped in *asterisks*. Go through every asterisk-wrapped span and decide what it is under the rules below: narration or physical action loses its asterisks and becomes plain text; only a character's private, unspoken thought keeps them (if the rules say so). Put spoken words in "double quotes". Expect to change most asterisks: returning the text unchanged is wrong when it does not follow the rules.

Keep every word, the order and the paragraphs exactly as they are; change only the markup. Keep {{user}} and {{char}} macros, bracketed speaker names and <START> lines unchanged. Do not continue or answer the scene. Output ONLY the converted text, without the <text> tags.

Formatting rules:
${rules?.trim() || 'Plain text is action and narration. *Single asterisks* are private thoughts. "Double quotes" are spoken dialogue. Never use asterisks for actions.'}`;
}

const BATCH_NOTE =
  '\n\nThis request holds several separate chat messages, each wrapped in <message id="N"> … </message>. Handle each one on its own, as described above, and answer with every message in the same order, each wrapped in its own <message id="N"> … </message> tags with the same id. Do not merge, skip or add messages.';

function wrapMessages(texts: string[]): string {
  return texts.map((t, i) => `<message id="${i + 1}">\n${t}\n</message>`).join('\n\n');
}

/** The answer's messages by position; null where one is missing. */
export function unwrapMessages(raw: string, count: number): (string | null)[] {
  const out: (string | null)[] = Array(count).fill(null);
  const re = /<message id="(\d+)">\s*([\s\S]*?)\s*<\/message>/g;
  const text = stripReasoning(raw);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const i = Number(m[1]) - 1;
    if (i >= 0 && i < count && out[i] === null) out[i] = m[2].trim();
  }
  return out;
}

/**
 * Fix Formatting for several chat messages in one request. Each answer is checked on its own;
 * null marks a message that came back missing, cut off or reworded (the caller keeps or retries it).
 */
export async function fixFormattingBatch(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  texts: string[];
  formattingRules?: string;
  maxTokens: number;
}): Promise<(string | null)[]> {
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.2,
    maxTokens: params.maxTokens,
    timeoutMs: 240000,
    messages: [
      { role: 'system', content: fixFormattingInstructions(params.formattingRules).replace(/ Output ONLY the converted text, without the <text> tags\./, '') + BATCH_NOTE },
      { role: 'user', content: wrapMessages(params.texts) },
    ],
  });
  return unwrapMessages(raw, params.texts.length).map((out, i) =>
    out && keepsWording(params.texts[i], out) ? out : null
  );
}

/**
 * Speaker sections for several world replies in one request ("Name: " lines are hints).
 * null marks a message without a usable answer.
 */
export async function speakerSectionsBatch(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  texts: string[];
  names: string[];
  maxTokens: number;
}): Promise<(string | null)[]> {
  const sources = params.texts.map((t) => unfenceInlineCode(t).trim());
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: 0.2,
    maxTokens: params.maxTokens,
    timeoutMs: 240000,
    messages: [
      { role: 'system', content: SPEAKER_SECTIONS_PROMPT + SPEAKER_NAME_LINES_RULE + BATCH_NOTE },
      {
        role: 'user',
        content: `# Character names\n${params.names.length > 0 ? params.names.join(', ') : '(none listed)'}\n\n# Messages\n${wrapMessages(sources)}`,
      },
    ],
  });
  return unwrapMessages(raw, sources.length).map((out, i) => {
    const formatted = out ? unfenceInlineCode(cleanFieldText(out, 'Scene')) : '';
    return formatted && hasSpeakerSections(formatted) && sameProse(withoutNameLines(sources[i], params.names), formatted)
      ? formatted
      : null;
  });
}

export async function assistCardFieldWithAI(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  card: Partial<StoryCard>;
  fieldName: string;
  currentValue: string;
  action: FieldAssistAction;
  /** The house formatting rules; used by fix_formatting. */
  formattingRules?: string;
}): Promise<string> {
  const directives: Record<FieldAssistAction, string> = {
    expand:
      'Expand this field with vivid, specific, playable details while maintaining complete consistency with the rest of the card. Output ONLY the revised field text.',
    condense:
      'Condense this field tightly to save prompt tokens while keeping every essential hook, trait, and fact intact. Output ONLY the condensed text.',
    rewrite_tone:
      'Rewrite this field with stronger literary voice, sharper imagery, and natural cadence without clichés. Output ONLY the rewritten text.',
    extract_visual:
      'Extract clean, comma-separated visual appearance tags (hair, eyes, attire, lighting, environment, artistic framing) suitable for an image generator portrait. Output ONLY the comma-separated tags.',
    fix_formatting: fixFormattingInstructions(params.formattingRules),
  };

  const fixing = params.action === 'fix_formatting';
  const raw = await completeText({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    temperature: fixing ? 0.2 : 0.7,
    // Reformatting returns the whole text; leave room for models that think before answering.
    maxTokens: fixing
      ? Math.min(16000, Math.ceil(params.currentValue.length / 2) + 2000)
      : Math.max(1500, Math.ceil(params.currentValue.length / 2.5)),
    timeoutMs: fixing ? 150000 : undefined,
    messages: [
      {
        role: 'system',
        content: directives[params.action],
      },
      {
        role: 'user',
        // Reformatting needs only the text; card context just tempts the model to rewrite.
        content: fixing
          ? `<text>\n${params.currentValue}\n</text>`
          :`Card Name: ${params.card.name || 'Untitled'}\nCard Type: ${params.card.type || 'character'}\nTarget Field: ${params.fieldName}\nCurrent Field Value:\n${params.currentValue || '(empty)'}\n\nOther Card Context:\nDescription: ${params.card.description || ''}\nPersonality/Lore: ${params.card.personality || ''}`,
      },
    ],
  });

  const text = cleanFieldText(raw, params.fieldName)
    .replace(/^<text>\s*/i, '')
    .replace(/\s*<\/text>$/i, '')
    .trim();
  if (!text) {
    throw new Error(
      lastFinishReason === 'length'
        ? 'The model used up its output limit before answering (thinking models do this). Your text was left unchanged. Try again or pick another model for card creation.'
        : 'The model returned nothing. Your text was left unchanged.'
    );
  }
  if (fixing && !keepsWording(params.currentValue, text)) {
    throw new Error(
      lastFinishReason === 'length'
        ? 'The model was cut off before the end of the text. Your text was left unchanged.'
        : 'The model changed the wording instead of only the formatting. Your text was left unchanged.'
    );
  }
  return text;
}
