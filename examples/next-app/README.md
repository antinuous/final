# final Next.js example

A Next.js 16.5.3 + React 19.3.1 App Router TypeScript app that serves the real
final demo WASM app through the `@final/next` catch-all route handler.

The final demo WASM (`examples/demo-app/dist/demo.wasm`, copied to
`public/demo.wasm`) implements the full `/api/...` contract from
[`docs/CONTRACT.md`](../../docs/CONTRACT.md): health, hello, echo, items,
mirror, cookies, binary, redirect, CORS, auth, and the framework error routes.
Because the Blood app owns `/api/...` paths directly, the route handlers are
created with no `basePath`.

## Files

| File | Purpose |
|---|---|
| `lib/blood.ts` | Loads `public/demo.wasm` synchronously with `readFileSync` + `createApp` from `@final/core` at module scope and exports `app` (Node runtime only) |
| `app/api/[[...path]]/route.ts` | Exports `GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS` from `createRouteHandlers(app)` with no `basePath`; `runtime = 'nodejs'`, `dynamic = 'force-dynamic'` |
| `app/page.tsx` | Server component that calls `app.handle` server-side for `/api/health` and `/api/hello/world` and renders the status/body |
| `app/components/ClientDemo.tsx` | Client component with buttons for `GET /api/health`, `GET /api/hello/ada`, `POST /api/items`, `GET /api/items`, and `GET /api/nope` that show the real status/body |
| `public/demo.wasm` | Copy of `examples/demo-app/dist/demo.wasm` produced by `scripts/build-wasm.sh` |

## Scripts

Run from `examples/next-app` (dependencies installed from the repository root
or this directory with `npm install`):

```bash
npm run dev        # Next.js dev server
npm run build      # production build (.next)
npm run start      # production server
npm run typecheck  # tsc --noEmit
npm test           # next build && node --test ../../tests/next/conformance.test.mjs
```

`npm test` builds the production bundle and then runs the Node conformance
suite in `tests/next`, which starts the real production server on a free port
(or `PORT`) and checks the full demo API contract over HTTP.

The full repository pipeline is orchestrated from the repository root:

```bash
npm test             # scripts/test-all.sh: Blood, core, next, example app, Next conformance
npm run wasm:build   # scripts/build-wasm.sh: rebuild demo.wasm and copy it to public/demo.wasm
```

## Rebuilding the WASM

From the repository root (requires the Blood compiler on `PATH`; the script
also checks `$HOME/.blood/bin`):

```bash
bash scripts/build-wasm.sh
# or: npm run wasm:build
```

The script runs:

```bash
blood build demo.main --target wasm32-unknown-unknown --emit cdylib \
  -o examples/demo-app/dist/demo.wasm
cp examples/demo-app/dist/demo.wasm examples/next-app/public/demo.wasm
```

The route handler and server component read `public/demo.wasm` from
`process.cwd()` with `fs`, so the app requires the Node runtime
(`runtime = 'nodejs'`).
