'use strict';

// Staff analytics: ONE statement = ONE consistent snapshot (the same idea as the reconciliation SQL).
//
//   $1 deal id or NULL          $2 manager id or NULL (a Deal Manager only sees their own deals)
//   $3 range start (inclusive)  $4 range end (exclusive), either may be NULL = open
//   $5 true  = deal LIST: keep only deals whose go_live_at is inside the range, and skip drafts
//        false = ONE deal: no filter on the deal itself
//
// Which date does each number use? (The UI shows the same list.)
//   deal list ........ deals.go_live_at
//   reservations ..... reservations.created_at       (conversion, expired-hold rate)
//   payments ......... payments.created_at           (payment attempt failure rate)
//   waitlist ......... waitlist_entries.created_at   (waitlist conversion)
//   time to sell out . NOT filtered: it is a fact about the deal, not about a period.
//
// "Hold" = a reservation that was ever ACTIVE_HOLD. A waitlist offer nobody accepted (OFFERED -> EXPIRED or
// CANCELLED) never was a hold, so it must not count as an "expired hold" or a "cancelled hold".
const ANALYTICS_SQL = `
  WITH scope AS (
    SELECT d.id, d.title, d.status, d.created_by, d.go_live_at, d.ends_at, d.starting_stock, d.total_stock,
           d.available_stock, d.held_stock, d.sold_stock
      FROM deals d
     WHERE ($1::int IS NULL OR d.id = $1::int)
       AND ($2::int IS NULL OR d.created_by = $2::int)
       AND ($5::boolean IS NOT TRUE OR (
             d.status <> 'DRAFT'
         AND ($3::timestamptz IS NULL OR d.go_live_at >= $3::timestamptz)
         AND ($4::timestamptz IS NULL OR d.go_live_at <  $4::timestamptz)))
  ),
  -- The first ledger entry after which no unit is available any more (starting stock + running sum = 0).
  sell_out AS (
    SELECT DISTINCT ON (x.deal_id) x.deal_id, x.created_at AS sold_out_at
      FROM (
        SELECT l.deal_id, l.id, l.created_at,
               s.starting_stock + SUM(l.delta_available) OVER (PARTITION BY l.deal_id ORDER BY l.id) AS available_after
          FROM ledger_entries l
          JOIN scope s ON s.id = l.deal_id
      ) x
     WHERE x.available_after = 0
     ORDER BY x.deal_id, x.id
  ),
  res AS (
    SELECT r.deal_id,
           COUNT(*) FILTER (WHERE r.status = 'CONFIRMED') AS confirmed,
           COUNT(*) FILTER (WHERE r.status = 'CANCELLED') AS cancelled,
           COUNT(*) FILTER (WHERE r.status = 'EXPIRED')   AS expired,
           COUNT(*) FILTER (WHERE r.status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING')) AS open_holds
      FROM reservations r
     WHERE r.deal_id IN (SELECT id FROM scope)
       AND ($3::timestamptz IS NULL OR r.created_at >= $3::timestamptz)
       AND ($4::timestamptz IS NULL OR r.created_at <  $4::timestamptz)
       AND EXISTS (SELECT 1 FROM reservation_events e WHERE e.reservation_id = r.id AND e.to_status = 'ACTIVE_HOLD')
     GROUP BY r.deal_id
  ),
  pay AS (
    SELECT r.deal_id,
           COUNT(*) FILTER (WHERE p.status = 'APPROVED')  AS approved,
           COUNT(*) FILTER (WHERE p.status = 'DECLINED')  AS declined,
           COUNT(*) FILTER (WHERE p.status = 'ABANDONED') AS abandoned,
           COUNT(*) FILTER (WHERE p.status = 'REFUNDED')  AS refunded,
           COUNT(*) FILTER (WHERE p.status = 'PENDING')   AS pending
      FROM payments p
      JOIN reservations r ON r.id = p.reservation_id
     WHERE r.deal_id IN (SELECT id FROM scope)
       AND ($3::timestamptz IS NULL OR p.created_at >= $3::timestamptz)
       AND ($4::timestamptz IS NULL OR p.created_at <  $4::timestamptz)
     GROUP BY r.deal_id
  ),
  wl AS (
    SELECT w.deal_id,
           COUNT(*) AS joined,
           COUNT(*) FILTER (WHERE w.status = 'ACCEPTED')  AS accepted,
           COUNT(*) FILTER (WHERE w.status = 'MISSED')    AS missed,
           COUNT(*) FILTER (WHERE w.status = 'CANCELLED') AS cancelled,
           COUNT(*) FILTER (WHERE w.status = 'CLOSED')    AS closed,
           COUNT(*) FILTER (WHERE w.status = 'WAITING')   AS waiting,
           COUNT(*) FILTER (WHERE w.status = 'OFFERED')   AS offered
      FROM waitlist_entries w
     WHERE w.deal_id IN (SELECT id FROM scope)
       AND ($3::timestamptz IS NULL OR w.created_at >= $3::timestamptz)
       AND ($4::timestamptz IS NULL OR w.created_at <  $4::timestamptz)
     GROUP BY w.deal_id
  )
  SELECT s.id, s.title, s.status, s.go_live_at, s.ends_at, s.starting_stock, s.total_stock,
         s.available_stock, s.held_stock, s.sold_stock,
         so.sold_out_at,
         -- (GREATEST ignores NULL in PostgreSQL, so a deal that never sold out needs the explicit CASE.)
         CASE WHEN so.sold_out_at IS NULL THEN NULL
              ELSE GREATEST(0, EXTRACT(EPOCH FROM (so.sold_out_at - s.go_live_at))) END AS sell_out_seconds,
         COALESCE(res.confirmed, 0)  AS res_confirmed,
         COALESCE(res.cancelled, 0)  AS res_cancelled,
         COALESCE(res.expired, 0)    AS res_expired,
         COALESCE(res.open_holds, 0) AS res_open,
         COALESCE(pay.approved, 0)   AS pay_approved,
         COALESCE(pay.declined, 0)   AS pay_declined,
         COALESCE(pay.abandoned, 0)  AS pay_abandoned,
         COALESCE(pay.refunded, 0)   AS pay_refunded,
         COALESCE(pay.pending, 0)    AS pay_pending,
         COALESCE(wl.joined, 0)      AS wl_joined,
         COALESCE(wl.accepted, 0)    AS wl_accepted,
         COALESCE(wl.missed, 0)      AS wl_missed,
         COALESCE(wl.cancelled, 0)   AS wl_cancelled,
         COALESCE(wl.closed, 0)      AS wl_closed,
         COALESCE(wl.waiting, 0)     AS wl_waiting,
         COALESCE(wl.offered, 0)     AS wl_offered
    FROM scope s
    LEFT JOIN sell_out so ON so.deal_id = s.id
    LEFT JOIN res ON res.deal_id = s.id
    LEFT JOIN pay ON pay.deal_id = s.id
    LEFT JOIN wl  ON wl.deal_id  = s.id
   ORDER BY s.go_live_at DESC, s.id DESC`;

module.exports = { ANALYTICS_SQL };
