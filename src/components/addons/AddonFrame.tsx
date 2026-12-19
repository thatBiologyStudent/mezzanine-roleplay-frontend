// Hosts one installed addon in a sandboxed iframe and wires the message bridge.
// Must be rendered inside ToastProvider (the ui.toast built-in uses useToast).
//
// Dev records (source.kind === 'dev') load from the author's local dev server
// instead of the mzaddon protocol. The protocol's CSP does NOT apply there — the
// dev server's own headers rule the page — so network limits are not enforced for
// dev pages (net.fetch's host check still is). The bridge never trusts
// event.origin (it is "null" for every sandboxed frame, dev included); it matches
// event.source against the frame window, which works the same for dev frames.
import { useEffect, useMemo, useRef, useState } from 'react';
import { addonBaseUrl, addonFrameSrc } from '../../services/addons/api';
import { createBridge, type AddonHandler, type Bridge } from '../../services/addons/bridge';
import { fetchDevManifest } from '../../services/addons/dev';
import { createApiHandlers } from '../../services/addons/handlers';
import { createHostDeps } from '../../services/addons/hostDeps';
import type { AddonInfo, Manifest } from '../../services/addons/types';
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
  /** Called with the bridge right after createBridge, and with null in the effect cleanup. */
  onBridge?: (bridge: Bridge | null) => void;
  /** Called when the addon's hello arrives (the bridge's onHello). */
  onReady?: () => void;
  /** Keep the iframe running but out of layout (background addons). Never display:none. */
  hidden?: boolean;
  /** Run even when the addon is disabled globally: a chat override can switch it
   *  on for one chat, so background frames skip the disabled placeholder and the
   *  bridge effect's `!addon.enabled` early return. */
  runWhenDisabled?: boolean;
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
  onBridge,
  onReady,
  hidden,
  runWhenDisabled,
}: AddonFrameProps) {
  const { notify } = useToast();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  // Always-current props for the bridge created once per addon.
  const latest = useRef({ context, handlers, onDone, notify, onTitle, getOpenChat, onBridge, onReady, runWhenDisabled });
  latest.current = { context, handlers, onDone, notify, onTitle, getOpenChat, onBridge, onReady, runWhenDisabled };

  // Dev records carry no files on disk, so their manifest comes from the dev
  // server itself (fetched live, like the page). Installed addons read theirs
  // from disk via addons_list.
  const devUrl = addon.source.kind === 'dev' ? addon.source.url : null;
  const isDev = devUrl !== null;
  const [devManifest, setDevManifest] = useState<Manifest | null>(null);
  const [devError, setDevError] = useState<string | null>(null);

  useEffect(() => {
    if (!devUrl) return;
    let cancelled = false;
    setDevManifest(null);
    setDevError(null);
    fetchDevManifest(devUrl)
      .then((m) => {
        if (!cancelled) setDevManifest(m);
      })
      .catch((err) => {
        if (!cancelled) setDevError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [devUrl]);

  const manifest = isDev ? devManifest : addon.manifest;

  const src = useMemo(() => {
    if (!manifest) return null;
    // addonBaseUrl needs the Tauri runtime; dev frames never call it.
    return addonFrameSrc(addon, manifest, isDev ? '' : addonBaseUrl());
  }, [addon, manifest, isDev]);

  useEffect(() => {
    if ((!addon.enabled && !latest.current.runWhenDisabled) || !manifest) return;
    const theme = { mode: 'dark' as const, tokens: readThemeTokens() };

    // The real API handlers, built once per addon identity; their deps read settings
    // fresh per call and reach the current props through `latest`.
    const deps = createHostDeps({
      notify: (toast) => latest.current.notify(toast),
      getOpenChat: () => latest.current.getOpenChat?.() ?? null,
      setTitle: (_addonId, title) => latest.current.onTitle?.(title),
      addonName: manifest.name ?? addon.id,
      addonId: addon.id,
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
      onHello: () => latest.current.onReady?.(),
    });
    latest.current.onBridge?.(bridge);
    return () => {
      latest.current.onBridge?.(null);
      bridge.dispose();
    };
    // Recreate only when the addon identity changes; props flow through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addon.id, addon.enabled, manifest, addon.grantedPermissions]);

  if (!addon.enabled && !runWhenDisabled) {
    return (
      <div className={`flex h-full w-full items-center justify-center bg-[#0B0B0D] text-sm text-[#9C988D] ${className ?? ''}`}>
        {manifest?.name ?? addon.id} is disabled.
      </div>
    );
  }
  if (isDev && devError) {
    return (
      <div className={`flex h-full w-full items-center justify-center bg-[#0B0B0D] p-6 text-center text-sm text-[#9C988D] ${className ?? ''}`}>
        Could not load the dev addon: {devError}
      </div>
    );
  }
  if (!manifest || !src) {
    return (
      <div className={`flex h-full w-full items-center justify-center bg-[#0B0B0D] text-sm text-[#9C988D] ${className ?? ''}`}>
        {isDev ? 'Loading the dev addon…' : "This addon's files could not be read."}
      </div>
    );
  }

  return (
    <iframe
      ref={iframeRef}
      src={src}
      title={manifest.name}
      sandbox="allow-scripts allow-forms allow-popups"
      referrerPolicy="no-referrer"
      allow=""
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
      className={
        hidden
          ? `pointer-events-none absolute h-0 w-0 opacity-0 ${className ?? ''}`
          : `h-full w-full border-0 bg-[#101014] ${className ?? ''}`
      }
    />
  );
}
