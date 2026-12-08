// Turns an API error into a message a customer understands. The server's own message is the fallback.
export function friendlyError(err) {
  if (!err) return 'Something went wrong. Please try again.';
  const d = Array.isArray(err.details) && err.details[0] ? err.details[0] : {};
  switch (err.code) {
    case 'SOLD_OUT': return 'Sold out. Every unit has been reserved. If someone\'s hold expires, units can return, so keep this page open.';
    case 'INSUFFICIENT_STOCK': return `Only ${d.available ?? 'a few'} unit(s) left. Try a smaller quantity.`;
    case 'LIMIT_REACHED': return `Limit reached. You can hold at most ${d.limit ?? 'the allowed number of'} unit(s) of this deal${d.already_reserved ? ` (you already have ${d.already_reserved})` : ''}.`;
    case 'DEAL_NOT_LIVE': return 'This deal is not live right now.';
    case 'STOCK_AVAILABLE': return 'Units are available again. Reserve one instead of waiting.';
    case 'ALREADY_WAITLISTED': return 'You are already on the waitlist for this deal.';
    case 'OFFER_EXPIRED': return 'This offer ran out of time. The unit went to the next customer in line. You can join the waitlist again.';
    case 'INVALID_STATE': return 'This changed in the meantime. The page has been refreshed.';
    case 'HOLD_EXPIRED': return 'Your hold has expired and the units went back to stock.';
    case 'IDEMPOTENCY_IN_PROGRESS': return 'This request is still being processed. Please wait a moment.';
    case 'IDEMPOTENCY_CONFLICT': return 'This request clashed with an earlier one. Please try again.';
    case 'INVALID_CREDENTIALS': return 'Wrong email or password.';
    case 'ACCOUNT_DEACTIVATED': return 'This account has been deactivated. Contact an administrator.';
    case 'EMAIL_TAKEN': return 'An account with this email already exists. Try logging in instead.';
    case 'RATE_LIMITED': return `Too many attempts. Please wait ${err.retryAfter ? `${err.retryAfter} seconds` : 'a minute'} and try again.`;
    case 'UNAUTHENTICATED': return 'Your session ended. Please log in again.';
    case 'FORBIDDEN': return 'You do not have permission to do that.';
    case 'NOT_FOUND': return 'We could not find that. It may have been removed.';
    case 'NETWORK_ERROR': return err.message;
    default: return err.message || 'Something went wrong. Please try again.';
  }
}

// Why a payment failed, in plain words.
export function paymentReason(reason) {
  switch (reason) {
    case 'insufficient_funds': return 'insufficient funds';
    case 'invalid_card': return 'the card number is not valid';
    case 'random_decline': return 'the card issuer declined it';
    case 'not_submitted': return 'the payment never reached the provider';
    case 'abandoned_after_max_wait': return 'the payment could not be completed in time';
    case 'approved_after_release': return 'it was approved after the units were released, so it was refunded';
    default: return reason ? String(reason).replace(/_/g, ' ') : 'declined';
  }
}
