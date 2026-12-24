/**
 * @final/core — JavaScript/TypeScript runtime for final WASM apps.
 *
 * Implements the client side of WASM ABI v1 for `final`:
 * - `createApp` / `loadApp` instantiate a Blood WASM module with an empty
 *   (or caller-provided) import object and call `__wasm_call_ctors` once.
 * - `handle` / `fetch` translate a Web `Request` to an HTTP/1.1 wire request,
 *   run one synchronous `blood_fw_call` ABI call (retrying when the output
 *   buffer is too small), and translate the wire response to a Web `Response`.
 * - `handleRaw` exposes the raw byte-in/byte-out ABI call.
 *
 * This entry point has zero runtime dependencies and does not import any
 * Node.js built-ins, so it works in Node 20+, Bun, and edge runtimes.
 */

import { INTERNAL_ERROR_BODY, connectionTokens, isHopByHopHeader } from './shared.js';

export interface CreateAppOptions {
  /** WASM imports. Defaults to an empty import object (ABI v1 modules need none). */
  imports?: WebAssembly.Imports;
}

export interface BloodApp {
  /** Handle a Web Request and return a Web Response. WASM traps become 500 responses. */
  handle(request: Request): Promise<Response>;
  /** Build a Request from fetch-style arguments and handle it. */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  /** Issue one synchronous ABI call with a raw HTTP/1.1 request message and return raw response bytes. */
  handleRaw(request: Uint8Array | string): Uint8Array;
}

const INITIAL_OUTPUT_BYTES = 16 * 1024;
const MAX_OUTPUT_ATTEMPTS = 8;
const encoder = new TextEncoder();
// HTTP header field values are byte strings; latin1 maps each byte to one code point.
const headerDecoder = new TextDecoder('latin1');

interface Abi {
  memory: WebAssembly.Memory;
  alloc(size: number): number;
  free(ptr: number, size: number): void;
  call(inPtr: number, inLen: number, outPtr: number, outLen: number): bigint;
  // Grow-only scratch buffers reused across calls (single-threaded by construction).
  scratch: { inPtr: number; inLen: number; outPtr: number; outLen: number };
}

function instantiate(module: WebAssembly.Module, options?: CreateAppOptions): Abi {
  const imports = options?.imports ?? {};
  const instance = new WebAssembly.Instance(module, imports);
  const exports = instance.exports;

  const memory = exports.memory;
  if (!(memory instanceof WebAssembly.Memory)) {
    throw new Error('final: WASM module must export "memory" as a WebAssembly.Memory');
  }
  const allocExport = exports.blood_alloc;
  const freeExport = exports.blood_free;
  const callExport = exports.blood_fw_call;
  if (typeof allocExport !== 'function') {
    throw new Error('final: WASM module must export "blood_alloc"');
  }
  if (typeof freeExport !== 'function') {
    throw new Error('final: WASM module must export "blood_free"');
  }
  if (typeof callExport !== 'function') {
    throw new Error('final: WASM module must export "blood_fw_call"');
  }

  const allocFn = allocExport as unknown as (size: number, align: number) => number;
  const freeFn = freeExport as unknown as (ptr: number, size: number) => void;
  const callFn = callExport as unknown as (
    inPtr: number,
    inLen: number,
    outPtr: number,
    outLen: number,
  ) => bigint | number;

  // Call constructors exactly once, after instantiation and export validation.
  const ctors = exports.__wasm_call_ctors;
  if (typeof ctors === 'function') {
    (ctors as unknown as () => void)();
  }

  return {
    memory,
    scratch: { inPtr: 0, inLen: 0, outPtr: 0, outLen: 0 },
    alloc(size: number): number {
      // ABI pointers and sizes are unsigned 32-bit.
      const ptr = allocFn(size >>> 0, 1) >>> 0;
      if (ptr === 0) {
        throw new Error(`final: blood_alloc(${size >>> 0}) returned a null pointer`);
      }
      return ptr;
    },
    free(ptr: number, size: number): void {
      freeFn(ptr >>> 0, size >>> 0);
    },
    call(inPtr: number, inLen: number, outPtr: number, outLen: number): bigint {
      const raw = callFn(inPtr >>> 0, inLen >>> 0, outPtr >>> 0, outLen >>> 0);
      return typeof raw === 'bigint' ? raw : BigInt(raw);
    },
  };
}

/**
 * The single synchronous ABI call on reusable scratch buffers. Buffers grow when a request
 * or response needs more room and live for the app instance; no typed-array view is kept
 * across blood_alloc / memory.grow.
 */
function callAbi(abi: Abi, raw: Uint8Array): Uint8Array {
  const scratch = abi.scratch;
  const inLength = raw.byteLength >>> 0;
  const neededIn = Math.max(inLength, 1);
  if (scratch.inLen < neededIn) {
    if (scratch.inPtr !== 0) abi.free(scratch.inPtr, scratch.inLen);
    scratch.inLen = Math.max(neededIn, 1024);
    scratch.inPtr = abi.alloc(scratch.inLen);
  }
  if (inLength > 0) {
    new Uint8Array(abi.memory.buffer, scratch.inPtr, inLength).set(raw);
  }

  if (scratch.outLen === 0) {
    scratch.outLen = INITIAL_OUTPUT_BYTES;
    scratch.outPtr = abi.alloc(scratch.outLen);
  }

  for (let attempt = 0; attempt < MAX_OUTPUT_ATTEMPTS; attempt++) {
    const result = abi.call(scratch.inPtr, inLength, scratch.outPtr, scratch.outLen);
    if (result >= 0n) {
      if (result > BigInt(scratch.outLen)) {
        throw new Error(
          `final: blood_fw_call reported ${result} bytes in a ${scratch.outLen}-byte output buffer`,
        );
      }
      const written = Number(result);
      // Fresh view after the call, copied out because the scratch buffer is reused.
      return new Uint8Array(abi.memory.buffer, scratch.outPtr, written).slice();
    }

    // Negative return: the output buffer was too small. Retry with at least -n bytes.
    const neededBig = -result;
    if (neededBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`final: blood_fw_call requested an impossible output size (${neededBig})`);
    }
    const needed = Number(neededBig);
    const nextLength = Math.max(needed, scratch.outLen + 1);
    abi.free(scratch.outPtr, scratch.outLen);
    scratch.outPtr = 0;
    scratch.outLen = 0;
    scratch.outLen = nextLength;
    scratch.outPtr = abi.alloc(scratch.outLen);
  }
  throw new Error('final: blood_fw_call did not succeed after growing the output buffer');
}

async function encodeRequest(request: Request): Promise<Uint8Array> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  let body: Uint8Array | null = null;
  if (request.body !== null && method !== 'GET' && method !== 'HEAD') {
    body = new Uint8Array(await request.arrayBuffer());
  }

  const headerLines: string[] = [];
  const host = request.headers.get('host') || url.host;
  headerLines.push(`Host: ${host}`);
  const connection = connectionTokens(request.headers.get('connection'));
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    // The body is re-framed with Content-Length below, so hop-by-hop headers
    // (including anything named by Connection) never reach the WASM request.
    if (lower === 'host' || lower === 'content-length') continue;
    if (isHopByHopHeader(lower, connection)) continue;
    headerLines.push(`${name}: ${value}`);
  }
  if (body !== null) {
    headerLines.push(`Content-Length: ${body.byteLength}`);
  }
  headerLines.push('Connection: close');

  const target = `${url.pathname}${url.search}`;
  const head = encoder.encode(`${method} ${target} HTTP/1.1\r\n${headerLines.join('\r\n')}\r\n\r\n`);

  if (body === null || body.byteLength === 0) {
    return head;
  }
  const wire = new Uint8Array(head.byteLength + body.byteLength);
  wire.set(head, 0);
  wire.set(body, head.byteLength);
  return wire;
}

function findHeaderTerminator(bytes: Uint8Array): number {
  const limit = bytes.length - 3;
  for (let i = 0; i < limit; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
      return i;
    }
  }
  return -1;
}

interface ParsedResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: Uint8Array | null;
}

function parseResponseBytes(bytes: Uint8Array, method: string): ParsedResponse {
  const headerEnd = findHeaderTerminator(bytes);
  if (headerEnd < 0) {
    throw new Error('final: malformed HTTP response from WASM (missing CRLFCRLF)');
  }

  const headText = headerDecoder.decode(bytes.subarray(0, headerEnd));
  const lines = headText.split('\r\n');
  const statusLine = lines[0] ?? '';
  const statusMatch = /^HTTP\/\d+(?:\.\d+)?[ \t]+(\d{3})(?:[ \t]+(.*))?$/.exec(statusLine);
  if (statusMatch === null) {
    throw new Error(`final: malformed HTTP status line from WASM: ${JSON.stringify(statusLine)}`);
  }
  const status = Number(statusMatch[1]);
  if (status < 200 || status > 599) {
    throw new Error(`final: WASM returned unsupported HTTP status ${status}`);
  }
  const statusText = statusMatch[2] ?? '';

  const pairs: Array<[string, string]> = [];
  let connectionValue = '';
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.length === 0) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      throw new Error(`final: malformed HTTP header line from WASM: ${JSON.stringify(line)}`);
    }
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name.toLowerCase() === 'connection') {
      connectionValue = connectionValue.length > 0 ? `${connectionValue},${value}` : value;
    }
    pairs.push([name, value]);
  }
  const headers = new Headers();
  const connection = connectionTokens(connectionValue);
  for (const [name, value] of pairs) {
    // Hop-by-hop headers belong to the single WASM wire message and are not forwarded.
    if (isHopByHopHeader(name.toLowerCase(), connection)) continue;
    // append preserves repeated headers such as multiple Set-Cookie values.
    headers.append(name, value);
  }

  const upperMethod = method.toUpperCase();
  const bodyless = upperMethod === 'HEAD' || status === 204 || status === 205 || status === 304;
  const body = bodyless ? null : bytes.slice(headerEnd + 4);

  return { status, statusText, headers, body };
}

function internalErrorResponse(): Response {
  return new Response(INTERNAL_ERROR_BODY, {
    status: 500,
    statusText: 'Internal Server Error',
    headers: { 'content-type': 'application/json' },
  });
}

async function handleRequest(abi: Abi, request: Request): Promise<Response> {
  try {
    const wireRequest = await encodeRequest(request);
    const wireResponse = callAbi(abi, wireRequest);
    const parsed = parseResponseBytes(wireResponse, request.method);
    return new Response(parsed.body as BodyInit | null, {
      status: parsed.status,
      statusText: parsed.statusText,
      headers: parsed.headers,
    });
  } catch {
    // A WASM trap, malformed WASM response, or request read failure is an unhandled
    // failure on the WASM side: answer 500 rather than rejecting the fetch.
    return internalErrorResponse();
  }
}

export function createApp(
  source: WebAssembly.Module | BufferSource,
  options?: CreateAppOptions,
): BloodApp {
  const module = source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source);
  const abi = instantiate(module, options);

  return {
    handle(request: Request): Promise<Response> {
      return handleRequest(abi, request);
    },
    async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      return handleRequest(abi, new Request(input, init));
    },
    handleRaw(request: Uint8Array | string): Uint8Array {
      const bytes = typeof request === 'string' ? encoder.encode(request) : request;
      return callAbi(abi, bytes);
    },
  };
}

export async function loadApp(
  source: string | URL | BufferSource,
  options?: CreateAppOptions,
): Promise<BloodApp> {
  if (typeof source === 'string' || source instanceof URL) {
    const href = typeof source === 'string' ? source : source.href;
    const response = await fetch(href);
    if (!response.ok) {
      throw new Error(`final: failed to fetch WASM module from ${href} (HTTP ${response.status})`);
    }
    const bytes = await response.arrayBuffer();
    return createApp(bytes, options);
  }
  const module = await WebAssembly.compile(source as BufferSource);
  return createApp(module, options);
}
