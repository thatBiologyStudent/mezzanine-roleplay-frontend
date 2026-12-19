// Renders one hidden AddonFrame per background-running extension (see
// backgroundHost.ts). Must be mounted inside ToastProvider (AddonFrame uses
// useToast). The wrapper keeps the frames out of layout without display:none,
// so the iframes keep running.
import { useEffect, useState } from 'react';
import {
  getBackgroundChatId,
  getRunningBackground,
  markBackgroundReady,
  setBackgroundBridge,
  subscribeBackground,
  sweepIdle,
  syncBackgroundAddons,
} from '../../services/addons/backgroundHost';
import type { AddonInfo } from '../../services/addons/types';
import { AddonFrame } from './AddonFrame';

export function BackgroundAddonHost({
  addons,
  getOpenChat,
}: {
  addons: AddonInfo[];
  getOpenChat: () => { chatId: string } | null;
}) {
  const [running, setRunning] = useState<AddonInfo[]>(() => getRunningBackground());

  useEffect(() => subscribeBackground(() => setRunning(getRunningBackground())), []);

  // Reconcile with the installed list: stop removed/non-extension addons,
  // refresh the stored AddonInfo of the rest. A globally disabled addon stays
  // running (a chat override can switch it on for one chat); the idle sweep
  // stops it once nothing calls it.
  useEffect(() => {
    syncBackgroundAddons(addons);
  }, [addons]);

  // Idle sweep: background addons unused for 5 minutes are stopped.
  useEffect(() => {
    const timer = setInterval(() => sweepIdle(), 60000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed h-0 w-0 overflow-hidden">
      {running.map((addon) => (
        <AddonFrame
          key={addon.id}
          addon={addon}
          hidden
          runWhenDisabled
          getOpenChat={() => {
            // While a slot call is running for a chat, model choice follows that
            // chat; otherwise the user's open chat.
            const chatId = getBackgroundChatId(addon.id);
            return chatId ? { chatId } : getOpenChat();
          }}
          onBridge={(bridge) => setBackgroundBridge(addon.id, bridge)}
          onReady={() => markBackgroundReady(addon.id)}
        />
      ))}
    </div>
  );
}
