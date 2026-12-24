import type { IncomingHttpHeaders } from 'node:http';
import type { BloodApp } from '@final/core';
import { normalizeBasePath, rewriteRequest } from './internal.js';

export interface CreateApiHandlerOptions {
  /**
   * URL pathname prefix that is stripped before the request is handed to the
   * Blood app. Defaults to no prefix.
   */
  basePath?: string;
}

/**
 * Minimal structural shape of a Node `IncomingMessage` as seen in Next.js
 * Pages Router API routes. `body` is the value parsed by Next.js when the
 * default body parser is enabled, or a string/Uint8Array when the route opts
 * out with `config = { api: { bodyParser: false } }`.
 */
export interface NodeRequestLike {
  method?: string | null;
  url?: string | null;
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>;
  body?: unknown;
  socket?: { encrypted?: boolean } | null;
  on?: (...args: unknown[]) => unknown;
}

/**
 * Minimal structural shape of a Node `ServerResponse` as seen in Next.js Pages
 * Router API routes.
 */
export interface NodeResponseLike {
  statusCode: number;
  statusMessage?: string;
  headersSent?: boolean;
  writableEnded?: boolean;
  setHeader(name: string, value: number | string | readonly string[]): unknown;
  end(chunk?: unknown, encoding?: unknown): unknown;
}

export type ApiHandler = (
  req: NodeRequestLike,
  res: NodeResponseLike,
) => Promise<void>;

const encoder = new TextEncoder();

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function buildUrl(req: NodeRequestLike): URL {
  const rawUrl = req.url ?? '/';
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(rawUrl)) {
    return new URL(rawUrl);
  }
  const headers = req.headers ?? {};
  const host = firstHeaderValue(headers['host']) ?? 'localhost';
  const forwardedProto = firstHeaderValue(headers['x-forwarded-proto']);
  const proto =
    forwardedProto?.split(',')[0]?.trim() || (req.socket?.encrypted ? 'https' : 'http');
  return new URL(rawUrl, `${proto}://${host}`);
}

function headersToWebHeaders(raw: NodeRequestLike['headers']): Headers {
  const headers = new Headers();
  if (!raw) return headers;
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, String(item));
    } else {
      headers.set(name, String(value));
    }
  }
  return headers;
}

function isBinaryBody(value: unknown): value is Uint8Array | ArrayBuffer | ArrayBufferView {
  return (
    value instanceof Uint8Array ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  );
}

function bodyToBytes(value: unknown): Uint8Array {
  if (typeof value === 'string') return encoder.encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return encoder.encode(JSON.stringify(value));
}

async function readBody(
  req: NodeRequestLike,
  method: string,
  headers: Headers,
): Promise<Uint8Array | undefined> {
  if (method === 'GET' || method === 'HEAD') return undefined;

  if (req.body !== undefined && req.body !== null) {
    if (!isBinaryBody(req.body) && typeof req.body !== 'string' && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    return bodyToBytes(req.body);
  }
  if (req.body === null) return undefined;

  // Fall back to reading the IncomingMessage stream (e.g. bodyParser: false).
  const hasTransferEncoding = headers.has('transfer-encoding');
  const contentLength = headers.get('content-length');
  const expectsBody = hasTransferEncoding || (contentLength !== null && contentLength !== '0');
  const iterable = req as NodeRequestLike & {
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
  };
  if (
    expectsBody &&
    (typeof iterable[Symbol.asyncIterator] === 'function' || typeof req.on === 'function')
  ) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of iterable as AsyncIterable<unknown>) {
      if (typeof chunk === 'string') {
        chunks.push(encoder.encode(chunk));
      } else if (chunk instanceof Uint8Array) {
        chunks.push(chunk);
      } else if (chunk instanceof ArrayBuffer) {
        chunks.push(new Uint8Array(chunk));
      } else if (ArrayBuffer.isView(chunk)) {
        chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      } else if (chunk !== undefined && chunk !== null) {
        chunks.push(encoder.encode(String(chunk)));
      }
    }
    if (chunks.length === 0) return undefined;
    let total = 0;
    for (const chunk of chunks) total += chunk.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
  return undefined;
}

function setNodeHeaders(res: NodeResponseLike, headers: Headers): void {
  const collected = new Map<string, string[]>();
  const add = (name: string, value: string): void => {
    const key = name.toLowerCase();
    const existing = collected.get(key);
    if (existing) existing.push(value);
    else collected.set(key, [value]);
  };

  const getSetCookie = (
    headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  const hasGetSetCookie = typeof getSetCookie === 'function';
  for (const [name, value] of headers) {
    if (hasGetSetCookie && name.toLowerCase() === 'set-cookie') continue;
    add(name, value);
  }
  if (hasGetSetCookie) {
    for (const cookie of getSetCookie.call(headers)) add('set-cookie', cookie);
  }

  for (const [name, values] of collected) {
    res.setHeader(name, values.length === 1 ? values[0] : values);
  }
}

/**
 * Creates a Next.js Pages Router API route handler backed by a final
 * BloodApp. Node runtime only (uses Node request/response objects and
 * `Buffer`); import it from `@final/next/pages` so App Router bundles do
 * not pull in Node-only code.
 */
export function createApiHandler(
  app: BloodApp,
  options: CreateApiHandlerOptions = {},
): ApiHandler {
  const basePath = normalizeBasePath(options.basePath);

  return async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    try {
      const url = buildUrl(req);
      const headers = headersToWebHeaders(req.headers);
      if (!headers.has('host')) headers.set('host', url.host);
      const body = await readBody(req, method, headers);
      // The body is buffered here, so the request is re-framed by Content-Length.
      headers.delete('transfer-encoding');
      if (body !== undefined) {
        headers.set('content-length', String(body.byteLength));
      }

      const init: RequestInit = { method, headers };
      if (method !== 'GET' && method !== 'HEAD' && body !== undefined) {
        // Uint8Array is a valid BufferSource body at runtime; TS 5.9's DOM
        // lib couples BufferSource to Uint8Array<ArrayBuffer>.
        init.body = body as unknown as BodyInit;
      }
      const webRequest = new Request(url, init);

      const rewritten = await rewriteRequest(webRequest, basePath);
      if (rewritten === null) {
        res.statusCode = 404;
        res.setHeader('content-type', 'application/json');
        res.end(Buffer.from(JSON.stringify({ error: 'not_found' })));
        return;
      }

      const response = await app.handle(rewritten);
      res.statusCode = response.status;
      if (response.statusText) res.statusMessage = response.statusText;
      setNodeHeaders(res, response.headers);

      const noBody =
        method === 'HEAD' || response.status === 204 || response.status === 205 ||
        response.status === 304 || response.status < 200;
      if (noBody) {
        res.end();
        return;
      }
      const responseBytes = new Uint8Array(await response.arrayBuffer());
      if (!response.headers.has('content-length')) {
        res.setHeader('content-length', String(responseBytes.byteLength));
      }
      res.end(Buffer.from(responseBytes));
    } catch {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(Buffer.from(JSON.stringify({ error: 'internal' })));
    }
  };
}
