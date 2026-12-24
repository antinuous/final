# @final/core

TypeScript runtime for `final` WASM apps implementing **WASM ABI v1**.

- ESM, zero runtime dependencies, no Node-only APIs in the main entry.
- Works in Node 20+, Bun, and edge runtimes (`Request` / `Response` / `fetch` globals).
- Node-only file loading lives behind `@final/core/node`.

## Usage

```ts
import { createApp, loadApp } from '@final/core';

// From a URL (edge / Node / Bun):
const app = await loadApp('https://example.com/demo.wasm');
const res = await app.handle(new Request('http://localhost/api/health'));

// Or from bytes / a WebAssembly.Module:
const app2 = createApp(wasmBytes);
const res2 = await app2.fetch('http://localhost/api/hello/ada');
```

Node file loading (not edge-safe, kept out of the main entry):

```ts
import { loadAppFromFile } from '@final/core/node';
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

## Node listener (`@final/core/node`)

```ts
import { createNodeListener } from '@final/core/node';
import http from 'node:http';

http.createServer(createNodeListener(app)).listen(3000);
```

`createNodeListener(app, options?)` returns a Node `http` request listener that hands the
incoming HTTP/1.1 head and body bytes straight to the raw `blood_fw_call` ABI and writes the
returned bytes to the Node response. It skips Web `Request`/`Response` construction, strips
hop-by-hop headers (including anything named by `Connection`), keeps repeated end-to-end
headers (such as multiple `Set-Cookie` values), sends no payload on `HEAD`, `204`, `205`, or
`304`, and answers `500 {"error":"internal"}` when the WASM call throws or returns a malformed
response. `options.maxBodyBytes` caps the buffered body (default 1 MiB, matching Blood's
`http.Config.max_body`); a larger body is refused with `413` before it reaches WASM.

## ABI behavior

- Instantiates with an empty import object unless `options.imports` is passed, and calls
  `__wasm_call_ctors` once if exported.
- 32-bit pointers and sizes are passed unsigned (`>>> 0`); the `blood_fw_call` `i64` return is a `BigInt`.
- The input and output buffers are grow-only scratch buffers reused across calls, so a request
  does not allocate inside WASM memory; no typed-array view is kept across `blood_alloc` /
  `memory.grow`.
- A negative return means the output buffer was too small: the runtime frees the old output
  buffer, allocates at least `-n` bytes, and retries.
- Requests are serialized as HTTP/1.1 wire bytes: `pathname + search` target, `Host` from the
  existing header or the URL host, copied end-to-end request headers, `Content-Length` when a
  body exists, `Connection: close`, CRLFCRLF, then body bytes. Hop-by-hop request headers
  (including anything named by `Connection`) are never copied, so chunked bodies are re-framed
  by `Content-Length`.
- Responses parse status code, reason phrase, headers (repeated headers such as `Set-Cookie`
  are appended, not overwritten), and body. `HEAD` keeps headers with a null body; `204`, `205`,
  and `304` get a null body. Hop-by-hop wire headers (RFC 9110 §7.6.1: `Connection`,
  `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade`, `Proxy-*`, plus any header
  named by `Connection`) describe the one-shot WASM exchange and are not copied onto the Web
  `Response`, so a server that returns the `Response` keeps its own connection handling.
- A WASM trap or malformed WASM response during `handle` / `fetch` becomes a `500`
  `{"error":"internal"}` JSON response.

## Development

```bash
npm run typecheck   # tsc --noEmit
npm run build       # tsc -> dist/
npm test            # node --test test/*.test.mjs (run build first)
```

The tests run against the real demo WASM module at
`examples/demo-app/dist/demo.wasm` (build it with `scripts/build-wasm.sh` from the
repository root).
