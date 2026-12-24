#!/usr/bin/env node
// Plain Node HTTP server backed by a blood-web WASM app through @blood-web/core.
// It is the "blood-web (wasm)" benchmark target: no Next.js, no framework server.
//
// Usage: node bench/servers/blood-server.mjs [--port 4101] [--wasm <path>]
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

const port = Number(arg('port', '4101'));
const wasmPath = path.resolve(repoRoot, arg('wasm', 'examples/demo-app/dist/demo.wasm'));

const core = await import(pathToFileURL(path.join(repoRoot, 'packages/core/dist/index.js')).href);
const app = core.createApp(readFileSync(wasmPath));

// Hop-by-hop headers are owned by the HTTP server, never copied from the WASM response.
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || `127.0.0.1:${port}`;
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = name.toLowerCase();
      if (HOP_BY_HOP.has(lower) || lower === 'content-length' || lower === 'host') continue;
      for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
    }
    let body;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
    }
    const request = new Request(`http://${host}${req.url}`, { method: req.method, headers, body });
    const response = await app.handle(request);
    res.statusCode = response.status;
    res.statusMessage = response.statusText;
    for (const [name, value] of response.headers) {
      if (HOP_BY_HOP.has(name.toLowerCase())) continue;
      res.setHeader(name, value);
    }
    const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    if (cookies.length > 0) res.setHeader('set-cookie', cookies);
    const payload = Buffer.from(await response.arrayBuffer());
    res.end(payload);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: 'internal' }));
    console.error(err);
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`blood-server listening on http://127.0.0.1:${port} (wasm: ${wasmPath})`);
});
