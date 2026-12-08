'use strict';

// Pure maths for the staff analytics (no database here, so it is easy to test).
// SQL (sql/analytics.sql.js) counts; this file turns the counts into rates.
//
// A rate is a fraction between 0 and 1, or null when there is nothing to divide by.
// null means "no data" (the UI shows "-"), which is different from 0%.

const num = (value) => Number(value || 0);

function rate(part, whole) {
  const w = num(whole);
  if (w === 0) return null;
  return Math.round((num(part) / w) * 10000) / 10000;
}

// What each number is measured on. Sent with every response so the UI can label them.
const BASIS = {
  deals: 'Deals are listed by their go-live time.',
  time_to_sell_out: 'Not filtered by date: first moment no unit was left to reserve, minus the go-live time.',
  conversion: 'Holds created in the range (reservation date). Conversion = confirmed / (confirmed + cancelled + expired).',
  expired_hold_rate: 'Holds created in the range. Expired / (confirmed + cancelled + expired).',
  payment_failure_rate: 'Payment attempts created in the range (payment date). (declined + abandoned) / (approved + declined + abandoned + refunded). Pending attempts are not counted yet. A retry is a separate attempt.',
  waitlist_conversion: 'Waitlist entries joined in the range (join date). Accepted / (accepted + missed).',
};

function buildDealAnalytics(row) {
  const confirmed = num(row.res_confirmed);
  const cancelled = num(row.res_cancelled);
  const expired = num(row.res_expired);
  const finished = confirmed + cancelled + expired;

  const approved = num(row.pay_approved);
  const declined = num(row.pay_declined);
  const abandoned = num(row.pay_abandoned);
  const refunded = num(row.pay_refunded);
  const attempts = approved + declined + abandoned + refunded;

  const accepted = num(row.wl_accepted);
  const missed = num(row.wl_missed);

  return {
    deal: {
      id: row.id,
      title: row.title,
      status: row.status,
      go_live_at: row.go_live_at,
      ends_at: row.ends_at,
      starting_stock: num(row.starting_stock),
      total_stock: num(row.total_stock),
    },
    stock: { available: num(row.available_stock), held: num(row.held_stock), sold: num(row.sold_stock) },
    time_to_sell_out: {
      sold_out_at: row.sold_out_at || null,
      seconds: row.sell_out_seconds === null || row.sell_out_seconds === undefined ? null : Math.round(num(row.sell_out_seconds)),
    },
    reservations: {
      confirmed, cancelled, expired, open: num(row.res_open), finished,
      conversion_rate: rate(confirmed, finished),
      expired_rate: rate(expired, finished),
    },
    payments: {
      approved, declined, abandoned, refunded, pending: num(row.pay_pending), attempts,
      failure_rate: rate(declined + abandoned, attempts),
    },
    waitlist: {
      joined: num(row.wl_joined), accepted, missed,
      cancelled: num(row.wl_cancelled), closed: num(row.wl_closed),
      waiting: num(row.wl_waiting), offered: num(row.wl_offered),
      decided: accepted + missed,
      conversion_rate: rate(accepted, accepted + missed),
    },
  };
}

// Totals over several deals. Rates are recomputed from the summed COUNTS (never an average of rates,
// which would give a deal with 1 attempt the same weight as a deal with 1,000).
function summarize(deals) {
  const sum = (pick) => deals.reduce((total, d) => total + pick(d), 0);
  const confirmed = sum((d) => d.reservations.confirmed);
  const cancelled = sum((d) => d.reservations.cancelled);
  const expired = sum((d) => d.reservations.expired);
  const finished = confirmed + cancelled + expired;
  const approved = sum((d) => d.payments.approved);
  const declined = sum((d) => d.payments.declined);
  const abandoned = sum((d) => d.payments.abandoned);
  const refunded = sum((d) => d.payments.refunded);
  const attempts = approved + declined + abandoned + refunded;
  const accepted = sum((d) => d.waitlist.accepted);
  const missed = sum((d) => d.waitlist.missed);
  const soldOut = deals.filter((d) => d.time_to_sell_out.seconds !== null);
  const avgSeconds = soldOut.length === 0
    ? null
    : Math.round(soldOut.reduce((t, d) => t + d.time_to_sell_out.seconds, 0) / soldOut.length);

  return {
    deals: deals.length,
    sold_out_deals: soldOut.length,
    average_time_to_sell_out_seconds: avgSeconds,
    reservations: { confirmed, cancelled, expired, finished, conversion_rate: rate(confirmed, finished), expired_rate: rate(expired, finished) },
    payments: { approved, declined, abandoned, refunded, attempts, failure_rate: rate(declined + abandoned, attempts) },
    waitlist: { joined: sum((d) => d.waitlist.joined), accepted, missed, decided: accepted + missed, conversion_rate: rate(accepted, accepted + missed) },
  };
}

module.exports = { rate, buildDealAnalytics, summarize, BASIS };
