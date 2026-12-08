# DealDrop

Flash-deal reservation platform. A limited-stock deal goes live at an exact time, customers reserve
units (a timed hold), pay through a mock checkout, and the system **never sells more units than
exist**, even when 1,000 customers click at the same second.

| Document | What it is |
|---|---|
| This README | setup, architecture, decisions, trade-offs, limitations, status |
| [`docs/DESIGN_CHANGES.md`](docs/DESIGN_CHANGES.md) | what changed from the Day 1 design document, and why |
| [`AI_USAGE.md`](AI_USAGE.md) | AI tools used, for what, and what was changed |
| Swagger UI | http://localhost:4000/docs (raw spec: `/openapi.json`) |

## Quick start

Needs Docker Desktop. Nothing else is installed on your computer.

```powershell
git clone <this repository>
cd dealdrop
copy .env.example .env          # local development values only; never commit .env
docker compose up -d --build
docker compose ps               # wait until api, worker, postgres, redis, payment-mock are "healthy"
```

The API container runs the migrations and the seed data by itself before it starts.
Open **http://localhost:5173**.

| Role | Email | Password |
|---|---|---|
| Admin | `admin@dealdrop.test` | `Admin@12345` |
| Deal Manager | `manager@dealdrop.test` | `Manager@12345` |
| Customer (50 of them) | `customer01@dealdrop.test` ... `customer50@dealdrop.test` | `Customer@12345` |

Seeded deals: one Scheduled, one Live, one Sold out (with history, so the ledger is not empty).
To start from nothing: `docker compose down -v` and then `docker compose up -d --build`.

## Architecture

```
 Browser ──► frontend (React, Vite)  :5173
                │  same-origin /api proxy (the session cookie stays first-party)
                ▼
            api (Express)  :4000 ───────────► payment-mock (Express + SQLite) :5000
              │   │  ▲                              ▲
              │   │  └── Swagger /docs              │ GET /charges/:key (unknown outcomes)
              │   ▼                                 │
              │  redis  (BullMQ schedules + login rate-limit counters ONLY)
              ▼                                     │
          postgres  ◄────────────────────────  worker (BullMQ)
   (source of truth for ALL business data)     deal transitions 1s · hold expiry 5s · payment reconcile 5s
```

* **Live updates** reach the browser as Server-Sent Events (`GET /events`). PostgreSQL itself announces changes (`LISTEN/NOTIFY` from database triggers, sent only when a transaction commits), and each API instance listens on one dedicated connection and forwards to its own browsers. Redis is not involved.
* The API and the worker never call each other. Both read and write PostgreSQL, so either one can crash without losing state.
* Nothing business-critical lives in process memory. Stock, limits, idempotency keys, sessions and payment state are all in PostgreSQL and protected by locks and constraints, so any number of API instances behave the same (proved by `tests/twoInstances.test.js`).

### How each guarantee is enforced

| Problem from the brief | Mechanism | Where | Proved by |
|---|---|---|---|
| Overselling | one atomic conditional `UPDATE ... WHERE available_stock >= q`, plus `CHECK (available + held + sold = total)` and `CHECK` stock `>= 0` | `src/sql/stock.sql.js`, migration 2 | `concurrency.test.js`, `loadgen.js` |
| Customer limit under parallel requests | `pg_advisory_xact_lock(deal, user)` then a count of ACTIVE_HOLD + PAYMENT_PENDING + CONFIRMED in the same transaction | `reservationService` | `concurrency.test.js` (6 parallel requests, limit 2) |
| Duplicate requests | `Idempotency-Key` header, `UNIQUE(user, endpoint, key)`, request hash, stored response replay | `idempotencyService` | `reservations.test.js`, `payments.test.js`, `twoInstances.test.js` |
| Payment arrives as the hold expires | pay, expiry, cancel and result processing all lock the same reservation row and read `clock_timestamp()` after the lock; exactly one wins | `paymentService`, `paymentResultService` | `payments.test.js` (both orders) |
| Unreliable payments | two short transactions around the HTTP call; a timeout is "unknown", never a decline; worker polls the mock; abandon only after the mock confirms a cancel; late approval is refunded | `paymentService`, `paymentReconcileService` | `payments.test.js`, `worker.test.js` |
| A freed unit must go to the next person in line, never to a stranger | the hand-over to the waitlist runs inside the same transaction that frees the unit (cancel, expiry, decline); the unit becomes public only when nobody is waiting | `waitlistHandoff`, `reservationService.releaseHold` | `waitlistOffers.test.js` |
| Private events must stay private | every event row names its user; the hub sends it only to that user's streams, on every API instance, and drops the `user_id` before sending | `src/realtime/hub.js` | `events.test.js`, `twoInstancesRealtime.test.js` |
| Stock history | append-only ledger (DB trigger blocks UPDATE and DELETE) and a reconciliation report | `ledgerService`, `domain/reconciliation.js` | `ledger`, `reconciliation` and `db-constraints` tests |

## Project layout

```
backend/src/    config  controllers  domain (state machines, payment rules, analytics maths)  policies (ALL authorization)
                services  sql (raw SQL for the critical operations)  worker (BullMQ jobs)  realtime (SSE hub)  openapi  validation
backend/migrations, seeders, tests, scripts/loadgen.js
payment-mock/   independent service + SQLite + its own tests
frontend/src/   pages (customer and staff)  components  context  lib
docs/           design-change note
```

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
docker compose exec api npm test                 # 282 tests: API, worker, constraints, concurrency, waitlist, real-time, analytics, two API instances, OpenAPI coverage
docker compose exec frontend npm test            # 17 tests: the browser's live-update client and the analytics date maths
docker compose exec payment-mock npm test        # 19 tests: the payment mock itself
docker compose exec api node scripts/loadgen.js  # the 1,000-customer load test (about 90 seconds)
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

### 6. Waitlist (Should): an offer is a real reservation

* When a deal is sold out, a customer can join a first-come, first-served queue (one entry = one unit, ordered by entry id).
* When a unit is freed (cancel, expiry, declined offer), the **same transaction** gives it to the first eligible waiter as a reservation in status `OFFERED` for `WAITLIST_OFFER_MINUTES` (default 5). The unit stays "held" during that time, so the stock invariant and the ledger need no special case.
* The waiter can accept (the offer becomes a normal hold with the deal's hold time, then pay as usual) or decline. If they decline or the window runs out, the same unit goes to the next waiter; if nobody is left it becomes public and the deal can go LIVE again.
* A customer who misses or declines leaves the queue. Joining again puts them at the end.
* Notifications are **in-app only** (a bell with a list and a live toast). The brief allows Mailpit as an option; it would have been a seventh container, so it was left out on purpose.
* Accepting an offer on a deal that has already ended is refused (`409 DEAL_NOT_LIVE`). Ordinary holds can still be paid until their expiry even if the deal ended (unchanged from the Must part).

### 7. Real-time updates (Should): SSE over PostgreSQL LISTEN/NOTIFY

* Why SSE and not WebSockets: the browser only listens, and SSE reconnects by itself and works with the session cookie.
* Why not Redis pub/sub: PostgreSQL is the source of truth, and database triggers announce a change only when its transaction **commits**, so a rolled-back reservation can never be announced. It also keeps Redis limited to BullMQ and login counters.
* Events are hints. A page patches stock and status at once from the public `deal` event and then re-reads through the normal, permission-checked API, at most about once per second per page (with a random delay, so 1,000 browsers do not ask at the same instant).
* While the stream is connected the pages do **not** poll. While it is down, pages fall back to a slow 30 s poll and reload once when the stream returns (`resync`).
* Draft deals are never announced. Private events (my reservation, my waitlist place, my notification) go only to that user, also across API instances. A deactivated or logged-out user's streams are closed within one heartbeat.
* Graceful shutdown tells browsers to reconnect (`bye: server_shutdown`).

### 8. Staff analytics (Should)

* `GET /analytics/deals` (summary and one row per deal) and `GET /deals/:id/analytics`, with `from` and `to` (the range is `[from, to)`). Admin sees everything, a Deal Manager only their own deals.
* The deal list is filtered by go-live time. Inside a deal, each rate is filtered by the date of its own events (reservation, payment or waitlist-join date). Time to sell out is not filtered. Every response carries a `basis` text that the UI shows.
* Formulas: conversion = confirmed / (confirmed + cancelled + expired). Expired-hold rate = expired / the same total. Payment attempt failure rate = (declined + abandoned) / (approved + declined + abandoned + refunded); a retry is a separate attempt and pending attempts are not counted yet. Waitlist conversion = accepted / (accepted + missed). Time to sell out = first ledger entry after which no unit is available, minus go-live.
* A "hold" is a reservation that was ever `ACTIVE_HOLD`. A waitlist offer nobody took never became a hold, so it is not counted as an expired or cancelled hold.
* A rate with nothing to divide by is `null` and shown as a dash, never as 0%. Totals are computed from summed counts, not by averaging percentages.

## The worker (background jobs)

The worker is a separate Node.js process (same `backend/` code, different command). It runs three
repeating BullMQ jobs. Each one is a **sweep over database state**: it asks PostgreSQL "what is due
right now?" and does it. Nothing is remembered in memory or Redis.

| Job | Every | What it does |
|---|---|---|
| `deal-transitions` | 1 s | SCHEDULED -> LIVE at go-live time, LIVE/SOLD_OUT -> ENDED at end time |
| `hold-expiry` | 5 s | ACTIVE_HOLD (or an unanswered waitlist OFFERED) past `expires_at` -> EXPIRED; the unit goes to the next waiter or back to stock |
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

## Known limitations

* **Could items are not built:** virtual waiting room, nginx with two API containers, per-IP and multi-account abuse protection. None of it is claimed here.
* **One live stream per browser tab.** Browsers allow about 6 simultaneous HTTP/1.1 connections per site, so many tabs can starve normal requests. At most 5 streams per user are kept (the oldest is closed and does not reconnect); that tab falls back to a 30 s refresh. HTTP/2 behind a proxy would remove the limit.
* **Notifications are in-app only** (no email).
* **Analytics are computed live from the tables** on every request (fine for this scale; a busy system would pre-aggregate). The deal list is not paged inside the database, only in the response.
* **No test kills the API process in the middle of a payment.** The design document planned a test-only fault-injection hook for that. It was not built. The same recovery path (the worker finishing a charge the API never saw the answer to) is tested with the silent card (API times out, worker confirms), an unreachable mock, and parallel or crashed workers.
* **The two-instance test uses two API processes on one machine** (the design document's own wording), not two containers behind a load balancer.
* **A mock that stays unreachable forever needs a human** (decision 2): units stay held rather than being released on a guess.
* **The payment mock is a test double:** no authentication, no Luhn check, no real card handling. The full card number goes to the mock over plain HTTP inside the compose network, and is never stored or logged by DealDrop.
* **Idempotency records are never cleaned up.** Fine for this scope; production would expire them.
* **Reservation and ledger tables only grow.** No archiving.
* **Login is rate-limited per IP and email only**; there is no CAPTCHA, lockout email or password reset flow.
* **The frontend has automated tests only for its pure logic** (live-update client, analytics date maths). The screens themselves were checked in a real browser and by hand; no Playwright tests.
* **A deal can go live up to about one second after its go-live time** (the worker sweeps every second). Requests in that gap get `DEAL_NOT_LIVE`.
* **Cookies are `Secure` only when `SESSION_COOKIE_SECURE=true`**, because local Docker runs over plain HTTP.

## What I would do with more time

1. The Could items: virtual waiting room, abuse protection.
2. nginx in front of two API containers, and re-running the load test through it.
3. The API-crash-during-payment test with a fault-injection hook.
4. Browser tests (Playwright) for the reserve, pay and decline flows.
5. Expiry of old idempotency keys, ledger archiving, and metrics (Prometheus) next to the structured logs.

## Frontend (customer UI)

React + Vite, no UI or router library. Open http://localhost:5173.

- The browser calls `/api/...` on its own origin. The Vite server proxies it to the API (`VITE_API_PROXY_TARGET`), so the HttpOnly session cookie is first-party.
- Countdowns use the API's `server_time`, not the browser clock, so a wrong laptop clock cannot show a wrong hold timer.
- Every Reserve/Pay click carries an `Idempotency-Key`. The same key is re-sent only after a network error; a definitive answer creates a fresh key.
- A `202` from Pay shows "Confirming your payment" and polls the reservation. It is never shown as a failure.
- Frontend route guards only choose what to display. The API enforces all permissions.
- Staff screens live under `/staff` (see below).
- A small pill in the top bar shows **Live / Reconnecting / Offline** for the real-time stream. Customers also get a notification bell (waitlist offers) and a waitlist panel on sold-out deals.

### Staff area

| Screen | Admin | Deal manager |
|---|---|---|
| Dashboard (deal counts by status, reconciliation status) | all deals | own scope |
| Deals list, filters, search | all | all non-draft deals plus own drafts; "Only my deals" is on by default |
| Create / edit / schedule / move to draft / end a deal | any deal | own deals only |
| Deal detail: stock counters, ledger, reservations | any deal | own deals only (other deals are view-only) |
| Reservations | all | on own deals |
| Reconciliation report | all deals | own deals |
| Analytics (date range, per deal and totals) and a deal's Analytics tab | all deals | own deals |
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


## Requirement status (against the brief)

| Requirement | Priority | Status | Evidence |
|---|---|---|---|
| Authentication (bcrypt, sessions, logout revokes, rate limit, deactivation is immediate, seed per role) | Must | done, tested | `auth.test.js`, `users.test.js`, `twoInstances.test.js` |
| Authorization in one policy layer; role, owner and state checks; 403 or 404 | Must | done, tested | `policies.test.js` and the per-feature tests |
| Deal management and lifecycle | Must | done, tested | `dealStateMachine`, `deals`, `worker` tests |
| Reservations: limit, holds, expiry by the worker, concurrency | Must | done, tested | `concurrency.test.js`, `loadgen.js` |
| Idempotency on reserve and pay | Must | done, tested | reservation, payment and two-instance tests |
| Payment mock (own service, own store, idempotent, env-configurable) | Must | done, tested | `payment-mock` tests (19) |
| Payment handling: decline, timeout, pending, late approval, refund | Must | done, tested | `payments.test.js`, `worker.test.js` |
| Stock ledger (append-only) and reconciliation report | Must | done, tested | `db-constraints`, `reconciliation`, `ledger` tests |
| Customer experience and staff UI | Must | done, checked by hand | Batches 8 and 9 |
| Separate API, worker, mock and frontend; `docker compose up` | Must | done | `docker-compose.yml` |
| Seed data (roles, 50 customers, 3 deals) | Must | done, tested | `db-constraints.test.js` |
| Load script (1,000 customers, 50 units, double submits, retries) | Must | done, run | `scripts/loadgen.js` (PASS twice on the development machine) |
| OpenAPI for every endpoint | Must | done, tested | `openapiCoverage.test.js` |
| Tests for concurrency, idempotency, expiry, state machine, authorization | Must | done | 282 passing (API) |
| `/health`, structured logs, env configuration, no committed secrets | Must | done | `.env.example`, `.gitignore` |
| Waitlist: FIFO, exclusive offer window, in-app notifications | Should | done, tested | `waitlist`, `waitlistRules`, `waitlistOffers`, `notifications` tests |
| Real-time updates (SSE): stock, countdown refresh, waitlist offers | Should | done, tested | `realtimeHub`, `events`, `twoInstancesRealtime` tests, frontend `realtimeClient` test; the browser screens were checked by hand |
| Staff analytics with date range | Should | done, tested | `analyticsDomain`, `analytics` tests, frontend `analytics` test; the screens were checked by hand |
| Waiting room, two API containers behind nginx, abuse protection | Could | **not built** | the API is stateless, so two processes already work (tested, including live events across two instances) |

## Demo walkthrough (follows the brief's demo checklist)

1. **Roles.** Log in as each demo account. As a customer, open a reservation id that is not yours in the browser address bar (`/reservations/<id>`): you get "not found". Staff cannot reserve or pay. A Deal Manager does not see the Users tab and cannot open another manager's ledger.
2. **Create, schedule, go live.** As Admin: Deals, New deal, set the go-live time two minutes ahead, Create draft, Schedule. Watch the status flip to Live by itself.
3. **Load test.** `docker compose exec api node scripts/loadgen.js`. Look for `Oversell count: 0`, `Customer-limit breach count: 0`, `RESULT: PASS`.
4. **Reconciliation.** Staff, Reconciliation: every deal reads Balanced, including the load-test deal.
5. **Expiry.** Reserve one unit as a customer and wait for the hold to run out (the load deal uses 1 minute; seeded deals 10). The units return to stock and a sold-out deal goes Live again.
6. **Declines and timeouts.** At checkout use `4000 0000 0000 0002` (declined: units stay held, retry works) and `4000 0000 0000 0119` (silent: "confirming your payment", then confirmed). Stock never moves wrongly: check the Ledger tab.
7. **Same request twice.** Swagger UI, `POST /deals/{id}/reservations`, run it twice with the same `Idempotency-Key`: one reservation, the second answer carries `Idempotent-Replayed: true`.
8. **Waitlist and live updates (Should).** Open a sold-out deal as customer A and join the waitlist. In a second browser (or a private window) log in as customer B, who holds a unit of that deal, and cancel it: A's bell shows the offer at once (no refresh) and the offer card counts down 5 minutes. Accept, then pay. Let a second offer run out instead: it moves to the next person. Stock numbers on the Deals page change in both windows without reloading.
9. **Analytics (Should).** Staff, Analytics: pick a date range, read conversion, expired-hold, payment-failure and waitlist rates (a dash means "no data yet"), open "How these numbers are measured", then open a deal and its Analytics tab.
10. **Follow-up questions.** Worker crash: the crash drill above. Two API servers: `docker compose exec api npm test` includes `tests/twoInstances.test.js`. A new requirement on the spot: the state machines are in `src/domain/` and all permissions are in `src/policies/index.js`.
