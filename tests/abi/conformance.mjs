#!/usr/bin/env node
// blood-web WASM ABI v1 conformance harness.
//
// Plain Node (node:test, zero dependencies). Usage:
//   node tests/abi/conformance.mjs [path/to/app.wasm]
//   BLOOD_WASM=/path/to/app.wasm node tests/abi/conformance.mjs
// Default wasm: examples/demo-app/dist/demo.wasm relative to the repo root
// (resolved from this file's location, so it works from any cwd).
//
// Exercises the real demo WASM module at the ABI framing level: zero imports,
// required exports, full demo route table (health, hello, echo, items, cookies,
// binary, HEAD, 204, 405, ...), negative-length retry, malformed -> 400, and a
// >64KB body that forces memory growth.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_WASM = path.join(REPO_ROOT, 'examples', 'demo-app', 'dist', 'demo.wasm');

function resolveWasmPath() {
  const fromArgv = process.argv[2];
  const fromEnv = process.env.BLOOD_WASM;
  const chosen = fromArgv || fromEnv || DEFAULT_WASM;
  return path.resolve(process.cwd(), chosen);
}

const wasmPath = resolveWasmPath();
assert.ok(fs.existsSync(wasmPath), `WASM file not found: ${wasmPath} (pass a path as argv[2] or set BLOOD_WASM)`);
const wasmBytes = fs.readFileSync(wasmPath);
const wasmModule = new WebAssembly.Module(wasmBytes);
const encoder = new TextEncoder();

function instantiate() {
  const instance = new WebAssembly.Instance(wasmModule, {});
  const exports = instance.exports;
  if (typeof exports.__wasm_call_ctors === 'function') {
    exports.__wasm_call_ctors();
  }
  return exports;
}

// Call blood_fw_call with a raw HTTP/1.1 request message.
// Returns { n, bytes, attempts }.
// - With outCapacity === null (default) the output buffer starts at 64 KiB and
//   is retried with exactly -n bytes whenever the ABI reports it was too small.
// - With outCapacity set, a single call is made with that capacity; a negative
//   return is reported as-is (bytes === null).
function callAbi(exports, rawRequest, { outCapacity = null, maxRetries = 16, maxCapacity = 64 * 1024 * 1024 } = {}) {
  const input = typeof rawRequest === 'string' ? encoder.encode(rawRequest) : rawRequest;
  const inLen = input.length;
  const inAlloc = Math.max(1, inLen); // blood_alloc(0) can fail; pass in_len 0 to the ABI separately
  const inPtr = exports.blood_alloc(inAlloc, 16) >>> 0;
  assert.notEqual(inPtr, 0, 'blood_alloc returned null for input buffer');
  try {
    if (inLen > 0) {
      new Uint8Array(exports.memory.buffer, inPtr, inLen).set(input);
    }
    let cap = outCapacity === null ? 65536 : outCapacity;
    let attempts = 0;
    for (;;) {
      const outPtr = exports.blood_alloc(cap, 16) >>> 0;
      assert.notEqual(outPtr, 0, `blood_alloc returned null for output buffer of ${cap} bytes`);
      let n;
      try {
        n = Number(exports.blood_fw_call(inPtr, inLen, outPtr, cap));
      } catch (err) {
        exports.blood_free(outPtr, cap);
        throw err;
      }
      if (n >= 0) {
        assert.ok(n <= cap, `blood_fw_call returned ${n} which exceeds out_len ${cap}`);
        // Copy before freeing; never keep a view across memory.grow.
        const bytes = new Uint8Array(exports.memory.buffer, outPtr, n).slice();
        exports.blood_free(outPtr, cap);
        return { n, bytes, attempts };
      }
      exports.blood_free(outPtr, cap);
      attempts += 1;
      if (outCapacity !== null) {
        return { n, bytes: null, attempts };
      }
      const needed = -n;
      assert.ok(Number.isFinite(needed) && needed > 0, `blood_fw_call returned invalid negative length ${n}`);
      assert.ok(needed > cap, `negative length ${n} does not require a larger buffer than ${cap}`);
      assert.ok(needed <= maxCapacity, `needed output capacity ${needed} exceeds ${maxCapacity}`);
      assert.ok(attempts <= maxRetries, `blood_fw_call still reported a too-small buffer after ${attempts} retries`);
      cap = needed;
    }
  } finally {
    exports.blood_free(inPtr, inAlloc);
  }
}

function parseResponse(bytes, { allowStatus0 = false } = {}) {
  const buf = Buffer.from(bytes);
  const text = buf.toString('latin1');
  const sep = text.indexOf('\r\n\r\n');
  assert.notEqual(sep, -1, `response has no CRLFCRLF header terminator: ${JSON.stringify(text.slice(0, 300))}`);
  const head = text.slice(0, sep);
  const body = buf.subarray(sep + 4); // latin1 => 1 char per byte, so char offsets are byte offsets
  const lines = head.split('\r\n');
  const statusLine = lines[0];
  const re = allowStatus0 ? /^HTTP\/1\.1 (\d{1,3}) (.+)$/ : /^HTTP\/1\.1 (\d{3}) (.+)$/;
  const m = re.exec(statusLine);
  assert.ok(m, `status line must be "HTTP/1.1 <status> <reason>", got ${JSON.stringify(statusLine)}`);
  const status = Number(m[1]);
  if (!allowStatus0) {
    assert.ok(status >= 100 && status <= 599, `status ${status} out of HTTP range`);
  } else {
    assert.ok(status === 0 || (status >= 100 && status <= 599), `status ${status} out of HTTP range`);
  }
  const headers = new Map();
  for (const line of lines.slice(1)) {
    assert.notEqual(line, '', 'unexpected empty line inside response headers');
    const idx = line.indexOf(':');
    assert.ok(idx > 0, `malformed response header line: ${JSON.stringify(line)}`);
    const name = line.slice(0, idx);
    assert.match(name, /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, `invalid header name: ${JSON.stringify(name)}`);
    const value = line.slice(idx + 1).trim();
    const key = name.toLowerCase();
    if (!headers.has(key)) headers.set(key, []);
    headers.get(key).push(value);
  }
  return {
    status,
    reason: m[2],
    headers,
    body,
    getHeader(name) {
      const values = headers.get(name.toLowerCase());
      return values === undefined ? undefined : values[0];
    },
    getAllHeaders(name) {
      return headers.get(name.toLowerCase()) ?? [];
    },
  };
}

function assertWellFormedResponse(bytes, opts = {}) {
  const res = parseResponse(bytes, opts);
  const cl = res.getHeader('content-length');
  assert.ok(cl !== undefined, 'response must include Content-Length');
  assert.match(cl, /^\d+$/, `Content-Length must be a non-negative integer, got ${JSON.stringify(cl)}`);
  assert.equal(Number(cl), res.body.length, 'response body length must match Content-Length');
  const conn = res.getHeader('connection');
  assert.ok(conn !== undefined, 'response must include Connection: close');
  assert.equal(conn.toLowerCase(), 'close', 'response must declare Connection: close');
  return res;
}

function rawPost(target, contentType, body, { headers = [], host = 'localhost' } = {}) {
  const bodyBytes = typeof body === 'string' ? encoder.encode(body) : body;
  const lines = [`POST ${target} HTTP/1.1`, `Host: ${host}`];
  if (contentType !== null) lines.push(`Content-Type: ${contentType}`);
  for (const [name, value] of headers) lines.push(`${name}: ${value}`);
  lines.push(`Content-Length: ${bodyBytes.length}`, 'Connection: close');
  const head = encoder.encode(`${lines.join('\r\n')}\r\n\r\n`);
  const out = new Uint8Array(head.length + bodyBytes.length);
  out.set(head, 0);
  out.set(bodyBytes, head.length);
  return out;
}

function request(exports, raw) {
  const result = callAbi(exports, raw);
  assert.ok(result.n > 0, 'request must produce a response');
  return assertWellFormedResponse(result.bytes);
}

function jsonBody(res) {
  return JSON.parse(Buffer.from(res.body).toString('utf8'));
}

const GET_HEALTH = 'GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n';
const GET_HELLO = 'GET /api/hello/ada HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n';

test('module has zero WASM imports and instantiates with an empty import object', () => {
  const imports = WebAssembly.Module.imports(wasmModule);
  assert.deepEqual(imports, [], `module must have no imports, got ${JSON.stringify(imports)}`);
  assert.doesNotThrow(() => new WebAssembly.Instance(wasmModule, {}));
});

test('required exports are present and __wasm_call_ctors runs', () => {
  const exports = instantiate();
  assert.ok(exports.memory instanceof WebAssembly.Memory, 'missing exported memory');
  assert.ok(exports.memory.buffer instanceof ArrayBuffer, 'exported memory has no buffer');
  for (const name of ['blood_alloc', 'blood_free', 'blood_fw_call']) {
    assert.equal(typeof exports[name], 'function', `missing required export ${name}`);
  }
  assert.equal(typeof exports.__wasm_call_ctors, 'function', 'missing export __wasm_call_ctors');
  assert.doesNotThrow(() => instantiate(), '__wasm_call_ctors must run without throwing');
});

test('GET /api/health returns 200, exact JSON, and a well-formed HTTP/1.1 response', () => {
  const exports = instantiate();
  const res = request(exports, GET_HEALTH);
  assert.equal(res.status, 200);
  assert.match(res.getHeader('content-type') ?? '', /^application\/json\b/i);
  assert.deepEqual(jsonBody(res), { status: 'ok', framework: 'blood-web' });
  assert.equal(res.getHeader('content-length'), String(res.body.length));
  assert.equal(res.getHeader('connection').toLowerCase(), 'close');
});

test('GET /api/hello/{name} and ?shout=1 return the expected JSON', () => {
  const exports = instantiate();
  const hello = request(exports, GET_HELLO);
  assert.equal(hello.status, 200);
  assert.deepEqual(jsonBody(hello), { hello: 'ada' });

  const shout = request(
    exports,
    'GET /api/hello/ada?shout=1 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n',
  );
  assert.equal(shout.status, 200);
  assert.deepEqual(jsonBody(shout), { hello: 'ADA' });
});

test('POST /api/echo echoes content-type and body with X-Blood-Echo', () => {
  const exports = instantiate();
  const res = request(exports, rawPost('/api/echo', 'text/plain', 'hello from abi'));
  assert.equal(res.status, 200);
  assert.equal(res.getHeader('x-blood-echo'), 'yes');
  assert.deepEqual(jsonBody(res), { contentType: 'text/plain', body: 'hello from abi' });
});

test('items routes create, list, and fetch over separate ABI calls in one instance', () => {
  const exports = instantiate();
  const initial = request(exports, 'GET /api/items HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.equal(initial.status, 200);
  assert.deepEqual(jsonBody(initial), []);

  const created = request(
    exports,
    rawPost('/api/items', 'application/json', JSON.stringify({ name: 'milk' })),
  );
  assert.equal(created.status, 201);
  assert.deepEqual(jsonBody(created), { id: 1, name: 'milk' });

  const listed = request(exports, 'GET /api/items HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.equal(listed.status, 200);
  assert.deepEqual(jsonBody(listed), [{ id: 1, name: 'milk' }]);

  const one = request(exports, 'GET /api/items/1 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.equal(one.status, 200);
  assert.deepEqual(jsonBody(one), { id: 1, name: 'milk' });

  const missing = request(exports, 'GET /api/items/99 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.equal(missing.status, 404);
  assert.deepEqual(jsonBody(missing), { error: 'not_found' });
});

test('GET /api/cookies preserves two Set-Cookie headers in the raw wire response', () => {
  const exports = instantiate();
  const res = request(exports, 'GET /api/cookies HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.equal(res.status, 200);
  assert.match(res.getHeader('content-type') ?? '', /^application\/json\b/i);
  assert.deepEqual(res.getAllHeaders('set-cookie'), ['a=1; Path=/', 'b=2; Path=/']);
  assert.deepEqual(jsonBody(res), { cookies: 2 });
});

test('GET /api/binary returns 256 exact bytes 0x00..0xff as application/octet-stream', () => {
  const exports = instantiate();
  const res = request(exports, 'GET /api/binary HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.equal(res.status, 200);
  assert.equal(res.getHeader('content-type'), 'application/octet-stream');
  assert.equal(res.getHeader('content-length'), '256');
  assert.equal(res.body.length, 256);
  for (let i = 0; i < 256; i += 1) {
    assert.equal(res.body[i], i, `byte ${i}`);
  }
});

test('GET /api/no-content returns 204 with an empty body', () => {
  const exports = instantiate();
  const res = request(exports, 'GET /api/no-content HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.equal(res.status, 204);
  assert.equal(res.body.length, 0);
  assert.equal(res.getHeader('content-length'), '0');
});

test('HEAD /api/hello/ada returns 200 with headers, Content-Length 15, and no body bytes', () => {
  const exports = instantiate();
  const headResult = callAbi(
    exports,
    'HEAD /api/hello/ada HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n',
  );
  assert.ok(headResult.n > 0, 'HEAD /api/hello/ada must produce a response');
  const raw = Buffer.from(headResult.bytes).toString('latin1');
  const sep = raw.indexOf('\r\n\r\n');
  assert.notEqual(sep, -1, 'HEAD response must end headers with CRLFCRLF');
  assert.equal(headResult.bytes.length, sep + 4, 'HEAD response must contain no body bytes after the header terminator');
  const headRes = parseResponse(headResult.bytes);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.getHeader('content-length'), '15');
  assert.equal(headRes.getHeader('content-type'), 'application/json');
  assert.equal(headRes.body.length, 0);
});

test('DELETE /api/health returns 405 JSON with Allow', () => {
  const exports = instantiate();
  const res = request(
    exports,
    'DELETE /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n',
  );
  assert.equal(res.status, 405);
  assert.deepEqual(jsonBody(res), { error: 'method_not_allowed' });
  const allow = (res.getHeader('allow') ?? '').split(',').map((part) => part.trim().toUpperCase());
  assert.ok(allow.includes('GET'), `Allow header: ${res.getHeader('allow')}`);
  assert.ok(allow.includes('HEAD'), `Allow header: ${res.getHeader('allow')}`);
});

test('too-small out_len returns a negative value and retrying with -n bytes matches byte-for-byte', () => {
  const exports = instantiate();
  const fullSize = callAbi(exports, GET_HEALTH);
  assert.ok(fullSize.n > 0);

  const small = callAbi(exports, GET_HEALTH, { outCapacity: 1 });
  assert.ok(small.n < 0, `expected negative length for 1-byte output buffer, got ${small.n}`);
  assert.ok(-small.n > 1, `negative length should request more than the too-small capacity, got ${small.n}`);

  const retry = callAbi(exports, GET_HEALTH, { outCapacity: -small.n });
  assert.ok(retry.n >= 0, `retry with -n=${-small.n} bytes must succeed, got ${retry.n}`);
  assert.equal(retry.n, fullSize.n, 'retry must write the same number of bytes');
  assert.deepEqual(Buffer.from(retry.bytes), Buffer.from(fullSize.bytes), 'retry output must be byte-identical to a full-size call');
});

test('malformed requests return 400 without trapping', () => {
  const exports = instantiate();
  const malformed = [
    'garbage\r\n\r\n',
    'GET /api/health HTTP/1.1\r\nBadHeaderWithoutColon\r\n\r\n',
  ];
  for (const raw of malformed) {
    const result = callAbi(exports, raw);
    assert.ok(result.n > 0, `malformed request must still produce an HTTP response: ${JSON.stringify(raw)}`);
    const res = assertWellFormedResponse(result.bytes);
    assert.equal(res.status, 400, `malformed request must return 400, got ${res.status}`);
  }
});

test('unknown path returns 404', () => {
  const exports = instantiate();
  const result = callAbi(exports, 'GET /definitely-not-a-route-9f3a HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.ok(result.n > 0);
  const res = assertWellFormedResponse(result.bytes);
  assert.equal(res.status, 404);
  assert.deepEqual(jsonBody(res), { error: 'not_found' });
});

test('>64KB binary POST body (bytes 0..255 repeated) does not trap and survives memory growth', () => {
  const exports = instantiate();
  const body = new Uint8Array(70000);
  for (let i = 0; i < body.length; i += 1) body[i] = i % 256;
  const prefix = encoder.encode(
    `POST /api/echo HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/octet-stream\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`,
  );
  const requestBytes = new Uint8Array(prefix.length + body.length);
  requestBytes.set(prefix, 0);
  requestBytes.set(body, prefix.length);

  // Repeat on the same instance so any memory.grow during a call must not leave stale views.
  for (let round = 0; round < 3; round += 1) {
    let result;
    assert.doesNotThrow(() => {
      result = callAbi(exports, requestBytes);
    }, `large binary POST round ${round} must not trap`);
    assert.ok(result.n > 0, 'large binary POST must produce a response');
    const res = assertWellFormedResponse(result.bytes);
    assert.equal(res.status, 200);
  }

  // Instance remains healthy after the large payloads.
  const after = request(exports, GET_HEALTH);
  assert.equal(after.status, 200, 'GET /api/health must still return 200 after large binary POSTs');
});

test('two identical requests return identical status and body', () => {
  const exports = instantiate();
  const first = assertWellFormedResponse(callAbi(exports, GET_HELLO).bytes);
  const second = assertWellFormedResponse(callAbi(exports, GET_HELLO).bytes);
  assert.equal(first.status, 200, `GET /api/hello/ada must return 200, got ${first.status}`);
  assert.equal(second.status, first.status, 'repeated request must return the same status');
  assert.deepEqual(second.body, first.body, 'repeated request must return the same body');
});

test('HEAD /api/health returns the same status as GET with no body bytes', () => {
  const exports = instantiate();
  const getRes = request(exports, GET_HEALTH);
  const headResult = callAbi(exports, 'HEAD /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
  assert.ok(headResult.n > 0, 'HEAD /api/health must produce a response');
  const raw = Buffer.from(headResult.bytes).toString('latin1');
  const sep = raw.indexOf('\r\n\r\n');
  assert.notEqual(sep, -1, 'HEAD response must end headers with CRLFCRLF');
  assert.equal(headResult.bytes.length, sep + 4, 'HEAD response must contain no body bytes after the header terminator');
  const headRes = parseResponse(headResult.bytes);
  assert.equal(headRes.status, getRes.status, `HEAD /api/health status must equal GET /api/health status (${getRes.status}), got ${headRes.status}`);
  assert.equal(headRes.body.length, 0, 'HEAD response body must be empty');
});

test('empty input (in_len 0) returns a well-formed error response without trapping', () => {
  const exports = instantiate();
  let result;
  assert.doesNotThrow(() => {
    result = callAbi(exports, new Uint8Array(0));
  }, 'empty input must not trap');
  assert.ok(result.n > 0, 'empty input must still produce a response');
  const res = parseResponse(result.bytes);
  assert.ok(res.status >= 400 && res.status <= 599, `empty input must return an error status, got ${res.status}`);
  const cl = res.getHeader('content-length');
  assert.ok(cl !== undefined, 'empty-input response must include Content-Length');
  assert.match(cl, /^\d+$/);
  assert.equal(Number(cl), res.body.length, 'empty-input response body length must match Content-Length');
  assert.equal(res.getHeader('connection').toLowerCase(), 'close');
});
