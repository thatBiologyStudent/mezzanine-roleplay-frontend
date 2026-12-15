import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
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

/**
 * Ships the ONNX runtime used by the optional meaning-based memory recall with the app (served at
 * /ort/), so it never comes from a CDN. Taken from the installed onnxruntime-web, so the runtime
 * always matches the version transformers.js was built against.
 *
 * The .wasm ships gzipped and is unpacked in the app (src/services/memory/semantic.ts): the desktop
 * build brotli-compresses every bundled file, fails to unpack this one, and then silently serves
 * index.html in its place. Vite's own unused copy of the wasm (ORT references it as a fallback)
 * is dropped so the app doesn't carry 27 MB twice.
 */
const ORT_MJS = 'ort-wasm-simd-threaded.asyncify.mjs';
const ORT_WASM = 'ort-wasm-simd-threaded.asyncify.wasm';
function onnxRuntimePlugin(): Plugin {
  const ortDir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
  let gzipped: Buffer | undefined;
  const wasmGz = () => (gzipped ??= zlib.gzipSync(fs.readFileSync(path.join(ortDir, ORT_WASM)), { level: 9 }));
  return {
    name: 'mezzanine-onnx-runtime',
    configureServer(server) {
      server.middlewares.use('/ort', (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        if (name === ORT_MJS) {
          res.setHeader('content-type', 'text/javascript');
          fs.createReadStream(path.join(ortDir, name)).pipe(res);
        } else if (name === `${ORT_WASM}.gz`) {
          res.setHeader('content-type', 'application/octet-stream');
          res.end(wasmGz());
        } else {
          next();
        }
      });
    },
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (/^assets\/ort-wasm.*\.wasm$/.test(fileName)) delete bundle[fileName];
      }
      this.emitFile({ type: 'asset', fileName: `ort/${ORT_MJS}`, source: fs.readFileSync(path.join(ortDir, ORT_MJS)) });
      this.emitFile({ type: 'asset', fileName: `ort/${ORT_WASM}.gz`, source: wasmGz() });
    },
  };
}

/** The app version, from tauri.conf.json: the one place it is set (see RELEASING.md). */
const APP_VERSION: string = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'src-tauri/tauri.conf.json'), 'utf8')
).version;

export default defineConfig(() => {
  return {
    define: {
      __APP_VERSION__: JSON.stringify(APP_VERSION),
    },
    plugins: [
      react(),
      tailwindcss(),
      corsRelayPlugin(),
      onnxRuntimePlugin(),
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
