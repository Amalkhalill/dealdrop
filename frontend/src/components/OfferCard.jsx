import { useState } from 'react';
import { plural } from '../lib/format.js';
import { useOfferActions } from '../lib/useOfferActions.js';
import { useRouter } from '../lib/router.jsx';
import { Countdown } from './Countdown.jsx';
import { Button, ConfirmDialog, Icon } from './ui.jsx';

// "A unit is reserved for you": shown wherever a customer holds a waitlist offer
// (deal page, reservations list, reservation page). The countdown is the exclusive window.
// props: reservationId, expiresAt, dealTitle (optional), holdMinutes (optional), onChanged()
export function OfferCard({ reservationId, expiresAt, dealTitle, holdMinutes, onChanged, compact = false }) {
  const { navigate } = useRouter();
  const [confirming, setConfirming] = useState(false);
  const actions = useOfferActions({
    onDone: (kind) => {
      if (kind === 'accept') navigate(`/reservations/${reservationId}`);
      if (onChanged) onChanged();
    },
  });

  return (
    <div className={`offer-card ${compact ? 'offer-card-compact' : ''}`} role="status">
      <div className="offer-head">
        <span className="offer-icon"><Icon name="hourglass" size={20} /></span>
        <div>
          <strong>A unit is reserved for you</strong>
          <p>
            {dealTitle ? <>A unit of <em>{dealTitle}</em> was released and is held only for you.</> : 'A released unit is held only for you.'}
            {' '}Accept it before the timer ends, or it moves to the next customer in line.
          </p>
        </div>
      </div>
      <div className="offer-clock">
        <small>Time left to accept</small>
        <span className="offer-time"><Countdown to={expiresAt} onDone={() => setTimeout(() => onChanged && onChanged(), 1500)} /></span>
      </div>
      <div className="offer-actions">
        <Button icon="check" loading={actions.busy === 'accept'} disabled={actions.busy !== null}
          onClick={() => actions.accept(reservationId, holdMinutes ? plural(holdMinutes, 'minute') : 'the hold time')}>Accept unit</Button>
        <Button variant="secondary" disabled={actions.busy !== null} onClick={() => setConfirming(true)}>Decline</Button>
      </div>

      {confirming && (
        <ConfirmDialog title="Decline this offer?" danger busy={actions.busy === 'decline'} confirmLabel="Yes, decline" cancelLabel="Keep the offer"
          onCancel={() => setConfirming(false)}
          onConfirm={async () => { await actions.decline(reservationId); setConfirming(false); }}>
          <p>The unit goes to the next customer and you leave the waitlist. You can join again later, at the end of the line.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
