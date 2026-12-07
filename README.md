# DealDrop

Flash-deal reservation platform: limited stock goes live at an exact time, customers reserve
(a timed hold), pay through a mock checkout, and the system never sells more units than exist.

> This README grows with every batch. Final setup, load-script and architecture sections are
> completed in the last batch. This version documents what exists today and, most importantly,
> the **decisions and trade-offs** that differ from or refine the Day 1 design document.

## Services (docker compose up)

| Service | Port | What it does |
|---|---|---|
| frontend | 5173 | React + Vite UI |
| api | 4000 | Express API, Swagger UI at `/docs`, health at `/health` |
| worker | 4100 (health) | BullMQ worker: deal transitions, hold expiry, payment reconciliation |
| payment-mock | 5000 | Independent mock payment provider with its own SQLite file |
| postgres | 5432 | Source of truth for all business data |
| redis | 6379 | BullMQ schedules and login rate-limit counters only |

## Running the tests

```powershell
docker compose exec api npm test                 # API + worker logic against real PostgreSQL, Redis and the real payment mock
docker compose exec payment-mock npm test        # the payment mock's own tests
```

## Decisions and trade-offs (read this before the code)

### 1. Live deal stock is immutable (supersedes one line of the design document)
Once a deal is LIVE, nobody (Admin or Deal Manager) can change its stock: the API answers
`409 INVALID_STATE`. Consequently there is no "admin adjustment" ledger entry.
The design document said a reduction that brings available stock to 0 makes the deal Sold out;
that line is **superseded**. `SOLD_OUT -> LIVE` still happens, but only automatically, when units
come back to stock through cancel or expiry.
*Trade-off:* staff cannot fix a stock typo on a live deal. We chose a rule that is trivial to
prove correct (the starting stock never changes, so the ledger always reconciles) over flexibility.

### 2. A timeout is not a decline, and stock is never released on a guess
* Timeout / mock down / 5xx / "still pending" = **unknown outcome**. The payment stays `PENDING`,
  the reservation `PAYMENT_PENDING`, the units stay held and the API answers **202**.
* The worker's reconciliation job (every 5 s) asks the mock what happened. If the mock is
  unreachable, **nothing changes**: it retries with exponential backoff (5, 10, 20, 40, then 60 s)
  and writes warning logs.
* A `PAYMENT_PENDING` reservation is never touched by the hold-expiry sweep.
* **`PAYMENT_MAX_WAIT` (default 30 min) is a last resort, and it does not mean "release after
  30 minutes".** After it, the worker asks the mock to **cancel** the charge. Only if the mock
  *confirms* the cancellation does the payment become `ABANDONED` and the units return to stock.
  If the mock says "approved" instead, the reservation is confirmed. If the mock cannot be reached,
  the units stay held, the warning log says that manual reconciliation may be needed, and the
  worker keeps trying.
* **Late approval:** if a charge is approved after its units were released, the worker refunds
  it (`POST /charges/:key/refund`, idempotent) and marks the payment `REFUNDED`. Stock is untouched.
* A charge the mock has never seen (the API crashed before sending) is declined as `not_submitted`
  only after a 60 s grace period.
* *Trade-off:* in the worst case (mock permanently down) units can stay held indefinitely. We
  prefer that visible, recoverable situation to a silent double sale or a customer charged for
  units that were given to someone else.
* *Extension of the mock beyond the brief:* `POST /charges/:key/cancel` and a `cancelled` status.
  Without them the worker could not obtain a *confirmed* "this charge can never succeed".

### 3. Two short transactions around the payment call
Pay = transaction A (idempotency row, reservation row lock, ownership + `ACTIVE_HOLD` + clock check,
payment row, reservation -> `PAYMENT_PENDING`), then the HTTP call to the mock with **no transaction
and no lock open**, then transaction B (the shared result function). The API and the worker both
call the same `applyChargeResult`; it locks reservation -> payment -> deal, re-reads the state,
and does nothing if the payment is already resolved. A slow mock can therefore never block anybody's
reservation or the expiry sweep.

### 4. Payment versus expiry: one clear answer
Both pay and expiry lock the same reservation row, and the clock is PostgreSQL's `clock_timestamp()`.
* Pay locks first and the hold is still valid -> payment starts; expiry cannot touch a
  `PAYMENT_PENDING` reservation.
* Expiry locks first -> the reservation is `EXPIRED`; pay answers `409 HOLD_EXPIRED`.
* A payment that **started** in time may be approved later and still confirms the reservation
  (the customer was charged for a hold that was valid when they clicked Pay).
* A decline arriving before `expires_at` returns the reservation to `ACTIVE_HOLD`; a decline
  arriving after it expires the reservation and releases the units (ledger entry `expire`).

### 5. Other deliberate choices
* The amount is computed by the server (deal price x quantity). The client never sends it, and the
  mock's amount is compared with it before confirming.
* After a definitive decline the customer needs a **new** Idempotency-Key for the next attempt
  (the same key replays the stored decline). The charge key at the mock is
  `<reservationId>:<Idempotency-Key>`.
* The idempotency hash of a pay request contains only the **last 4 digits** of the card; the full
  number is never stored, hashed or logged (log redaction also covers `card_number`).
* `RANDOM` payment mode (for the load script) works only when enabled on **both** the mock
  (`MOCK_RANDOM_MODE`) and the API (`API_ALLOW_RANDOM_PAYMENTS`); both default to off.
* Redis holds only BullMQ schedules and login rate-limit counters. Every worker sweep reads its
  work from PostgreSQL, so losing Redis loses no business data, and the worker re-registers its
  schedules at every start.

## Known limitations (so far)
* The permanently-unreachable-mock case needs a human (see decision 2).
* The payment-mock is a test double: no authentication, no real card validation (Luhn is not checked).
