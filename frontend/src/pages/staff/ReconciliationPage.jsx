import { useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { Alert, Button, DealBadge, EmptyState, LoadingBlock, PageHeader } from '../../components/ui.jsx';
import { Pager } from '../../components/Pager.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { get } from '../../lib/api.js';
import { formatDateTime } from '../../lib/format.js';
import { friendlyError } from '../../lib/messages.js';
import { Link } from '../../lib/router.jsx';
import { CHECK_LABEL } from '../../lib/staff.js';
import { useFetch } from '../../lib/useFetch.js';

// Shows one deal's numbers side by side: counters (what the deal says) vs ledger vs reservations.
export function ReconciliationSummary({ row }) {
  if (!row) return null;
  const { counters: c, ledger: l, reservations: r } = row;
  const cell = (a, b) => <td className={`num ${b !== undefined && a !== b ? 'mismatch' : ''}`}>{a}</td>;
  return (
    <div className="card recon-card">
      <div className="recon-head">
        <span className={`badge ${row.balanced ? 'badge-success' : 'badge-danger'}`}>{row.balanced ? 'Balanced' : 'Does not balance'}</span>
        <span className="muted">Available + held + sold = {c.available + c.held + c.sold} (total {c.total}) {row.invariant_ok ? '✓' : '✗'}</span>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Source</th><th className="num">Available</th><th className="num">Held</th><th className="num">Sold</th></tr></thead>
          <tbody>
            <tr><td>Deal counters</td><td className="num">{c.available}</td><td className="num">{c.held}</td><td className="num">{c.sold}</td></tr>
            <tr><td>Ledger (starting {c.starting} + changes)</td>{cell(l.available, c.available)}{cell(l.held, c.held)}{cell(l.sold, c.sold)}</tr>
            <tr><td>Reservations (active / confirmed)</td><td className="num">-</td>{cell(r.held, c.held)}{cell(r.sold, c.sold)}</tr>
          </tbody>
        </table>
      </div>
      {row.differences.length > 0 && (
        <ul className="diff-list">
          {row.differences.map((d) => <li key={d.check}><strong>{CHECK_LABEL[d.check] || d.check}:</strong> expected {String(d.expected)}, found {String(d.actual)}</li>)}
        </ul>
      )}
    </div>
  );
}

export function ReconciliationPage() {
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useFetch(() => get(`/reports/reconciliation?page=${page}&page_size=10`), [page], { live: ['deal', 'user'], throttleMs: 5000 });

  return (
    <>
      <PageHeader title="Reconciliation" subtitle="Proves that every deal's stock equals its starting stock plus all ledger entries, and matches its reservations."
        actions={<Button variant="secondary" onClick={reload}>Refresh</Button>} />
      <StaffNav role={user.role} />
      {loading && !data && <LoadingBlock label="Checking the ledger" />}
      {error && !data && <Alert kind="error" title="Could not run the report">{friendlyError(error)}</Alert>}
      {data && (
        <>
          {data.balanced
            ? <Alert kind="success" title="Everything balances">{data.total_deals} deal(s) checked. Counters, ledger and reservations agree.</Alert>
            : <Alert kind="error" title={`${data.unbalanced_count} deal(s) do not balance`}>Mismatching deals are listed first.</Alert>}
          <p className="muted">Checked at {formatDateTime(data.checked_at)}</p>
          {data.data.length === 0 && <EmptyState icon="scale" title="No deals to check yet" />}
          <div className="recon-list">
            {data.data.map((row) => (
              <section key={row.deal_id}>
                <div className="recon-title">
                  <Link to={`/staff/deals/${row.deal_id}`}><strong>{row.title}</strong></Link>
                  <DealBadge status={row.status} />
                </div>
                <ReconciliationSummary row={row} />
              </section>
            ))}
          </div>
          <Pager page={page} pageSize={10} total={data.total_deals} onPage={setPage} />
        </>
      )}
    </>
  );
}
