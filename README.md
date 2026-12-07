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

## The worker (background jobs)

The worker is a separate Node.js process (same `backend/` code, different command). It runs three
repeating BullMQ jobs. Each one is a **sweep over database state**: it asks PostgreSQL "what is due
right now?" and does it. Nothing is remembered in memory or Redis.

| Job | Every | What it does |
|---|---|---|
| `deal-transitions` | 1 s | SCHEDULED -> LIVE at go-live time, LIVE/SOLD_OUT -> ENDED at end time |
| `hold-expiry` | 5 s | ACTIVE_HOLD past `expires_at` -> EXPIRED, units back to stock |
| `payment-reconcile` | 5 s | asks the payment provider about every PENDING payment and finishes it |

How it survives problems:

* **Worker crash / stopped worker:** work that became due meanwhile is still in PostgreSQL, so the
  first sweep after the restart does it. A job that dies mid-way was inside a database transaction,
  which PostgreSQL rolls back, so nothing is half-done. BullMQ also notices a job that stopped
  reporting (30 s lock, checked every 15 s) and runs it again.
* **Redis loses its data:** at every start the worker re-creates its three schedules with
  `upsertJobScheduler` (idempotent). No business data lives in Redis.
* **A sweep throws** (database restarting ...): BullMQ retries it up to 5 times, waiting 1, 2, 4, 8 s.
* **Two workers at once:** `FOR UPDATE SKIP LOCKED` hands each expired hold / due payment to exactly
  one of them, and every operation re-checks the state inside its transaction, so units are never
  released twice and a reservation is never confirmed twice.
* **Payment polling never holds a lock while talking to the provider:** a worker first claims a
  payment (a short transaction that gives it a 30 s *lease*), then calls the provider with no
  transaction open, then applies the result in a second short transaction. If the worker dies in
  between, the lease runs out by itself and the payment is checked again.

### Crash drill you can do by hand (PowerShell)

```powershell
docker compose stop worker                      # the "crash"
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
Invoke-RestMethod -Method Post -Uri http://localhost:4000/auth/login -ContentType 'application/json' -Body '{"email":"customer01@dealdrop.test","password":"Customer@12345"}' -WebSession $s | Out-Null
$deal = (Invoke-RestMethod -Uri 'http://localhost:4000/deals?status=LIVE' -WebSession $s).data[0]
$r = Invoke-RestMethod -Method Post -Uri "http://localhost:4000/deals/$($deal.id)/reservations" -ContentType 'application/json' -Headers @{'Idempotency-Key'=[guid]::NewGuid().ToString()} -Body '{"quantity":1}' -WebSession $s
$id = $r.reservation.id
docker compose exec postgres psql -U dealdrop -d dealdrop -c "UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = $id"
Start-Sleep 12
docker compose exec postgres psql -U dealdrop -d dealdrop -c "SELECT id, status FROM reservations WHERE id = $id"   # still ACTIVE_HOLD: nobody is sweeping
docker compose start worker                     # the restart
Start-Sleep 20
docker compose exec postgres psql -U dealdrop -d dealdrop -c "SELECT id, status FROM reservations WHERE id = $id"   # EXPIRED
docker compose exec postgres psql -U dealdrop -d dealdrop -c "SELECT entry_type FROM ledger_entries WHERE reservation_id = $id ORDER BY id"   # reserve, expire (once)
```

## Known limitations (so far)
* The permanently-unreachable-mock case needs a human (see decision 2).
* The payment-mock is a test double: no authentication, no real card validation (Luhn is not checked).

## Frontend (customer UI)

React + Vite, no UI or router library. Open http://localhost:5173.

- The browser calls `/api/...` on its own origin. The Vite server proxies it to the API (`VITE_API_PROXY_TARGET`), so the HttpOnly session cookie is first-party.
- Countdowns use the API's `server_time`, not the browser clock, so a wrong laptop clock cannot show a wrong hold timer.
- Every Reserve/Pay click carries an `Idempotency-Key`. The same key is re-sent only after a network error; a definitive answer creates a fresh key.
- A `202` from Pay shows "Confirming your payment" and polls the reservation. It is never shown as a failure.
- Frontend route guards only choose what to display. The API enforces all permissions.
- Staff screens live under `/staff` (see below).

### Staff area

| Screen | Admin | Deal manager |
|---|---|---|
| Dashboard (deal counts by status, reconciliation status) | all deals | own scope |
| Deals list, filters, search | all | all non-draft deals plus own drafts; "Only my deals" is on by default |
| Create / edit / schedule / move to draft / end a deal | any deal | own deals only |
| Deal detail: stock counters, ledger, reservations | any deal | own deals only (other deals are view-only) |
| Reservations | all | on own deals |
| Reconciliation report | all deals | own deals |
| Users: add staff, change role, deactivate / reactivate | yes | no (Admins-only page) |

Edit is offered only while a deal is Draft or Upcoming, because live stock is immutable (see decisions above). Buttons are hidden or disabled by role, ownership and state, but the API enforces every rule again and the UI shows the server's message if it refuses.


## Load test (1,000 customers vs a 50-unit deal)

```powershell
docker compose up -d --build api
docker compose exec api node scripts/loadgen.js
```

It takes about 2 to 3 minutes. What happens:

1. Creates 1,000 customer accounts (`load-0001@loadtest.dealdrop.test` and so on) and their sessions directly in the database. This is set-up only; everything after it uses the real HTTP API.
2. As Admin, creates a 50-unit deal (limit 2 per customer, 1-minute hold), schedules it, and waits for the **worker** to turn it Live at go-live. A few customers knock early and must be refused with `DEAL_NOT_LIVE`.
3. All 1,000 customers reserve at the same moment. About 10% double-click (same Idempotency-Key sent twice at once), 5% resend a request that already succeeded, and 5% try to go over their limit with a new request.
4. 70% of the reservation holders pay. The rest let the hold expire. Some customers double-click Pay and some retry after a decline.
5. Waits until every hold is paid, declined, or expired.
6. Checks the outcome **in the database**, not in what the API said, and prints the summary.

The summary lists successful reservations, rejections by reason, payment outcomes, final available / held / sold stock, oversell count, limit-breach count, double charges, and the reconciliation result. The exit code is 0 only if every guarantee held, so it can run in CI.

Independent checks used for the verdict:

- **Oversell:** held + sold units never above total stock, and the lowest available stock ever recorded in the ledger is never below zero (a running total over the append-only ledger, so a brief dip cannot hide).
- **Limit breach:** no customer holds more than the limit in ACTIVE_HOLD + PAYMENT_PENDING + CONFIRMED, and no customer's successful rush reservations add up to more than the limit.
- **Double charge:** no reservation has more than one APPROVED payment.
- **Reconciliation:** the API's report for the deal balances (counters = starting stock + ledger = reservations).

### Settings

Environment variables, for example `docker compose exec -e LOAD_USERS=500 -e LOAD_SEED=7 api node scripts/loadgen.js`:

| Variable | Default | Meaning |
|---|---|---|
| `LOAD_USERS` | 1000 | customers |
| `LOAD_STOCK` | 50 | units in the deal |
| `LOAD_LIMIT` | 2 | per-customer limit |
| `LOAD_HOLD_MINUTES` | 1 | hold time of the load deal |
| `LOAD_GO_LIVE_SECONDS` | 12 | how far in the future the deal goes live |
| `LOAD_PAY_RATE` | 0.7 | share of holders who pay |
| `LOAD_PAYMENTS` | auto | `random`, `cards` or `auto` |
| `LOAD_SEED` | 42 | same seed gives the same customer behaviour |
| `LOAD_END_DEAL` | true | end the deal when finished |

### Random payment outcomes

By default the script uses the test cards (70% approved, 20% declined, 10% silent so they time out and finish through the worker). To use the mock's **random** outcomes instead, as the assignment describes, enable it in BOTH services, then switch it off again afterwards:

```powershell
# in .env set:  MOCK_RANDOM_MODE=true   and   API_ALLOW_RANDOM_PAYMENTS=true
docker compose up -d payment-mock api
docker compose exec api node scripts/loadgen.js
# afterwards set both back to false and run: docker compose up -d payment-mock api
```

With `LOAD_PAYMENTS=auto` the script tries random mode first and falls back to the cards when the server answers `RANDOM_PAYMENTS_DISABLED`.

### Notes and limits

- The load accounts stay in your development database. `docker compose down -v` resets everything.
- The load test and the API share one machine, so absolute timings depend on your computer. The guarantees do not.
- The script is itself tested without a database (`backend/tests/loadScript.test.js`): it must report PASS against a correct fake and FAIL against a fake with an overselling bug.
