import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { Alert, EmptyState, LoadingBlock, PageHeader, ReservationBadge } from '../../components/ui.jsx';
import { Pager } from '../../components/Pager.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { get } from '../../lib/api.js';
import { formatDateTime, formatMoney } from '../../lib/format.js';
import { friendlyError } from '../../lib/messages.js';
import { Link } from '../../lib/router.jsx';
import { RESERVATION_STATUSES } from '../../lib/staff.js';
import { useFetch } from '../../lib/useFetch.js';

export function StaffReservationsPage() {
  const { user } = useAuth();
  const [status, setStatus] = useState('');
  const [dealId, setDealId] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [status, dealId]);
  const validDeal = /^\d+$/.test(dealId.trim()) ? dealId.trim() : '';
  const qs = `page=${page}&page_size=20${status ? `&status=${status}` : ''}${validDeal ? `&deal_id=${validDeal}` : ''}`;
  const { data, error, loading } = useFetch(() => get(`/reservations?${qs}`), [qs], { live: ['deal'], throttleMs: 4000 });

  return (
    <>
      <PageHeader title="Reservations" subtitle={user.role === 'admin' ? 'Every reservation on every deal.' : 'Reservations on the deals you created.'} />
      <StaffNav role={user.role} />
      <div className="toolbar">
        <div className="filters">
          <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {RESERVATION_STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ').toLowerCase()}</option>)}
          </select>
          <input className="input select-sm" inputMode="numeric" placeholder="Deal # (optional)" aria-label="Deal number" value={dealId} onChange={(e) => setDealId(e.target.value)} />
        </div>
      </div>
      {loading && !data && <LoadingBlock label="Loading reservations" />}
      {error && !data && <Alert kind="error" title="Could not load reservations">{friendlyError(error)}</Alert>}
      {data && data.data.length === 0 && <EmptyState icon="box" title="No reservations found">Nothing matches these filters.</EmptyState>}
      {data && data.data.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>#</th><th>Customer</th><th>Deal</th><th className="num">Qty</th><th className="num">Total</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>
              {data.data.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td>{r.user ? r.user.name : '-'}<div className="cell-sub">{r.user && r.user.email}</div></td>
                  <td><Link to={`/staff/deals/${r.deal_id}`}>{r.deal.title}</Link></td>
                  <td className="num">{r.quantity}</td>
                  <td className="num">{formatMoney(Number(r.deal.deal_price) * r.quantity)}</td>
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
