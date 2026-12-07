import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import type {IncomingMessage, ServerResponse} from 'http';
import {defineConfig, type Plugin} from 'vite';

/**
 * Same-origin relay for APIs that don't send CORS headers (e.g. Sogni) when the
 * app runs in a plain browser. Requests must carry `x-folio-proxy: 1`; browsers
 * can't send that header cross-origin without a CORS preflight this endpoint
 * never approves, so other websites cannot use it. Desktop (Tauri) builds don't
 * need it.
 */
function corsRelayPlugin(): Plugin {
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (req.headers['x-folio-proxy'] !== '1') {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }
      const target = new URL(req.url ?? '', 'http://local').searchParams.get('url') ?? '';
      if (!/^https:\/\//i.test(target)) {
        res.statusCode = 400;
        res.end('Only https targets are allowed');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const headers: Record<string, string> = {};
      for (const name of ['authorization', 'content-type', 'accept', 'idempotency-key']) {
        const value = req.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }
      const upstream = await fetch(target, {
        method: req.method,
        headers,
        body: chunks.length > 0 && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined,
      });
      res.statusCode = upstream.status;
      const contentType = upstream.headers.get('content-type');
      if (contentType) res.setHeader('content-type', contentType);
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (err) {
      res.statusCode = 502;
      res.end(`Relay error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  return {
    name: 'folio-cors-relay',
    configureServer(server) {
      server.middlewares.use('/__proxy', (req, res) => void handler(req, res));
    },
    configurePreviewServer(server) {
      server.middlewares.use('/__proxy', (req, res) => void handler(req, res));
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      corsRelayPlugin(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : { ignored: ['**/src-tauri/**'] },
    },
  };
});
