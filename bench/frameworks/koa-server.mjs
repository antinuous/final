// Koa 3 target: GET /api/health and GET /api/hello/:name (path dispatch in app middleware,
// since Koa ships no router).
import Koa from 'koa';

const port = Number(process.argv[2]);
const HEALTH = '{"status":"ok","framework":"final"}';

const app = new Koa();
app.use((ctx) => {
  if (ctx.method === 'GET' && ctx.path === '/api/health') {
    ctx.type = 'application/json';
    ctx.body = HEALTH;
    return;
  }
  if (ctx.method === 'GET' && ctx.path.startsWith('/api/hello/')) {
    const name = decodeURIComponent(ctx.path.slice('/api/hello/'.length));
    ctx.type = 'application/json';
    ctx.body = JSON.stringify({ hello: name });
    return;
  }
  ctx.status = 404;
  ctx.type = 'application/json';
  ctx.body = '{"error":"not_found"}';
});
app.listen(port, '127.0.0.1', () => console.log('ready'));
