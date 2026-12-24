import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../dist/index.js';
import { createNodeListener } from '../dist/node.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const wasm = readFileSync(path.join(repoRoot, 'examples', 'demo-app', 'dist', 'demo.wasm'));

async function withServer(fn) {
  const server = http.createServer(createNodeListener(createApp(wasm)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('node listener serves /api/health with Node keep-alive framing', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(res.headers.get('content-length'), '35');
    assert.notEqual((res.headers.get('connection') ?? '').toLowerCase(), 'close');
    assert.equal(await res.text(), '{"status":"ok","framework":"final"}');
  });
});

test('node listener preserves repeated Set-Cookie headers and binary bodies', async () => {
  await withServer(async (base) => {
    const cookies = await fetch(`${base}/api/cookies`);
    assert.deepEqual(cookies.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
    assert.equal(await cookies.text(), '{"cookies":2}');

    const binary = await fetch(`${base}/api/binary`);
    assert.equal(binary.headers.get('content-type'), 'application/octet-stream');
    const bytes = new Uint8Array(await binary.arrayBuffer());
    assert.equal(bytes.length, 256);
    for (let i = 0; i < 256; i++) assert.equal(bytes[i], i, `byte ${i}`);
  });
});

test('node listener forwards request bodies and keeps items state between requests', async () => {
  await withServer(async (base) => {
    const payload = 'x'.repeat(70 * 1024);
    const echo = await fetch(`${base}/api/echo`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: payload,
    });
    assert.equal(echo.status, 200);
    const echoed = await echo.json();
    assert.equal(echoed.contentType, 'text/plain');
    assert.equal(echoed.body.length, payload.length);

    const created = await fetch(`${base}/api/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'milk' }),
    });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), { id: 1, name: 'milk' });
    const listed = await fetch(`${base}/api/items`);
    assert.deepEqual(await listed.json(), [{ id: 1, name: 'milk' }]);
  });
});

test('node listener maps HEAD, 404 and 405 from the wire response', async () => {
  await withServer(async (base) => {
    const head = await fetch(`${base}/api/hello/ada`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '15');
    assert.equal(head.headers.get('content-type'), 'application/json');
    assert.equal(await head.text(), '');

    const missing = await fetch(`${base}/api/nope`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'not_found' });

    const wrongMethod = await fetch(`${base}/api/health`, { method: 'DELETE' });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'GET, HEAD');
    assert.deepEqual(await wrongMethod.json(), { error: 'method_not_allowed' });
  });
});
