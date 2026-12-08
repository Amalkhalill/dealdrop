import { useRef, useState } from 'react';
import { api, get, newIdempotencyKey, post } from '../lib/api.js';
import { useFetch } from '../lib/useFetch.js';
import { plural } from '../lib/format.js';
import { friendlyError } from '../lib/messages.js';
import { useToast } from '../context/ToastContext.jsx';
import { Alert, Button, Icon } from './ui.jsx';
import { OfferCard } from './OfferCard.jsx';

// The waitlist part of a SOLD_OUT deal page (customers only): join, see the place in line, leave,
// and answer an offer. `deal` is the deal row from the page; `onChanged` refreshes the page.
export function WaitlistPanel({ deal, onChanged }) {
  const toast = useToast();
  const waitQ = useFetch(() => get(`/deals/${deal.id}/waitlist`), [deal.id], { live: [`user:waitlist@${deal.id}`, `user:reservation@${deal.id}`] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const keys = useRef({});

  const entry = waitQ.data ? waitQ.data.entry : null;
  const queue = waitQ.data ? waitQ.data.queue_length : 0;

  function refresh() { waitQ.reload(); if (onChanged) onChanged(); }

  async function act(kind) {
    setError('');
    if (!keys.current[kind]) keys.current[kind] = newIdempotencyKey();
    setBusy(true);
    try {
      if (kind === 'join') {
        const data = await post(`/deals/${deal.id}/waitlist`, undefined, { headers: { 'Idempotency-Key': keys.current[kind] } });
        toast.success(`You are #${data.entry.position} in line. We will tell you when a unit is yours.`);
      } else {
        await api('DELETE', `/deals/${deal.id}/waitlist`, { headers: { 'Idempotency-Key': keys.current[kind] } });
        toast.info('You left the waitlist.');
      }
      delete keys.current[kind];
    } catch (err) {
      if (err.status !== 0) delete keys.current[kind];
      setError(friendlyError(err));
    } finally {
      setBusy(false);
      refresh();
    }
  }

  if (waitQ.loading && !waitQ.data) return <p className="muted">Checking the waitlist…</p>;

  if (entry && entry.status === 'OFFERED') {
    return (
      <OfferCard reservationId={entry.offer_reservation_id} expiresAt={entry.offer_expires_at} dealTitle={deal.title}
        holdMinutes={deal.hold_minutes} onChanged={refresh} />
    );
  }

  if (entry && entry.status === 'WAITING') {
    return (
      <div className="waitlist-box">
        {error && <Alert kind="error">{error}</Alert>}
        <div className="waitlist-place">
          <span className="waitlist-rank">#{entry.position}</span>
          <div>
            <strong>You are on the waitlist</strong>
            <small className="muted">{plural(queue, 'customer')} waiting in total. Keep this page or your notifications open.</small>
          </div>
        </div>
        <p className="hint">When a unit is released, the first customer in line gets it for a few minutes before it moves on.</p>
        <Button block variant="secondary" loading={busy} onClick={() => act('leave')}>Leave the waitlist</Button>
      </div>
    );
  }

  return (
    <div className="waitlist-box">
      {error && <Alert kind="error">{error}</Alert>}
      <Alert kind="warning" title="Sold out">
        Every unit is reserved right now. Join the waitlist: if someone cancels or runs out of time, the unit is offered to you first (first come, first served).
      </Alert>
      <Button block size="lg" icon="clock" loading={busy} onClick={() => act('join')}>Join the waitlist</Button>
      <small className="hint"><Icon name="info" size={14} /> {queue > 0 ? `${plural(queue, 'customer')} already waiting. ` : 'Nobody is waiting yet. '}One waitlist spot = one unit.</small>
    </div>
  );
}
