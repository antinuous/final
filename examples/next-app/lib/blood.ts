import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp, type BloodApp } from '@blood-web/core';

const wasmPath = path.join(process.cwd(), 'public', 'demo.wasm');

/**
 * The real Blood demo WASM module, loaded synchronously once at module scope.
 * Node runtime only: app/api/[[...path]]/route.ts sets `runtime = 'nodejs'`.
 */
export const app: BloodApp = createApp(readFileSync(wasmPath));
