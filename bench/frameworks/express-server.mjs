// Express 5 target: GET /api/health and GET /api/hello/:name.
import express from 'express';

const port = Number(process.argv[2]);
const HEALTH = '{"status":"ok","framework":"final"}';

const app = express();
app.disable('x-powered-by');
app.set('etag', false);
app.get('/api/health', (_req, res) => {
  res.set('content-type', 'application/json').send(HEALTH);
});
app.get('/api/hello/:name', (req, res) => {
  res.set('content-type', 'application/json').send(JSON.stringify({ hello: req.params.name }));
});
app.listen(port, '127.0.0.1', () => console.log('ready'));
