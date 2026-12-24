"use client";

import { useState } from 'react';

interface CallResult {
  label: string;
  status: number | null;
  body: string;
  error?: string;
}

export default function ClientDemo() {
  const [result, setResult] = useState<CallResult | null>(null);
  const [loading, setLoading] = useState(false);

  async function call(label: string, path: string, init?: RequestInit) {
    setLoading(true);
    try {
      const response = await fetch(path, init);
      const body = await response.text();
      setResult({ label, status: response.status, body });
    } catch (error) {
      setResult({
        label,
        status: null,
        body: '',
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setLoading(false);
    }
  }

  function postItem() {
    return call('POST /api/items', '/api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'client-demo' }),
    });
  }

  return (
    <section>
      <h2>Browser calls through the catch-all route</h2>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => call('GET /api/health', '/api/health')} disabled={loading}>
          GET /api/health
        </button>
        <button type="button" onClick={() => call('GET /api/hello/ada', '/api/hello/ada')} disabled={loading}>
          GET /api/hello/ada
        </button>
        <button type="button" onClick={postItem} disabled={loading}>
          POST /api/items
        </button>
        <button type="button" onClick={() => call('GET /api/items', '/api/items')} disabled={loading}>
          GET /api/items
        </button>
        <button type="button" onClick={() => call('GET /api/nope', '/api/nope')} disabled={loading}>
          GET /api/nope
        </button>
      </div>
      {result && (
        <pre data-testid="client-result">
          {result.label}
          {'\n'}
          {result.status === null ? `error: ${result.error}` : `status: ${result.status}\nbody: ${result.body}`}
        </pre>
      )}
    </section>
  );
}
