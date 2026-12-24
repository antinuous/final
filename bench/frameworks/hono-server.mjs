// Hono 4 target on @hono/node-server: GET /api/health and GET /api/hello/:name.
import { Hono } from 'hono';
import { serve } from '@hono/node-server';

const port = Number(process.argv[2]);
const HEALTH = '{"status":"ok","framework":"final"}';

const app = new Hono();
app.get('/api/health', (c) => c.body(HEALTH, 200, { 'content-type': 'application/json' }));
app.get('/api/hello/:name', (c) => c.json({ hello: c.req.param('name') }));
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log('ready'));
