# final benchmark

Three targets answer the same two routes with the same JSON: `GET /api/health` -> `{"status":"ok","framework":"final"}` and `GET /api/hello/ada` -> `{"hello":"ada"}`. Before measuring, `run-bench.mjs` checks status and body on every target and requires `examples/next-app/public/demo.wasm` to match the built `examples/demo-app/dist/demo.wasm`, where that copy exists.

| Target | What runs |
|---|---|
| `final (wasm)` | `servers/final-server.mjs`: `node:http` + `createNodeListener` from `@final/core/node` on `examples/demo-app/dist/demo.wasm` |
| `next.js (typescript route)` | `next-native/`: Next.js 16.5.3 App Router with plain TypeScript route handlers |
| `vinext (typescript route)` | `vinext-native/`: Vinext 1.4.9 on Vite 8.4.6 (App Router) with the same TypeScript route handlers |

Vinext requires Node 22 or newer, so the benchmark runs on Node 24 (tested with Node 24.24.0); `run-bench.mjs` refuses older Node. `bench/vinext-native` installs its own dependencies because of that Node requirement; it is not part of the root npm workspace.

## Run it

```bash
npm install
npm run wasm:build                                   # builds demo.wasm
npm --workspace packages/core run build              # needed by final-server
(cd bench/next-native && npm run build)              # Next.js target
(cd bench/vinext-native && npm install && npm run build)  # Vinext target (Node 22+)
npm run bench                                        # writes bench/results.json
npm run bench:video                                  # renders bench/benchmark.mp4 + poster
npm run bench:balls                                  # renders bench/balls.mp4 + poster
```

(`npm test` once at the repository root also builds the workspace packages.)

`npm run bench` accepts `--trials`, `--duration`, `--warmup`, `--concurrency`, and `--load-workers` (defaults: 3, 5, 1, 32, 4). Pass them after `--`, for example `npm run bench -- --trials 3 --duration 5 --concurrency 32 --load-workers 4`. A single Node client process saturates below the speed of `final (wasm)`, so the generator runs several client worker processes and merges their throughput and latency samples. Each target gets a free local port, and all three servers stay up during the run.

## Files

| File | Purpose |
|---|---|
| `servers/final-server.mjs` | Node HTTP server for the `final (wasm)` target |
| `next-native/` | Next.js app with TypeScript `GET /api/health` and `GET /api/hello/[name]` routes |
| `vinext-native/` | Vinext app (Vite config, App Router, same route handlers); dependencies installed locally |
| `loadgen.mjs` | Dependency-free keep-alive HTTP load generator; spawns worker processes, merges latency percentiles, and reports requests, seconds, and errors per trial |
| `run-bench.mjs` | Starts all three targets on free ports, validates responses, runs every trial, writes `results.json` |
| `results.json` | Raw result of the run reported in the top-level README, including per-trial requests, seconds, errors, and latency |
| `video_common.py` | Shared drawing helpers for both videos: one font (OpenMono Regular), one size (36 px), palette, drop mark, encoder |
| `render-video.py` | Renders `benchmark.mp4` (26 s) and `benchmark-poster.png` from `results.json`, including config, Node/Next/Vinext versions, and conformance counts read from the test files |
| `render-balls-video.py` | Renders `balls.mp4` (16 s) and `balls-poster.png`: one lane per target sorted by throughput, ball speed proportional to measured req/s, live bounce count |
| `benchmark.mp4`, `benchmark-poster.png` | Launch video and poster |
| `balls.mp4`, `balls-poster.png` | Balls comparison video and poster |

Method: loopback HTTP, same container, Node 24.24.0, 128 keep-alive connections (4 worker processes x 32), 5 s per trial after 1 s warmup, 3 trials, median reported, zero errors in every trial. Not measured: TLS, real network latency, multi-route workloads, or memory under sustained load.
