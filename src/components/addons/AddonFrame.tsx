// Hosts one installed addon in a sandboxed iframe and wires the message bridge.
// Must be rendered inside ToastProvider (the ui.toast built-in uses useToast).
import { useEffect, useMemo, useRef } from 'react';
import { addonUrl } from '../../services/addons/api';
import { createBridge, type AddonHandler, type Bridge } from '../../services/addons/bridge';
import { createApiHandlers } from '../../services/addons/handlers';
import { createHostDeps } from '../../services/addons/hostDeps';
import type { AddonInfo } from '../../services/addons/types';
import { useToast } from '../ui/ToastProvider';

export interface AddonFrameProps {
  addon: AddonInfo;
  context?: unknown;
  /** Caller handlers override the built-ins and the API handlers. */
  handlers?: Partial<Record<string, AddonHandler>>;
  onDone?: (result: unknown) => void;
  className?: string;
  /** Dev hosts only: extra methods the bridge accepts (see createBridge). */
  extraMethods?: Record<string, string | null>;
  /** ui.setTitle from the addon lands here. */
  onTitle?: (title: string) => void;
  /** The chat the user currently has open (for chat.current and model resolution). */
  getOpenChat?: () => { chatId: string } | null;
}

/** Mezzanine's CSS custom properties (src/index.css @theme) as a flat name → value map. */
function readThemeTokens(): Record<string, string> {
  const tokens: Record<string, string> = {};
  const style = getComputedStyle(document.documentElement);
  for (let i = 0; i < style.length; i++) {
    const name = style[i];
    if (name.startsWith('--')) {
      const value = style.getPropertyValue(name).trim();
      if (value) tokens[name.slice(2)] = value;
    }
  }
  return tokens;
}

export function AddonFrame({
  addon,
  context,
  handlers,
  onDone,
  className,
  extraMethods,
  onTitle,
  getOpenChat,
}: AddonFrameProps) {
  const { notify } = useToast();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  // Always-current props for the bridge created once per addon.
  const latest = useRef({ context, handlers, onDone, notify, onTitle, getOpenChat });
  latest.current = { context, handlers, onDone, notify, onTitle, getOpenChat };

  const src = useMemo(() => addonUrl(addon.id), [addon.id]);

  useEffect(() => {
    if (!addon.enabled || !addon.manifest) return;
    const theme = { mode: 'dark' as const, tokens: readThemeTokens() };

    // The real API handlers, built once per addon identity; their deps read settings
    // fresh per call and reach the current props through `latest`.
    const deps = createHostDeps({
      notify: (toast) => latest.current.notify(toast),
      getOpenChat: () => latest.current.getOpenChat?.() ?? null,
      setTitle: (_addonId, title) => latest.current.onTitle?.(title),
      addonName: addon.manifest?.name ?? addon.id,
    });
    const apiHandlers = createApiHandlers(deps);

    const builtIns: Partial<Record<string, AddonHandler>> = {
      'ui.toast': (params) => {
        const p = params as { type?: string; title?: string; description?: string } | null;
        if (!p || typeof p.title !== 'string') throw new Error('ui.toast needs a title.');
        const type = p.type === 'success' || p.type === 'warning' || p.type === 'error' ? p.type : 'info';
        latest.current.notify({ type, title: p.title, description: p.description });
        return null;
      },
      'context.get': () => latest.current.context ?? null,
      'ui.theme': () => theme,
      'addon.done': (params) => {
        latest.current.onDone?.(params);
        return null;
      },
    };

    const bridge: Bridge = createBridge({
      getFrameWindow: () => iframeRef.current?.contentWindow ?? null,
      addon: { id: addon.id, permissions: addon.grantedPermissions, network: addon.grantedNetwork },
      handlers: { ...apiHandlers, ...builtIns, ...(latest.current.handlers ?? {}) },
      context: latest.current.context,
      theme,
      extraMethods,
    });
    return () => bridge.dispose();
    // Recreate only when the addon identity changes; props flow through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addon.id, addon.enabled, addon.manifest, addon.grantedPermissions]);

  if (!addon.enabled) {
    return (
      <div className={`flex h-full w-full items-center justify-center bg-[#0B0B0D] text-sm text-[#9C988D] ${className ?? ''}`}>
        {addon.manifest?.name ?? addon.id} is disabled.
      </div>
    );
  }
  if (!addon.manifest) {
    return (
      <div className={`flex h-full w-full items-center justify-center bg-[#0B0B0D] text-sm text-[#9C988D] ${className ?? ''}`}>
        This addon's files could not be read.
      </div>
    );
  }

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title={addon.manifest.name}
      sandbox="allow-scripts allow-forms allow-popups"
      referrerPolicy="no-referrer"
      allow=""
      className={`h-full w-full border-0 bg-[#101014] ${className ?? ''}`}
    />
  );
}
