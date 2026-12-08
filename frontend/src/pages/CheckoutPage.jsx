import { useEffect, useRef, useState } from 'react';
import { api, get, newIdempotencyKey } from '../lib/api.js';
import { useFetch } from '../lib/useFetch.js';
import { formatCard, formatMoney, plural } from '../lib/format.js';
import { friendlyError, paymentReason } from '../lib/messages.js';
import { msUntil, useNow } from '../lib/clock.js';
import { Link, useRouter } from '../lib/router.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Countdown, HoldBar } from '../components/Countdown.jsx';
import { DealImage } from '../components/DealCard.jsx';
import { Alert, Button, EmptyState, Field, Icon, LoadingBlock, Spinner } from '../components/ui.jsx';

// The four test cards of the mock payment provider.
const TEST_CARDS = [
  { label: 'Approved', number: '4242 4242 4242 4242', hint: 'Payment succeeds' },
  { label: 'Declined', number: '4000 0000 0000 0002', hint: 'Insufficient funds' },
  { label: 'No response', number: '4000 0000 0000 0119', hint: 'Silent for 15 s, then approved' },
  { label: 'Invalid', number: '1234 5678 9012 3456', hint: 'Rejected as an invalid card' },
];

export function CheckoutPage({ id }) {
  const { navigate } = useRouter();
  const toast = useToast();
  const now = useNow();
  const [card, setCard] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null); // { kind, title, text }
  const [waiting, setWaiting] = useState(false); // the provider has not answered: we poll
  const attempt = useRef(null); // { last4, key }: the SAME key is re-sent when this attempt is retried

  const q = useFetch(() => get(`/reservations/${id}`), [id], { live: ['user:reservation'], fallbackInterval: waiting ? 3000 : 30000 });
  const status = q.data ? q.data.reservation.status : null;

  // While waiting for the provider: when the reservation leaves PAYMENT_PENDING, tell the customer what happened.
  useEffect(() => {
    if (!waiting || !q.data) return;
    const r = q.data.reservation;
    if (r.status === 'PAYMENT_PENDING') return;
    setWaiting(false);
    attempt.current = null;
    if (r.status === 'CONFIRMED') {
      toast.success('Payment approved. Your order is confirmed.');
      navigate(`/reservations/${id}`, { replace: true });
    } else if (r.status === 'ACTIVE_HOLD') {
      const last = r.payments[r.payments.length - 1];
      setNotice({ kind: 'error', title: 'Payment declined', text: `Your card was declined: ${paymentReason(last && last.failure_reason)}. Your hold is still active, so you can try another card.` });
    }
  }, [waiting, q.data, id, navigate, toast]);

  if (q.loading && !q.data) return <LoadingBlock label="Loading checkout" />;
  if (q.error && !q.data) {
    return q.error.status === 404
      ? <EmptyState icon="box" title="Reservation not found" action={<Link to="/reservations" className="btn btn-primary"><span>My reservations</span></Link>}>It does not exist or does not belong to you.</EmptyState>
      : <Alert kind="error" title="Could not load checkout" action={<Button variant="secondary" size="sm" onClick={q.reload}>Retry</Button>}>{friendlyError(q.error)}</Alert>;
  }

  const r = q.data.reservation;
  const total = Number(r.deal.deal_price) * r.quantity;
  const timeUp = r.status === 'ACTIVE_HOLD' && msUntil(r.expires_at, now) <= 0;
  const digits = card.replace(/\D/g, '');

  async function pay(e) {
    e.preventDefault();
    setNotice(null);
    if (digits.length < 12 || digits.length > 19) {
      setNotice({ kind: 'error', text: 'Enter a card number with 12 to 19 digits, or pick a test card below.' });
      return;
    }
    const last4 = digits.slice(-4);
    if (!attempt.current || attempt.current.last4 !== last4) attempt.current = { last4, key: newIdempotencyKey() };

    setBusy(true);
    try {
      const res = await api('POST', `/reservations/${id}/pay`, { body: { card_number: card }, headers: { 'Idempotency-Key': attempt.current.key } });
      if (res.status === 200) {
        attempt.current = null;
        toast.success('Payment approved. Your order is confirmed.');
        navigate(`/reservations/${id}`, { replace: true });
      } else {
        setWaiting(true); // 202: the provider has not answered; the units stay held
        q.reload();
      }
    } catch (err) {
      if (err.status === 402) {
        attempt.current = null; // a definitive answer: the next try is a NEW attempt with a new key
        const reason = paymentReason(err.body && err.body.payment && err.body.payment.failure_reason);
        const expired = err.body && err.body.reservation && err.body.reservation.status === 'EXPIRED';
        setNotice({
          kind: 'error',
          title: 'Payment declined',
          text: expired
            ? `Your card was declined (${reason}) and your hold has run out, so the units went back to stock.`
            : `Your card was declined: ${reason}. Your hold is still active, so you can try another card.`,
        });
      } else if (err.status === 0) {
        // Unknown whether the request arrived. The key is kept: pressing Pay again can never charge twice.
        setNotice({ kind: 'warning', title: 'Connection problem', text: 'We could not confirm whether your payment went through. Press Pay again: you will not be charged twice.' });
      } else {
        if (err.code !== 'IDEMPOTENCY_IN_PROGRESS') attempt.current = null;
        setNotice({ kind: 'error', text: friendlyError(err) });
      }
      q.reload();
    } finally {
      setBusy(false);
    }
  }

  // ---- states other than "enter your card" ------------------------------------------------
  let body;
  if (r.status === 'CONFIRMED') {
    body = (
      <Alert kind="success" title="Payment complete" action={<Link to={`/reservations/${r.id}`} className="btn btn-primary btn-sm"><span>View order</span></Link>}>
        Your order for {plural(r.quantity, 'unit')} is confirmed.
      </Alert>
    );
  } else if (r.status === 'PAYMENT_PENDING' || waiting) {
    body = (
      <div className="card pay-wait">
        <Spinner label="Waiting for the payment provider" />
        <h2>Confirming your payment…</h2>
        <p className="muted">The payment provider is slow to answer. Your units stay reserved and you will <strong>not</strong> be charged twice. This page updates by itself, and you can safely leave it: see the result under My reservations.</p>
        <Link to={`/reservations/${r.id}`} className="btn btn-secondary"><span>Go to my reservation</span></Link>
      </div>
    );
  } else if (r.status === 'CANCELLED' || r.status === 'EXPIRED') {
    body = (
      <Alert kind="warning" title={r.status === 'EXPIRED' ? 'Your hold expired' : 'This hold was cancelled'}
        action={<Link to={`/deals/${r.deal.id}`} className="btn btn-secondary btn-sm"><span>View deal</span></Link>}>
        {r.status === 'EXPIRED' ? 'The time to pay ran out and the units went back to stock.' : 'The units went back to stock.'}
      </Alert>
    );
  } else {
    body = (
      <form className="card checkout-form" onSubmit={pay} noValidate>
        <div className="mock-banner"><Icon name="lock" size={16} /> Mock checkout: no real money moves. Use a test card.</div>
        {notice && <Alert kind={notice.kind} title={notice.title}>{notice.text}</Alert>}
        <Field label="Card number" htmlFor="card" hint="Only the last 4 digits are ever stored.">
          <input id="card" className="input input-card" inputMode="numeric" autoComplete="off" placeholder="1234 5678 9012 3456"
            value={card} onChange={(e) => setCard(formatCard(e.target.value))} disabled={busy || timeUp} />
        </Field>
        <div className="test-cards">
          <small>Test cards</small>
          <div className="demo-buttons">
            {TEST_CARDS.map((t) => (
              <button key={t.label} type="button" className="chip" title={t.hint} disabled={busy || timeUp} onClick={() => setCard(t.number)}>{t.label}</button>
            ))}
          </div>
        </div>
        <Button type="submit" block size="lg" icon="lock" loading={busy} disabled={timeUp}>
          {busy ? 'Contacting payment provider…' : timeUp ? 'Hold expired' : `Pay ${formatMoney(total)}`}
        </Button>
        {busy && <small className="hint">Some payments take a few seconds. Please do not close this page.</small>}
      </form>
    );
  }

  return (
    <>
      <div className="breadcrumb"><Link to={`/reservations/${r.id}`}>← Reservation #{r.id}</Link></div>
      <div className="detail-layout detail-layout-res">
        <section>
          <h1 className="detail-title">Checkout</h1>
          {body}
        </section>
        <aside className="card buy-panel">
          <div className="summary-item">
            <div className="summary-thumb"><DealImage deal={r.deal} /></div>
            <div><strong>{r.deal.title}</strong><div className="muted">{plural(r.quantity, 'unit')} × {formatMoney(r.deal.deal_price)}</div></div>
          </div>
          <div className="total-row"><span>Total</span><strong>{formatMoney(total)}</strong></div>
          {r.status === 'ACTIVE_HOLD' && (
            <div className="hold-clock">
              <small className="muted">Hold time left</small>
              <div className="hold-time">{timeUp ? '00:00' : <Countdown to={r.expires_at} onDone={() => setTimeout(q.reload, 1500)} />}</div>
              <HoldBar from={r.created_at} to={r.expires_at} />
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
