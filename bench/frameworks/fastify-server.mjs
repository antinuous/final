// Fastify 5 target: GET /api/health and GET /api/hello/:name.
import Fastify from 'fastify';

const port = Number(process.argv[2]);
const HEALTH = '{"status":"ok","framework":"final"}';

const app = Fastify({ logger: false });
app.get('/api/health', async (_req, reply) => {
  reply.type('application/json');
  return HEALTH;
});
app.get('/api/hello/:name', async (req) => ({ hello: req.params.name }));
await app.listen({ port, host: '127.0.0.1' });
console.log('ready');
