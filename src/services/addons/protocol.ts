// The postMessage envelope between an addon (in its sandboxed iframe) and the host.
// Pure types + guards, no DOM. The bridge (bridge.ts) enforces these rules.
//
// Trust rule: a message is only accepted when event.source is the addon's frame
// window. event.origin is "null" for every addon and is never used for trust.

export const MZ_VERSION = 1 as const;

/** Addon → host. */
export interface HelloMessage {
  mz: typeof MZ_VERSION;
  kind: 'hello';
  sdk: string;
}

export interface CallMessage {
  mz: typeof MZ_VERSION;
  kind: 'call';
  id: string;
  method: string;
  params?: unknown;
}

export type AddonToHostMessage = HelloMessage | CallMessage;

/** Host → addon. */
export interface WelcomeMessage {
  mz: typeof MZ_VERSION;
  kind: 'welcome';
  apiVersion: 1;
  addonId: string;
  permissions: string[];
  /** The sites the user granted (checked by net.fetch). Additive in API v1. */
  network: string[];
  context: unknown;
  theme: { mode: 'dark'; tokens: Record<string, string> };
}

export type ErrorCode =
  | 'unknown_method'
  | 'permission_denied'
  | 'bad_request'
  | 'failed'
  | 'too_large'
  | 'cancelled';

export interface ResultOkMessage {
  mz: typeof MZ_VERSION;
  kind: 'result';
  id: string;
  ok: true;
  value: unknown;
}

export interface ResultErrMessage {
  mz: typeof MZ_VERSION;
  kind: 'result';
  id: string;
  ok: false;
  error: { code: ErrorCode; message: string };
}

export interface EventMessage {
  mz: typeof MZ_VERSION;
  kind: 'event';
  name: string;
  data: unknown;
}

export type HostToAddonMessage =
  | WelcomeMessage
  | ResultOkMessage
  | ResultErrMessage
  | EventMessage;

/**
 * The single source of truth for which permission each v1 method needs.
 * null = always allowed (no permission required).
 * Methods without an entry are unknown and get `unknown_method`.
 * Phase 2 implements the handlers; until then an implemented-permission method
 * without a handler returns `failed` "Not available yet".
 */
export const METHOD_PERMISSIONS: Record<string, string | null> = {
  'llm.chat': 'llm.chat',
  'images.generate': 'images.generate',
  'cards.list': 'cards.read',
  'cards.get': 'cards.read',
  'cards.save': 'cards.write',
  'cards.setPortrait': 'cards.write',
  'personas.list': 'personas.read',
  'chat.current': 'chat.read',
  'storage.get': null,
  'storage.set': null,
  'storage.remove': null,
  'storage.keys': null,
  'ui.toast': null,
  'ui.theme': null,
  'ui.setTitle': null,
  'files.open': null,
  'files.save': null,
  'context.get': null,
  'addon.done': null,
  /** Host-side fetch to a declared site; the host checks the URL against the granted network. */
  'net.fetch': null,
  /** Abort an in-flight call by id; the cancelled call answers with error code 'cancelled'. */
  'call.cancel': null,
};

function isRecord(data: unknown): data is Record<string, unknown> {
  return typeof data === 'object' && data !== null;
}

/** True for well-formed addon → host messages; everything else is ignored silently. */
export function isAddonMessage(data: unknown): data is AddonToHostMessage {
  if (!isRecord(data) || data.mz !== MZ_VERSION) return false;
  if (data.kind === 'hello') return typeof data.sdk === 'string';
  if (data.kind === 'call') {
    return typeof data.id === 'string' && typeof data.method === 'string';
  }
  return false;
}
