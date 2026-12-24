import { createRouteHandlers } from '@blood-web/next';
import { app } from '../../../lib/blood';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The Blood demo app owns the "/api/..." routes directly, so no basePath is set.
const handlers = createRouteHandlers(app);

export const { GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS } = handlers;
