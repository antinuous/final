#!/usr/bin/env node
// Runs the benchmark: every target answers the same two routes with the same JSON.
//   final (wasm)                 plain node:http server + @final/core/node + demo.wasm
//   fastify / express / hono / koa   idiomatic servers in bench/frameworks
//   next.js + final (wasm)       examples/next-app (Next.js route handler -> WASM)
//   next.js (typescript route)   bench/next-native (plain TypeScript route handlers)
// Every target is validated against the expected responses before measuring.
// Writes bench/results.json and prints a summary table.
//
// Usage: node bench/run-bench.mjs [--trials 3] [--duration 5] [--warmup 1] [--concurrency 32] [--load-workers 4]
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMultiLoad } from './loadgen.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'));

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

const trials = Number(arg('trials', '3'));
const durationSec = Number(arg('duration', '5'));
const warmupSec = Number(arg('warmup', '1'));
const concurrency = Number(arg('concurrency', '32'));
const loadWorkers = Number(arg('load-workers', '4'));

const ENDPOINTS = ['/api/health', '/api/hello/ada'];
const EXPECTED = new Map([
  ['/api/health', '{"status":"ok","framework":"final"}'],
  ['/api/hello/ada', '{"hello":"ada"}'],
]);
const WINDOWS = process.platform === 'win32';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address !== 'object') {
        server.close();
        reject(new Error('could not allocate a free port'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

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

async function waitForReady(port, proc, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.child.exitCode !== null) {
      throw new Error(`server exited before ready\n${proc.getLog().slice(-2000)}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      await res.arrayBuffer();
      if (res.status === 200) return;
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for http://127.0.0.1:${port}/api/health`);
}

function startProcess(label, command, args, cwd) {
  const child = spawn(command, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !WINDOWS,
  });
  const proc = { label, child, stopping: false, log: '' };
  child.stdout.on('data', (d) => { proc.log += d.toString(); });
  child.stderr.on('data', (d) => { proc.log += d.toString(); });
  child.on('exit', (code) => {
    if (!proc.stopping && code !== 0 && code !== null) {
      console.error(`[${label}] exited with ${code}\n${proc.log.slice(-2000)}`);
    }
  });
  return proc;
}

function stopProcess(proc) {
  const { child } = proc;
  if (!child || child.exitCode !== null) return;
  proc.stopping = true;
  try {
    if (!WINDOWS && child.pid !== undefined) process.kill(-child.pid, 'SIGTERM');
    else child.kill('SIGTERM');
  } catch {
    // already gone
  }
  setTimeout(() => {
    try {
      if (!WINDOWS && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }, 1500).unref();
}

function frameworkServer(file) {
  return (port) => startProcess(file, process.execPath, [path.join(here, 'frameworks', file), String(port)], repoRoot);
}

function nextServer(appDir, label, missingMessage) {
  return (port) => {
    if (!existsSync(path.join(appDir, '.next', 'BUILD_ID'))) {
      throw new Error(missingMessage);
    }
    return startProcess(label, process.execPath, [nextBin(appDir), 'start', '-p', String(port), '-H', '127.0.0.1'], appDir);
  };
}

const targets = [
  {
    name: 'final (wasm)',
    start: (port) => startProcess('final-server', process.execPath, [path.join(here, 'servers', 'final-server.mjs'), '--port', String(port)], repoRoot),
  },
  { name: 'fastify', start: frameworkServer('fastify-server.mjs') },
  { name: 'express', start: frameworkServer('express-server.mjs') },
  { name: 'hono', start: frameworkServer('hono-server.mjs') },
  { name: 'koa', start: frameworkServer('koa-server.mjs') },
  {
    name: 'next.js + final (wasm)',
    start: nextServer(
      path.join(repoRoot, 'examples', 'next-app'),
      'next-app',
      'examples/next-app is not built; run `npm run build` in it first',
    ),
  },
  {
    name: 'next.js (typescript route)',
    start: nextServer(
      path.join(here, 'next-native'),
      'next-native',
      'bench/next-native is not built; run `npm run build` in it first',
    ),
  },
];

async function validate(target) {
  for (const endpoint of ENDPOINTS) {
    const res = await fetch(`http://127.0.0.1:${target.port}${endpoint}`, { signal: AbortSignal.timeout(10000) });
    const body = await res.text();
    if (res.status !== 200 || body !== EXPECTED.get(endpoint)) {
      throw new Error(
        `validation failed for ${target.name} ${endpoint}: status ${res.status} body ${JSON.stringify(body)}`,
      );
    }
  }
}

function pkgVersion(name) {
  try {
    return JSON.parse(readFileSync(requireFromRoot.resolve(`${name}/package.json`), 'utf8')).version;
  } catch {
    try {
      return JSON.parse(readFileSync(path.join(repoRoot, 'node_modules', name, 'package.json'), 'utf8')).version;
    } catch {
      return null;
    }
  }
}

const distWasm = path.join(repoRoot, 'examples', 'demo-app', 'dist', 'demo.wasm');
const publicWasm = path.join(repoRoot, 'examples', 'next-app', 'public', 'demo.wasm');
if (!existsSync(distWasm) || !existsSync(publicWasm)) {
  throw new Error('demo.wasm is missing; run `npm run wasm:build` first');
}
if (!readFileSync(distWasm).equals(readFileSync(publicWasm))) {
  throw new Error('examples/next-app/public/demo.wasm differs from examples/demo-app/dist/demo.wasm; run `npm run wasm:build`');
}

const started = [];
const results = [];

try {
  for (const target of targets) {
    target.port = await freePort();
    const proc = target.start(target.port);
    started.push(proc);
    await waitForReady(target.port, proc);
    await validate(target);
  }
  console.log(`validated ${targets.length} targets: identical status and JSON for ${ENDPOINTS.join(' and ')}\n`);

  for (const target of targets) {
    for (const endpoint of ENDPOINTS) {
      const url = `http://127.0.0.1:${target.port}${endpoint}`;
      const trialResults = [];
      for (let t = 0; t < trials; t++) {
        const result = await runMultiLoad({
          url,
          concurrency,
          durationMs: durationSec * 1000,
          warmupMs: warmupSec * 1000,
          workersCount: loadWorkers,
        });
        trialResults.push(result);
      }
      const byRps = [...trialResults].sort((a, b) => a.rps - b.rps);
      const median = byRps[Math.floor(byRps.length / 2)];
      const errors = trialResults.reduce((sum, trial) => sum + trial.errors, 0);
      results.push({ target: target.name, endpoint, trials: trialResults, median, errors });
      console.log(
        `${target.name.padEnd(28)} ${endpoint.padEnd(18)} median ${median.rps.toFixed(0).padStart(8)} req/s  ` +
        `p50 ${median.latencyMs.p50.toFixed(2)} ms  p99 ${median.latencyMs.p99.toFixed(2)} ms  errors ${errors}`,
      );
    }
  }
} finally {
  for (const proc of started) stopProcess(proc);
}

const payload = {
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cores: os.cpus().length,
    totalMemoryGiB: Math.round(os.totalmem() / 1024 ** 3),
  },
  versions: {
    next: pkgVersion('next'),
    express: pkgVersion('express'),
    fastify: pkgVersion('fastify'),
    koa: pkgVersion('koa'),
    hono: pkgVersion('hono'),
    '@hono/node-server': pkgVersion('@hono/node-server'),
  },
  wasm: { file: 'examples/demo-app/dist/demo.wasm', bytes: statSync(distWasm).size },
  config: {
    trials,
    durationSec,
    warmupSec,
    concurrency,
    loadWorkers,
    totalConnections: concurrency * loadWorkers,
    endpoints: ENDPOINTS,
  },
  results: results.map((r) => ({
    target: r.target,
    endpoint: r.endpoint,
    median: {
      rps: r.median.rps,
      errors: r.errors,
      latencyMs: r.median.latencyMs,
    },
    trials: r.trials.map((t) => ({
      requests: t.requests,
      seconds: t.seconds,
      rps: t.rps,
      errors: t.errors,
      latencyMs: t.latencyMs,
    })),
  })),
};

writeFileSync(path.join(here, 'results.json'), JSON.stringify(payload, null, 2) + '\n');
console.log(`\nwrote ${path.join('bench', 'results.json')}`);
