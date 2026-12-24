import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createApp, loadApp } from '../dist/index.js';
import { loadAppFromFile } from '../dist/node.js';
import {
  WASM_PATH,
  loadDemoBytes,
  loadDemoModule,
  headerValues,
  makeRawRequest,
  parseRawResponse,
  parseWireRequest,
  responseBodyText,
  firstWireHeader,
  wireHeaderValues,
} from './helpers.mjs';

const wasmBytes = new Uint8Array(loadDemoBytes());
const wasmModule = loadDemoModule();

const utf8Encoder = new TextEncoder();

function makeApp() {
  return createApp(wasmModule);
}

async function readJson(res, status) {
  assert.equal(res.status, status);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.equal(res.headers.get('connection'), null, 'hop-by-hop Connection is not exposed on the Response');
  const text = await res.text();
  const contentLength = res.headers.get('content-length');
  assert.ok(contentLength !== null, 'Content-Length header present');
  assert.equal(Number(contentLength), utf8Encoder.encode(text).byteLength, 'Content-Length matches body');
  return JSON.parse(text);
}

/**
 * Wraps the real WebAssembly.Instance for one createApp call so the raw bytes
 * handed to the real module's blood_fw_call export can be observed. The real
 * demo WASM still executes every call; nothing is simulated.
 */
function createCapturingApp() {
  const captured = [];
  const RealInstance = WebAssembly.Instance;
  class CapturingInstance {
    constructor(module, imports) {
      const real = new RealInstance(module, imports);
      const realExports = real.exports;
      const realCall = realExports.blood_fw_call;
      const exports = { ...realExports };
      exports.blood_fw_call = (inPtr, inLen, outPtr, outLen) => {
        captured.push(new Uint8Array(realExports.memory.buffer, inPtr, inLen).slice());
        return realCall(inPtr, inLen, outPtr, outLen);
      };
      this.exports = exports;
    }
  }
  WebAssembly.Instance = CapturingInstance;
  let app;
  try {
    app = createApp(wasmModule);
  } finally {
    WebAssembly.Instance = RealInstance;
  }
  return { app, captured };
}

test('createApp accepts a WebAssembly.Module and a Uint8Array of the real demo wasm', async () => {
  const fromModule = createApp(wasmModule);
  const fromBytes = createApp(wasmBytes);

  assert.deepEqual(
    await readJson(await fromModule.handle(new Request('http://localhost/api/health')), 200),
    { status: 'ok', framework: 'blood-web' },
  );
  assert.deepEqual(
    await readJson(await fromBytes.handle(new Request('http://localhost/api/health')), 200),
    { status: 'ok', framework: 'blood-web' },
  );
});

test('createApp rejects bytes that are not a valid wasm module and modules missing the ABI exports', () => {
  assert.throws(() => createApp(new Uint8Array([0x01, 0x02, 0x03, 0x04])), WebAssembly.CompileError);

  const emptyModuleBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const emptyModule = new WebAssembly.Module(emptyModuleBytes);
  assert.throws(() => createApp(emptyModule), /memory/);
});

test('loadApp accepts real wasm bytes', async () => {
  const app = await loadApp(wasmBytes);
  assert.deepEqual(
    await readJson(await app.fetch('http://localhost/api/health'), 200),
    { status: 'ok', framework: 'blood-web' },
  );
});

test('loadApp fetches real wasm bytes from a node:http URL server', async () => {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/demo.wasm') {
      const bytes = readFileSync(WASM_PATH);
      res.writeHead(200, {
        'content-type': 'application/wasm',
        'content-length': String(bytes.byteLength),
        connection: 'close',
      });
      res.end(bytes);
      return;
    }
    res.writeHead(404, { connection: 'close' });
    res.end();
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    const url = new URL(`http://127.0.0.1:${address.port}/demo.wasm`);

    const fromUrl = await loadApp(url);
    assert.deepEqual(
      await readJson(await fromUrl.handle(new Request('http://localhost/api/health')), 200),
      { status: 'ok', framework: 'blood-web' },
    );

    const fromUrlString = await loadApp(url.href);
    assert.deepEqual(
      await readJson(await fromUrlString.handle(new Request('http://localhost/api/health')), 200),
      { status: 'ok', framework: 'blood-web' },
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('loadAppFromFile (node subpath) loads the real demo wasm file', async () => {
  const app = await loadAppFromFile(WASM_PATH);
  assert.deepEqual(
    await readJson(await app.handle(new Request('http://localhost/api/health')), 200),
    { status: 'ok', framework: 'blood-web' },
  );
});

test('POST /api/mirror proves request serialization: method, path, query, Host, headers, content-type, body, Content-Length', async () => {
  const { app, captured } = createCapturingApp();
  const bodyText = 'héllo mirror';
  const bodyBytes = utf8Encoder.encode(bodyText);

  const res = await app.handle(
    new Request('http://example.test:8080/api/mirror?x=1&y=two', {
      method: 'POST',
      headers: {
        Host: 'override.test',
        'Content-Type': 'text/plain',
        'X-Custom': 'yes',
        Connection: 'keep-alive',
        'Content-Length': '999',
      },
      body: bodyBytes,
    }),
  );

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    method: 'POST',
    path: '/api/mirror',
    query: 'x=1&y=two',
    host: 'override.test',
    contentType: 'text/plain',
    xCustom: 'yes',
    body: bodyText,
  });

  assert.equal(captured.length, 1);
  const wire = parseWireRequest(captured[0]);
  assert.equal(wire.requestLine, 'POST /api/mirror?x=1&y=two HTTP/1.1');
  assert.equal(wire.method, 'POST');
  assert.equal(wire.target, '/api/mirror?x=1&y=two');
  assert.equal(wire.version, 'HTTP/1.1');
  assert.equal(firstWireHeader(wire.headers, 'host'), 'override.test');
  assert.equal(firstWireHeader(wire.headers, 'x-custom'), 'yes');
  assert.equal(firstWireHeader(wire.headers, 'content-type'), 'text/plain');
  assert.deepEqual(wireHeaderValues(wire.headers, 'content-length'), [String(bodyBytes.byteLength)]);
  assert.deepEqual(wireHeaderValues(wire.headers, 'connection').map((v) => v.toLowerCase()), ['close']);
  assert.deepEqual(wire.body, bodyBytes);
});

test('POST /api/mirror with URL-host fallback and an empty body sends Content-Length: 0', async () => {
  const { app, captured } = createCapturingApp();

  const fallback = await app.handle(
    new Request('http://example.test:8080/api/mirror?only=query', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'fallback body',
    }),
  );
  assert.equal(fallback.status, 200);
  assert.deepEqual(await fallback.json(), {
    method: 'POST',
    path: '/api/mirror',
    query: 'only=query',
    host: 'example.test:8080',
    contentType: 'text/plain',
    xCustom: '',
    body: 'fallback body',
  });

  const empty = await app.handle(
    new Request('http://localhost/api/mirror', { method: 'POST', body: '' }),
  );
  assert.equal(empty.status, 200);
  const emptyMirror = await empty.json();
  assert.equal(emptyMirror.body, '');
  assert.equal(emptyMirror.xCustom, '');

  assert.equal(captured.length, 2);
  const wireFallback = parseWireRequest(captured[0]);
  assert.equal(firstWireHeader(wireFallback.headers, 'host'), 'example.test:8080');
  assert.equal(firstWireHeader(wireFallback.headers, 'x-custom'), null);
  assert.equal(firstWireHeader(wireFallback.headers, 'content-length'), String('fallback body'.length));
  assert.deepEqual(wireFallback.body, utf8Encoder.encode('fallback body'));

  const wireEmpty = parseWireRequest(captured[1]);
  assert.equal(wireEmpty.method, 'POST');
  assert.equal(wireEmpty.target, '/api/mirror');
  assert.equal(firstWireHeader(wireEmpty.headers, 'host'), 'localhost');
  assert.equal(firstWireHeader(wireEmpty.headers, 'content-length'), '0');
  assert.equal(wireEmpty.body.byteLength, 0);
});

test('response fidelity: GET /api/cookies keeps both Set-Cookie headers', async () => {
  const res = await makeApp().handle(new Request('http://localhost/api/cookies'));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/i);
  assert.equal(typeof res.headers.getSetCookie, 'function');
  assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
  assert.deepEqual(await res.json(), { cookies: 2 });
});

test('response fidelity: GET /api/binary returns exact 256 bytes 0x00..0xff', async () => {
  const res = await makeApp().handle(new Request('http://localhost/api/binary'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.equal(res.headers.get('content-length'), '256');
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(bytes.length, 256);
  for (let i = 0; i < 256; i++) {
    assert.equal(bytes[i], i, `byte ${i}`);
  }
});

test('response fidelity: GET /api/no-content returns 204 with a null body', async () => {
  const res = await makeApp().handle(new Request('http://localhost/api/no-content'));
  assert.equal(res.status, 204);
  assert.equal(res.body, null);
  assert.equal(res.headers.get('content-length'), '0');
  assert.equal(res.headers.get('connection'), null, 'hop-by-hop Connection is not exposed on the Response');
  assert.equal(await res.text(), '');
});

test('response fidelity: HEAD /api/hello/ada returns 200 with headers and no body', async () => {
  const res = await makeApp().handle(
    new Request('http://localhost/api/hello/ada', { method: 'HEAD' }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.body, null);
  assert.equal(res.headers.get('content-length'), '15');
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(await res.text(), '');
});

test('handle() and fetch() accept Request, URL string, and RequestInit', async () => {
  const app = makeApp();

  const viaFetchUrl = await app.fetch('http://localhost/api/hello/ada?shout=1');
  assert.deepEqual(await readJson(viaFetchUrl, 200), { hello: 'ADA' });

  const viaFetchRequest = await app.fetch(new Request('http://localhost/api/health'));
  assert.deepEqual(await readJson(viaFetchRequest, 200), { status: 'ok', framework: 'blood-web' });

  const viaFetchInit = await app.fetch('http://localhost/api/mirror?via=init', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'X-Custom': 'init-header' },
    body: 'init body',
  });
  assert.deepEqual(await readJson(viaFetchInit, 200), {
    method: 'POST',
    path: '/api/mirror',
    query: 'via=init',
    host: 'localhost',
    contentType: 'text/plain',
    xCustom: 'init-header',
    body: 'init body',
  });

  const viaHandle = await app.handle(
    new Request('http://localhost/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'handled body',
    }),
  );
  assert.deepEqual(await readJson(viaHandle, 200), {
    contentType: 'text/plain',
    body: 'handled body',
  });
});

test('handleRaw() round-trips raw request bytes for string and Uint8Array inputs', () => {
  const app = makeApp();

  const healthOutput = app.handleRaw(
    'GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n',
  );
  assert.ok(healthOutput instanceof Uint8Array);
  const health = parseRawResponse(healthOutput);
  assert.equal(health.status, 200);
  assert.equal(responseBodyText(health), '{"status":"ok","framework":"blood-web"}');
  assert.equal(Number(headerValues(health, 'content-length')[0]), health.body.byteLength);
  assert.equal(headerValues(health, 'connection')[0].toLowerCase(), 'close');

  const rawCookies = app.handleRaw(
    makeRawRequest({
      target: '/api/cookies',
      headers: { Host: 'localhost', Connection: 'close' },
    }),
  );
  const cookies = parseRawResponse(rawCookies);
  assert.equal(cookies.status, 200);
  assert.deepEqual(headerValues(cookies, 'set-cookie'), ['a=1; Path=/', 'b=2; Path=/']);
  assert.equal(responseBodyText(cookies), '{"cookies":2}');

  const rawEcho = app.handleRaw(
    makeRawRequest({
      method: 'POST',
      target: '/api/echo',
      headers: {
        Host: 'localhost',
        'Content-Type': 'text/plain',
        Connection: 'close',
      },
      body: 'raw echo body',
    }),
  );
  const echo = parseRawResponse(rawEcho);
  assert.equal(echo.status, 200);
  assert.equal(headerValues(echo, 'x-blood-echo')[0], 'yes');
  assert.deepEqual(JSON.parse(responseBodyText(echo)), {
    contentType: 'text/plain',
    body: 'raw echo body',
  });
});

test('malformed raw request returns a 400 response, not a trap', () => {
  const app = makeApp();
  const malformed = [
    'GET /hello/ada\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nBadHeaderWithoutColon\r\n\r\n',
    'garbage\r\n\r\n',
  ];
  for (const raw of malformed) {
    const output = app.handleRaw(raw);
    assert.ok(output instanceof Uint8Array);
    const parsed = parseRawResponse(output);
    assert.equal(parsed.status, 400, `raw=${JSON.stringify(raw)} statusLine=${parsed.statusLine}`);
    const connection = headerValues(parsed, 'connection');
    assert.equal(connection.length, 1);
    assert.equal(connection[0].toLowerCase(), 'close');
    assert.ok(headerValues(parsed, 'content-length').length >= 1);
  }
});

test('unknown route 404 and wrong method 405 with Allow', async () => {
  const app = makeApp();

  const notFound = await readJson(
    await app.handle(new Request('http://localhost/api/nope')),
    404,
  );
  assert.deepEqual(notFound, { error: 'not_found' });

  const wrongMethod = await app.handle(
    new Request('http://localhost/api/health', { method: 'DELETE' }),
  );
  assert.equal(wrongMethod.status, 405);
  const allow = (wrongMethod.headers.get('allow') ?? '')
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
  assert.ok(allow.includes('GET'), `Allow header: ${wrongMethod.headers.get('allow')}`);
  assert.ok(allow.includes('HEAD'), `Allow header: ${wrongMethod.headers.get('allow')}`);
  assert.deepEqual(await readJson(wrongMethod, 405), { error: 'method_not_allowed' });

  const wrongMethodItems = await app.handle(
    new Request('http://localhost/api/items', { method: 'DELETE' }),
  );
  assert.equal(wrongMethodItems.status, 405);
  const allowItems = (wrongMethodItems.headers.get('allow') ?? '')
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
  assert.ok(allowItems.includes('GET'));
  assert.ok(allowItems.includes('POST'));
  assert.deepEqual(await readJson(wrongMethodItems, 405), { error: 'method_not_allowed' });
});

test('POST /api/echo returns a >70KB body in full (memory growth and negative-length retry)', async () => {
  const app = makeApp();
  const payload = 'abcdefghij'.repeat(7 * 1024 + 100);
  assert.ok(utf8Encoder.encode(payload).byteLength > 70 * 1024);

  const res = await app.handle(
    new Request('http://localhost/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: payload,
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-blood-echo'), 'yes');
  const echoed = await readJson(res, 200);
  assert.equal(echoed.contentType, 'text/plain');
  assert.equal(echoed.body.length, payload.length);
  assert.equal(echoed.body, payload);

  // The instance stays healthy after growing its memory.
  assert.deepEqual(
    await readJson(await app.handle(new Request('http://localhost/api/health')), 200),
    { status: 'ok', framework: 'blood-web' },
  );
});

test('items state persists across sequential requests and a fresh app instance starts empty', async () => {
  const app = makeApp();

  assert.deepEqual(
    await readJson(await app.handle(new Request('http://localhost/api/items')), 200),
    [],
  );

  const first = await readJson(
    await app.handle(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'first' }),
      }),
    ),
    201,
  );
  assert.deepEqual(first, { id: 1, name: 'first' });

  const afterFirst = await readJson(
    await app.handle(new Request('http://localhost/api/items')),
    200,
  );
  assert.deepEqual(afterFirst, [first]);

  const second = await readJson(
    await app.handle(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'second' }),
      }),
    ),
    201,
  );
  assert.deepEqual(second, { id: 2, name: 'second' });

  assert.deepEqual(
    await readJson(await app.handle(new Request('http://localhost/api/items')), 200),
    [first, second],
  );
  assert.deepEqual(
    await readJson(await app.handle(new Request(`http://localhost/api/items/${first.id}`)), 200),
    first,
  );

  const fresh = createApp(wasmModule);
  assert.deepEqual(
    await readJson(await fresh.handle(new Request('http://localhost/api/items')), 200),
    [],
  );

  // A second instance does not disturb the first instance's in-memory state.
  assert.deepEqual(
    await readJson(await app.handle(new Request('http://localhost/api/items')), 200),
    [first, second],
  );
});
