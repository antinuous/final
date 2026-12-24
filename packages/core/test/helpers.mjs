import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// packages/core/test/helpers.mjs -> repo root is three directories up.
export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

const envWasm = process.env.BLOOD_WASM_PATH || process.env.BLOOD_WASM;
export const WASM_PATH = envWasm
  ? path.resolve(envWasm)
  : path.join(repoRoot, 'examples', 'demo-app', 'dist', 'demo.wasm');

export function demoWasmAvailable() {
  return existsSync(WASM_PATH);
}

export function loadDemoBytes() {
  if (!existsSync(WASM_PATH)) {
    throw new Error(
      `blood-web core tests: demo wasm not found at ${WASM_PATH} (build it with scripts/build-wasm.sh or set BLOOD_WASM_PATH)`,
    );
  }
  return readFileSync(WASM_PATH);
}

export function loadDemoModule() {
  return new WebAssembly.Module(loadDemoBytes());
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');
const latin1Decoder = new TextDecoder('latin1');

function findCrlfCrlf(bytes) {
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
      return i;
    }
  }
  return -1;
}

export function parseRawResponse(input) {
  const bytes = typeof input === 'string' ? utf8Encoder.encode(input) : input;
  const sep = findCrlfCrlf(bytes);
  if (sep < 0) {
    throw new Error('raw response has no CRLFCRLF terminator');
  }
  const rawHeaders = latin1Decoder.decode(bytes.subarray(0, sep));
  const lines = rawHeaders.split('\r\n');
  const statusLine = lines[0] ?? '';
  const match = /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(statusLine);
  if (!match) {
    throw new Error(`unparseable status line: ${JSON.stringify(statusLine)}`);
  }
  const headers = [];
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon <= 0) {
      throw new Error(`unparseable header line: ${JSON.stringify(line)}`);
    }
    headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return {
    statusLine,
    status: Number(match[1]),
    reason: match[2] ?? '',
    headers,
    rawHeaders,
    body: bytes.subarray(sep + 4),
    bytes,
  };
}

export function headerValues(parsed, name) {
  const lower = name.toLowerCase();
  return parsed.headers.filter(([key]) => key.toLowerCase() === lower).map(([, value]) => value);
}

export function responseBodyText(parsed) {
  return utf8Decoder.decode(parsed.body);
}

export function makeRawRequest({ method = 'GET', target = '/', headers = {}, body = null } = {}) {
  const lines = [`${method} ${target} HTTP/1.1`];
  for (const [name, value] of Object.entries(headers)) {
    lines.push(`${name}: ${value}`);
  }
  let bodyBytes = null;
  if (body !== null) {
    bodyBytes = typeof body === 'string' ? utf8Encoder.encode(body) : body;
    const hasContentLength = Object.keys(headers).some((key) => key.toLowerCase() === 'content-length');
    if (!hasContentLength) {
      lines.push(`Content-Length: ${bodyBytes.byteLength}`);
    }
  }
  const head = utf8Encoder.encode(`${lines.join('\r\n')}\r\n\r\n`);
  if (bodyBytes === null || bodyBytes.byteLength === 0) {
    return head;
  }
  const out = new Uint8Array(head.byteLength + bodyBytes.byteLength);
  out.set(head, 0);
  out.set(bodyBytes, head.byteLength);
  return out;
}

export function parseWireRequest(bytes) {
  const sep = findCrlfCrlf(bytes);
  if (sep < 0) {
    throw new Error('wire request has no CRLFCRLF terminator');
  }
  const head = latin1Decoder.decode(bytes.subarray(0, sep));
  const [requestLine, ...rest] = head.split('\r\n');
  const [method, target, version] = (requestLine ?? '').split(' ');
  const headers = {};
  for (const line of rest) {
    if (line.length === 0) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      throw new Error(`unparseable request header line: ${JSON.stringify(line)}`);
    }
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    (headers[name] ??= []).push(value);
  }
  return {
    requestLine: requestLine ?? '',
    method: method ?? '',
    target: target ?? '',
    version: version ?? '',
    headers,
    body: bytes.subarray(sep + 4),
  };
}

export function wireHeaderValues(headers, name) {
  return headers[name.toLowerCase()] ?? [];
}

export function firstWireHeader(headers, name) {
  const values = wireHeaderValues(headers, name);
  return values.length > 0 ? values[0] : null;
}
