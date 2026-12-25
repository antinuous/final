<p align="center"><img src="assets/banner.png" alt="final: a WASM web framework written in Blood" width="100%"></p>

<p align="center">
  <a href="https://github.com/antinuous/final"><img src="assets/github.svg" alt="GitHub"></a>
  <img src="assets/badge-blood.svg" alt="Blood 0.0.22">
  <img src="assets/badge-wasm.svg" alt="target wasm32">
  <img src="assets/badge-abi.svg" alt="WASM ABI v1">
  <img src="assets/badge-nextjs.svg" alt="Next.js 16">
  <img src="assets/badge-deps.svg" alt="zero runtime dependencies">
</p>

**final** is a web framework written in [Blood](https://blood-lang.org) that compiles to a single WebAssembly module and answers fetch-style `Request`s from JavaScript: plain Node or Bun servers, edge runtimes, and Next.js App Router or Pages Router routes.

One module, no WASM imports, no stubs, no mocks. The Next.js conformance suite runs every contract route through the real production server and the real `demo.wasm`.

## What is in here

| Path | What it is |
|---|---|
| `final-framework/` | The Blood framework package `web`: route builder helpers, JSON errors, CORS and bearer-auth middleware, and the ABI wire serializer |
| `examples/demo-app/` | The demo API written in Blood (`main.blood`); builds to `dist/demo.wasm` (400 KB, zero WASM imports) |
| `packages/core/` | `@final/core`: WASM ABI v1 runtime for JavaScript (edge-safe, zero runtime dependencies) plus `@final/core/node` (`loadAppFromFile`, `createNodeListener`) |
| `packages/next/` | `@final/next`: App Router `createRouteHandlers` and Pages Router `createApiHandler` |
| `examples/next-app/` | Next.js 16.5.3 App Router app serving the Blood API through `app/api/[[...path]]/route.ts` |
| `tests/next/` | Next.js conformance suite against the real production server (24 tests) |
| `bench/` | Benchmark harness for final, Next.js, and Vinext, results, launch video, balls comparison video |
| `assets/` | Brand assets in the Blood site style, including the blood-drop GitHub badge, and the OpenMono font |
| `docs/CONTRACT.md` | The ABI v1, framework, demo API, and adapter contract |

The two JavaScript packages are local workspace packages in this repository; they are not published to npm.

## Quick start

```js
// Node 20+ (or Bun / edge runtime)
import { readFileSync } from 'node:fs';
import { createApp } from '@final/core';

const app = createApp(readFileSync('examples/demo-app/dist/demo.wasm'));

const res = await app.handle(new Request('http://localhost/api/hello/ada'));
console.log(res.status, await res.json()); // 200 { hello: 'ada' }
```

Plain Node HTTP server on the raw ABI fast path (no Web `Request`/`Response` objects per request):

```js
import http from 'node:http';
import { createApp } from '@final/core';
import { createNodeListener } from '@final/core/node';

const app = createApp(readFileSync('examples/demo-app/dist/demo.wasm'));
http.createServer(createNodeListener(app)).listen(3000);
```

Or load the module from a URL with `loadApp('https://example.com/demo.wasm')`.

Next.js App Router, complete wiring (as in `examples/next-app`):

```ts
// lib/blood.ts — Node runtime only
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp } from '@final/core';
export const app = createApp(readFileSync(path.join(process.cwd(), 'public', 'demo.wasm')));

// app/api/[[...path]]/route.ts
import { createRouteHandlers } from '@final/next';
import { app } from '../../../lib/blood';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS } = createRouteHandlers(app);
```

The Blood demo app owns the `/api/...` routes, so no `basePath` is set. `createRouteHandlers(app, { basePath: '/api' })` is there for apps whose Blood routes omit the prefix. Pages Router apps use `createApiHandler(app)` from `@final/next/pages`.

## The WASM ABI, in short

`blood build demo.main --target wasm32-unknown-unknown --emit cdylib` produces one module that exports `memory`, `blood_alloc`, `blood_free`, optional `__wasm_call_ctors`, and:

```
blood_fw_call(in_ptr: u32, in_len: u32, out_ptr: u32, out_len: u32) -> i64
```

- **Input**: one complete HTTP/1.1 request message (`request line + headers + CRLFCRLF + body`).
- **Output**: one complete HTTP/1.1 response message.
- **Return**: bytes written (`>= 0`), or `-n` when the output buffer needs at least `n` bytes; the runtime retries with a larger buffer.
- **Imports**: none. The module instantiates with `{}`.
- **State**: none between calls except deliberate app state in the instance, such as the demo's in-memory items list.

`createNodeListener` feeds incoming HTTP/1.1 head and body bytes straight into `blood_fw_call` and writes the returned bytes to the Node response, so this path skips Web `Request`/`Response` construction and leaves connection handling to the Node server. It strips hop-by-hop headers (including anything named by `Connection`) and keeps repeated end-to-end headers such as multiple `Set-Cookie` values. The fetch-style runtime (`createApp().handle`) strips the same hop-by-hop headers from the one-shot wire exchange before building the Web `Response`. Request limits follow Blood's defaults: heads over 8 KiB (`414`), more than 32 header lines (`431`), and bodies over 1 MiB (`413`).

Full details, including the pinned Blood-side API, are in [`docs/CONTRACT.md`](docs/CONTRACT.md).

## Demo API

All routes live under `/api/`. See the contract for the full table.

| Route | Response |
|---|---|
| `GET /api/health` | `{"status":"ok","framework":"final"}` |
| `GET /api/hello/{name}` | `{"hello":"ada"}`; `?shout=1` uppercases the value |
| `POST /api/echo` | echoes `contentType` and `body`; adds `X-Blood-Echo: yes` |
| `POST /api/items`, `GET /api/items`, `GET /api/items/{id}` | in-memory items, persisted in the WASM instance |
| `GET /api/cookies` | two `Set-Cookie` headers |
| `POST /api/mirror` | echoes method, path, query, host, contentType, xCustom, body |
| `GET /api/binary` | `application/octet-stream`, bytes `0x00`..`0xff` |
| `GET /api/redirect`, `GET /api/no-content` | 302 with `Location`, 204 with empty body |
| `GET /api/protected` | `Authorization: Bearer secret`, otherwise 401 with `WWW-Authenticate: Bearer` |
| `OPTIONS /api/cors`, `GET /api/cors` | CORS headers |
| `GET /api/boom` | 500 `{"error":"internal"}` through the error boundary |
| unknown path, wrong method | 404 JSON, 405 JSON with `Allow` |

## Build and test

Requirements: the [Blood](https://blood-lang.org) compiler 0.0.22 with `clang` and `wasm-ld` on `PATH` for the WASM build, Node.js 24 (the benchmark's Vinext target needs Node 22+; the framework runtime supports Node 20+), and npm. Python 3 with Pillow, and `ffmpeg`, are needed only for `npm run assets:render`, `npm run bench:video`, and `npm run bench:balls`.

```bash
npm install
npm run wasm:build    # builds examples/demo-app/dist/demo.wasm and copies it to examples/next-app/public/demo.wasm
npm test              # scripts/test-all.sh, the full pipeline
```

`npm test` runs, in order:

| Stage | Result on the last run |
|---|---|
| `blood check`, `blood lint`, `blood test` | 1 Blood smoke test passed |
| `scripts/build-wasm.sh` | 399,774-byte module, zero imports |
| `packages/core`: typecheck, build, test | 4 Node-listener tests passed |
| `packages/next`: typecheck, build | passed |
| `examples/next-app`: production build | passed |
| `node --test tests/next/conformance.test.mjs` | 24 passed |

The Next.js conformance suite is the main gate: it starts the real production server and checks the whole contract over HTTP. Own unit tests are kept to the minimum the conformance suite cannot reach: four tests for the Node listener fast path in `@final/core/node`, and one Blood smoke test for the compiler path. There are no mock WASM modules, hand-written server stubs, or placeholder routes, and no test skips when the toolchain is present.

The Next.js 16.5.3 production server strips `Content-Length` from App Router route-handler responses, so `HEAD /api/hello/ada` is checked there for status 200, an empty body, and `application/json`, with the 15-byte representation verified on the GET response. The Node listener tests assert `Content-Length: 15` directly.

## Benchmark

Two videos are rendered from `bench/results.json`:

- [Launch video](bench/benchmark.mp4): 26 seconds, throughput and latency of final against Next.js and Vinext, plus API compatibility ([poster](bench/benchmark-poster.png)).
- [Balls comparison](bench/balls.mp4): 16 seconds, one lane each for final, Next.js, and Vinext; ball speed is the measured requests/sec, with a live bounce count ([poster](bench/balls-poster.png)).

Both use OpenMono Regular at a single 36 px size on the Blood site palette.

[![final benchmark video](bench/benchmark-poster.png)](bench/benchmark.mp4)
[![final balls comparison](bench/balls-poster.png)](bench/balls.mp4)

Three targets answer the same two routes with the same bytes, and each is validated for status and body before measuring:

| Target | Server |
|---|---|
| `final (wasm)` | `bench/servers/final-server.mjs`: `node:http` + `createNodeListener` from `@final/core/node` on `demo.wasm` |
| `next.js (typescript route)` | `bench/next-native`: Next.js 16.5.3 App Router with plain TypeScript route handlers |
| `vinext (typescript route)` | `bench/vinext-native`: Vinext 1.4.9 on Vite 8.4.6 with the same TypeScript route handlers |

Method: same machine and container, Node v24.24.0, loopback HTTP, 128 keep-alive connections (4 client worker processes x 32), 5 seconds per trial after a 1-second warmup, 3 trials, median reported, zero errors in every trial. Host speed varies between sessions: earlier runs of the same harness on a busier container measured less than half these values for final. Reproduce with `npm run bench` after `npm test` (it builds the workspace packages), `npm --prefix bench/next-native run build`, and `npm install && npm run build` in `bench/vinext-native` (with Node 22+); see `bench/README.md` for the individual steps.

| Target | `GET /api/health` | p50 | p99 | `GET /api/hello/ada` |
|---|---|---|---|---|
| final (wasm) | 28,780 req/s | 4.24 ms | 8.90 ms | 28,347 req/s |
| next.js (typescript route) | 2,823 req/s | 42.59 ms | 78.35 ms | 2,672 req/s |
| vinext (typescript route) | 2,450 req/s | 47.71 ms | 113.07 ms | 2,259 req/s |

On this run `final (wasm)` reached 28,780 req/s on `/api/health` and 28,347 req/s on `/api/hello/ada`: about 10.2x the Next.js TypeScript route (2,823 req/s) and 11.7x the Vinext route (2,450 req/s). On `/api/hello/ada` the gap is 10.6x and 12.6x. Vinext tracked its Next.js source within about 13% (2,450 vs 2,823 req/s), with a higher p99. Numbers vary by machine; the harness and raw trials (with per-trial requests, seconds, and latencies) are in `bench/results.json`.

What the benchmark does not measure: TLS, real network latency, multi-route workloads, or memory under sustained load.

## Assets and branding

The framework is named `final` in every asset, render, and document. The repo assets follow the [blood-lang.org](https://blood-lang.org) look: background `#0a0a0a`, tile `#0e0e0e`, blood-drop red `#dc1f3a`, off-white `#edece7`, and the red blood drop mark. Every GitHub icon in this README is the blood drop (`assets/github.svg`). `assets/social-preview.png` is the repository social card.

`npm run assets:render` regenerates the banner, social card, badges, and icons from `scripts/render-assets.py`. `npm run bench:video` renders `bench/benchmark.mp4`, and `npm run bench:balls` renders `bench/balls.mp4`. All rendered text uses OpenMono Regular 1.002 (SIL OFL 1.1, font and license in `assets/fonts/`).

## Repository layout

```
final-framework/     Blood framework package `web`
examples/demo-app/   Blood demo API -> dist/demo.wasm
examples/next-app/   Next.js 16 example app
packages/core/       @final/core runtime and Node listener
packages/next/       @final/next adapters
tests/next/          Next.js production-server conformance suite
bench/               Benchmark servers (final, Next.js, Vinext), load generator, results, videos, renderers
scripts/             build-wasm.sh, test-all.sh, render-assets.py
assets/              Brand assets and OpenMono font
docs/CONTRACT.md     ABI + framework + demo API + adapter contract
```

## License

MIT. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
