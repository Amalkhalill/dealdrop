import { useAuth } from '../../context/AuthContext.jsx';
import { Alert, Icon, LoadingBlock, PageHeader } from '../../components/ui.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { friendlyError } from '../../lib/messages.js';
import { get } from '../../lib/api.js';
import { Link } from '../../lib/router.jsx';
import { useFetch } from '../../lib/useFetch.js';
import { DEAL_STATUSES, ROLE_LABEL } from '../../lib/staff.js';
import { dealStatusLabel } from '../../components/ui.jsx';

// One small request per status, asking for a single row: we only need the "total" in the answer.
async function loadDashboard(isAdmin) {
  const counts = await Promise.all(DEAL_STATUSES.map((s) => get(`/deals?status=${s}&page_size=1`).then((r) => r.total)));
  const [recon, users] = await Promise.all([
    get('/reports/reconciliation?page_size=1'),
    isAdmin ? get('/users?page_size=1') : Promise.resolve(null),
  ]);
  return { counts: Object.fromEntries(DEAL_STATUSES.map((s, i) => [s, counts[i]])), recon, users };
}

export function StaffDashboard() {
  const { user } = useAuth();
  const isAdmin = user.role === 'admin';
  const { data, error, loading } = useFetch(() => loadDashboard(isAdmin), [isAdmin], { live: ['deal'], throttleMs: 5000 });

  return (
    <>
      <PageHeader title={`Welcome, ${user.name}`} subtitle={`Signed in as ${ROLE_LABEL[user.role]}. ${isAdmin ? 'You can see every deal and user.' : 'You manage the deals you created.'}`}
        actions={<Link to="/staff/deals/new" className="btn btn-primary"><Icon name="plus" /><span>New deal</span></Link>} />
      <StaffNav role={user.role} />

      {loading && !data && <LoadingBlock label="Loading dashboard" />}
      {error && !data && <Alert kind="error" title="Could not load the dashboard">{friendlyError(error)}</Alert>}

      {data && (
        <>
          {data.recon.balanced
            ? <Alert kind="success" title="Stock ledger balanced">All {data.recon.total_deals} deal(s) in your scope match their ledger and reservations.</Alert>
            : <Alert kind="error" title="Stock mismatch detected" action={<Link to="/staff/reconciliation" className="btn btn-secondary btn-sm"><span>Open report</span></Link>}>
                {data.recon.unbalanced_count} deal(s) do not reconcile.
              </Alert>}

          <div className="stat-grid">
            {DEAL_STATUSES.map((s) => (
              <Link key={s} to={`/staff/deals?status=${s}`} className="card stat-card">
                <span className="muted">{dealStatusLabel(s)}</span>
                <strong>{data.counts[s]}</strong>
              </Link>
            ))}
            {data.users && (
              <Link to="/staff/users" className="card stat-card">
                <span className="muted">Users</span>
                <strong>{data.users.total}</strong>
              </Link>
            )}
          </div>

          <h2 className="section-title">Quick links</h2>
          <div className="quick-links">
            <Link to="/staff/deals/new" className="card quick-link"><Icon name="plus" size={22} /><div><strong>Create a deal</strong><p className="muted">Set stock, price, window and hold time.</p></div></Link>
            <Link to="/staff/reservations" className="card quick-link"><Icon name="book" size={22} /><div><strong>Reservations</strong><p className="muted">See who holds or bought what.</p></div></Link>
            <Link to="/staff/analytics" className="card quick-link"><Icon name="chart" size={22} /><div><strong>Analytics</strong><p className="muted">Conversion, expired holds, payment failures.</p></div></Link>
            <Link to="/staff/reconciliation" className="card quick-link"><Icon name="scale" size={22} /><div><strong>Reconciliation</strong><p className="muted">Prove stock equals the ledger.</p></div></Link>
            {isAdmin && <Link to="/staff/users" className="card quick-link"><Icon name="users" size={22} /><div><strong>Users</strong><p className="muted">Add staff, change roles, deactivate.</p></div></Link>}
          </div>
        </>
      )}
    </>
  );
}
