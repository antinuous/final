import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/index.js';
import {
  loadDemoModule,
  makeRawRequest,
  parseRawResponse,
  responseBodyText,
} from './helpers.mjs';

const wasmModule = loadDemoModule();
const utf8Encoder = new TextEncoder();

function newApp() {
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

test('GET /api/health returns the exact health payload and JSON framing', async () => {
  const res = await newApp().handle(new Request('http://localhost/api/health'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(res.headers.get('content-length'), '39');
  assert.equal(res.headers.get('connection'), null, 'hop-by-hop Connection is not exposed on the Response');
  assert.deepEqual(await readJson(res, 200), { status: 'ok', framework: 'blood-web' });
});

test('GET /api/hello/{name} supports ?shout=1 and does not match an empty name', async () => {
  const app = newApp();
  const hello = await readJson(
    await app.handle(new Request('http://localhost/api/hello/ada')),
    200,
  );
  assert.deepEqual(hello, { hello: 'ada' });

  const shout = await readJson(
    await app.handle(new Request('http://localhost/api/hello/ada?shout=1')),
    200,
  );
  assert.deepEqual(shout, { hello: 'ADA' });

  const missing = await readJson(
    await app.handle(new Request('http://localhost/api/hello/')),
    404,
  );
  assert.deepEqual(missing, { error: 'not_found' });
});

test('POST /api/echo echoes content-type and body, sets X-Blood-Echo', async () => {
  const app = newApp();
  const payload = 'hello <world> & "friends"';
  const res = await app.handle(
    new Request('http://localhost/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: payload,
    }),
  );
  assert.equal(res.headers.get('x-blood-echo'), 'yes');
  const echoed = await readJson(res, 200);
  assert.deepEqual(echoed, { contentType: 'text/plain', body: payload });

  // Missing content-type header -> empty contentType string.
  const rawRequest = makeRawRequest({
    method: 'POST',
    target: '/api/echo',
    headers: { Host: 'localhost', Connection: 'close' },
    body: 'plain',
  });
  const parsed = parseRawResponse(app.handleRaw(rawRequest));
  assert.equal(parsed.status, 200);
  assert.deepEqual(JSON.parse(responseBodyText(parsed)), { contentType: '', body: 'plain' });
});

test('POST /api/echo round-trips a >64KB body (memory growth)', async () => {
  const app = newApp();
  const payload = 'abcdefghij'.repeat(7 * 1024);
  assert.ok(utf8Encoder.encode(payload).byteLength > 64 * 1024);
  const echoed = await readJson(
    await app.handle(
      new Request('http://localhost/api/echo', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: payload,
      }),
    ),
    200,
  );
  assert.equal(echoed.contentType, 'text/plain');
  assert.equal(echoed.body.length, payload.length);
  assert.equal(echoed.body, payload);
});

test('in-memory items API: create, list, get, validation, unknown id', async () => {
  const app = newApp();
  const initial = await readJson(await app.handle(new Request('http://localhost/api/items')), 200);
  assert.deepEqual(initial, []);

  const first = await readJson(
    await app.handle(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'widget' }),
      }),
    ),
    201,
  );
  assert.deepEqual(first, { id: 1, name: 'widget' });

  const second = await readJson(
    await app.handle(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'gadget' }),
      }),
    ),
    201,
  );
  assert.deepEqual(second, { id: 2, name: 'gadget' });

  const list = await readJson(await app.handle(new Request('http://localhost/api/items')), 200);
  assert.deepEqual(list, [first, second]);

  const fetched = await readJson(
    await app.handle(new Request(`http://localhost/api/items/${first.id}`)),
    200,
  );
  assert.deepEqual(fetched, first);

  const missing = await readJson(
    await app.handle(new Request('http://localhost/api/items/999999')),
    404,
  );
  assert.deepEqual(missing, { error: 'not_found' });

  const malformed = await readJson(
    await app.handle(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{oops',
      }),
    ),
    400,
  );
  assert.deepEqual(malformed, { error: 'bad_request' });

  const withoutName = await readJson(
    await app.handle(
      new Request('http://localhost/api/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    ),
    400,
  );
  assert.deepEqual(withoutName, { error: 'bad_request' });
});

test('GET /api/redirect returns 302 with Location', async () => {
  const res = await newApp().handle(
    new Request('http://localhost/api/redirect', { redirect: 'manual' }),
  );
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/api/health');
  assert.equal(res.headers.get('connection'), null, 'hop-by-hop Connection is not exposed on the Response');
  assert.equal(await res.text(), '');
});

test('GET /api/no-content returns 204 with null body', async () => {
  const res = await newApp().handle(new Request('http://localhost/api/no-content'));
  assert.equal(res.status, 204);
  assert.equal(res.body, null);
  assert.equal(res.headers.get('content-length'), '0');
  assert.equal(res.headers.get('connection'), null, 'hop-by-hop Connection is not exposed on the Response');
  assert.equal(await res.text(), '');
});

test('GET /api/protected enforces bearer auth', async () => {
  const app = newApp();
  const unauthorized = await app.handle(new Request('http://localhost/api/protected'));
  assert.equal(unauthorized.status, 401);
  assert.equal((unauthorized.headers.get('www-authenticate') ?? '').toLowerCase(), 'bearer');
  assert.deepEqual(await readJson(unauthorized, 401), { error: 'unauthorized' });

  const wrong = await app.handle(
    new Request('http://localhost/api/protected', {
      headers: { authorization: 'Bearer wrong' },
    }),
  );
  assert.equal(wrong.status, 401);
  assert.deepEqual(await readJson(wrong, 401), { error: 'unauthorized' });

  const ok = await readJson(
    await app.handle(
      new Request('http://localhost/api/protected', {
        headers: { authorization: 'Bearer secret' },
      }),
    ),
    200,
  );
  assert.deepEqual(ok, { ok: true });
});

test('OPTIONS and GET /api/cors return the CORS headers', async () => {
  const app = newApp();

  const preflight = await app.handle(
    new Request('http://localhost/api/cors', { method: 'OPTIONS' }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.body, null);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal(
    normalizeList(preflight.headers.get('access-control-allow-methods')).toUpperCase(),
    'GET, POST, OPTIONS',
  );
  assert.equal(
    normalizeList(preflight.headers.get('access-control-allow-headers')).toLowerCase(),
    'content-type, authorization',
  );
  assert.equal(await preflight.text(), '');

  const get = await app.handle(new Request('http://localhost/api/cors'));
  assert.equal(get.headers.get('access-control-allow-origin'), '*');
  assert.equal(
    normalizeList(get.headers.get('access-control-allow-methods')).toUpperCase(),
    'GET, POST, OPTIONS',
  );
  assert.equal(
    normalizeList(get.headers.get('access-control-allow-headers')).toLowerCase(),
    'content-type, authorization',
  );
  assert.deepEqual(await readJson(get, 200), { cors: true });
});

function normalizeList(value) {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(', ');
}

test('GET /api/boom returns framework 500 JSON', async () => {
  const body = await readJson(
    await newApp().handle(new Request('http://localhost/api/boom')),
    500,
  );
  assert.deepEqual(body, { error: 'internal' });
});

test('GET /api/cookies returns JSON and two Set-Cookie headers', async () => {
  const res = await newApp().handle(new Request('http://localhost/api/cookies'));
  assert.equal(res.status, 200);
  assert.equal(typeof res.headers.getSetCookie, 'function');
  assert.deepEqual(res.headers.getSetCookie(), ['a=1; Path=/', 'b=2; Path=/']);
  assert.deepEqual(await readJson(res, 200), { cookies: 2 });
});

test('POST /api/mirror echoes the request', async () => {
  const res = await newApp().handle(
    new Request('http://example.test:8080/api/mirror?x=1&y=two', {
      method: 'POST',
      headers: {
        Host: 'override.test',
        'content-type': 'text/plain',
        'x-custom': 'yes',
      },
      body: 'mirror body',
    }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await readJson(res, 200), {
    method: 'POST',
    path: '/api/mirror',
    query: 'x=1&y=two',
    host: 'override.test',
    contentType: 'text/plain',
    xCustom: 'yes',
    body: 'mirror body',
  });

  const fallback = await readJson(
    await newApp().handle(
      new Request('http://example.test:8080/api/mirror', { method: 'POST', body: 'body' }),
    ),
    200,
  );
  assert.equal(fallback.host, 'example.test:8080');
  assert.equal(fallback.path, '/api/mirror');
  assert.equal(fallback.query, '');
  assert.equal(fallback.xCustom, '');
  assert.equal(fallback.body, 'body');
});

test('GET /api/binary returns 256 bytes 0x00..0xff as application/octet-stream', async () => {
  const res = await newApp().handle(new Request('http://localhost/api/binary'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.equal(res.headers.get('content-length'), '256');
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(bytes.length, 256);
  for (let i = 0; i < 256; i++) {
    assert.equal(bytes[i], i, `byte ${i}`);
  }
});

test('unknown path 404 and wrong method 405 with Allow', async () => {
  const app = newApp();

  const notFound = await readJson(
    await app.handle(new Request('http://localhost/api/nope')),
    404,
  );
  assert.deepEqual(notFound, { error: 'not_found' });

  const wrongHealth = await app.handle(
    new Request('http://localhost/api/health', { method: 'POST', body: 'x' }),
  );
  assert.equal(wrongHealth.status, 405);
  const allowHealth = parseAllow(wrongHealth.headers.get('allow'));
  assert.ok(allowHealth.includes('GET'), `Allow header: ${wrongHealth.headers.get('allow')}`);
  assert.ok(allowHealth.includes('HEAD'), `Allow header: ${wrongHealth.headers.get('allow')}`);
  assert.deepEqual(await readJson(wrongHealth, 405), { error: 'method_not_allowed' });

  const wrongItems = await app.handle(
    new Request('http://localhost/api/items', { method: 'DELETE' }),
  );
  assert.equal(wrongItems.status, 405);
  const allowItems = parseAllow(wrongItems.headers.get('allow'));
  assert.ok(allowItems.includes('GET'), `Allow header: ${wrongItems.headers.get('allow')}`);
  assert.ok(allowItems.includes('POST'), `Allow header: ${wrongItems.headers.get('allow')}`);
  assert.deepEqual(await readJson(wrongItems, 405), { error: 'method_not_allowed' });
});

function parseAllow(value) {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toUpperCase())
    .filter((part) => part.length > 0);
}

test('HEAD on a GET route keeps headers with a null body', async () => {
  const app = newApp();
  const get = await app.handle(new Request('http://localhost/api/health'));
  const getText = await get.text();
  const getHeaders = get.headers;

  const head = await app.handle(
    new Request('http://localhost/api/health', { method: 'HEAD' }),
  );
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('content-type'), getHeaders.get('content-type'));
  assert.equal(head.headers.get('content-length'), getHeaders.get('content-length'));
  assert.equal(Number(head.headers.get('content-length')), utf8Encoder.encode(getText).byteLength);

  const headHello = await app.handle(
    new Request('http://localhost/api/hello/ada', { method: 'HEAD' }),
  );
  assert.equal(headHello.status, 200);
  assert.equal(headHello.body, null);
  assert.equal(headHello.headers.get('content-length'), '15');
  assert.equal(headHello.headers.get('content-type'), 'application/json');
  assert.equal(await headHello.text(), '');
});
