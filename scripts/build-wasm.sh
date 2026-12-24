#!/usr/bin/env bash
# Build the final demo app WASM module (WASM ABI v1) and publish a copy
# for the Next.js example. Works from any cwd.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

export PATH="$HOME/.blood/bin:$PATH"

if ! command -v blood >/dev/null 2>&1; then
  echo "build-wasm: blood compiler not found on PATH (looked in \$HOME/.blood/bin: $HOME/.blood/bin)" >&2
  exit 1
fi

cd "$REPO_ROOT"

mkdir -p examples/demo-app/dist examples/next-app/public

blood build demo.main --target wasm32-unknown-unknown --emit cdylib -o examples/demo-app/dist/demo.wasm

if [ ! -f examples/demo-app/dist/demo.wasm ]; then
  echo "build-wasm: expected output examples/demo-app/dist/demo.wasm was not produced" >&2
  exit 1
fi

cp examples/demo-app/dist/demo.wasm examples/next-app/public/demo.wasm
chmod 644 examples/demo-app/dist/demo.wasm examples/next-app/public/demo.wasm

echo "build-wasm: built examples/demo-app/dist/demo.wasm and copied it to examples/next-app/public/demo.wasm"
