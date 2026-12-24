import type { NextRequest } from 'next/server';
import type { BloodApp } from '@blood-web/core';
import { jsonError, normalizeBasePath, rewriteRequest } from './internal.js';

export interface CreateRouteHandlersOptions {
  /**
   * URL pathname prefix that is stripped before the request is handed to the
   * Blood app. For example, `basePath: "/api"` turns `/api/hello/ada` into
   * `/hello/ada`. Defaults to no prefix.
   */
  basePath?: string;
}

export type RouteHandler = (
  request: Request | NextRequest,
  ctx?: unknown,
) => Promise<Response>;

export interface RouteHandlers {
  GET: RouteHandler;
  POST: RouteHandler;
  PUT: RouteHandler;
  PATCH: RouteHandler;
  DELETE: RouteHandler;
  HEAD: RouteHandler;
  OPTIONS: RouteHandler;
}

export type { BloodApp };

/**
 * Creates Next.js App Router route handlers (GET, POST, PUT, PATCH, DELETE,
 * HEAD, OPTIONS) that forward requests to a blood-web BloodApp.
 *
 * The main entry has no Node-only imports, so it can be used in both the Node
 * and Edge runtimes.
 */
export function createRouteHandlers(
  app: BloodApp,
  options: CreateRouteHandlersOptions = {},
): RouteHandlers {
  const basePath = normalizeBasePath(options.basePath);

  const handle: RouteHandler = async (request) => {
    try {
      const rewritten = await rewriteRequest(request as Request, basePath);
      if (rewritten === null) {
        return jsonError(404, 'not_found');
      }
      return await app.handle(rewritten);
    } catch {
      return jsonError(500, 'internal');
    }
  };

  return {
    GET: handle,
    POST: handle,
    PUT: handle,
    PATCH: handle,
    DELETE: handle,
    HEAD: handle,
    OPTIONS: handle,
  };
}
