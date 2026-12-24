// blood-web Next.js conformance suite.
//
// Plain Node (node:test, zero dependencies). Starts the real production server
// for examples/next-app (requiring a prior `next build`) and runs the full demo
// API contract over HTTP against it. Every assertion runs; nothing is skipped.
//
// Usage:
//   cd examples/next-app && npm run build
//   node --test tests/next
//
// Environment:
//   PORT  optional port for the production server (default: a free port)

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const appDir = path.join(repoRoot, 'examples', 'next-app');
const buildIdPath = path.join(appDir, '.next', 'BUILD_ID');

if (!existsSync(buildIdPath)) {
  throw new Error(
    `Next.js conformance: ${buildIdPath} does not exist. Build the Next.js app first: ` +
      '`cd examples/next-app && npm run build` (or run `npm test` from the repository root).',
  );
}

function resolveNextBin() {
  const candidates = [
    path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next'),
    path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next'),
    path.join(repoRoot, 'packages', 'next', 'node_modules', 'next', 'dist', 'bin', 'next'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  for (const base of [appDir, repoRoot, path.join(repoRoot, 'packages', 'next')]) {
    try {
      const requireFromBase = createRequire(path.join(base, 'package.json'));
      const pkgPath = requireFromBase.resolve('next/package.json');
      const bin = path.join(path.dirname(pkgPath), 'dist', 'bin', 'next');
      if (existsSync(bin)) return bin;
    } catch {
      // Try the next candidate location.
    }
  }
  throw new Error(
    `Next.js conformance: could not locate the Next.js CLI under ${appDir} or ${repoRoot}; ` +
      'install dependencies with `npm install`.',
  );
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function choosePort() {
  const envPort = process.env.PORT;
  if (envPort !== undefined && envPort !== '') {
    const parsed = Number(envPort);
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
      throw new Error(`Next.js conformance: invalid PORT=${JSON.stringify(envPort)}`);
    }
    return parsed;
  }
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address !== 'object') {
        server.close();
        reject(new Error('Next.js conformance: could not allocate a free port'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

let port = 0;
let baseUrl = '';
let child = null;
let exitInfo = null;
let logChunks = [];

function recordLog(chunk) {
  logChunks.push(String(chunk));
  if (logChunks.length > 1000) logChunks = logChunks.slice(-1000);
}

function logTail(lineCount = 60) {
  return logChunks.join('').split(/\r?\n/).slice(-lineCount).join('\n');
}

function killServerSync() {
  if (child !== null && child.exitCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

async function stopServer() {
  if (child === null || child.exitCode !== null) return;
  const exited = once(child, 'exit');
  try {
    child.kill('SIGTERM');
  } catch {
    // Already gone.
  }
  await Promise.race([exited, delay(3000)]);
  if (child.exitCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
    await Promise.race([exited, delay(1000)]);
  }
}

const onSigint = () => {
  killServerSync();
  process.exit(130);
};
const onSigterm = () => {
  killServerSync();
  process.exit(143);
};

async function waitForReady() {
  const deadline = Date.now() + 60_000;
  let lastError = null;
  while (Date.now() < deadline) {
    if (exitInfo !== null || (child !== null && child.exitCode !== null)) {
      const info = exitInfo ?? { code: child?.exitCode ?? null, signal: child?.signalCode ?? null };
      throw new Error(
        `Next.js server exited before becoming ready (code=${info.code}, signal=${info.signal})\n` +
          `--- next server log (tail) ---\n${logTail()}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      await res.arrayBuffer().catch(() => {});
      if (res.status === 200) return;
      lastError = new Error(`GET /api/health answered ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(250);
  }
  throw new Error(
    `Next.js server did not become ready at ${baseUrl} within 60s` +
      (lastError ? `: ${lastError.message ?? lastError}` : '') +
      `\n--- next server log (tail) ---\n${logTail()}`,
  );
}

async function startServer() {
  port = await choosePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const nextBin = resolveNextBin();
  child = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: appDir,
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', recordLog);
  child.stderr.on('data', recordLog);
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal };
  });
  process.once('exit', killServerSync);
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  await waitForReady();
}

before(async () => {
  try {
    await startServer();
  } catch (error) {
    await stopServer();
    throw error;
  }
});

after(async () => {
  process.removeListener('exit', killServerSync);
  process.removeListener('SIGINT', onSigint);
  process.removeListener('SIGTERM', onSigterm);
  await stopServer();
});

function normalizeList(value) {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(', ');
}

function parseAllow(value) {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter((part) => part.length > 0);
}

async function http(pathname, init = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
  });
}

async function readJsonResponse(res, expectedStatus) {
  assert.equal(res.status, expectedStatus);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
  return JSON.parse(await res.text());
}

function contractTest(name, fn) {
  test(name, async () => {
    try {
      await fn();
    } catch (error) {
      console.error(`\n--- next server log (tail) [${name}] ---\n${logTail()}`);
      throw error;
    }
  });
}

let createdItem = null;

contractTest('GET /api/health returns exact JSON and content-type', async () => {
  const res = await http('/api/health');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.deepEqual(JSON.parse(await res.text()), { status: 'ok', framework: 'blood-web' });
});

contractTest('GET /api/hello/ada and ?shout=1', async () => {
  const hello = await http('/api/hello/ada');
  assert.equal(hello.status, 200);
  assert.match(hello.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.deepEqual(JSON.parse(await hello.text()), { hello: 'ada' });

  const shout = await http('/api/hello/ada?shout=1');
  assert.equal(shout.status, 200);
  assert.deepEqual(JSON.parse(await shout.text()), { hello: 'ADA' });
});

contractTest('POST /api/echo text/plain body returns JSON body and X-Blood-Echo', async () => {
  const res = await http('/api/echo', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'hello through next',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-blood-echo'), 'yes');
  assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.deepEqual(JSON.parse(await res.text()), {
    contentType: 'text/plain',
    body: 'hello through next',
  });
});

contractTest('POST /api/mirror echoes method, path, query, host, contentType, xCustom, body', async () => {
  const res = await http('/api/mirror?x=1&y=two', {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-custom': 'next-header' },
    body: 'mirror body',
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.deepEqual(JSON.parse(await res.text()), {
    method: 'POST',
    path: '/api/mirror',
    query: 'x=1&y=two',
    host: `127.0.0.1:${port}`,
    contentType: 'text/plain',
    xCustom: 'next-header',
    body: 'mirror body',
  });
});

contractTest('POST /api/items creates an item and GET /api/items lists it', async () => {
  const createRes = await http('/api/items', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'from-next' }),
  });
  createdItem = await readJsonResponse(createRes, 201);
  assert.deepEqual(createdItem, { id: 1, name: 'from-next' });

  const listRes = await http('/api/items');
  const list = await readJsonResponse(listRes, 200);
  assert.ok(Array.isArray(list));
  assert.ok(list.some((item) => item.id === createdItem.id && item.name === createdItem.name));
});

contractTest('GET /api/items/1 returns 200 with the created item', async () => {
  assert.ok(createdItem !== null, 'item creation test must have run');
  const res = await http('/api/items/1');
  const item = await readJsonResponse(res, 200);
  assert.deepEqual(item, createdItem);
});

contractTest('GET /api/items/999 returns 404 JSON', async () => {
  const res = await http('/api/items/999');
  assert.deepEqual(await readJsonResponse(res, 404), { error: 'not_found' });
});

contractTest('POST /api/items with malformed JSON returns 400', async () => {
  const res = await http('/api/items', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.deepEqual(await readJsonResponse(res, 400), { error: 'bad_request' });
});

contractTest('GET /api/redirect returns 302 with Location /api/health', async () => {
  const res = await http('/api/redirect', { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/api/health');
  assert.equal(await res.text(), '');
});

contractTest('GET /api/no-content returns 204 with an empty body', async () => {
  const res = await http('/api/no-content');
  assert.equal(res.status, 204);
  assert.equal(await res.text(), '');
});

contractTest('GET /api/protected enforces bearer auth', async () => {
  const unauthorized = await http('/api/protected');
  assert.equal(unauthorized.status, 401);
  assert.equal((unauthorized.headers.get('www-authenticate') ?? '').toLowerCase(), 'bearer');
  assert.deepEqual(JSON.parse(await unauthorized.text()), { error: 'unauthorized' });

  const authorized = await http('/api/protected', {
    headers: { authorization: 'Bearer secret' },
  });
  assert.deepEqual(await readJsonResponse(authorized, 200), { ok: true });
});

contractTest('GET /api/cookies returns both Set-Cookie headers', async () => {
  const res = await http('/api/cookies');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.equal(typeof res.headers.getSetCookie, 'function');
  assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
  assert.deepEqual(JSON.parse(await res.text()), { cookies: 2 });
});

contractTest('GET /api/binary returns 256 exact bytes 0x00..0xff', async () => {
  const res = await http('/api/binary');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(bytes.length, 256);
  for (let i = 0; i < 256; i++) {
    assert.equal(bytes[i], i, `byte ${i}`);
  }
});

contractTest('OPTIONS /api/cors returns 204 with CORS headers', async () => {
  const res = await http('/api/cors', { method: 'OPTIONS' });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(
    normalizeList(res.headers.get('access-control-allow-methods')).toUpperCase(),
    'GET, POST, OPTIONS',
  );
  assert.equal(
    normalizeList(res.headers.get('access-control-allow-headers')).toLowerCase(),
    'content-type, authorization',
  );
  assert.equal(await res.text(), '');
});

contractTest('GET /api/cors returns 200 {"cors":true} with Access-Control-Allow-Origin', async () => {
  const res = await http('/api/cors');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await readJsonResponse(res, 200), { cors: true });
});

contractTest('GET /api/boom returns 500 JSON', async () => {
  const res = await http('/api/boom');
  assert.deepEqual(await readJsonResponse(res, 500), { error: 'internal' });
});

contractTest('GET /api/nope returns 404 JSON', async () => {
  const res = await http('/api/nope');
  assert.deepEqual(await readJsonResponse(res, 404), { error: 'not_found' });
});

contractTest('DELETE /api/health returns 405 JSON with Allow', async () => {
  const res = await http('/api/health', { method: 'DELETE' });
  assert.equal(res.status, 405);
  const allow = parseAllow(res.headers.get('allow'));
  assert.ok(allow.includes('GET'), `Allow header: ${res.headers.get('allow')}`);
  assert.ok(allow.includes('HEAD'), `Allow header: ${res.headers.get('allow')}`);
  assert.deepEqual(JSON.parse(await res.text()), { error: 'method_not_allowed' });
});

contractTest('HEAD /api/hello/ada returns 200 with an empty body (GET representation is 15 bytes)', async () => {
  const res = await http('/api/hello/ada', { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '');
  assert.equal(res.headers.get('content-type'), 'application/json');

  // Next.js 16 sendResponse strips framing headers (including Content-Length)
  // from route-handler responses; the Blood HEAD response itself carries
  // Content-Length: 15 (asserted at the ABI and core layers). If Next forwards
  // it, it must be 15; either way the GET representation is the 15 bytes the
  // header describes.
  const forwarded = res.headers.get('content-length');
  assert.ok(
    forwarded === null || forwarded === '15',
    `unexpected HEAD Content-Length header: ${JSON.stringify(forwarded)}`,
  );
  const get = await http('/api/hello/ada');
  assert.equal(get.status, 200);
  assert.equal(Buffer.byteLength(await get.text(), 'utf8'), 15);
});

contractTest('POST /api/echo round-trips a 70KB body', async () => {
  const payload = '0123456789'.repeat(7200);
  assert.ok(Buffer.byteLength(payload, 'utf8') > 70 * 1024);
  const res = await http('/api/echo', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: payload,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-blood-echo'), 'yes');
  const echoed = await readJsonResponse(res, 200);
  assert.equal(echoed.contentType, 'text/plain');
  assert.equal(echoed.body.length, payload.length);
  assert.equal(echoed.body, payload);
});

contractTest('sequential requests keep items state', async () => {
  const secondRes = await http('/api/items', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'second-item' }),
  });
  const second = await readJsonResponse(secondRes, 201);
  assert.equal(second.name, 'second-item');

  const listRes = await http('/api/items');
  const list = await readJsonResponse(listRes, 200);
  assert.ok(Array.isArray(list));
  assert.ok(list.some((item) => item.id === createdItem.id && item.name === createdItem.name));
  assert.ok(list.some((item) => item.id === second.id && item.name === second.name));

  const firstAgain = await http('/api/items/1');
  assert.deepEqual(await readJsonResponse(firstAgain, 200), createdItem);
});
