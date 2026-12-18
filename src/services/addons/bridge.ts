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

export interface BridgeAddon {
  id: string;
  permissions: string[];
}

export interface HandlerContext {
  addon: BridgeAddon;
  context: unknown;
  theme: { mode: 'dark'; tokens: Record<string, string> };
  emit: (name: string, data: unknown) => void;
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

export function createBridge(opts: BridgeOpts): Bridge {
  const win: MessageWin = opts.win ?? (window as unknown as MessageWin);
  const theme = opts.theme ?? { mode: 'dark' as const, tokens: {} };
  const methods: Record<string, string | null> = {
    ...METHOD_PERMISSIONS,
    ...(opts.extraMethods ?? {}),
  };

  const post = (msg: HostToAddonMessage): void => {
    const frame = opts.getFrameWindow();
    if (frame) frame.postMessage(msg, '*');
  };

  const emit = (name: string, data: unknown): void => {
    post({ mz: MZ_VERSION, kind: 'event', name, data });
  };

  const sendError = (id: string, code: ErrorCode, message: string): void => {
    post({ mz: MZ_VERSION, kind: 'result', id, ok: false, error: { code, message } });
  };

  const ctx: HandlerContext = {
    addon: opts.addon,
    context: opts.context ?? null,
    theme,
    emit,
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
        apiVersion: 1,
        addonId: opts.addon.id,
        permissions: opts.addon.permissions,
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
    if (size > MAX_PARAMS_BYTES) {
      sendError(id, 'too_large', 'Params are too large (max 10 MB).');
      return;
    }
    try {
      const value = await handler(params, ctx);
      post({ mz: MZ_VERSION, kind: 'result', id, ok: true, value: value ?? null });
    } catch (err) {
      // Strip stacks: only the message crosses the bridge.
      const message = err instanceof Error ? err.message : String(err);
      sendError(id, 'failed', message);
    }
  };

  win.addEventListener('message', onMessage);
  return {
    dispose: () => win.removeEventListener('message', onMessage),
    emit,
  };
}
