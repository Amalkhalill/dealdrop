import { useCallback, useEffect, useState } from 'react';

function StatusRow({ label, value }) {
  const good = value === 'up' || value === 'ok' || value === 'running';
  return (
    <li className="row">
      <span>{label}</span>
      <span className={`badge ${good ? 'badge-ok' : 'badge-bad'}`}>{value}</span>
    </li>
  );
}

export default function App() {
  const [state, setState] = useState({ loading: true, error: null, data: null });

  const check = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }));
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      setState({ loading: false, error: res.ok ? null : 'The API reports a problem', data });
    } catch (err) {
      setState({ loading: false, error: 'Cannot reach the API', data: null });
    }
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  const { loading, error, data } = state;

  return (
    <main className="page">
      <section className="card">
        <h1>DealDrop</h1>
        <p className="muted">System status</p>

        {loading && <p>Checking services…</p>}
        {error && <p className="alert">{error}</p>}

        {data && (
          <ul className="list">
            <StatusRow label="API" value={data.status} />
            {Object.entries(data.checks || {}).map(([name, value]) => (
              <StatusRow key={name} label={name} value={value} />
            ))}
          </ul>
        )}

        <button className="btn" onClick={check} disabled={loading}>
          {loading ? 'Checking…' : 'Check again'}
        </button>
      </section>
    </main>
  );
}