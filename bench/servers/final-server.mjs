#!/usr/bin/env node
// Plain Node HTTP server backed by a WASM app through @final/core/node.
// It is the "final (wasm)" benchmark target: no Next.js, no framework server.
//
// Usage: node bench/servers/final-server.mjs [--port 4101] [--wasm <path>]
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
const node = await import(pathToFileURL(path.join(repoRoot, 'packages/core/dist/node.js')).href);
const app = core.createApp(readFileSync(wasmPath));

const server = http.createServer(node.createNodeListener(app));
server.listen(port, '127.0.0.1', () => {
  console.log(`final-server listening on http://127.0.0.1:${port} (wasm: ${wasmPath})`);
});
