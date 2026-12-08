import { useEffect, useState } from 'react';
import { get } from '../lib/api.js';
import { useFetch } from '../lib/useFetch.js';
import { formatDateTime, formatMoney, plural } from '../lib/format.js';
import { friendlyError } from '../lib/messages.js';
import { msUntil, useNow } from '../lib/clock.js';
import { Link, useRouter } from '../lib/router.jsx';
import { CancelDialog } from '../components/CancelDialog.jsx';
import { Countdown } from '../components/Countdown.jsx';
import { OfferCard } from '../components/OfferCard.jsx';
import { DealImage } from '../components/DealCard.jsx';
import { Alert, Button, EmptyState, Icon, LoadingBlock, PageHeader, ReservationBadge } from '../components/ui.jsx';

const FILTERS = [
  { key: '', label: 'All' }, { key: 'ACTIVE_HOLD', label: 'On hold' }, { key: 'OFFERED', label: 'Offers' }, { key: 'PAYMENT_PENDING', label: 'Processing' },
  { key: 'CONFIRMED', label: 'Confirmed' }, { key: 'CANCELLED', label: 'Cancelled' }, { key: 'EXPIRED', label: 'Expired' },
];
const PAGE_SIZE = 8;

function ReservationRow({ r, onCancel, onTimeUp }) {
  if (r.status === 'OFFERED') return <OfferRow r={r} onChanged={onTimeUp} />;
  const { navigate } = useRouter();
  const now = useNow();
  const timeUp = r.status === 'ACTIVE_HOLD' && msUntil(r.expires_at, now) <= 0;
  const total = Number(r.deal.deal_price) * r.quantity;

  return (
    <article className="card res-row">
      <Link to={`/reservations/${r.id}`} className="res-thumb" aria-label={`Open reservation for ${r.deal.title}`}><DealImage deal={{ ...r.deal, id: r.deal.id }} /></Link>
      <div className="res-main">
        <div className="res-title">
          <Link to={`/reservations/${r.id}`}><strong>{r.deal.title}</strong></Link>
          <ReservationBadge status={r.status} />
        </div>
        <div className="res-meta">
          <span>{plural(r.quantity, 'unit')} · {formatMoney(total)}</span>
          <span className="muted">Reserved {formatDateTime(r.created_at)}</span>
        </div>
        {r.status === 'ACTIVE_HOLD' && (
          <div className="res-hold">
            <Icon name="clock" size={16} />
            {timeUp ? <span>Time is up, releasing your units…</span> : <span>Pay within <Countdown to={r.expires_at} onDone={onTimeUp} /></span>}
          </div>
        )}
        {r.status === 'PAYMENT_PENDING' && <div className="res-hold"><Icon name="info" size={16} /><span>Confirming your payment. Your units stay reserved.</span></div>}
      </div>
      <div className="res-actions">
        {r.status === 'ACTIVE_HOLD' && !timeUp && (
          <>
            <Button size="sm" icon="card" onClick={() => navigate(`/reservations/${r.id}/checkout`)}>Pay now</Button>
            <Button size="sm" variant="secondary" onClick={() => onCancel(r)}>Cancel</Button>
          </>
        )}
        <Link to={`/reservations/${r.id}`} className="btn btn-ghost btn-sm"><span>Details</span></Link>
      </div>
    </article>
  );
}

// A waitlist offer is shown as its own card: the exclusive window is short, so the answer buttons come first.
function OfferRow({ r, onChanged }) {
  return (
    <article className="card offer-row">
      <div className="res-title">
        <Link to={`/reservations/${r.id}`}><strong>{r.deal.title}</strong></Link>
        <ReservationBadge status={r.status} />
      </div>
      <OfferCard compact reservationId={r.id} expiresAt={r.expires_at} dealTitle={r.deal.title} holdMinutes={r.deal.hold_minutes} onChanged={onChanged} />
    </article>
  );
}

export function ReservationsPage() {
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [cancelling, setCancelling] = useState(null);
  useEffect(() => { setPage(1); }, [filter]);

  const { data, error, loading, reload } = useFetch(
    () => get(`/reservations?page=${page}&page_size=${PAGE_SIZE}${filter ? `&status=${filter}` : ''}`),
    [filter, page],
    { live: ['user:reservation'] },
  );
  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <>
      <PageHeader title="My reservations" subtitle="Your holds and orders. Holds count down: pay before the timer ends or the units return to stock."
        actions={<Link to="/deals" className="btn btn-secondary"><span>Browse deals</span></Link>} />

      <div className="tabs tabs-scroll" role="tablist" aria-label="Filter by status">
        {FILTERS.map((f) => (
          <button key={f.key || 'all'} type="button" role="tab" aria-selected={filter === f.key}
            className={`tab ${filter === f.key ? 'tab-active' : ''}`} onClick={() => setFilter(f.key)}>{f.label}</button>
        ))}
      </div>

      {error && !data && <Alert kind="error" title="Could not load your reservations" action={<Button variant="secondary" size="sm" onClick={reload}>Retry</Button>}>{friendlyError(error)}</Alert>}
      {loading && !data && !error && <LoadingBlock label="Loading your reservations" />}

      {data && data.data.length === 0 && (
        <EmptyState icon="box" title={filter ? 'Nothing here' : 'No reservations yet'}
          action={<Link to="/deals" className="btn btn-primary"><span>See live deals</span></Link>}>
          {filter ? 'No reservations have this status.' : 'Reserve a unit of a live deal and it will show up here.'}
        </EmptyState>
      )}

      {data && data.data.length > 0 && (
        <>
          <div className="res-list">{data.data.map((r) => <ReservationRow key={r.id} r={r} onCancel={setCancelling} onTimeUp={() => setTimeout(reload, 1500)} />)}</div>
          {totalPages > 1 && (
            <div className="pager">
              <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <span>Page {page} of {totalPages}</span>
              <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          )}
        </>
      )}

      {cancelling && <CancelDialog reservation={cancelling} onClose={() => setCancelling(null)} onCancelled={reload} />}
    </>
  );
}
