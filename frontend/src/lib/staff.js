// Small helpers shared by the staff screens.

// Same rule as the server's policy: an Admin manages every deal, a Deal Manager only their own.
// This only decides which buttons to SHOW. The API checks again on every request.
export function canManageDeal(user, deal) {
  return user.role === 'admin' || (user.role === 'deal_manager' && deal.created_by === user.id);
}

export const isEditableStatus = (status) => status === 'DRAFT' || status === 'SCHEDULED';

// <input type="datetime-local"> works with "2026-12-31T20:00" in the browser's own time zone.
const pad = (n) => String(n).padStart(2, '0');
export function toLocalInput(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (value) => new Date(value).toISOString();

export const deltaClass = (n) => (Number(n) > 0 ? 'delta-up' : Number(n) < 0 ? 'delta-down' : 'delta-zero');
export const signed = (n) => (Number(n) > 0 ? `+${n}` : String(n));

export const ENTRY_TYPES = ['reserve', 'release', 'expire', 'confirm'];
export const DEAL_STATUSES = ['DRAFT', 'SCHEDULED', 'LIVE', 'SOLD_OUT', 'ENDED'];
export const RESERVATION_STATUSES = ['ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED'];
export const ROLE_LABEL = { admin: 'Admin', deal_manager: 'Deal manager', customer: 'Customer' };

// Turns the server's "check" names into sentences.
export const CHECK_LABEL = {
  available_vs_ledger: 'Available stock vs ledger',
  held_vs_ledger: 'Held stock vs ledger',
  sold_vs_ledger: 'Sold stock vs ledger',
  held_vs_reservations: 'Held stock vs active reservations',
  sold_vs_reservations: 'Sold stock vs confirmed reservations',
  available_plus_held_plus_sold_equals_total: 'Available + held + sold = total',
  no_negative_counter: 'No negative counter',
};
