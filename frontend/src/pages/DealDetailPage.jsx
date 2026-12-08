import { useRef, useState } from 'react';
import { api, get, newIdempotencyKey } from '../lib/api.js';
import { useFetch } from '../lib/useFetch.js';
import { patchSingleDeal } from '../lib/dealLive.js';
import { discountPercent, formatDateTime, formatMoney, plural } from '../lib/format.js';
import { friendlyError } from '../lib/messages.js';
import { Link, useRouter } from '../lib/router.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Countdown, CountdownBoxes } from '../components/Countdown.jsx';
import { DealImage } from '../components/DealCard.jsx';
import { WaitlistPanel } from '../components/WaitlistPanel.jsx';
import { Alert, Button, DealBadge, EmptyState, Icon, LoadingBlock, ProgressBar } from '../components/ui.jsx';

const COUNTED = ['ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'OFFERED']; // what the per-customer limit counts

export function DealDetailPage({ id }) {
  const { user } = useAuth();
  const { navigate } = useRouter();
  const toast = useToast();
  const isCustomer = user.role === 'customer';

  const dealQ = useFetch(() => get(`/deals/${id}`), [id], { live: [`deal:${id}`], onEvent: (e) => patchSingleDeal(dealQ.patch)(e) });
  const mineQ = useFetch(() => get(`/reservations?deal_id=${id}&page_size=100`), [id], { live: [`user:reservation@${id}`], enabled: isCustomer });

  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef(null); // { qty, key }: the SAME key is re-sent if this click is retried

  if (dealQ.loading && !dealQ.data) return <LoadingBlock label="Loading deal" />;
  if (dealQ.error && !dealQ.data) {
    return dealQ.error.status === 404
      ? <EmptyState icon="tag" title="Deal not found" action={<Link to="/deals" className="btn btn-primary"><span>Back to deals</span></Link>}>It may have been removed.</EmptyState>
      : <Alert kind="error" title="Could not load this deal" action={<Button variant="secondary" size="sm" onClick={dealQ.reload}>Retry</Button>}>{friendlyError(dealQ.error)}</Alert>;
  }

  const deal = dealQ.data.deal;
  const mine = (mineQ.data && mineQ.data.data) || [];
  const counted = mine.filter((r) => COUNTED.includes(r.status)).reduce((sum, r) => sum + r.quantity, 0);
  const activeHold = mine.find((r) => r.status === 'ACTIVE_HOLD');
  const allowance = Math.max(0, deal.per_customer_limit - counted);
  const maxQty = Math.max(0, Math.min(allowance, deal.available_stock));
  const safeQty = Math.min(Math.max(1, qty), Math.max(1, maxQty));
  const off = discountPercent(deal.original_price, deal.deal_price);
  const sold = deal.total_stock - deal.available_stock;

  async function reserve() {
    setError('');
    if (!attempt.current || attempt.current.qty !== safeQty) attempt.current = { qty: safeQty, key: newIdempotencyKey() };
    setBusy(true);
    try {
      const { data } = await api('POST', `/deals/${deal.id}/reservations`, {
        body: { quantity: safeQty }, headers: { 'Idempotency-Key': attempt.current.key },
      });
      attempt.current = null;
      toast.success(`${plural(safeQty, 'unit')} reserved. Pay before the timer ends.`);
      navigate(`/reservations/${data.reservation.id}`);
    } catch (err) {
      // A network failure may or may not have reached the server: keep the key so a retry cannot double-reserve.
      if (err.status !== 0 && err.code !== 'IDEMPOTENCY_IN_PROGRESS') attempt.current = null;
      setError(friendlyError(err));
      dealQ.reload();
      mineQ.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="breadcrumb"><Link to="/deals">← All deals</Link></div>
      <div className="detail-layout">
        <section>
          <div className="detail-media">
            <DealImage deal={deal} />
            <div className="deal-media-top"><DealBadge status={deal.status} />{off > 0 && <span className="discount">-{off}%</span>}</div>
          </div>
          <h1 className="detail-title">{deal.title}</h1>
          <p className="detail-desc">{deal.description || 'No description provided.'}</p>
          <dl className="facts">
            <div><dt><Icon name="clock" size={16} /> Goes live</dt><dd>{formatDateTime(deal.go_live_at)}</dd></div>
            <div><dt><Icon name="clock" size={16} /> Ends</dt><dd>{formatDateTime(deal.ends_at)}</dd></div>
            <div><dt><Icon name="user" size={16} /> Limit</dt><dd>{plural(deal.per_customer_limit, 'unit')} per customer</dd></div>
            <div><dt><Icon name="lock" size={16} /> Hold time</dt><dd>{plural(deal.hold_minutes, 'minute')} to pay</dd></div>
          </dl>
        </section>

        <aside className="card buy-panel">
          <div className="price-row price-row-lg">
            <span className="price">{formatMoney(deal.deal_price)}</span>
            <span className="price-old">{formatMoney(deal.original_price)}</span>
            {off > 0 && <span className="save">Save {formatMoney(deal.original_price - deal.deal_price)}</span>}
          </div>

          {(deal.status === 'LIVE' || deal.status === 'SOLD_OUT') && (
            <div className="deal-stock">
              <ProgressBar value={sold} max={deal.total_stock} tone={deal.available_stock <= Math.max(2, deal.total_stock * 0.15) ? 'danger' : 'brand'} />
              <small><strong>{deal.available_stock}</strong> of {deal.total_stock} left</small>
            </div>
          )}

          {error && <Alert kind="error">{error}</Alert>}

          {!isCustomer && <Alert kind="info" title="Staff account">Only customer accounts can reserve. Use a customer login to try the reservation flow.</Alert>}

          {isCustomer && activeHold && (
            <Alert kind="info" title={`You are holding ${plural(activeHold.quantity, 'unit')}`}
              action={<Link to={`/reservations/${activeHold.id}`} className="btn btn-primary btn-sm"><span>Pay now</span></Link>}>
              Time left: <Countdown to={activeHold.expires_at} onDone={() => { mineQ.reload(); dealQ.reload(); }} />
            </Alert>
          )}

          {deal.status === 'SCHEDULED' && (
            <>
              <p className="muted">This deal goes live in</p>
              <CountdownBoxes to={deal.go_live_at} onDone={() => setTimeout(dealQ.reload, 1500)} />
              <Button block size="lg" disabled>Not live yet</Button>
            </>
          )}

          {deal.status === 'LIVE' && isCustomer && allowance === 0 && (
            <Alert kind="warning" title="Limit reached">
              You already have {plural(counted, 'unit')} of this deal (limit {deal.per_customer_limit}). <Link to="/reservations">View my reservations</Link>
            </Alert>
          )}

          {deal.status === 'LIVE' && isCustomer && allowance > 0 && (
            <>
              <div className="stepper-row">
                <span id="qty-label">Quantity</span>
                <div className="stepper" role="group" aria-labelledby="qty-label">
                  <button type="button" onClick={() => setQty(Math.max(1, safeQty - 1))} disabled={busy || safeQty <= 1} aria-label="Fewer">−</button>
                  <output aria-live="polite">{safeQty}</output>
                  <button type="button" onClick={() => setQty(Math.min(maxQty, safeQty + 1))} disabled={busy || safeQty >= maxQty} aria-label="More">+</button>
                </div>
              </div>
              <div className="total-row"><span>Total</span><strong>{formatMoney(deal.deal_price * safeQty)}</strong></div>
              <Button block size="lg" icon="bolt" loading={busy} onClick={reserve} disabled={maxQty < 1}>
                {busy ? 'Reserving…' : `Reserve ${plural(safeQty, 'unit')}`}
              </Button>
              <small className="hint">
                Your units are held for {plural(deal.hold_minutes, 'minute')} while you pay.
                {counted > 0 && ` You already have ${counted}; you can add ${allowance} more.`}
              </small>
            </>
          )}

          {deal.status === 'SOLD_OUT' && isCustomer && counted < deal.per_customer_limit && (
            <WaitlistPanel deal={deal} onChanged={() => { dealQ.reload(); mineQ.reload(); }} />
          )}
          {deal.status === 'SOLD_OUT' && isCustomer && counted >= deal.per_customer_limit && (
            <Alert kind="warning" title="Sold out">
              Every unit is reserved, and you already have {plural(counted, 'unit')} of this deal (limit {deal.per_customer_limit}). <Link to="/reservations">View my reservations</Link>
            </Alert>
          )}
          {deal.status === 'SOLD_OUT' && !isCustomer && (
            <Alert kind="warning" title="Sold out">Every unit is reserved. Customers can join the waitlist.</Alert>
          )}
          {deal.status === 'ENDED' && <Alert kind="info" title="This deal has ended">It ended on {formatDateTime(deal.ends_at)}. <Link to="/deals">See live deals</Link></Alert>}
        </aside>
      </div>
    </>
  );
}
