/**
 * Node.js-only entry point for @blood-web/core.
 * Import from "@blood-web/core/node"; the main entry never imports Node built-ins.
 */
import { readFile } from 'node:fs/promises';
import { createApp, type BloodApp, type CreateAppOptions } from './index.js';

export type { BloodApp, CreateAppOptions } from './index.js';

/** Load a blood-web WASM app from a filesystem path or file URL. */
export async function loadAppFromFile(path: string | URL, options?: CreateAppOptions): Promise<BloodApp> {
  const data = await readFile(path);
  // Copy into a plain ArrayBuffer-backed view (fs may hand back a pooled Buffer).
  const bytes = new Uint8Array(data.byteLength);
  bytes.set(data);
  return createApp(bytes, options);
}
