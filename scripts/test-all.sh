#!/usr/bin/env bash
# Orchestrated end-to-end verification for blood-web.
# One PASS/FAIL (or SKIP) line per stage; exits nonzero if any stage fails.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

export PATH="$HOME/.blood/bin:$PATH"

FAILED=0
PASSED=0
SKIPPED=0

run_stage() {
  local name="$1"
  local dir="$2"
  shift 2
  echo "--- stage: $name"
  if (cd "$dir" && "$@"); then
    echo "PASS: $name"
    PASSED=$((PASSED + 1))
  else
    local rc=$?
    echo "FAIL: $name (exit $rc)"
    FAILED=$((FAILED + 1))
  fi
}

skip_stage() {
  echo "--- stage: $1"
  echo "SKIP: $1 - $2"
  SKIPPED=$((SKIPPED + 1))
}

fail_stage() {
  echo "--- stage: $1"
  echo "FAIL: $1 - $2"
  FAILED=$((FAILED + 1))
}

# Runs one package stage: installs dependencies only when any required package is
# missing, then executes each step command in order inside the package dir.
run_pkg_stage() {
  local name="$1"
  local dir="$2"
  local deps="$3"
  shift 3
  echo "--- stage: $name"
  local ok=1
  local all_present=1
  local dep
  for dep in $deps; do
    if [ ! -e "$dir/node_modules/$dep" ] && [ ! -e "$REPO_ROOT/node_modules/$dep" ]; then
      all_present=0
      break
    fi
  done

  if [ "$all_present" -ne 1 ]; then
    echo "--- $name: installing dependencies (npm install in $dir)"
    if ! (cd "$dir" && npm install --no-audit --no-fund); then
      ok=0
    fi
  else
    echo "--- $name: dependencies already installed"
  fi

  if [ "$ok" -eq 1 ]; then
    local step
    for step in "$@"; do
      echo "--- $name: $step"
      if ! (cd "$dir" && bash -c "$step"); then
        ok=0
        break
      fi
    done
  fi

  if [ "$ok" -eq 1 ]; then
    echo "PASS: $name"
    PASSED=$((PASSED + 1))
  else
    echo "FAIL: $name"
    FAILED=$((FAILED + 1))
  fi
}

echo "== blood-web test-all =="
echo "repo root: $REPO_ROOT"

# --- Blood compiler stages ----------------------------------------------------
if command -v blood >/dev/null 2>&1; then
  run_stage "blood check (repo root)" "$REPO_ROOT" blood check
  run_stage "blood lint (repo root)" "$REPO_ROOT" blood lint
  run_stage "blood test (repo root)" "$REPO_ROOT" blood test
  run_stage "build wasm (scripts/build-wasm.sh)" "$REPO_ROOT" bash "$REPO_ROOT/scripts/build-wasm.sh"
else
  why="blood compiler unavailable (not found on PATH, including \$HOME/.blood/bin=$HOME/.blood/bin)"
  skip_stage "blood check (repo root)" "$why"
  skip_stage "blood lint (repo root)" "$why"
  skip_stage "blood test (repo root)" "$why"
  skip_stage "build wasm (scripts/build-wasm.sh)" "$why"
fi

# --- ABI conformance (plain Node, against the built wasm) ---------------------
WASM_PATH="${BLOOD_WASM:-$REPO_ROOT/examples/demo-app/dist/demo.wasm}"
if [ -f "$WASM_PATH" ]; then
  run_stage "ABI conformance (node --test tests/abi)" "$REPO_ROOT" \
    env BLOOD_WASM="$WASM_PATH" node --test tests/abi
else
  fail_stage "ABI conformance (node --test tests/abi)" \
    "wasm not found at $WASM_PATH (run scripts/build-wasm.sh first)"
fi

# --- packages/core ------------------------------------------------------------
if [ -f "$REPO_ROOT/packages/core/package.json" ]; then
  run_pkg_stage "packages/core (typecheck, build, test)" "$REPO_ROOT/packages/core" "typescript @types/node" \
    "npm run typecheck" "npm run build" "npm test"
else
  skip_stage "packages/core (typecheck, build, test)" "packages/core/package.json not present"
fi

# --- packages/next ------------------------------------------------------------
if [ -f "$REPO_ROOT/packages/next/package.json" ]; then
  run_pkg_stage "packages/next (typecheck, build)" "$REPO_ROOT/packages/next" "typescript @types/node next" \
    "npm run typecheck" "npm run build"
else
  skip_stage "packages/next (typecheck, build)" "packages/next/package.json not present"
fi

# --- examples/next-app production build --------------------------------------
if [ -f "$REPO_ROOT/examples/next-app/package.json" ]; then
  run_pkg_stage "examples/next-app (production build)" "$REPO_ROOT/examples/next-app" \
    "next react react-dom @blood-web/core @blood-web/next" \
    "npm run build"
else
  skip_stage "examples/next-app (production build)" "examples/next-app/package.json not present"
fi

# --- Next.js conformance (real production server over HTTP) -------------------
if [ -f "$REPO_ROOT/examples/next-app/.next/BUILD_ID" ]; then
  run_stage "Next.js conformance (node --test tests/next)" "$REPO_ROOT" \
    node --test tests/next
else
  fail_stage "Next.js conformance (node --test tests/next)" \
    "examples/next-app/.next/BUILD_ID missing; run the Next.js production build first"
fi

echo "== summary: $PASSED passed, $FAILED failed, $SKIPPED skipped =="
if [ "$FAILED" -ne 0 ]; then
  echo "RESULT: FAIL"
  exit 1
fi
echo "RESULT: PASS"
exit 0
