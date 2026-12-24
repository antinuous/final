# blood-web benchmark

Three servers answer the same two routes with the same response bytes:

| Target | What runs |
|---|---|
| `blood-web (wasm)` | `bench/servers/blood-server.mjs`: minimal `node:http` server calling `@blood-web/core` on `examples/demo-app/dist/demo.wasm` |
| `next.js + blood-web` | `examples/next-app` production server (`next start`), route handler backed by the same WASM module |
| `next.js (typescript route)` | `bench/next-native`: Next.js 16.5.3 App Router with plain TypeScript route handlers returning the same JSON |

Endpoints: `GET /api/health` and `GET /api/hello/ada`.

## Run it

```bash
npm install
npm run wasm:build                                   # builds demo.wasm
(cd examples/next-app && npm run build)              # Next.js + blood-web target
npm --prefix bench/next-native run build             # Next.js TypeScript target
npm run bench                                        # writes bench/results.json
npm run bench:video                                  # renders bench/benchmark.mp4 + poster
```

`npm run bench` accepts `--trials`, `--duration`, `--warmup`, and `--concurrency`
(defaults: 3 trials, 5 s, 1 s, 64 connections). Each test starts the three
servers, warms up, then measures requests per second and latency percentiles.

## Files

| File | Purpose |
|---|---|
| `servers/blood-server.mjs` | Node HTTP server for the `blood-web (wasm)` target; strips hop-by-hop headers and forwards everything else through `@blood-web/core` |
| `next-native/` | Next.js app with TypeScript `GET /api/health` and `GET /api/hello/[name]` routes |
| `loadgen.mjs` | Dependency-free keep-alive HTTP load generator (throughput, p50/p90/p95/p99/max) |
| `run-bench.mjs` | Starts the targets, runs every trial, writes `results.json` |
| `results.json` | Raw result of the run reported in the top-level README |
| `render-video.py` | Renders `benchmark.mp4` (1920x1080, 30 fps, H.264) and `benchmark-poster.png` from `results.json` using OpenMono Regular at one size (36 px) for all text |
| `benchmark.mp4` | The 38-second benchmark video |
| `benchmark-poster.png` | Throughput-scene poster frame used in the README |

Method: loopback HTTP, same container, Node 20.19.2, Next.js 16.5.3, 64
keep-alive connections, 5 s per trial after 1 s warmup, 3 trials, median
reported. Not measured: TLS, real network latency, multi-route workloads, or
memory under sustained load.
