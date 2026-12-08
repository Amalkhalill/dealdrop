import { useState } from 'react';
import { get } from '../lib/api.js';
import { useFetch } from '../lib/useFetch.js';
import { formatDateTime, formatMoney, plural } from '../lib/format.js';
import { friendlyError, paymentReason } from '../lib/messages.js';
import { msUntil, useNow } from '../lib/clock.js';
import { Link, useRouter } from '../lib/router.jsx';
import { CancelDialog } from '../components/CancelDialog.jsx';
import { Countdown, HoldBar } from '../components/Countdown.jsx';
import { OfferCard } from '../components/OfferCard.jsx';
import { DealImage } from '../components/DealCard.jsx';
import { Alert, Button, EmptyState, Icon, LoadingBlock, PaymentBadge, ReservationBadge } from '../components/ui.jsx';

// One line of the status history, in words a customer understands.
function eventLabel(e) {
  if (e.from_status === 'PAYMENT_PENDING' && e.to_status === 'ACTIVE_HOLD') return 'Payment declined, your hold continues';
  if (e.from_status === 'OFFERED' && e.to_status === 'ACTIVE_HOLD') return 'You accepted the waitlist offer';
  if (e.from_status === 'OFFERED' && e.to_status === 'CANCELLED') return 'You declined the waitlist offer';
  if (e.from_status === 'OFFERED' && e.to_status === 'EXPIRED') return 'The waitlist offer ran out of time';
  if (e.to_status === 'OFFERED') return 'A released unit was offered to you from the waitlist';
  switch (e.to_status) {
    case 'ACTIVE_HOLD': return 'Units reserved and held for you';
    case 'PAYMENT_PENDING': return 'Payment started';
    case 'CONFIRMED': return 'Payment approved, order confirmed';
    case 'CANCELLED': return 'You cancelled the hold';
    case 'EXPIRED': return 'Hold expired, units returned to stock';
    default: return e.to_status;
  }
}

export function ReservationDetailPage({ id }) {
  const { navigate } = useRouter();
  const [cancelling, setCancelling] = useState(false);
  const now = useNow();
  const { data, error, loading, reload } = useFetch(() => get(`/reservations/${id}`), [id], { live: ['user:reservation'] });

  if (loading && !data) return <LoadingBlock label="Loading reservation" />;
  if (error && !data) {
    return error.status === 404
      ? <EmptyState icon="box" title="Reservation not found" action={<Link to="/reservations" className="btn btn-primary"><span>My reservations</span></Link>}>It does not exist or does not belong to you.</EmptyState>
      : <Alert kind="error" title="Could not load this reservation" action={<Button variant="secondary" size="sm" onClick={reload}>Retry</Button>}>{friendlyError(error)}</Alert>;
  }

  const r = data.reservation;
  const total = Number(r.deal.deal_price) * r.quantity;
  const timeUp = r.status === 'ACTIVE_HOLD' && msUntil(r.expires_at, now) <= 0;
  const offerOver = r.status === 'OFFERED' && msUntil(r.expires_at, now) <= 0;

  return (
    <>
      <div className="breadcrumb"><Link to="/reservations">← My reservations</Link></div>
      <div className="detail-layout detail-layout-res">
        <section>
          <div className="card res-hero">
            <div className="res-hero-media"><DealImage deal={r.deal} /></div>
            <div className="res-hero-body">
              <ReservationBadge status={r.status} />
              <h1><Link to={`/deals/${r.deal.id}`}>{r.deal.title}</Link></h1>
              <p className="muted">Reservation #{r.id} · {plural(r.quantity, 'unit')} × {formatMoney(r.deal.deal_price)} = <strong>{formatMoney(total)}</strong></p>
            </div>
          </div>

          {r.status === 'OFFERED' && !offerOver && (
            <OfferCard reservationId={r.id} expiresAt={r.expires_at} dealTitle={r.deal.title} holdMinutes={r.deal.hold_minutes} onChanged={reload} />
          )}
          {offerOver && <Alert kind="warning" title="Offer time is up">The offer ran out of time. The unit moves to the next customer.</Alert>}
          {r.status === 'ACTIVE_HOLD' && !timeUp && (
            <Alert kind="info" title="Your units are on hold">Pay before the timer ends. If you do nothing, the units return to stock automatically.</Alert>
          )}
          {timeUp && <Alert kind="warning" title="Time is up">Your hold ended. We are releasing the units now.</Alert>}
          {r.status === 'PAYMENT_PENDING' && (
            <Alert kind="warning" title="Confirming your payment">
              The payment provider has not answered yet. Your units stay reserved and you do not need to pay again. This page updates by itself.
            </Alert>
          )}
          {r.status === 'CONFIRMED' && <Alert kind="success" title="Order confirmed">Payment received. {plural(r.quantity, 'unit')} of {r.deal.title} {r.quantity === 1 ? 'is' : 'are'} yours.</Alert>}
          {r.status === 'CANCELLED' && <Alert kind="info" title="Hold cancelled">This reservation was cancelled. The units were released.</Alert>}
          {r.status === 'EXPIRED' && (
            <Alert kind="warning" title="Hold expired" action={<Link to={`/deals/${r.deal.id}`} className="btn btn-secondary btn-sm"><span>View deal</span></Link>}>
              The hold ran out before payment finished, so the units went back to stock.
            </Alert>
          )}

          <h2 className="section-title">Status history</h2>
          <ol className="timeline">
            {r.events.map((e) => (
              <li key={e.id}>
                <span className="timeline-dot" />
                <div>
                  <strong>{eventLabel(e)}</strong>
                  <small className="muted">{formatDateTime(e.at)}{e.reason ? ` · ${e.reason}` : ''}</small>
                </div>
              </li>
            ))}
          </ol>

          {r.payments && r.payments.length > 0 && (
            <>
              <h2 className="section-title">Payment attempts</h2>
              <div className="card table-wrap">
                <table className="table">
                  <thead><tr><th>#</th><th>When</th><th>Card</th><th>Amount</th><th>Result</th></tr></thead>
                  <tbody>
                    {r.payments.map((p, i) => (
                      <tr key={p.id}>
                        <td>{i + 1}</td>
                        <td>{formatDateTime(p.created_at)}</td>
                        <td>•••• {p.card_last4}</td>
                        <td>{formatMoney(p.amount)}</td>
                        <td><PaymentBadge status={p.status} />{p.failure_reason && <small className="muted"> {paymentReason(p.failure_reason)}</small>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        <aside className="card buy-panel">
          {r.status === 'ACTIVE_HOLD' ? (
            <>
              <div className="hold-clock">
                <small className="muted">Time left to pay</small>
                <div className="hold-time">{timeUp ? '00:00' : <Countdown to={r.expires_at} onDone={() => setTimeout(reload, 1500)} />}</div>
                <HoldBar from={r.created_at} to={r.expires_at} />
                <small className="muted">Hold ends {formatDateTime(r.expires_at)}</small>
              </div>
              <div className="total-row"><span>Amount due</span><strong>{formatMoney(total)}</strong></div>
              <Button block size="lg" icon="card" disabled={timeUp} onClick={() => navigate(`/reservations/${r.id}/checkout`)}>Pay {formatMoney(total)}</Button>
              <Button block variant="secondary" disabled={timeUp} onClick={() => setCancelling(true)}>Cancel hold</Button>
            </>
          ) : (
            <>
              <div className="total-row"><span>Total</span><strong>{formatMoney(total)}</strong></div>
              <dl className="facts facts-col">
                <div><dt>Status</dt><dd><ReservationBadge status={r.status} /></dd></div>
                <div><dt>Reserved</dt><dd>{formatDateTime(r.created_at)}</dd></div>
              </dl>
              <Link to="/deals" className="btn btn-secondary btn-block"><span><Icon name="arrow" size={16} /> Browse more deals</span></Link>
            </>
          )}
        </aside>
      </div>

      {cancelling && <CancelDialog reservation={r} onClose={() => setCancelling(false)} onCancelled={reload} />}
    </>
  );
}
