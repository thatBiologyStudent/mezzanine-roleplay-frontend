import type { FolioDatabase } from '../../db';
import { platformFetch } from '../platform/http';
import { handleHostRequest, type Transport, type WireRequest, type WireResponse } from './protocol';

/**
 * Talk to a host over HTTP on the local network (`192.168.1.20:47321`).
 * `/hello` is tiny and answers fast, so a dead address shows up quickly. Sync calls carry
 * whole batches and full-size images (several MB each on the first sync), so they get as long
 * as the desktop host itself waits for an answer (120 s).
 */
export function httpTransport(address: string, helloTimeoutMs = 10_000, rpcTimeoutMs = 120_000): Transport {
  const base = /^https?:\/\//.test(address) ? address.replace(/\/+$/, '') : `http://${address}`;
  return {
    async send(req: WireRequest): Promise<WireResponse> {
      const res = await platformFetch(`${base}${req.path}`, {
        method: req.method,
        headers: req.method === 'POST' ? { ...req.headers, 'Content-Type': 'application/octet-stream' } : req.headers,
        body: req.method === 'POST' ? (req.body as BodyInit) : undefined,
        timeoutMs: req.path === '/hello' ? helloTimeoutMs : rpcTimeoutMs,
      });
      return {
        status: res.status,
        contentType: res.headers.get('content-type') ?? '',
        body: new Uint8Array(await res.arrayBuffer()),
      };
    },
  };
}

/** Call a host database directly (tests, or two databases in one process). */
export function directTransport(host: FolioDatabase): Transport {
  return {
    send: (req) =>
      handleHostRequest(host, {
        ...req,
        // Copy, as a real network hop would.
        body: req.body.slice(),
        headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v])),
      }),
  };
}
