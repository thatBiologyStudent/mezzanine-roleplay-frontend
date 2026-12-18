import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  hostLabel,
  IMAGE_BACKEND_LABELS,
  imageBackendUsesKey,
  PORTED_IMAGE_BACKENDS,
} from '../../services/llm/presets';
import { DEFAULT_MAX_PARALLEL } from '../../services/platform/http';
import type { AppSettings, ImageBackendType, ImageConnection } from '../../types';
import { useToast } from '../ui/ToastProvider';

interface ImageConnectionsPanelProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
}

const inputCls =
  'mt-1 w-full rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-3 py-1.5 text-xs text-[#ECEAE4] focus:border-[#D99B3E] focus:outline-none';

const DEFAULT_URLS: Record<ImageBackendType, string> = {
  openai: 'https://api.openai.com/v1',
  a1111: 'http://127.0.0.1:7860',
  comfyui: 'http://127.0.0.1:8188',
  sogni: 'https://api.sogni.ai/v1',
  // Ported backends (service layer only so far; the picker UI comes in a later run).
  cloudflare: 'https://api.cloudflare.com/client/v4/accounts',
  nvidia: 'https://ai.api.nvidia.com/v1',
  civitai: 'https://orchestration.civitai.com',
  gemini: 'https://generativelanguage.googleapis.com',
  chat_image: 'https://openrouter.ai/api/v1',
  sdnext: 'http://127.0.0.1:7860',
};

const CORE_BACKENDS: ImageBackendType[] = ['openai', 'a1111', 'comfyui', 'sogni'];

/** The backend options, grouped: the original four, then the ported ones. */
function BackendOptions() {
  const option = (b: ImageBackendType) => (
    <option key={b} value={b}>
      {IMAGE_BACKEND_LABELS[b]}
    </option>
  );
  return (
    <>
      <optgroup label="Image backends">{CORE_BACKENDS.map(option)}</optgroup>
      <optgroup label="More providers">{PORTED_IMAGE_BACKENDS.map(option)}</optgroup>
    </>
  );
}

/** What uses an image connection, by name. */
function usersOf(draft: AppSettings, id: string): string[] {
  return [
    ...draft.saved_image_models.filter((m) => m.connection_id === id).map((m) => m.label || m.model),
    ...(draft.image_profile.connection_id === id ? ['Images profile'] : []),
    ...(draft.spicy_image_profile.connection_id === id ? ['Spicy Image profile'] : []),
  ];
}

/** Image provider accounts. Several per backend are fine (e.g. two Sogni tokens). */
export function ImageConnectionsPanel({ draft, setDraft }: ImageConnectionsPanelProps) {
  const { confirm } = useToast();
  const [newBackend, setNewBackend] = useState<ImageBackendType>('openai');
  const connections = draft.image_connections ?? [];

  const patch = (id: string, change: Partial<ImageConnection>) =>
    setDraft((prev) => ({
      ...prev,
      image_connections: prev.image_connections.map((c) => (c.id === id ? { ...c, ...change } : c)),
    }));

  const add = () => {
    const same = connections.filter((c) => c.backend === newBackend).length;
    const conn: ImageConnection = {
      id: `img-${crypto.randomUUID().slice(0, 8)}`,
      name: same > 0 ? `${IMAGE_BACKEND_LABELS[newBackend]} ${same + 1}` : IMAGE_BACKEND_LABELS[newBackend],
      backend: newBackend,
      base_url: DEFAULT_URLS[newBackend],
      api_key: '',
    };
    setDraft((prev) => ({ ...prev, image_connections: [...prev.image_connections, conn] }));
  };

  const remove = async (conn: ImageConnection) => {
    const users = usersOf(draft, conn.id);
    if (users.length > 0) {
      await confirm({
        title: `${conn.name} is still in use`,
        description: `Used by: ${users.join(', ')}.\n\nPick another connection for them (image profiles below, saved image models in the Model Library) or delete those models first, then remove this connection.`,
        confirmLabel: 'OK',
        cancelLabel: 'Close',
      });
      return;
    }
    const ok = await confirm({
      title: `Remove ${conn.name}?`,
      description: imageBackendUsesKey(conn.backend)
        ? 'Its URL and key are deleted from this device.'
        : 'Its URL is deleted from this device.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setDraft((prev) => ({ ...prev, image_connections: prev.image_connections.filter((c) => c.id !== conn.id) }));
  };

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-[#ECEAE4]">Image Connections</h3>
        <p className="mt-0.5 text-xs text-[#9C988D]">
          Your image provider accounts and servers. Add the same backend more than once for separate keys (for
          example one Sogni token for normal and one for spicy images). The profiles below and each saved image model
          use one connection; a URL and key typed in directly is added here when you save.
        </p>
      </div>

      {connections.length === 0 && <p className="text-[11px] text-[#706D64]">No image connections yet.</p>}
      <ul className="space-y-2">
        {connections.map((c) => {
          const users = usersOf(draft, c.id);
          return (
            <li key={c.id} className="rounded-lg border border-[#24242E] bg-[#141419] p-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1fr_auto]">
                <label className="block">
                  <span className="text-[11px] text-[#9C988D]">Name</span>
                  <input type="text" value={c.name} onChange={(e) => patch(c.id, { name: e.target.value })} className={inputCls} />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#9C988D]">Backend</span>
                  <select
                    value={c.backend}
                    onChange={(e) => {
                      const backend = e.target.value as ImageBackendType;
                      patch(c.id, { backend, base_url: DEFAULT_URLS[backend] });
                    }}
                    className={inputCls}
                  >
                    <BackendOptions />
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => void remove(c)}
                  aria-label={`Remove image connection ${c.name}`}
                  className="self-end rounded-lg p-2 text-[#706D64] hover:bg-white/5 hover:text-[#E36574]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
                <label className={`block ${imageBackendUsesKey(c.backend) ? '' : 'sm:col-span-3'}`}>
                  <span className="text-[11px] text-[#9C988D]">{imageBackendUsesKey(c.backend) ? 'Base URL' : 'Server URL'}</span>
                  <input
                    type="url"
                    value={c.base_url}
                    onChange={(e) => patch(c.id, { base_url: e.target.value })}
                    placeholder={DEFAULT_URLS[c.backend]}
                    className={`${inputCls} font-mono`}
                  />
                </label>
                {imageBackendUsesKey(c.backend) && (
                  <label className="block sm:col-span-2">
                    <span className="text-[11px] text-[#9C988D]">
                      {c.backend === 'sogni' ? 'API key / token' : 'API key'} (stored on this device)
                    </span>
                    <input
                      type="password"
                      value={c.api_key}
                      onChange={(e) => patch(c.id, { api_key: e.target.value })}
                      placeholder={c.backend === 'sogni' ? 'sogni_…' : 'Paste API key…'}
                      className={`${inputCls} font-mono`}
                    />
                  </label>
                )}
                <label className="block">
                  <span className="text-[11px] text-[#9C988D]">Max parallel requests</span>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    value={c.max_parallel ?? ''}
                    placeholder={String(DEFAULT_MAX_PARALLEL)}
                    onChange={(e) =>
                      patch(c.id, {
                        max_parallel: e.target.value
                          ? Math.max(1, Math.min(16, Number(e.target.value) || 1))
                          : undefined,
                      })
                    }
                    title="Simultaneous requests to this host; extra requests wait in a queue."
                    className={`${inputCls} font-mono tabular-nums`}
                  />
                </label>
              </div>
              <p className="mt-1.5 text-[10px] text-[#706D64]">
                {hostLabel(c.base_url)} · {users.length > 0 ? `used by ${users.join(', ')}` : 'not used yet'}
              </p>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={newBackend}
          onChange={(e) => setNewBackend(e.target.value as ImageBackendType)}
          aria-label="Backend for the new image connection"
          className="rounded-lg border border-[#2A2A34] bg-[#0E0E12] px-2.5 py-1.5 text-xs text-[#ECEAE4]"
        >
          <BackendOptions />
        </select>
        <button
          type="button"
          onClick={add}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2C2C36] bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#ECEAE4] hover:bg-[#22222C]"
        >
          <Plus className="h-3.5 w-3.5 text-[#D99B3E]" /> Add image connection
        </button>
      </div>
    </section>
  );
}
