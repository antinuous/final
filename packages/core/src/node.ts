/**
 * Node.js-only entry point for @final/core.
 * Import from "@final/core/node"; the main entry never imports Node built-ins.
 */
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp, type BloodApp, type CreateAppOptions } from './index.js';
import { INTERNAL_ERROR_BODY, connectionTokens, isHopByHopHeader } from './shared.js';

export type { BloodApp, CreateAppOptions } from './index.js';

export interface NodeListenerOptions {
  /** Largest request body buffered before the WASM call; defaults to 1 MiB, matching http.Config.max_body. */
  maxBodyBytes?: number;
}

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const CRLF = '\r\n';
const PAYLOAD_TOO_LARGE_BODY = 'Content Too Large\n';

/** Load a final WASM app from a filesystem path or file URL. */
export async function loadAppFromFile(path: string | URL, options?: CreateAppOptions): Promise<BloodApp> {
  const data = await readFile(path);
  // Copy into a plain ArrayBuffer-backed view (fs may hand back a pooled Buffer).
  const bytes = new Uint8Array(data.byteLength);
  bytes.set(data);
  return createApp(bytes, options);
}

function buildRequestHead(req: IncomingMessage, bodyLength: number | null): string {
  const method = (req.method ?? 'GET').toUpperCase();
  const lines: string[] = [`${method} ${req.url ?? '/'} HTTP/1.1`];
  const raw = req.rawHeaders;
  let connectionValue = '';
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] as string;
    if (name.length === 10 && name.toLowerCase() === 'connection') {
      const value = raw[i + 1] as string;
      connectionValue = connectionValue.length > 0 ? `${connectionValue},${value}` : value;
    }
  }
  const connection = connectionTokens(connectionValue);
  let hostWritten = false;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] as string;
    const lower = name.toLowerCase();
    if (lower === 'host') {
      if (!hostWritten) {
        lines.push(`Host: ${raw[i + 1]}`);
        hostWritten = true;
      }
      continue;
    }
    if (lower === 'content-length' || isHopByHopHeader(lower, connection)) continue;
    lines.push(`${name}: ${raw[i + 1]}`);
  }
  if (!hostWritten) lines.push(`Host: ${req.headers.host ?? 'localhost'}`);
  if (bodyLength !== null) lines.push(`Content-Length: ${bodyLength}`);
  lines.push('Connection: close');
  return `${lines.join(CRLF)}${CRLF}${CRLF}`;
}

function fail(res: ServerResponse): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.statusCode = 500;
  res.statusMessage = 'Internal Server Error';
  res.setHeader('content-type', 'application/json');
  res.end(INTERNAL_ERROR_BODY);
}

function payloadTooLarge(res: ServerResponse): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.statusCode = 413;
  res.statusMessage = 'Content Too Large';
  res.setHeader('content-type', 'text/plain');
  res.setHeader('content-length', String(PAYLOAD_TOO_LARGE_BODY.length));
  res.end(PAYLOAD_TOO_LARGE_BODY);
}

/**
 * Writes one raw HTTP/1.1 response produced by the WASM ABI to a Node ServerResponse.
 * Hop-by-hop headers (including headers named by Connection) belong to the Node server.
 */
function writeRawResponse(res: ServerResponse, out: Uint8Array, method: string): void {
  let headerEnd = -1;
  for (let i = 0; i + 3 < out.length; i++) {
    if (out[i] === 13 && out[i + 1] === 10 && out[i + 2] === 13 && out[i + 3] === 10) {
      headerEnd = i;
      break;
    }
  }
  if (headerEnd < 0) {
    fail(res);
    return;
  }
  const head = Buffer.from(out.buffer, out.byteOffset, headerEnd).toString('latin1');
  const lines = head.split(CRLF);
  const statusLine = lines[0] ?? '';
  const firstSpace = statusLine.indexOf(' ');
  if (firstSpace < 0 || !statusLine.startsWith('HTTP/')) {
    fail(res);
    return;
  }
  const status = Number(statusLine.slice(firstSpace + 1, firstSpace + 4));
  if (!Number.isInteger(status) || status < 200 || status > 599) {
    fail(res);
    return;
  }
  const statusMessage = statusLine.slice(firstSpace + 5);

  const pairs: Array<[string, string]> = [];
  let connectionValue = '';
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.length === 0) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      fail(res);
      return;
    }
    const name = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (name.length === 10 && name.toLowerCase() === 'connection') {
      connectionValue = connectionValue.length > 0 ? `${connectionValue},${value}` : value;
    }
    pairs.push([name, value]);
  }
  const connection = connectionTokens(connectionValue);
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of pairs) {
    const lower = name.toLowerCase();
    if (isHopByHopHeader(lower, connection)) continue;
    const existing = headers[lower];
    if (existing === undefined) {
      headers[lower] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      headers[lower] = [existing, value];
    }
  }
  if (statusMessage.length > 0) {
    res.writeHead(status, statusMessage, headers);
  } else {
    res.writeHead(status, headers);
  }
  const bodyless = method === 'HEAD' || status === 204 || status === 205 || status === 304;
  if (bodyless) {
    res.end();
  } else {
    res.end(out.subarray(headerEnd + 4));
  }
}

/**
 * Creates a Node `http` request listener that serves a WASM app through the raw
 * byte-in/byte-out ABI. One HTTP/1.1 request message is handed to the WASM module
 * unchanged, so this path skips Web Request/Response construction.
 */
export function createNodeListener(
  app: BloodApp,
  options: NodeListenerOptions = {},
): (req: IncomingMessage, res: ServerResponse) => void {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  const dispatch = (req: IncomingMessage, res: ServerResponse, body: Buffer | null): void => {
    try {
      const head = buildRequestHead(req, body === null ? null : body.byteLength);
      let input: Uint8Array;
      if (body === null || body.byteLength === 0) {
        input = Buffer.from(head, 'latin1');
      } else {
        const headBytes = Buffer.from(head, 'latin1');
        input = Buffer.concat([headBytes, body]);
      }
      writeRawResponse(res, app.handleRaw(input), (req.method ?? 'GET').toUpperCase());
    } catch {
      fail(res);
    }
  };

  return (req: IncomingMessage, res: ServerResponse): void => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
      dispatch(req, res, null);
      return;
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      req.resume();
      payloadTooLarge(res);
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let rejected = false;
    req.on('data', (chunk: Buffer) => {
      if (rejected) return;
      total += chunk.byteLength;
      if (total > maxBodyBytes) {
        rejected = true;
        payloadTooLarge(res);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      dispatch(req, res, chunks.length === 1 ? (chunks[0] as Buffer) : Buffer.concat(chunks));
    });
    req.on('error', () => {
      if (!rejected) fail(res);
    });
  };
}
