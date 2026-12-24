# @blood-web/next

Next.js adapters for the [blood-web](../../docs/CONTRACT.md) framework: run a Blood
`BloodApp` (WASM, WASM ABI v1) behind Next.js App Router route handlers or Pages
Router API routes.

The package is TypeScript ESM and has two entry points:

| Entry point | Contents | Runtime |
|---|---|---|
| `@blood-web/next` | `createRouteHandlers` and shared request rewriting | Runtime-agnostic (no Node-only imports) |
| `@blood-web/next/pages` | `createApiHandler` plus Node request/response types | Node runtime only |

`next` is a peer dependency (`>=14.0.0`; developed and verified against Next.js
16.5.3). `@blood-web/core` is a runtime dependency that supplies the `BloodApp`
interface (`createApp`, `loadApp`, `handle`, `fetch`, `handleRaw`).

## Install

```bash
npm install @blood-web/next @blood-web/core next
```

Build the package from a checkout with:

```bash
npm run build      # tsc -> dist/
npm run typecheck  # tsc --noEmit
```

## App Router

Create a catch-all route file so every HTTP method and path below the mount point
reaches Blood:

```ts
// app/api/[[...path]]/route.ts
import { createRouteHandlers } from '@blood-web/next';
import { app } from '../../../lib/blood'; // a BloodApp loaded once (see below)

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS } = createRouteHandlers(app);
```

`createRouteHandlers(app, options?)` returns seven handlers with the signature
`(request: Request | NextRequest, ctx?: unknown) => Promise<Response>`. Each
handler rewrites the request (when `basePath` is configured), calls
`app.handle(request)`, and returns the Web `Response` produced by the Blood
WASM module. The optional Next.js `ctx` argument is accepted and ignored; the
catch-all path parameters stay in the request URL.

Loading the WASM module in a Node route file (synchronously once at module
scope; `readFileSync` + `createApp` is what the example app does):

```ts
// lib/blood.ts
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp, type BloodApp } from '@blood-web/core';

export const app: BloodApp = createApp(readFileSync(path.join(process.cwd(), 'public', 'demo.wasm')));
```

`lib/blood.ts` uses Node's `fs`, so the route file must export
`export const runtime = 'nodejs'`.

### `basePath`

Use `basePath` when the Next.js catch-all route is mounted under a prefix that
the Blood app does not know about. The blood-web demo app owns `/api/...`
routes directly, so `examples/next-app` omits `basePath`. For an app whose Blood
routes are `/`, `/hello/{name}`, ... mounted under `/api`, `basePath: '/api'`
maps requests as follows:

| Incoming request | Path handed to `app.handle` |
|---|---|
| `/api` or `/api/` | `/` |
| `/api/hello/ada` | `/hello/ada` |
| `/api/hello/ada?shout=1` | `/hello/ada?shout=1` |

Rules implemented by the adapter:

- The prefix is normalized (`api`, `/api/`, `/api` all become `/api`; `/` becomes
  no prefix).
- Only a whole path segment is stripped: `/api` matches itself and `/api/...`,
  never `/apix`.
- The query string is preserved.
- Method, headers, and body bytes are preserved: the handler builds a new Web
  `Request` around the stripped URL and buffers the original body bytes.
- A request whose pathname is not under `basePath` is answered with
  `404 {"error":"not_found"}` (`application/json`) without calling Blood.
- With no `basePath`, the request URL is passed through unchanged; point Blood
  routes at `/api/...` directly and omit the option.

If `app.handle` throws despite the core runtime's trap handling, the handler
answers `500 {"error":"internal"}`.

## Pages Router (Node runtime only)

Import from the `./pages` subpath so App Router bundles never pull in the
Node-specific module (it uses `Buffer` and Node request/response shapes):

```ts
// pages/api/[[...path]].ts
import { createApiHandler } from '@blood-web/next/pages';
import { app } from '../../../lib/blood';

export const config = { api: { bodyParser: false } };

export default createApiHandler(app, { basePath: '/api' });
```

`createApiHandler(app, options?)` returns `(req, res) => Promise<void>`. It:

1. Builds a Web `Request` from the Node request: `method`, `url`
   (relative URLs are resolved against the `Host` header and
   `X-Forwarded-Proto` or `req.socket.encrypted`), `headers`, and body.
2. Body handling:
   - If `req.body` is present (Next.js default body parser), `Buffer`,
     `Uint8Array`, `ArrayBuffer`, or string values are passed through as bytes;
     an object (for example parsed JSON) is serialized with `JSON.stringify`,
     and `content-type: application/json` is added if the header is absent.
     `content-length` is rewritten to the actual byte length.
   - If `req.body` is absent but the request has `content-length` (non-zero) or
     `transfer-encoding` and is an async iterable/stream, the raw body stream is
     read (this is the path used with `bodyParser: false`).
3. Applies `basePath` exactly as the App Router adapter does (outside-prefix
   requests get `404 {"error":"not_found"}`).
4. Calls `app.handle(webRequest)`.
5. Writes `statusCode` and `statusMessage`, every response header (repeated
   headers such as `set-cookie` are forwarded as arrays; `Headers.getSetCookie()`
   is used when present), and the response body bytes via `res.end()`. `HEAD`
   requests and `204`/`304` responses are written without a body.

`NodeRequestLike` and `NodeResponseLike` are structural types, so they accept
real `IncomingMessage`/`ServerResponse` objects as well as test doubles.

## Runtimes

- **Node runtime — verified.** `examples/next-app` runs on Next.js 16.5.3 with
  React 19.3.1, Node 20.19.2. `npm run build` succeeds and `node --test tests/next`
  starts the production server and checks the full demo API contract over HTTP
  (health, hello, echo, items, cookies, binary, mirror, CORS, auth, redirect,
  204/HEAD, error routes, 70 KB echo, sequential state) through
  `createRouteHandlers(app)`. The checked-in example uses the App Router; the
  `@blood-web/next/pages` adapter is implemented for Node but is not exercised
  by the Next.js conformance suite.
- **Edge runtime — documented, not verified.** `@blood-web/next` (the main
  entry) imports only types from `next/server` (erased at compile time) and has
  no Node built-in imports, so `createRouteHandlers` does not itself depend on
  Node APIs and is intended to work on edge runtimes. To run there:
  - load the WASM without `fs` — for example with
    `loadApp(new URL('/demo.wasm', request.url))` from `@blood-web/core` or by
    importing the binary as a module asset;
  - do not import `@blood-web/next/pages` on the edge (it is Node-only);
  - keep the catch-all wiring the same.

  Edge execution was not tested in this environment (Next.js 16.5.3 on Node is
  what `tests/next` exercises), and some edge platforms impose their own limits
  on WebAssembly instantiation, so validate on your target platform.
