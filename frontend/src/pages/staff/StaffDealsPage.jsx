import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { Alert, Button, DealBadge, EmptyState, Icon, LoadingBlock, PageHeader } from '../../components/ui.jsx';
import { Pager } from '../../components/Pager.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { get } from '../../lib/api.js';
import { formatDateTime, formatMoney } from '../../lib/format.js';
import { friendlyError } from '../../lib/messages.js';
import { Link, useRouter } from '../../lib/router.jsx';
import { DEAL_STATUSES } from '../../lib/staff.js';
import { useDebounced } from '../../lib/useDebounced.js';
import { useFetch } from '../../lib/useFetch.js';
import { dealStatusLabel } from '../../components/ui.jsx';

const PAGE_SIZE = 15;

export function StaffDealsPage() {
  const { user } = useAuth();
  const { search: urlSearch } = useRouter();
  const [status, setStatus] = useState(new URLSearchParams(urlSearch).get('status') || '');
  const [mine, setMine] = useState(user.role === 'deal_manager');
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(text.trim(), 300);
  useEffect(() => { setPage(1); }, [status, mine, q]);

  const qs = `page=${page}&page_size=${PAGE_SIZE}&sort=newest${status ? `&status=${status}` : ''}${mine ? '&mine=true' : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  const { data, error, loading, reload } = useFetch(() => get(`/deals?${qs}`), [qs], { live: ['deal'], throttleMs: 3000 });

  return (
    <>
      <PageHeader title="Deals" subtitle="Create, schedule and monitor flash deals."
        actions={<Link to="/staff/deals/new" className="btn btn-primary"><Icon name="plus" /><span>New deal</span></Link>} />
      <StaffNav role={user.role} />

      <div className="toolbar">
        <div className="filters">
          <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {DEAL_STATUSES.map((s) => <option key={s} value={s}>{dealStatusLabel(s)}</option>)}
          </select>
          <label className="check"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> <span>Only my deals</span></label>
        </div>
        <div className="search">
          <Icon name="search" size={16} />
          <input className="input" type="search" placeholder="Search by title" aria-label="Search deals" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </div>

      {error && !data && <Alert kind="error" title="Could not load deals" action={<Button variant="secondary" size="sm" onClick={reload}>Retry</Button>}>{friendlyError(error)}</Alert>}
      {loading && !data && !error && <LoadingBlock label="Loading deals" />}
      {data && data.data.length === 0 && (
        <EmptyState icon="tag" title="No deals found" action={<Link to="/staff/deals/new" className="btn btn-primary"><span>Create a deal</span></Link>}>
          Nothing matches these filters.
        </EmptyState>
      )}
      {data && data.data.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>Deal</th><th>Status</th><th>Price</th><th>Stock (avail / held / sold)</th><th>Go-live</th><th>Ends</th></tr></thead>
            <tbody>
              {data.data.map((d) => (
                <tr key={d.id}>
                  <td><Link to={`/staff/deals/${d.id}`}><strong>{d.title}</strong></Link><div className="cell-sub">#{d.id}{d.created_by === user.id ? ' · yours' : ''}</div></td>
                  <td><DealBadge status={d.status} /></td>
                  <td>{formatMoney(d.deal_price)} <span className="cell-sub">was {formatMoney(d.original_price)}</span></td>
                  <td className="num">{d.available_stock} / {d.held_stock} / {d.sold_stock} <span className="cell-sub">of {d.total_stock}</span></td>
                  <td>{formatDateTime(d.go_live_at)}</td>
                  <td>{formatDateTime(d.ends_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={page} pageSize={PAGE_SIZE} total={data.total} onPage={setPage} />}
    </>
  );
}
