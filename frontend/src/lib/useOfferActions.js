import { useRef, useState } from 'react';
import { post, newIdempotencyKey } from './api.js';
import { friendlyError } from './messages.js';
import { useToast } from '../context/ToastContext.jsx';

// Accept / decline a waitlist offer. One Idempotency-Key per user action is kept until the request
// really got an answer, so a double-click or a network retry can never accept (or decline) twice.
export function useOfferActions({ onDone }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null); // 'accept' | 'decline' | null
  const keys = useRef({});

  async function run(kind, reservationId, okMessage) {
    const id = `${kind}-${reservationId}`;
    if (!keys.current[id]) keys.current[id] = newIdempotencyKey();
    setBusy(kind);
    try {
      const data = await post(`/reservations/${reservationId}/${kind}-offer`, undefined, { headers: { 'Idempotency-Key': keys.current[id] } });
      delete keys.current[id];
      toast.success(okMessage);
      if (onDone) onDone(kind, data);
      return true;
    } catch (err) {
      if (err.status !== 0) delete keys.current[id]; // the server answered: a new click is a new action
      toast.error(friendlyError(err));
      if (onDone) onDone(`${kind}-failed`, null); // refresh: the offer may have expired
      return false;
    } finally {
      setBusy(null);
    }
  }

  return {
    busy,
    accept: (reservationId, minutes) => run('accept', reservationId, `Offer accepted. Pay within ${minutes} to keep your unit.`),
    decline: (reservationId) => run('decline', reservationId, 'Offer declined. The unit goes to the next customer.'),
  };
}
