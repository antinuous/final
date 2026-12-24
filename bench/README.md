# final benchmark

Every target answers the same two routes with the same JSON: `GET /api/health` -> `{"status":"ok","framework":"final"}` and `GET /api/hello/ada` -> `{"hello":"ada"}`. Before measuring, `run-bench.mjs` checks status and body on every target and requires `examples/next-app/public/demo.wasm` to match the built `examples/demo-app/dist/demo.wasm`.

| Target | What runs |
|---|---|
| `final (wasm)` | `servers/final-server.mjs`: `node:http` + `createNodeListener` from `@final/core/node` on `examples/demo-app/dist/demo.wasm` |
| `fastify` | `frameworks/fastify-server.mjs`, Fastify 5 |
| `express` | `frameworks/express-server.mjs`, Express 5 (`etag` disabled) |
| `hono` | `frameworks/hono-server.mjs`, Hono 4 on `@hono/node-server` |
| `koa` | `frameworks/koa-server.mjs`, Koa 3 (path dispatch in app middleware) |
| `next.js + final (wasm)` | `examples/next-app` production server (`next start`), route handler backed by the same WASM module |
| `next.js (typescript route)` | `next-native/`: Next.js 16.5.3 App Router with plain TypeScript route handlers |

## Run it

```bash
npm install
npm run wasm:build                                   # builds demo.wasm
npm --workspace packages/core run build              # needed by final-server and the Next example
npm --workspace packages/next run build              # needed by the Next example
(cd examples/next-app && npm run build)              # Next.js + final target
npm --prefix bench/next-native run build             # Next.js TypeScript target
npm run bench                                        # writes bench/results.json
npm run bench:video                                  # renders bench/benchmark.mp4 + poster
npm run bench:balls                                  # renders bench/balls.mp4 + poster
```

(`npm test` once at the repository root also builds both workspace packages.)

`npm run bench` accepts `--trials`, `--duration`, `--warmup`, `--concurrency`, and `--load-workers` (defaults: 3, 5, 1, 32, 4). Pass them after `--`, for example `npm run bench -- --trials 3 --duration 5 --concurrency 32 --load-workers 4`. A single Node client process saturates well below the faster servers, so the generator runs several client worker processes and merges their throughput and latency samples. Each target gets a free local port, and all seven servers stay up during the run, so idle servers share the machine symmetrically.

The benchmark workspace installs with a `cookie` engine warning on Node 20 (`fastify`'s `light-my-request` dependency); all targets run correctly on Node 20.19.2.

## Files

| File | Purpose |
|---|---|
| `servers/final-server.mjs` | Node HTTP server for the `final (wasm)` target |
| `frameworks/*-server.mjs` | Express, Fastify, Koa, and Hono targets |
| `next-native/` | Next.js app with TypeScript `GET /api/health` and `GET /api/hello/[name]` routes |
| `loadgen.mjs` | Dependency-free keep-alive HTTP load generator; spawns worker processes, merges latency percentiles, and reports requests, seconds, and errors per trial |
| `run-bench.mjs` | Starts all 7 targets on free ports, validates responses, runs every trial, writes `results.json` |
| `results.json` | Raw result of the run reported in the top-level README, including per-trial requests, seconds, errors, and latency |
| `video_common.py` | Shared drawing helpers for both videos: one font (OpenMono Regular), one size (36 px), palette, drop mark, encoder |
| `render-video.py` | Renders `benchmark.mp4` (26 s) and `benchmark-poster.png` from `results.json`, including config, Node/Next versions, and conformance counts read from the test files |
| `render-balls-video.py` | Renders `balls.mp4` (16 s) and `balls-poster.png`: one lane per target sorted by throughput, ball speed proportional to measured req/s, live bounce count |
| `benchmark.mp4`, `benchmark-poster.png` | Launch video and poster |
| `balls.mp4`, `balls-poster.png` | Balls comparison video and poster |

Method: loopback HTTP, same container, Node 20.19.2, 128 keep-alive connections (4 worker processes x 32), 5 s per trial after 1 s warmup, 3 trials, median reported, zero errors in every trial. Not measured: TLS, real network latency, multi-route workloads, or memory under sustained load.
