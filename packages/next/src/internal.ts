/**
 * Normalizes a basePath option to "" or "/segment" (no trailing slash).
 */
export function normalizeBasePath(basePath?: string): string {
  if (basePath === undefined || basePath === null) return '';
  let normalized = basePath.trim();
  if (normalized === '' || normalized === '/') return '';
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  while (normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return normalized;
}

/**
 * Returns a copy of `url` with `basePath` stripped from the pathname, or null
 * when the pathname is not under `basePath`.
 */
export function stripBasePath(url: URL, basePath: string): URL | null {
  if (!basePath) return url;
  const { pathname } = url;
  if (pathname === basePath) {
    const next = new URL(url.toString());
    next.pathname = '/';
    return next;
  }
  if (pathname.startsWith(`${basePath}/`)) {
    const next = new URL(url.toString());
    next.pathname = pathname.slice(basePath.length);
    return next;
  }
  return null;
}

/**
 * Builds a rewritten Web Request with the basePath stripped from the URL,
 * preserving method, headers, and body bytes.
 */
export async function rewriteRequest(request: Request, basePath: string): Promise<Request | null> {
  const url = new URL(request.url);
  const rewrittenUrl = stripBasePath(url, basePath);
  if (rewrittenUrl === null) return null;

  const method = request.method.toUpperCase();
  const bodyAllowed = method !== 'GET' && method !== 'HEAD';
  let body: BodyInit | undefined;
  if (bodyAllowed && request.body !== null) {
    body = (await request.arrayBuffer()) as BodyInit;
  }

  const headers = new Headers(request.headers);
  // The body is buffered here, so the rewritten request is framed by Content-Length.
  headers.delete('transfer-encoding');
  headers.delete('content-length');

  return new Request(rewrittenUrl, {
    method,
    headers,
    body,
  });
}

export function jsonError(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
