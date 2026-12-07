import { useState } from 'react';
import { post } from '../lib/api.js';
import { plural } from '../lib/format.js';
import { friendlyError } from '../lib/messages.js';
import { useToast } from '../context/ToastContext.jsx';
import { ConfirmDialog } from './ui.jsx';

// "Cancel this hold?" Used by the reservations list and the reservation page.
export function CancelDialog({ reservation, onClose, onCancelled }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await post(`/reservations/${reservation.id}/cancel`);
      toast.success('Hold cancelled. The units went back to stock.');
      onCancelled();
    } catch (err) {
      toast.error(friendlyError(err));
      onCancelled(); // the state may have changed (e.g. it expired): refresh either way
    } finally {
      setBusy(false);
      onClose();
    }
  }

  return (
    <ConfirmDialog title="Cancel this hold?" danger busy={busy} confirmLabel="Yes, cancel hold" cancelLabel="Keep my hold"
      onConfirm={confirm} onCancel={onClose}>
      <p>
        You will give up {plural(reservation.quantity, 'unit')} of <strong>{reservation.deal.title}</strong>.
        They go straight back to stock and someone else can reserve them.
      </p>
    </ConfirmDialog>
  );
}
