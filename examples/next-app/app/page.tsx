import ClientDemo from './components/ClientDemo';
import { app } from '../lib/blood';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const healthResponse = await app.handle(new Request('http://localhost/api/health'));
  const healthStatus = healthResponse.status;
  const healthBody = await healthResponse.text();

  const helloResponse = await app.handle(new Request('http://localhost/api/hello/world'));
  const helloStatus = helloResponse.status;
  const helloBody = await helloResponse.text();

  return (
    <main>
      <h1>blood-web + Next.js</h1>
      <p>
        This page is a server component. It calls the BloodApp (WASM loaded from{' '}
        <code>public/demo.wasm</code>) directly on the server, and the catch-all route under{' '}
        <code>app/api/[[...path]]</code> serves the same API over HTTP.
      </p>
      <section>
        <h2>Server-side call: GET /api/health</h2>
        <pre data-testid="server-health">
          status: {healthStatus}
          {'\n'}
          body: {healthBody}
        </pre>
      </section>
      <section>
        <h2>Server-side call: GET /api/hello/world</h2>
        <pre data-testid="server-hello">
          status: {helloStatus}
          {'\n'}
          body: {helloBody}
        </pre>
      </section>
      <ClientDemo />
    </main>
  );
}
