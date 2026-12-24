# @blood-web/core

TypeScript runtime for `blood-web` WASM apps implementing **WASM ABI v1**.

- ESM, zero runtime dependencies, no Node-only APIs in the main entry.
- Works in Node 20+, Bun, and edge runtimes (`Request` / `Response` / `fetch` globals).
- Node-only file loading lives behind `@blood-web/core/node`.

## Usage

```ts
import { createApp, loadApp } from '@blood-web/core';

// From a URL (edge / Node / Bun):
const app = await loadApp('https://example.com/demo.wasm');
const res = await app.handle(new Request('http://localhost/api/health'));

// Or from bytes / a WebAssembly.Module:
const app2 = createApp(wasmBytes);
const res2 = await app2.fetch('http://localhost/api/hello/ada');
```

Node file loading (not edge-safe, kept out of the main entry):

```ts
import { loadAppFromFile } from '@blood-web/core/node';
const app = await loadAppFromFile('./examples/demo-app/dist/demo.wasm');
```

API:

```ts
createApp(source: WebAssembly.Module | BufferSource, options?: { imports?: WebAssembly.Imports }): BloodApp
loadApp(source: string | URL | BufferSource, options?: { imports?: WebAssembly.Imports }): Promise<BloodApp>

interface BloodApp {
  handle(request: Request): Promise<Response>;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  handleRaw(request: Uint8Array | string): Uint8Array;
}
```

## ABI behavior

- Instantiates with an empty import object unless `options.imports` is passed, and calls
  `__wasm_call_ctors` once if exported.
- 32-bit pointers and sizes are passed unsigned (`>>> 0`); the `blood_fw_call` `i64` return is a `BigInt`.
- A negative return means the output buffer was too small: the runtime frees the old buffer,
  allocates at least `-n` bytes, and retries.
- Both input and output buffers are freed in a `finally` block on every path, and no typed-array
  view is kept across `blood_alloc` / `blood_free` / `memory.grow`.
- Requests are serialized as HTTP/1.1 wire bytes: `pathname + search` target, `Host` from the
  existing header or the URL host, copied request headers, `Content-Length` when a body exists,
  `Connection: close`, CRLFCRLF, then body bytes.
- Responses parse status code, reason phrase, headers (repeated headers such as `Set-Cookie`
  are appended, not overwritten), and body. `HEAD` keeps headers with a null body; `204`, `205`,
  and `304` get a null body. Hop-by-hop wire headers (RFC 9110 §7.6.1: `Connection`,
  `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade`, `Proxy-*`) describe the
  one-shot WASM exchange and are not copied onto the Web `Response`, so a server that returns
  the `Response` keeps its own connection handling.
- A WASM trap or malformed WASM response during `handle` / `fetch` becomes a `500`
  `{"error":"internal"}` JSON response.

## Development

```bash
npm run typecheck   # tsc --noEmit
npm run build       # tsc -> dist/
npm test            # node --test test/
```

The tests run against the real demo WASM module at
`examples/demo-app/dist/demo.wasm` (build it with `scripts/build-wasm.sh` from the
repository root). Set `BLOOD_WASM_PATH=/path/to/app.wasm` (alias `BLOOD_WASM`) to
point the suite at a different build of the same contract.
