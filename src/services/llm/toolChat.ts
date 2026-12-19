/**
 * Port of Alembic's src/providers/llm/ (types.ts, openaiCompat.ts, anthropic.ts, index.ts):
 * tool calling and vision over Mezzanine's text connections. The addon image/text engine
 * (PLAN §7b) runs Alembic's agent loop on this; API v2 (§7c) exposes it to addons.
 *
 * Provider choice mirrors Alembic's getLLM, adapted to Mezzanine:
 * - connections on api.anthropic.com use the NATIVE Anthropic Messages API (/v1/messages,
 *   x-api-key + anthropic-version), like Alembic's AnthropicProvider. Chosen over the
 *   OpenAI-compatible endpoint because Anthropic recommends the native API for production
 *   tool use and it carries tool-result images inline in tool_result blocks (the compat
 *   endpoint has no tool-result images; Alembic's compat path hands them back as a fake
 *   user turn). Detected by host, like fetchModelCatalog does.
 * - every other connection uses the OpenAI-compatible /chat/completions path, like
 *   Alembic's OpenAICompatProvider and like all of Mezzanine's existing chat.
 *
 * Mezzanine conventions reused from client.ts: base-URL cleaning, buildHeaders (Bearer,
 * OpenRouter referer/title), readUsage, stripReasoning on the final text, platformFetch
 * (per-host parallel limits), and its error message style. Deviations from Alembic,
 * deliberate: max_tokens instead of max_completion_tokens (Mezzanine's convention, works
 * on every preset), no Sogni text special-casing (Mezzanine has no Sogni text preset),
 * no via() proxy (Tauri native fetch), reasoning_content fields are never added to the
 * answer text, and <think> blocks are stripped from the returned text (onText deltas stay
 * raw, as streamed).
 */
import type { AppSettings, TextConnection, TextProviderConfig, TextProviderPresetId, TextTask } from '../../types';
import { platformFetch, readHttpErrorDetail } from '../platform/http';
import {
  buildHeaders,
  fetchModelCatalog,
  hostOf,
  readUsage,
  stripReasoning,
  trimTrailingSlash,
  type ModelCatalogEntry,
  type TokenUsage,
} from './client';
import {
  findConnection,
  hostLabel,
  isEffectiveSpicyMode,
  normalizeBase,
  resolveActiveTextProvider,
  resolveTaskTextModel,
} from './presets';

// ---------------------------------------------------------------------------
// Types (same shapes as Alembic, so 7d can pass its messages through unchanged)
// ---------------------------------------------------------------------------

export type LLMPart = { type: 'text'; text: string } | { type: 'image'; dataUrl: string };

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
}

export interface ToolResultPart {
  callId: string;
  name: string;
  content: string;
  /** data URLs of images the tool produced, handed back to the model */
  images?: string[];
  isError?: boolean;
}

export type LLMMessage =
  | { role: 'user'; content: LLMPart[] }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; results: ToolResultPart[] };

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, any>; // JSON schema
}

export interface ToolChatRequest {
  connection: TextConnection;
  model: string;
  system?: string;
  messages: LLMMessage[];
  tools?: ToolDef[];
  toolChoice?: 'auto' | 'none' | 'required';
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
}

export interface ToolChatResult {
  text: string;
  toolCalls: ToolCall[];
  finishReason?: string;
  usage?: TokenUsage;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Yield the JSON payload of each SSE `data:` line; stops at [DONE], skips heartbeats. */
async function* readSSEJson(res: Response): AsyncGenerator<any> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      let line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') return;
      try {
        yield JSON.parse(payload);
      } catch {
        // partial non-JSON heartbeat frame
      }
    }
  }
}

/** Assemble streamed tool-call fragments; malformed argument JSON becomes { _raw } (Alembic). */
function assembleCalls(calls: { id?: string; name: string; args: string }[]): ToolCall[] {
  return calls
    .filter((c) => c && c.name)
    .map((c) => {
      let args: any = {};
      try {
        args = c.args ? JSON.parse(c.args) : {};
      } catch {
        args = { _raw: c.args };
      }
      return { id: c.id || `call_${crypto.randomUUID().slice(0, 8)}`, name: c.name, args };
    });
}

function isAnthropicHost(baseUrl: string): boolean {
  return hostOf(baseUrl) === 'api.anthropic.com';
}

// ---------------------------------------------------------------------------
// OpenAI-compatible path (Alembic's OpenAICompatProvider)
// ---------------------------------------------------------------------------

/** LLMMessage[] → Chat Completions wire messages (Alembic's toWire). */
function toOpenAIWire(messages: LLMMessage[], system?: string): any[] {
  const out: any[] = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'user') {
      const onlyText = m.content.every((p) => p.type === 'text');
      out.push({
        role: 'user',
        content: onlyText
          ? m.content.map((p) => (p as { type: 'text'; text: string }).text).join('\n')
          : m.content.map((p) =>
              p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.dataUrl } }
            ),
      });
    } else if (m.role === 'assistant') {
      const msg: any = { role: 'assistant', content: m.content || (m.toolCalls?.length ? null : '') };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
        }));
      }
      out.push(msg);
    } else {
      const imgs: string[] = [];
      for (const r of m.results) {
        out.push({ role: 'tool', tool_call_id: r.callId, content: r.content });
        if (r.images) imgs.push(...r.images);
      }
      // Chat Completions tool messages are text-only: hand images back as a user turn.
      if (imgs.length) {
        out.push({
          role: 'user',
          content: [
            { type: 'text', text: '[Automatic message] These are the images produced by your tool call(s), in order.' },
            ...imgs.map((url) => ({ type: 'image_url', image_url: { url } })),
          ],
        });
      }
    }
  }
  return out;
}

async function openAICompatChat(req: ToolChatRequest, cleanBase: string): Promise<ToolChatResult> {
  const body: Record<string, unknown> = {
    model: req.model.trim(),
    messages: toOpenAIWire(req.messages, req.system),
    stream: true,
  };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
  if (req.toolChoice) body.tool_choice = req.toolChoice;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.maxTokens) body.max_tokens = req.maxTokens;
  // OpenAI only reports token counts in a stream when asked; OpenRouter always does.
  if (/api\.openai\.com/i.test(cleanBase)) body.stream_options = { include_usage: true };

  const res = await platformFetch(`${cleanBase}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(req.connection.api_key, cleanBase),
    body: JSON.stringify(body),
    signal: req.signal,
    timeoutMs: 300_000,
  });
  if (!res.ok) {
    const detail = await readHttpErrorDetail(res);
    throw new Error(`LLM request failed (${res.status}): ${detail}`);
  }

  let text = '';
  let finishReason: string | undefined;
  let usage: TokenUsage | null = null;
  const calls: { id?: string; name: string; args: string }[] = [];
  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('event-stream')) {
    // Some servers ignore stream:true
    const j = await res.json();
    usage = readUsage(j.usage);
    const choice = j.choices?.[0];
    const msg = choice?.message ?? {};
    text = msg.content ?? '';
    if (text) req.onText?.(text);
    finishReason = choice?.finish_reason ?? undefined;
    for (const tc of msg.tool_calls ?? []) {
      calls.push({ id: tc.id, name: tc.function?.name, args: tc.function?.arguments ?? '' });
    }
  } else {
    for await (const j of readSSEJson(res)) {
      if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
      const u = readUsage(j.usage);
      if (u) usage = u;
      const choice = j.choices?.[0];
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const delta = choice?.delta;
      if (!delta) continue;
      if (delta.content) {
        text += delta.content;
        req.onText?.(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? calls.length;
        calls[i] ??= { name: '', args: '' };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].name += tc.function.name;
        if (tc.function?.arguments) {
          const a = tc.function.arguments;
          calls[i].args += typeof a === 'string' ? a : JSON.stringify(a);
        }
      }
    }
  }

  return {
    text: stripReasoning(text),
    toolCalls: assembleCalls(calls),
    ...(finishReason ? { finishReason } : {}),
    ...(usage ? { usage } : {}),
  };
}

// ---------------------------------------------------------------------------
// Native Anthropic path (Alembic's AnthropicProvider)
// ---------------------------------------------------------------------------

/** data URL → Anthropic image block (base64 payload kept as-is, no decode). */
function anthropicImage(dataUrl: string) {
  const m = /^data:([^;,]+)?;base64,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error('Images must be base64 data URLs.');
  return {
    type: 'image',
    source: { type: 'base64', media_type: (m[1] || 'application/octet-stream').toLowerCase(), data: m[2] },
  };
}

/** LLMMessage[] → Anthropic Messages wire format (Alembic's toWire, with role merging). */
function toAnthropicWire(messages: LLMMessage[]): { role: 'user' | 'assistant'; content: any[] }[] {
  const out: { role: 'user' | 'assistant'; content: any[] }[] = [];
  const push = (role: 'user' | 'assistant', blocks: any[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'user') {
      push(
        'user',
        m.content
          .filter((p) => p.type !== 'text' || p.text.trim())
          .map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : anthropicImage(p.dataUrl)))
      );
    } else if (m.role === 'assistant') {
      const blocks: any[] = [];
      if (m.content.trim()) blocks.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} });
      push('assistant', blocks.length ? blocks : [{ type: 'text', text: '…' }]);
    } else {
      push(
        'user',
        m.results.map((r) => ({
          type: 'tool_result',
          tool_use_id: r.callId,
          is_error: r.isError || undefined,
          content: [{ type: 'text', text: r.content }, ...(r.images ?? []).map((u) => anthropicImage(u))],
        }))
      );
    }
  }
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: [{ type: 'text', text: '(start)' }] });
  return out;
}

async function anthropicChat(req: ToolChatRequest, cleanBase: string): Promise<ToolChatResult> {
  // Mezzanine's anthropic preset carries https://api.anthropic.com/v1; the native paths
  // below include /v1, so strip a trailing /v1 first (same normalisation as the Sogni port).
  const base = cleanBase.replace(/\/v1$/, '') || 'https://api.anthropic.com';
  const apiKey = req.connection.api_key.trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
  };
  const body: Record<string, unknown> = {
    model: req.model.trim(),
    max_tokens: req.maxTokens ?? 4096,
    messages: toAnthropicWire(req.messages),
    stream: true,
  };
  if (req.system) body.system = req.system;
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  }
  if (req.toolChoice) body.tool_choice = { type: req.toolChoice === 'required' ? 'any' : req.toolChoice };

  const res = await platformFetch(`${base}/v1/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: req.signal,
    timeoutMs: 300_000,
  });
  if (!res.ok) {
    const detail = await readHttpErrorDetail(res);
    throw new Error(`LLM request failed (${res.status}): ${detail}`);
  }

  let text = '';
  let finishReason: string | undefined;
  let usage: TokenUsage | null = null;
  const readAnthropicUsage = (u: any): TokenUsage | null =>
    u && typeof u.input_tokens === 'number' && typeof u.output_tokens === 'number'
      ? { prompt_tokens: u.input_tokens, completion_tokens: u.output_tokens }
      : null;
  /** Anthropic reports the final output_tokens in message_delta, not message_start. */
  const mergeOutputTokens = (u: TokenUsage | null, out: unknown): TokenUsage | null =>
    u && typeof out === 'number' ? { ...u, completion_tokens: out } : u;

  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('event-stream')) {
    // Fallback for a server that answers non-streaming despite stream:true.
    const j = await res.json();
    usage = readAnthropicUsage(j.usage);
    finishReason = j.stop_reason ?? undefined;
    const calls: { id?: string; name: string; args: string }[] = [];
    for (const b of j.content ?? []) {
      if (b.type === 'text') {
        text += b.text ?? '';
        if (b.text) req.onText?.(b.text);
      } else if (b.type === 'tool_use') {
        calls.push({ id: b.id, name: b.name, args: JSON.stringify(b.input ?? {}) });
      }
    }
    return {
      text: stripReasoning(text),
      toolCalls: assembleCalls(calls),
      ...(finishReason ? { finishReason } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  const blocks: Record<number, { type: string; id?: string; name?: string; json: string }> = {};
  for await (const j of readSSEJson(res)) {
    switch (j.type) {
      case 'message_start': {
        const u = readAnthropicUsage(j.message?.usage);
        if (u) usage = u;
        break;
      }
      case 'content_block_start':
        blocks[j.index] = { type: j.content_block.type, id: j.content_block.id, name: j.content_block.name, json: '' };
        if (j.content_block.type === 'text' && j.content_block.text) {
          text += j.content_block.text;
          req.onText?.(j.content_block.text);
        }
        break;
      case 'content_block_delta':
        if (j.delta?.type === 'text_delta') {
          text += j.delta.text;
          req.onText?.(j.delta.text);
        } else if (j.delta?.type === 'input_json_delta' && blocks[j.index]) {
          blocks[j.index].json += j.delta.partial_json;
        }
        break;
      case 'message_delta':
        if (j.delta?.stop_reason) finishReason = j.delta.stop_reason;
        usage = mergeOutputTokens(usage, j.usage?.output_tokens);
        break;
      case 'error':
        throw new Error(j.error?.message || 'Anthropic stream error');
    }
  }
  const calls = Object.values(blocks)
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, name: b.name ?? '', args: b.json }));
  return {
    text: stripReasoning(text),
    toolCalls: assembleCalls(calls),
    ...(finishReason ? { finishReason } : {}),
    ...(usage ? { usage } : {}),
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * One chat turn with tools and vision on a Mezzanine text connection. Native Anthropic
 * for api.anthropic.com hosts, OpenAI-compatible /chat/completions everywhere else.
 */
export async function chatWithTools(req: ToolChatRequest): Promise<ToolChatResult> {
  const cleanBase = trimTrailingSlash(req.connection.base_url || '');
  if (!cleanBase) throw new Error(`No base URL for connection "${req.connection.name}".`);
  if (!req.model.trim()) throw new Error(`No model chosen for connection "${req.connection.name}".`);
  return isAnthropicHost(cleanBase) ? anthropicChat(req, cleanBase) : openAICompatChat(req, cleanBase);
}

// ---------------------------------------------------------------------------
// Connection / model resolution helpers for the addon API (7c)
// ---------------------------------------------------------------------------

/** The user's text connections for addon pickers — no URL, no key. */
export function listTextConnectionsForAddons(
  settings: AppSettings
): { id: string; name: string; preset: TextProviderPresetId }[] {
  return (settings.text_connections ?? []).map((c) => ({ id: c.id, name: c.name, preset: c.preset }));
}

/** A usable default for one text task; null when no listed connection can run it. */
export interface TextTaskDefault {
  connectionId: string;
  model: string;
}

/** Per-task defaults for addons. Only ids and model names cross the bridge. */
export type TextTaskDefaults = Record<TextTask, TextTaskDefault | null>;

const TEXT_TASKS: readonly TextTask[] = ['chat', 'chat_spicy', 'utility', 'creation', 'lorebook', 'scene_prompt'];

/** The connection a resolved base URL belongs to (URL + key matching, like deriveTextConnections). */
function findConnectionByBase(settings: AppSettings, baseUrl: string, apiKey: string): TextConnection | undefined {
  const norm = normalizeBase(baseUrl);
  const key = apiKey.trim();
  const sameUrl = (settings.text_connections ?? []).filter((c) => normalizeBase(c.base_url) === norm);
  return sameUrl.find((c) => !key || !c.api_key || c.api_key === key);
}

/**
 * Resolve which connection + model an addon chat runs on.
 * - connectionId: that connection; the model is the given one, else the connection's first
 *   saved model. Clear errors when the id is unknown or no model is chosen.
 * - model alone: a saved model (by library id or model name); clear error when unknown.
 * - neither: the same default resolution the addon llm.chat handler uses for the
 *   creation/utility tasks (resolveTaskTextModel), mapped back to its connection.
 */
export function resolveTextTarget(
  settings: AppSettings,
  opts: {
    connectionId?: string;
    model?: string;
    task?: Exclude<TextTask, 'chat' | 'chat_spicy'>;
    /** Internal override for callers that need non-spicy defaults. */
    spicyActive?: boolean;
  }
): { connection: TextConnection; model: string } {
  const modelOpt = opts.model?.trim() ?? '';
  if (opts.connectionId) {
    const connection = findConnection(settings, opts.connectionId);
    if (!connection) throw new Error(`Unknown text connection "${opts.connectionId}".`);
    const saved = (settings.saved_text_models ?? []).find((m) => m.connection_id === connection.id);
    const model = modelOpt || saved?.model || '';
    if (!model) throw new Error(`No model chosen for connection "${connection.name}" — pass a model id.`);
    return { connection, model };
  }
  if (modelOpt) {
    const saved = (settings.saved_text_models ?? []).find((m) => m.id === modelOpt || m.model === modelOpt);
    if (!saved) {
      throw new Error(`Unknown model "${modelOpt}". Pass a connectionId to use a raw model id, or save the model under Default Models.`);
    }
    const connection = findConnection(settings, saved.connection_id) ?? {
      id: '',
      name: hostLabel(saved.base_url),
      preset: saved.preset,
      base_url: saved.base_url,
      api_key: saved.api_key,
    };
    return { connection, model: saved.model };
  }
  const task = opts.task ?? 'creation';
  const spicy = opts.spicyActive ?? isEffectiveSpicyMode(settings, null);
  const resolved = resolveTaskTextModel(settings, task, spicy, undefined);
  if (!resolved.baseUrl.trim() || !resolved.model.trim()) {
    throw new Error('No text model is set up in Mezzanine yet. Connect a provider in Settings → Providers.');
  }
  const connection = findConnectionByBase(settings, resolved.baseUrl, resolved.apiKey) ?? {
    id: '',
    name: hostLabel(resolved.baseUrl),
    preset: 'custom' as TextProviderPresetId,
    base_url: resolved.baseUrl,
    api_key: resolved.apiKey,
  };
  return { connection, model: resolved.model };
}

/** Find the listed connection behind a resolved provider, without exposing its credentials. */
function connectionForTextProvider(
  settings: AppSettings,
  provider: Pick<TextProviderConfig, 'connection_id' | 'base_url' | 'api_key'>
): TextConnection | undefined {
  if (provider.connection_id) return findConnection(settings, provider.connection_id);
  if (!provider.base_url.trim()) return undefined;
  return findConnectionByBase(settings, provider.base_url, provider.api_key);
}

/**
 * The default text target for each task, in the addon-safe shape.
 * Helper tasks always resolve with Spicy Mode off. The two chat tasks use their
 * own SFW/Spicy Default Models choices. A provider with no listed connection,
 * or without a usable model, is reported as null rather than a synthetic id.
 */
export function taskDefaultsForAddons(settings: AppSettings): TextTaskDefaults {
  const out = {} as TextTaskDefaults;
  for (const task of TEXT_TASKS) {
    if (task === 'chat' || task === 'chat_spicy') {
      const { provider } = resolveActiveTextProvider(settings, task === 'chat_spicy');
      const connection = connectionForTextProvider(settings, provider);
      out[task] =
        connection?.id && provider.base_url.trim() && provider.model.trim()
          ? { connectionId: connection.id, model: provider.model }
          : null;
      continue;
    }
    try {
      const target = resolveTextTarget(settings, { task, spicyActive: false });
      out[task] = target.connection.id
        ? { connectionId: target.connection.id, model: target.model }
        : null;
    } catch {
      out[task] = null;
    }
  }
  return out;
}

/** Model catalog for a connection (context/output limits when the provider reports them). */
export async function fetchConnectionModels(connection: TextConnection): Promise<ModelCatalogEntry[]> {
  return fetchModelCatalog(connection.base_url, connection.api_key);
}
