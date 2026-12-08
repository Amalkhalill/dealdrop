import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { Alert, Button, ConfirmDialog, DealBadge, EmptyState, Icon, LoadingBlock, PageHeader, ProgressBar, ReservationBadge } from '../../components/ui.jsx';
import { DealImage } from '../../components/DealCard.jsx';
import { Pager } from '../../components/Pager.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { get, post } from '../../lib/api.js';
import { formatDateTime, formatMoney } from '../../lib/format.js';
import { friendlyError } from '../../lib/messages.js';
import { Link } from '../../lib/router.jsx';
import { DealAnalyticsPanel } from '../../components/AnalyticsParts.jsx';
import { canManageDeal, deltaClass, ENTRY_TYPES, isEditableStatus, RESERVATION_STATUSES, signed } from '../../lib/staff.js';
import { useFetch } from '../../lib/useFetch.js';
import { ReconciliationSummary } from './ReconciliationPage.jsx';

const ACTIONS = {
  schedule: { label: 'Schedule', done: 'Deal scheduled. It will go live automatically.', confirm: 'It will go live automatically at its go-live time and become visible to customers.' },
  unschedule: { label: 'Move back to draft', done: 'Deal moved back to draft.', confirm: 'Customers will no longer see it. You can edit it again.' },
  end: { label: 'End deal', done: 'Deal ended.', confirm: 'No new reservations will be accepted. Units already on hold stay valid until they are paid or expire. This cannot be undone.', danger: true },
};

function LedgerTab({ dealId, reconciliation }) {
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [type]);
  const { data, error, loading } = useFetch(
    () => get(`/deals/${dealId}/ledger?page=${page}&page_size=25${type ? `&entry_type=${type}` : ''}`),
    [dealId, page, type], { live: ['deal'], throttleMs: 4000 });

  return (
    <>
      <div className="toolbar">
        <h2 className="section-title tight">Stock ledger</h2>
        <select className="input select-sm" aria-label="Entry type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All entry types</option>
          {ENTRY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>
      <p className="muted">Append-only: entries can never be edited or deleted. Each row records how available, held and sold stock changed.</p>
      {loading && !data && <LoadingBlock label="Loading ledger" />}
      {error && !data && <Alert kind="error" title="Could not load the ledger">{friendlyError(error)}</Alert>}
      {data && data.data.length === 0 && <EmptyState icon="book" title="No ledger entries yet">Entries appear when customers reserve, pay, cancel or hold times run out.</EmptyState>}
      {data && data.data.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>When</th><th>Type</th><th className="num">Avail</th><th className="num">Held</th><th className="num">Sold</th><th>Reservation</th><th>By</th><th>Reason</th></tr></thead>
            <tbody>
              {data.data.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td>{formatDateTime(r.created_at)}</td>
                  <td><span className="badge badge-neutral">{r.entry_type}</span></td>
                  <td className={`num ${deltaClass(r.delta_available)}`}>{signed(r.delta_available)}</td>
                  <td className={`num ${deltaClass(r.delta_held)}`}>{signed(r.delta_held)}</td>
                  <td className={`num ${deltaClass(r.delta_sold)}`}>{signed(r.delta_sold)}</td>
                  <td>{r.reservation_id ? `#${r.reservation_id}` : '-'}</td>
                  <td>{r.actor ? r.actor.name : r.actor_type}</td>
                  <td className="wrap">{r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={page} pageSize={25} total={data.total} onPage={setPage} />}
      <h2 className="section-title">Reconciliation for this deal</h2>
      <ReconciliationSummary row={(data && data.reconciliation) || reconciliation} />
    </>
  );
}

function ReservationsTab({ dealId }) {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [status]);
  const { data, error, loading } = useFetch(
    () => get(`/reservations?deal_id=${dealId}&page=${page}&page_size=20${status ? `&status=${status}` : ''}`),
    [dealId, page, status], { live: ['deal'], throttleMs: 4000 });
  return (
    <>
      <div className="toolbar">
        <h2 className="section-title tight">Reservations</h2>
        <select className="input select-sm" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {RESERVATION_STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ').toLowerCase()}</option>)}
        </select>
      </div>
      {loading && !data && <LoadingBlock label="Loading reservations" />}
      {error && !data && <Alert kind="error" title="Could not load reservations">{friendlyError(error)}</Alert>}
      {data && data.data.length === 0 && <EmptyState icon="box" title="No reservations">Nobody has reserved this deal yet.</EmptyState>}
      {data && data.data.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>Customer</th><th className="num">Qty</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>
              {data.data.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td>{r.user ? r.user.name : '-'}<div className="cell-sub">{r.user && r.user.email}</div></td>
                  <td className="num">{r.quantity}</td>
                  <td><ReservationBadge status={r.status} /></td>
                  <td>{formatDateTime(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={page} pageSize={20} total={data.total} onPage={setPage} />}
    </>
  );
}

export function StaffDealDetailPage({ id }) {
  const { user } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState('ledger');
  const [pending, setPending] = useState(null); // 'schedule' | 'unschedule' | 'end'
  const [busy, setBusy] = useState(false);
  const { data, error, loading, reload } = useFetch(() => get(`/deals/${id}`), [id], { live: ['deal'], throttleMs: 2000 });

  if (loading && !data) return <LoadingBlock label="Loading deal" />;
  if (error && !data) {
    return <EmptyState icon="box" title={error.status === 404 ? 'Deal not found' : 'Could not load the deal'} action={<Link to="/staff/deals" className="btn btn-primary"><span>All deals</span></Link>}>{friendlyError(error)}</EmptyState>;
  }
  const deal = data.deal;
  const manage = canManageDeal(user, deal);
  const sold = Number(deal.sold_stock);

  async function run() {
    setBusy(true);
    try {
      await post(`/deals/${id}/${pending}`);
      toast.success(ACTIONS[pending].done);
      setPending(null);
      reload();
    } catch (err) {
      toast.error(friendlyError(err));
      setPending(null);
    } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title={deal.title} subtitle={`Deal #${deal.id}`}
        actions={manage && (
          <>
            {isEditableStatus(deal.status) && <Link to={`/staff/deals/${deal.id}/edit`} className="btn btn-secondary"><Icon name="edit" /><span>Edit</span></Link>}
            {deal.status === 'DRAFT' && <Button onClick={() => setPending('schedule')}>Schedule</Button>}
            {deal.status === 'SCHEDULED' && <Button variant="secondary" onClick={() => setPending('unschedule')}>Move to draft</Button>}
            {(deal.status === 'LIVE' || deal.status === 'SOLD_OUT') && <Button variant="danger" onClick={() => setPending('end')}>End deal</Button>}
          </>
        )} />
      <StaffNav role={user.role} />
      {!manage && <Alert kind="info" title="View only">This deal belongs to another deal manager. You can see it but not change it.</Alert>}
      {deal.status === 'LIVE' && <Alert kind="info" title="Deal is live">Stock, price and times are locked while a deal is live.</Alert>}

      <div className="staff-summary">
        <div className="card summary-card">
          <div className="staff-thumb"><DealImage deal={deal} /></div>
          <div className="summary-body">
            <div className="res-title"><DealBadge status={deal.status} /><span className="muted">{formatMoney(deal.deal_price)} <s>{formatMoney(deal.original_price)}</s></span></div>
            {deal.description && <p className="muted">{deal.description}</p>}
            <dl className="facts facts-tight">
              <div><dt>Goes live</dt><dd>{formatDateTime(deal.go_live_at)}</dd></div>
              <div><dt>Ends</dt><dd>{formatDateTime(deal.ends_at)}</dd></div>
              <div><dt>Limit per customer</dt><dd>{deal.per_customer_limit}</dd></div>
              <div><dt>Hold time</dt><dd>{deal.hold_minutes} min</dd></div>
            </dl>
          </div>
        </div>
        <div className="card stock-card">
          <h3>Stock</h3>
          <div className="stock-grid">
            <div><strong>{deal.available_stock}</strong><span>Available</span></div>
            <div><strong>{deal.held_stock}</strong><span>Held</span></div>
            <div><strong>{deal.sold_stock}</strong><span>Sold</span></div>
            <div><strong>{deal.total_stock}</strong><span>Total</span></div>
          </div>
          <ProgressBar value={sold} max={deal.total_stock} tone="brand" />
          <small className="muted">{sold} of {deal.total_stock} sold</small>
        </div>
      </div>

      {manage ? (
        <>
          <div className="tabs-scroll"><div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'ledger'} className={`tab ${tab === 'ledger' ? 'tab-active' : ''}`} onClick={() => setTab('ledger')}>Ledger</button>
            <button type="button" role="tab" aria-selected={tab === 'reservations'} className={`tab ${tab === 'reservations' ? 'tab-active' : ''}`} onClick={() => setTab('reservations')}>Reservations</button>
            <button type="button" role="tab" aria-selected={tab === 'analytics'} className={`tab ${tab === 'analytics' ? 'tab-active' : ''}`} onClick={() => setTab('analytics')}>Analytics</button>
          </div></div>
          {tab === 'ledger' && <LedgerTab dealId={id} />}
          {tab === 'reservations' && <ReservationsTab dealId={id} />}
          {tab === 'analytics' && <DealAnalyticsPanel dealId={id} />}
        </>
      ) : null}

      {pending && (
        <ConfirmDialog title={`${ACTIONS[pending].label}?`} confirmLabel={ACTIONS[pending].label} cancelLabel="Cancel" danger={ACTIONS[pending].danger}
          busy={busy} onConfirm={run} onCancel={() => setPending(null)}>
          <p>{ACTIONS[pending].confirm}</p>
        </ConfirmDialog>
      )}
    </>
  );
}
