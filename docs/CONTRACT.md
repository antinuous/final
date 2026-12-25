# final contract (v1)

This file is the source of truth shared by the Blood framework, the demo app, the JS runtime, and the Next.js adapter. Do not change it without updating all four.

Naming: `Blood` refers to the language, runtime, and ABI (Blood compiler, `blood_alloc`, `blood_fw_call`, `X-Blood-Echo`, `BloodApp`); `final` is the framework name (`framework_name()`, the `/api/health` payload, the packages `@final/core` and `@final/next`).

## Toolchain and environment

- Blood compiler 0.0.22 on `PATH` (`$HOME/.blood/bin`), with `clang` and `wasm-ld` available for the `wasm32` target.
- Blood's `http` package is fetched by `blood pkg lock` at the compiler tag; it compiles to `wasm32-unknown-unknown --emit cdylib`.
- The demo app is `examples/demo-app/` (package `demo`, entry `demo.main`). It implements the full API surface below and builds to `examples/demo-app/dist/demo.wasm` (~398 KB, zero WASM imports), which is copied to `examples/next-app/public/demo.wasm`.
- Built and verified with Node 24.24.0 and npm (the packages support Node 20+), Next.js 16.5.3, React 19.3.1, Vinext 1.4.9.

## WASM ABI v1

Target: `blood build <entry> --target wasm32-unknown-unknown --emit cdylib -o <out>.wasm`.

Required exports (the Blood runtime already emits all except `blood_fw_call`):
- `memory`: exported linear memory (unsigned 32-bit addresses).
- `__wasm_call_ctors` (call once after instantiation if exported).
- `blood_alloc(size: u32, align: u32) -> u32` and `blood_free(ptr: u32, size: u32)`.
- `blood_fw_call(in_ptr: u32, in_len: u32, out_ptr: u32, out_len: u32) -> i64` (BigInt in JS).

Call semantics:
- Input buffer holds one complete HTTP/1.1 request message in wire form (request line + headers + CRLFCRLF + body, `Host` header present). The JS side builds it from a Web `Request`.
- The function runs the Blood `http.App` (routing + handlers) over that request and writes one complete HTTP/1.1 response message (status line + headers + `Content-Length` + `Connection: close` + CRLFCRLF + body) into the output buffer.
- Return `n >= 0`: `n` response bytes were written. Return `n < 0`: the output buffer was too small, retry with at least `-n` bytes. (Never write past `out_len`.)
- A WASM trap is an unhandled failure; JS catches it and answers 500. Handlers must return framework error responses instead of trapping on bad input.
- No WASM imports (the module must instantiate with an empty import object). `imports: []`.
- Stateless between calls except deliberate app state held in the WASM instance (e.g. in-memory items).

## Blood framework package (`final-framework/`, package name `web`)

Purpose: the reusable Blood-side web framework the demo app imports. It wraps Blood's `pkg/http` app layer (`http.App`, `http.RouterBuilder`, `http.Request`, `http.Response`, `http.call_raw`) and adds:
- a route table/handler API with path params, query access, JSON bodies, JSON/text/bytes/redirect/empty responses,
- middleware hooks (before/after; short-circuiting responses) including a CORS middleware and bearer auth check,
- consistent JSON errors: unmatched route -> 404 `{"error":"not_found"}`; wrong method on a known path -> 405 with `Allow` header and `{"error":"method_not_allowed"}`; handler failure -> 500 `{"error":"internal"}` (no trap),
- the wire serializer helper that turns the `http.TestRes` from `http.call_raw` into response bytes with the ABI framing above (so an app's `@export` is a thin call into the framework).

Pinned public API (namespace `web`, package `web`; keep these names and shapes; extra helpers are welcome):

```blood
pub fn framework_name() -> str                                             // "final"
pub fn serialize_response(res: http.TestRes, mut out: [u8]) -> i64         // ABI framing; bytes written or negative needed
pub fn call(req: [u8], mut out: [u8]) -> i64 needs { http.App }            // http.call_raw + serialize_response
pub fn json_error(status: u16, code: str) -> http.Response                 // {"error":"<code>"} application/json
pub fn not_found() -> http.Response                                         // 404 json_error "not_found"
pub fn method_not_allowed(allow: str) -> http.Response                     // 405 json_error + Allow header
pub fn internal_error() -> http.Response                                    // 500 json_error "internal"
pub fn redirect(status: u16, location: str) -> http.Response               // Location header, empty body
pub fn no_content() -> http.Response                                        // 204 empty
pub fn with_header(move res: http.Response, name: str, value: str) -> http.Response
pub fn cors_headers(move res: http.Response) -> http.Response               // Access-Control-Allow-* per demo table
pub fn cors_preflight() -> http.Response                                    // 204 + cors_headers
pub fn require_bearer(req: http.Request, token: str) -> Option<http.Response> // None = authorized, Some(401) with WWW-Authenticate: Bearer
```

App export glue (in the app package, which owns the `@export` and `ffi` list):

```blood
@export("blood_fw_call")
pub fn blood_fw_call(req: [u8], mut out: [u8]) -> i64 {
    provide { std.Unsafe } {
        provide { Demo } {
            web.call(req, mut out)
        }
    }
}
```

The demo layer declares `needs { std.Unsafe }` for its persistent item-state cell, and the compiler rejects a direct `provide { Demo }` when `Demo` needs `std.Unsafe`, so the export provides `std.Unsafe` around `Demo` and the `@export` function itself needs no effects.

Apps depend on it from the same workspace (see `workspace.blood`).

## Demo app (`examples/demo-app/`, package name `demo`, entry `demo.main`)

Namespace `demo`, `ffi: Ffi { symbols: ["blood_fw_call"] }`. Exports `blood_fw_call` per ABI v1. API surface (all JSON responses are `application/json`):

| Method + path | Behavior |
|---|---|
| `GET /api/health` | 200 `{"status":"ok","framework":"final"}` |
| `GET /api/hello/{name}` | 200 `{"hello":"<name>"}` with `{name}` percent-decoded; query `?shout=1` uppercases the greeting value; missing/empty name cannot match the route |
| `POST /api/echo` | 200 JSON `{"contentType":"<request content-type or empty>","body":"<request body as UTF-8 text>"}`, response header `X-Blood-Echo: yes` |
| `POST /api/items` | Body JSON `{"name":"..."}` -> 201 `{"id":<n>,"name":"..."}`; malformed/missing name -> 400 `{"error":"bad_request"}` |
| `GET /api/items` | 200 JSON array of stored items (starts empty; state lives in the WASM instance) |
| `GET /api/items/{id}` | 200 item JSON; unknown id -> 404 `{"error":"not_found"}` |
| `GET /api/redirect` | 302 with `Location: /api/health` |
| `GET /api/no-content` | 204 with empty body |
| `GET /api/protected` | `Authorization: Bearer secret` -> 200 `{"ok":true}`; otherwise 401 JSON `{"error":"unauthorized"}` with `WWW-Authenticate: Bearer` |
| `OPTIONS /api/cors` and `GET /api/cors` | CORS headers `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: content-type, authorization`; OPTIONS -> 204; GET -> 200 `{"cors":true}` |
| `GET /api/boom` | 500 JSON `{"error":"internal"}` through the framework error boundary |
| `GET /api/cookies` | 200 JSON `{"cookies":2}` with two `Set-Cookie` headers: `a=1; Path=/` and `b=2; Path=/` |
| `POST /api/mirror` | 200 JSON `{"method":"...","path":"...","query":"...","host":"...","contentType":"...","xCustom":"...","body":"..."}` echoing the request (absent headers become empty strings; `body` is the request body as UTF-8 text) |
| `GET /api/binary` | 200 `application/octet-stream` with the 256 bytes `0x00`..`0xff` in order |
| unknown path | 404 JSON `{"error":"not_found"}` |
| known path, other method | 405 JSON `{"error":"method_not_allowed"}` plus `Allow` header |

On the WASM wire every response includes `Connection: close` and, except on `204`, `Content-Length`. `204`, `205`, and `304` responses carry no payload. `HEAD` on a GET route returns the same status/headers without a body. The JS runtime (`@final/core`) parses that wire message and does not forward hop-by-hop headers (`Connection`, `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade`, `Proxy-*`, plus any header named by `Connection`) onto the Web `Response`, so the host server keeps its own connection handling.

Request limits (Blood `http` defaults): a request head over 8 KiB is refused with `414`, more than 32 header lines with `431`, and a request body over 1 MiB with `413` (plain-text error body).

## JS runtime package (`@final/core`, `packages/core`)

TypeScript, ESM, zero runtime dependencies, works in Node 20+, Bun, and edge runtimes (no Node-only APIs in the main entry).

```ts
export interface BloodApp {
  handle(request: Request): Promise<Response>;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  handleRaw(request: Uint8Array | string): Uint8Array; // synchronous ABI call
}
export function createApp(source: WebAssembly.Module | BufferSource, options?: { imports?: WebAssembly.Imports }): BloodApp;
export async function loadApp(source: string | URL | BufferSource, options?: {...}): Promise<BloodApp>; // fetch URL; accept fs-free bytes
```

Behavior:
- Web `Request` -> HTTP/1.1 bytes: request-target is pathname + search; `host` header from `Host` or URL host; copy end-to-end request headers (hop-by-hop headers, including anything named by `Connection`, are dropped); add `Content-Length` when a body exists; `Connection: close`.
- Response: parse status code, reason phrase, headers (preserve repeated headers such as `set-cookie` via `Headers.append`), and body bytes; construct a Web `Response` (no body for 204/205/304/HEAD, per fetch rules). Hop-by-hop wire headers (including headers named by `Connection`) are dropped; `Content-Length` and all end-to-end headers are kept.
- Buffer management through `blood_alloc` / `blood_free`: the input and output buffers are grow-only scratch buffers reused across calls, no typed-array view is kept across `memory.grow`, and a negative length retries with a larger output buffer.
- `handleRaw` exposes the raw byte-in/byte-out ABI for tests and non-fetch callers.
- Node listener (`@final/core/node`): `createNodeListener(app, options?)` returns a `node:http` listener that passes the incoming HTTP/1.1 request bytes unchanged to `blood_fw_call` and writes the returned bytes to the Node response, skipping Web `Request`/`Response` construction. It strips hop-by-hop headers (including anything named by `Connection`), preserves repeated end-to-end headers, sends no payload on `HEAD`/`204`/`205`/`304`, and answers `500 {"error":"internal"}` when the ABI call throws or returns a malformed response. `options.maxBodyBytes` (default 1 MiB) refuses larger bodies with `413` before buffering them.

## Next.js package (`@final/next`, `packages/next`)

```ts
export function createRouteHandlers(app: BloodApp, options?: { basePath?: string }): {
  GET(req: Request, ctx?: unknown): Promise<Response>;
  POST; PUT; PATCH; DELETE; HEAD; OPTIONS; // same signature
};
export function createApiHandler(app: BloodApp, options?: { basePath?: string }): (req: NodeRequestLike, res: NodeResponseLike) => Promise<void>; // Pages Router (Node runtime)
```

- App Router: catch-all route file `app/api/[[...path]]/route.ts` re-exports handlers from `createRouteHandlers`. The demo app owns the `/api/...` paths directly, so the example app calls `createRouteHandlers(app)` with no `basePath` and the (runtime-normalized) request pathname reaches Blood unchanged. `basePath` remains available for apps mounted under a prefix their Blood routes omit: for example `basePath: "/api"` strips that prefix so `/api/hello/ada` is handed to Blood as `/hello/ada`.
- Pages Router adapter: converts Node IncomingMessage (method, url, headers, body) to a Web Request, calls `app.handle`, writes status, headers, and body to the Node response. Bodies are buffered and re-framed with `Content-Length`, so chunked requests work; `204`, `205`, `304`, and `HEAD` write no body.
- Works under Next.js 16 App Router on the Node runtime (the example app). The `@final/next` entry point has no Node-only imports, so the same handlers can be used on the Edge runtime; the Edge runtime is not exercised by this repository's tests.
- Example app: `examples/next-app/`, App Router, catch-all route backed by `public/demo.wasm` (a copy of `examples/demo-app/dist/demo.wasm`). `lib/blood.ts` loads the wasm synchronously at module scope with `readFileSync` + `createApp`; `app/page.tsx` renders real server-side Blood responses (`/api/health`, `/api/hello/world`); `app/components/ClientDemo.tsx` calls `/api/health`, `/api/hello/ada`, `/api/items` (POST + GET), and `/api/nope` from the browser.

## Verification required

1. `blood check`, `blood lint`, and `blood test` pass at the repository root (a single smoke test covers the demo routes through the compiler).
2. `scripts/build-wasm.sh` builds `examples/demo-app/dist/demo.wasm` and copies it to `examples/next-app/public/demo.wasm`.
3. `packages/core`: `npm run typecheck && npm run build && npm test` passes. Its four tests cover the `createNodeListener` fast path against the real demo wasm: Node keep-alive framing, repeated `Set-Cookie` headers, binary bytes, request bodies with items state, and HEAD/404/405.
4. `packages/next`: `npm run typecheck` (and `npm run build`) passes.
5. Next.js conformance is the main gate: `npm run build` in `examples/next-app` succeeds, and `node --test tests/next/conformance.test.mjs` starts the real Next.js production server and checks the full demo contract over HTTP (health, hello, echo, mirror, items, cookies, binary, 302/204/401/404/405/500, CORS, HEAD, 70 KB echo, and sequential items state).
6. Everything is orchestrated end to end: `npm test` at the repository root runs `scripts/test-all.sh` (all stages above); `npm run wasm:build` runs `scripts/build-wasm.sh`. Own unit tests stay minimal on purpose; new contract coverage belongs in `tests/next`.
