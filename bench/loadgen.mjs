#!/usr/bin/env node
// HTTP load generator for the final benchmark (no dependencies).
// Runs one or more client worker processes; every worker keeps `concurrency`
// keep-alive connections busy for `duration` seconds. Reports combined
// throughput and latency percentiles. Usage:
//   node bench/loadgen.mjs --url http://127.0.0.1:4101/api/health --workers 4 --concurrency 32 --duration 5 --warmup 1
import { execFile } from 'node:child_process';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export async function runLoad({ url, concurrency, durationMs, warmupMs, expectedStatus = 200 }) {
  const target = new URL(url);
  const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency, maxFreeSockets: concurrency });

  let stopping = false;
  let measuring = false;
  let errors = 0;
  const latencies = [];
  let completed = 0;
  let measuredStart = 0;
  let measuredEnd = 0;

  function once() {
    return new Promise((resolve) => {
      const started = performance.now();
      const req = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: 'GET',
          agent,
          headers: { connection: 'keep-alive' },
        },
        (res) => {
          res.resume();
          res.on('end', () => {
            const elapsed = performance.now() - started;
            if (measuring) {
              completed += 1;
              latencies.push(elapsed);
              if (res.statusCode !== expectedStatus) errors += 1;
            }
            resolve();
          });
        },
      );
      req.on('error', () => {
        if (measuring) {
          errors += 1;
          completed += 1;
        }
        resolve();
      });
      req.end();
    });
  }

  async function worker() {
    while (!stopping) {
      await once();
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());

  await new Promise((resolve) => setTimeout(resolve, warmupMs));
  measuring = true;
  measuredStart = performance.now();
  await new Promise((resolve) => setTimeout(resolve, durationMs));
  measuredEnd = performance.now();
  measuring = false;
  stopping = true;
  await Promise.all(workers);
  agent.destroy();

  return {
    requests: completed,
    errors,
    seconds: (measuredEnd - measuredStart) / 1000,
    latencies,
  };
}

function summarize({ url, concurrency, durationMs, workers, requests, errors, seconds, latencies }) {
  latencies.sort((a, b) => a - b);
  return {
    url,
    concurrency,
    workers,
    durationMs,
    requests,
    errors,
    seconds,
    rps: requests / seconds,
    latencyMs: {
      mean: latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0,
      p50: percentile(latencies, 50),
      p90: percentile(latencies, 90),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: latencies.length ? latencies[latencies.length - 1] : 0,
    },
  };
}

async function runChild(payload) {
  const { stdout } = await execFileAsync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--child-json', JSON.stringify(payload)],
    { maxBuffer: 256 * 1024 * 1024, timeout: payload.warmupMs + payload.durationMs + 120000 },
  );
  return JSON.parse(stdout);
}

export async function runMultiLoad({
  url,
  concurrency,
  durationMs,
  warmupMs,
  expectedStatus = 200,
  workersCount = 1,
}) {
  if (workersCount <= 1) {
    const one = await runLoad({ url, concurrency, durationMs, warmupMs, expectedStatus });
    return summarize({ url, concurrency, durationMs, workers: 1, ...one });
  }
  const payload = { url, concurrency, durationMs, warmupMs, expectedStatus };
  const parts = await Promise.all(Array.from({ length: workersCount }, () => runChild(payload)));
  const latencies = [];
  let requests = 0;
  let errors = 0;
  let seconds = 0;
  for (const part of parts) {
    requests += part.requests;
    errors += part.errors;
    seconds = Math.max(seconds, part.seconds);
    for (const value of part.latencies) latencies.push(value);
  }
  return summarize({ url, concurrency, durationMs, workers: workersCount, requests, errors, seconds, latencies });
}

const isChild = process.argv.includes('--child-json');
if (isChild) {
  const payload = JSON.parse(process.argv[process.argv.indexOf('--child-json') + 1]);
  const one = await runLoad(payload);
  process.stdout.write(JSON.stringify(one));
} else if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? '')).href || process.argv[1]?.endsWith('loadgen.mjs')) {
  const result = await runMultiLoad({
    url: arg('url', 'http://127.0.0.1:4101/api/health'),
    concurrency: Number(arg('concurrency', '32')),
    durationMs: Number(arg('duration', '5')) * 1000,
    warmupMs: Number(arg('warmup', '1')) * 1000,
    expectedStatus: Number(arg('status', '200')),
    workersCount: Number(arg('workers', '4')),
  });
  console.log(JSON.stringify(result));
}
