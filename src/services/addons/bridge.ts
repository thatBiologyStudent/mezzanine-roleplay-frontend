// The host side of the addon postMessage bridge. Pure and DOM-light: everything
// goes through the injected `win` and `getFrameWindow`, so it is testable with fakes.
//
// Trust rule: a message is accepted only when event.source is the addon's frame
// window. event.origin is "null" for every sandboxed addon and is NEVER used.
import {
  isAddonMessage,
  METHOD_PERMISSIONS,
  MZ_VERSION,
  type ErrorCode,
  type HostToAddonMessage,
} from './protocol';

/** Params over this many bytes (JSON length estimate) are refused. */
export const MAX_PARAMS_BYTES = 10 * 1024 * 1024;

/** Methods whose params can carry image data URLs get a larger budget (Phase 7c). */
export const MAX_PARAMS_BYTES_LARGE = 80 * 1024 * 1024;

const LARGE_PARAMS_METHODS = new Set([
  'llm.chat',
  'images.generate',
  'images.edit',
  'images.upscale',
  'images.interrogate',
  'blobs.put',
  // cards.setImage validates images up to 10 MB decoded (~13 MB as base64).
  'cards.setImage',
]);

/** A handler throws this to answer with a specific error code (default: 'failed'). */
export class BridgeError extends Error {
  constructor(
    public code: ErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}

export interface BridgeAddon {
  id: string;
  permissions: string[];
  /** The sites the user granted (checked by net.fetch). */
  network: string[];
}

export interface HandlerContext {
  addon: BridgeAddon;
  context: unknown;
  theme: { mode: 'dark'; tokens: Record<string, string> };
  emit: (name: string, data: unknown) => void;
  /** The id of the call being handled (for events like llm.delta). */
  callId: string;
  /** Aborted when the call is cancelled (call.cancel) or the bridge is disposed. */
  signal: AbortSignal;
}

export type AddonHandler = (
  params: unknown,
  ctx: HandlerContext,
) => unknown | Promise<unknown>;

export interface BridgeOpts {
  getFrameWindow: () => Window | null;
  addon: BridgeAddon;
  handlers?: Partial<Record<string, AddonHandler>>;
  context?: unknown;
  theme?: { mode: 'dark'; tokens: Record<string, string> };
  onHello?: (sdk: string) => void;
  /** Defaults to window; inject a fake in tests. */
  win?: MessageWin;
  /**
   * Extra methods beyond METHOD_PERMISSIONS, mapped to the permission they need
   * (null = always allowed). Dev hosts only — the regression addon's dev.report.
   */
  extraMethods?: Record<string, string | null>;
}

/** The slice of Window the bridge needs; fakes implement this in tests. */
export interface MessageWin {
  addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
  removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
}

export interface Bridge {
  dispose: () => void;
  emit: (name: string, data: unknown) => void;
}

interface InFlight {
  controller: AbortController;
  /** True once a result (or the cancelled error) has been posted for this call. */
  answered: boolean;
}

export function createBridge(opts: BridgeOpts): Bridge {
  const win: MessageWin = opts.win ?? (window as unknown as MessageWin);
  const theme = opts.theme ?? { mode: 'dark' as const, tokens: {} };
  const methods: Record<string, string | null> = {
    ...METHOD_PERMISSIONS,
    ...(opts.extraMethods ?? {}),
  };
  const inFlight = new Map<string, InFlight>();
  let disposed = false;

  const post = (msg: HostToAddonMessage): void => {
    if (disposed) return;
    const frame = opts.getFrameWindow();
    if (frame) frame.postMessage(msg, '*');
  };

  const emit = (name: string, data: unknown): void => {
    post({ mz: MZ_VERSION, kind: 'event', name, data });
  };

  const sendError = (id: string, code: ErrorCode, message: string): void => {
    post({ mz: MZ_VERSION, kind: 'result', id, ok: false, error: { code, message } });
  };

  const onMessage = async (event: MessageEvent): Promise<void> => {
    // Only the addon's own frame window may talk to us — never event.origin.
    if (event.source !== opts.getFrameWindow()) return;
    const data: unknown = event.data;
    if (!isAddonMessage(data)) return; // malformed: ignore silently

    if (data.kind === 'hello') {
      opts.onHello?.(data.sdk);
      post({
        mz: MZ_VERSION,
        kind: 'welcome',
        apiVersion: 2,
        addonId: opts.addon.id,
        permissions: opts.addon.permissions,
        network: opts.addon.network,
        context: opts.context ?? null,
        theme,
      });
      return;
    }

    // data.kind === 'call'. Calls before hello are allowed.
    const { id, method, params } = data;

    const needed = methods[method];
    if (needed === undefined) {
      sendError(id, 'unknown_method', `Unknown method "${method}".`);
      return;
    }
    if (needed !== null && !opts.addon.permissions.includes(needed)) {
      sendError(id, 'permission_denied', `The user did not grant "${needed}".`);
      return;
    }

    // call.cancel is answered by the bridge itself: abort the target call and
    // answer it with 'cancelled' immediately; its handler may still settle later,
    // but its result is never posted (answered already).
    if (method === 'call.cancel') {
      const target = (params as { id?: unknown } | null | undefined)?.id;
      if (typeof target !== 'string' || target.length === 0) {
        sendError(id, 'bad_request', 'call.cancel needs an "id" string.');
        return;
      }
      const entry = inFlight.get(target);
      if (entry && !entry.answered) {
        entry.answered = true;
        entry.controller.abort();
        sendError(target, 'cancelled', 'The call was cancelled.');
      }
      post({ mz: MZ_VERSION, kind: 'result', id, ok: true, value: null });
      return;
    }

    const handler = opts.handlers?.[method];
    if (!handler) {
      sendError(id, 'failed', 'Not available yet.');
      return;
    }
    let size = 0;
    try {
      size = JSON.stringify(params ?? null).length;
    } catch {
      sendError(id, 'bad_request', 'Params are not serializable.');
      return;
    }
    const limit = LARGE_PARAMS_METHODS.has(method) ? MAX_PARAMS_BYTES_LARGE : MAX_PARAMS_BYTES;
    if (size > limit) {
      sendError(id, 'too_large', `Params are too large (max ${Math.round(limit / 1024 / 1024)} MB).`);
      return;
    }

    const controller = new AbortController();
    const entry: InFlight = { controller, answered: false };
    inFlight.set(id, entry);
    const ctx: HandlerContext = {
      addon: opts.addon,
      context: opts.context ?? null,
      theme,
      emit,
      callId: id,
      signal: controller.signal,
    };

    let outcome: { ok: true; value: unknown } | { ok: false; code: ErrorCode; message: string };
    try {
      const value = await handler(params, ctx);
      outcome = { ok: true, value: value ?? null };
    } catch (err) {
      if (err instanceof BridgeError) {
        outcome = { ok: false, code: err.code, message: err.message };
      } else {
        // Strip stacks: only the message crosses the bridge.
        outcome = { ok: false, code: 'failed', message: err instanceof Error ? err.message : String(err) };
      }
    }

    inFlight.delete(id);
    if (entry.answered || disposed) return; // cancelled via call.cancel, or the bridge is gone
    entry.answered = true;
    if (controller.signal.aborted) {
      sendError(id, 'cancelled', 'The call was cancelled.');
      return;
    }
    if (outcome.ok) {
      // Results are never size-capped here: image-carrying answers (data URLs) can be
      // tens of MB, and postMessage structured-clones them without a limit.
      post({ mz: MZ_VERSION, kind: 'result', id, ok: true, value: outcome.value });
    } else {
      sendError(id, outcome.code, outcome.message);
    }
  };

  win.addEventListener('message', onMessage);
  return {
    dispose: () => {
      disposed = true;
      for (const entry of inFlight.values()) entry.controller.abort();
      inFlight.clear();
      win.removeEventListener('message', onMessage);
    },
    emit,
  };
}
