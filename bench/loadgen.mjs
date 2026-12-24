#!/usr/bin/env node
// HTTP load generator for the blood-web benchmark (no dependencies).
// Keeps `concurrency` keep-alive connections busy for `duration` seconds and reports
// throughput and latency percentiles. Usage:
//   node bench/loadgen.mjs --url http://127.0.0.1:4101/api/health --concurrency 64 --duration 5 --warmup 1
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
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

  latencies.sort((a, b) => a - b);
  const seconds = (measuredEnd - measuredStart) / 1000;
  return {
    url,
    concurrency,
    durationMs,
    requests: completed,
    errors,
    rps: completed / seconds,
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

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? '')).href || process.argv[1]?.endsWith('loadgen.mjs')) {
  const url = arg('url', 'http://127.0.0.1:4101/api/health');
  const concurrency = Number(arg('concurrency', '64'));
  const duration = Number(arg('duration', '5'));
  const warmup = Number(arg('warmup', '1'));
  const result = await runLoad({
    url,
    concurrency,
    durationMs: duration * 1000,
    warmupMs: warmup * 1000,
    expectedStatus: Number(arg('status', '200')),
  });
  console.log(JSON.stringify(result));
}
