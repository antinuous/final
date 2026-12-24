#!/usr/bin/env node
// Runs the blood-web benchmark: three targets answer the same two endpoints.
//   1. blood-web (wasm)          plain node:http server + @blood-web/core + demo.wasm
//   2. next.js + blood-web       examples/next-app (Next.js route handler -> WASM)
//   3. next.js (typescript)      bench/next-native (plain TypeScript route handlers)
// Writes bench/results.json and prints a summary table.
//
// Usage: node bench/run-bench.mjs [--trials 3] [--duration 5] [--warmup 1] [--concurrency 64]
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLoad } from './loadgen.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

const trials = Number(arg('trials', '3'));
const durationSec = Number(arg('duration', '5'));
const warmupSec = Number(arg('warmup', '1'));
const concurrency = Number(arg('concurrency', '64'));

const ENDPOINTS = ['/api/health', '/api/hello/ada'];

function nextBin(appDir) {
  const candidates = [
    path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next'),
    path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`cannot find next CLI for ${appDir}`);
}

async function waitForReady(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      await res.arrayBuffer();
      if (res.status > 0) return;
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${url}`);
}

function startProcess(label, command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) console.error(`[${label}] exited with ${code}\n${log.slice(-2000)}`);
  });
  return { child, getLog: () => log };
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try { child.kill('SIGTERM'); } catch {}
  setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1500).unref?.();
}

const targets = [
  {
    name: 'blood-web (wasm)',
    port: 4101,
    start: () => startProcess('blood-server', process.execPath, [path.join(here, 'servers', 'blood-server.mjs'), '--port', '4101'], repoRoot),
  },
  {
    name: 'next.js + blood-web (wasm)',
    port: 4103,
    start: () => {
      const appDir = path.join(repoRoot, 'examples', 'next-app');
      if (!existsSync(path.join(appDir, '.next', 'BUILD_ID'))) {
        throw new Error('examples/next-app is not built; run `npm run build` in it first');
      }
      return startProcess('next-app', process.execPath, [nextBin(appDir), 'start', '-p', '4103', '-H', '127.0.0.1'], appDir);
    },
  },
  {
    name: 'next.js (typescript route)',
    port: 4102,
    start: () => {
      const appDir = path.join(here, 'next-native');
      if (!existsSync(path.join(appDir, '.next', 'BUILD_ID'))) {
        throw new Error('bench/next-native is not built; run `npm run build` in it first');
      }
      return startProcess('next-native', process.execPath, [nextBin(appDir), 'start', '-p', '4102', '-H', '127.0.0.1'], appDir);
    },
  },
];

const started = [];
const results = [];

try {
  for (const target of targets) {
    const proc = target.start();
    started.push(proc);
    await waitForReady(`http://127.0.0.1:${target.port}/api/health`);
  }

  for (const target of targets) {
    for (const endpoint of ENDPOINTS) {
      const url = `http://127.0.0.1:${target.port}${endpoint}`;
      const trialResults = [];
      for (let t = 0; t < trials; t++) {
        const result = await runLoad({
          url,
          concurrency,
          durationMs: durationSec * 1000,
          warmupMs: warmupSec * 1000,
        });
        trialResults.push(result);
      }
      const byRps = [...trialResults].sort((a, b) => a.rps - b.rps);
      const median = byRps[Math.floor(byRps.length / 2)];
      results.push({ target: target.name, endpoint, trials: trialResults, median });
      console.log(
        `${target.name.padEnd(30)} ${endpoint.padEnd(18)} median ${median.rps.toFixed(0).padStart(8)} req/s  ` +
        `p50 ${median.latencyMs.p50.toFixed(2)} ms  p99 ${median.latencyMs.p99.toFixed(2)} ms`,
      );
    }
  }
} finally {
  for (const proc of started) killTree(proc.child);
}

const wasmPath = path.join(repoRoot, 'examples', 'demo-app', 'dist', 'demo.wasm');
const payload = {
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cores: os.cpus().length,
    totalMemoryGiB: Math.round(os.totalmem() / 1024 ** 3),
  },
  wasm: { file: 'examples/demo-app/dist/demo.wasm', bytes: statSync(wasmPath).size, sha256: null },
  config: { trials, durationSec, warmupSec, concurrency, endpoints: ENDPOINTS },
  results: results.map((r) => ({
    target: r.target,
    endpoint: r.endpoint,
    median: {
      rps: r.median.rps,
      errors: r.median.errors,
      latencyMs: r.median.latencyMs,
    },
    trials: r.trials.map((t) => ({ rps: t.rps, errors: t.errors, latencyMs: t.latencyMs })),
  })),
};

writeFileSync(path.join(here, 'results.json'), JSON.stringify(payload, null, 2) + '\n');
console.log(`\nwrote ${path.join('bench', 'results.json')}`);
