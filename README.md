<p align="center"><img src="assets/banner.png" alt="blood-web: a WASM web framework written in Blood" width="100%"></p>

<p align="center">
  <a href="https://github.com/ricardonunez-io/final"><img src="assets/github.svg" alt="GitHub"></a>
  <img src="assets/badge-blood.svg" alt="Blood 0.0.22">
  <img src="assets/badge-wasm.svg" alt="target wasm32">
  <img src="assets/badge-abi.svg" alt="WASM ABI v1">
  <img src="assets/badge-nextjs.svg" alt="Next.js 16">
  <img src="assets/badge-deps.svg" alt="zero runtime dependencies">
</p>

**blood-web** is a web framework written in [Blood](https://blood-lang.org) that compiles to a single WebAssembly module and answers fetch-style `Request`s from JavaScript: plain Node or Bun servers, edge runtimes, and Next.js App Router or Pages Router routes.

One module, no WASM imports, no stubs, no mocks. Every test runs against the real `demo.wasm` and the real Next.js production server.

## What is in here

| Path | What it is |
|---|---|
| `blood-framework/` | The Blood framework package `web`: route builder helpers, JSON errors, CORS and bearer-auth middleware, and the ABI wire serializer |
| `examples/demo-app/` | The demo API written in Blood (`main.blood`); builds to `dist/demo.wasm` (398 KB, zero WASM imports) |
| `packages/core/` | `@blood-web/core`: WASM ABI v1 runtime for JavaScript (edge-safe, zero runtime dependencies) |
| `packages/next/` | `@blood-web/next`: App Router `createRouteHandlers` and Pages Router `createApiHandler` |
| `examples/next-app/` | Next.js 16.5.3 App Router app serving the Blood API through `app/api/[[...path]]/route.ts` |
| `tests/abi/` | ABI conformance suite against the raw WASM module (18 tests) |
| `tests/next/` | Next.js conformance suite against the real production server (21 tests) |
| `bench/` | Benchmark harness, results, and the benchmark video |
| `assets/` | Brand assets in the Blood site style, including the blood-drop GitHub badge, and the OpenMono font |
| `docs/CONTRACT.md` | The ABI v1, framework, demo API, and adapter contract |

The two JavaScript packages are local workspace packages in this repository; they are not published to npm.

## Quick start

```js
// Node 20+ (or Bun / edge runtime)
import { readFileSync } from 'node:fs';
import { createApp } from '@blood-web/core';

const app = createApp(readFileSync('examples/demo-app/dist/demo.wasm'));

const res = await app.handle(new Request('http://localhost/api/hello/ada'));
console.log(res.status, await res.json()); // 200 { hello: 'ada' }
```

Or load the module from a URL with `loadApp('https://example.com/demo.wasm')`.

Next.js App Router, complete wiring (as in `examples/next-app`):

```ts
// lib/blood.ts — Node runtime only
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp } from '@blood-web/core';
export const app = createApp(readFileSync(path.join(process.cwd(), 'public', 'demo.wasm')));

// app/api/[[...path]]/route.ts
import { createRouteHandlers } from '@blood-web/next';
import { app } from '../../../lib/blood';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const { GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS } = createRouteHandlers(app);
```

The Blood demo app owns the `/api/...` routes, so no `basePath` is set. `createRouteHandlers(app, { basePath: '/api' })` is there for apps whose Blood routes omit the prefix. Pages Router apps use `createApiHandler(app)` from `@blood-web/next/pages`.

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

The JS runtime strips hop-by-hop headers from that one-shot wire exchange (`Connection`, `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade`, `Proxy-*`) before building the Web `Response`, so the host server keeps its own connection handling. Repeated end-to-end headers such as multiple `Set-Cookie` values are preserved.

Full details, including the pinned Blood-side API, are in [`docs/CONTRACT.md`](docs/CONTRACT.md).

## Demo API

All routes live under `/api/`. See the contract for the full table.

| Route | Response |
|---|---|
| `GET /api/health` | `{"status":"ok","framework":"blood-web"}` |
| `GET /api/hello/{name}` | `{"hello":"ada"}`; `?shout=1` uppercases the value |
| `POST /api/echo` | echoes `contentType` and `body`; adds `X-Blood-Echo: yes` |
| `POST /api/items`, `GET /api/items`, `GET /api/items/{id}` | in-memory items, persisted in the WASM instance |
| `GET /api/cookies` | two `Set-Cookie` headers |
| `POST /api/mirror` | echoes method, path, query, host, headers, body |
| `GET /api/binary` | `application/octet-stream`, bytes `0x00`..`0xff` |
| `GET /api/redirect`, `GET /api/no-content` | 302 with `Location`, 204 with empty body |
| `GET /api/protected` | `Authorization: Bearer secret`, otherwise 401 with `WWW-Authenticate: Bearer` |
| `OPTIONS /api/cors`, `GET /api/cors` | CORS headers |
| `GET /api/boom` | 500 `{"error":"internal"}` through the error boundary |
| unknown path, wrong method | 404 JSON, 405 JSON with `Allow` |

## Build and test

Requirements: the [Blood](https://blood-lang.org) compiler 0.0.22 with `clang` and `wasm-ld` on `PATH` for the WASM build, Node.js 20+, and npm. Python 3 with Pillow, and `ffmpeg`, are needed only for `npm run assets:render` and `npm run bench:video`.

```bash
npm install
npm run wasm:build    # builds examples/demo-app/dist/demo.wasm and copies it to examples/next-app/public/demo.wasm
npm test              # scripts/test-all.sh, the full pipeline
```

`npm test` runs, in order:

| Stage | Result on the last run |
|---|---|
| `blood check`, `blood lint`, `blood test` | 8 Blood tests passed |
| `scripts/build-wasm.sh` | 398,013-byte module, zero imports |
| `node --test tests/abi` | 18 passed |
| `packages/core`: typecheck, build, test | 32 passed |
| `packages/next`: typecheck, build | passed |
| `examples/next-app`: production build | passed |
| `node --test tests/next` | 21 passed |

No test is skipped when the toolchain is present, and every test exercises the real module or the real server: there are no mock WASM modules, hand-written server stubs, or placeholder routes. Each suite fails loudly when the WASM build is missing.

The Next.js 16.5.3 production server strips `Content-Length` from App Router route-handler responses, so `HEAD /api/hello/ada` is checked there for status 200, an empty body, and `application/json`, with the 15-byte representation verified on the GET response; the WASM, ABI, and core layers assert `Content-Length: 15` directly.

## Benchmark: blood-web vs Next.js

[![blood-web benchmark video](bench/benchmark-poster.png)](bench/benchmark.mp4)

The 38-second video (OpenMono Regular, one size, 1920x1080) is rendered from `bench/results.json` by `bench/render-video.py`.

Three targets answer the same two routes with the same bytes:

1. **blood-web (wasm)** — a minimal `node:http` server (`bench/servers/blood-server.mjs`) calling `@blood-web/core` on `demo.wasm`.
2. **next.js + blood-web** — the `examples/next-app` production server (`next start`), route handler backed by the same WASM module.
3. **next.js (typescript)** — `bench/next-native`, plain TypeScript route handlers returning the same JSON.

Method: same machine and container, Node v20.19.2, Next.js 16.5.3, loopback HTTP, 64 keep-alive connections, 5 seconds per trial after a 1-second warmup, 3 trials, median reported, zero errors in every trial. Reproduce with `npm run bench` after building `examples/next-app` and `bench/next-native` (`npm test` builds the former; run `npm --prefix bench/next-native run build`).

| Target | `GET /api/health` | p50 | p99 | `GET /api/hello/ada` |
|---|---|---|---|---|
| blood-web (wasm) | 5,072 req/s | 12.27 ms | 23.99 ms | 4,960 req/s |
| next.js + blood-web | 1,192 req/s | 52.13 ms | 102.63 ms | 1,232 req/s |
| next.js (typescript) | 1,380 req/s | 44.71 ms | 85.95 ms | 1,312 req/s |

On this run the blood-web server answered about 3.7x as many `/api/health` requests per second as the Next.js TypeScript route (5,072 vs 1,380) and about 3.8x as many `/api/hello/ada` requests (4,960 vs 1,312). Mounted inside Next.js, the same WASM app lands within about 14% of the native TypeScript route (1,192 vs 1,380 req/s): the Blood framework is fastest on its own runtime, and Next.js remains the heavier host. Numbers vary by machine; the harness and raw trials are in `bench/results.json`.

What the benchmark does not measure: TLS, real network latency, multi-route workloads, or memory under sustained load.

## Assets and branding

The repo assets follow the [blood-lang.org](https://blood-lang.org) look: background `#0a0a0a`, tile `#0e0e0e`, blood-drop red `#dc1f3a`, off-white `#edece7`, and the red blood drop mark. Every GitHub icon in this README is the blood drop (`assets/github.svg`). `assets/social-preview.png` is the repository social card.

`npm run assets:render` regenerates the banner, social card, badges, and icons from `scripts/render-assets.py`. All rendered text and the benchmark video use OpenMono Regular 1.002 (SIL OFL 1.1, font and license in `assets/fonts/`).

## Repository layout

```
blood-framework/     Blood framework package `web` and its tests
examples/demo-app/   Blood demo API -> dist/demo.wasm
examples/next-app/   Next.js 16 example app
packages/core/       @blood-web/core runtime
packages/next/       @blood-web/next adapters
tests/abi/           WASM ABI v1 conformance suite
tests/next/          Next.js production-server conformance suite
bench/               Benchmark servers, generator, results, video, renderer
scripts/             build-wasm.sh, test-all.sh, render-assets.py, probe-demo-wasm.mjs
assets/              Brand assets and OpenMono font
docs/CONTRACT.md     ABI + framework + demo API + adapter contract
```

## License

MIT. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
