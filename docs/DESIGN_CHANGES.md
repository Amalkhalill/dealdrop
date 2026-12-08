# Changes from the Day 1 Design Document

The Day 1 design was followed as the blueprint. These are the places where the built system differs, and why.

## 1. Live deal stock is immutable (supersedes one line of the design)
The design said a stock reduction that brings available stock to 0 makes a Live deal Sold out. It also said Live deals cannot be edited in ways that affect customers. These contradict each other.
**Resolution:** once a deal is LIVE, stock cannot be changed by anyone (Admin and Deal Manager both get `409 INVALID_STATE`). Consequently there is no "admin adjustment" ledger entry. SOLD_OUT to LIVE happens only automatically when units are released by cancel or expiry.

## 2. Payment max-wait needs a mock-confirmed cancel
The design allowed abandoning a pending payment after `PAYMENT_MAX_WAIT`. Releasing stock on a timer alone could oversell if the charge later succeeds.
**Resolution:** after 30 minutes the worker asks the mock to cancel the charge.
* Mock confirms cancel: payment ABANDONED, units released.
* Mock reports approved: reservation confirmed.
* Mock unreachable: nothing changes, units stay held, the worker keeps retrying.
* A late approval after release is refunded (REFUNDED) idempotently, with no stock change.
**Mock change:** added `POST /charges/:idempotencyKey/cancel` and a `cancelled` charge status.

## 3. Extra payment columns
Added `next_check_at`, `check_failures`, `last_checked_at` and index `payments_open_check_idx` (migration `20261207000001`) so the worker can back off per payment and find due work cheaply. `poll_attempts` is kept.

## 4. Not built
* The test-only fault-injection hook that simulates an API crash after approval, and so the literal "API crash after approval" test. The same recovery path (worker finishing a charge the API never saw the answer to) is covered by the silent-card, unreachable-mock and worker-recovery tests.
* Could features: virtual waiting room, nginx with two containers, abuse protection. Two API instances are tested as two processes on one database, as the design's assumption 5 states.

## 4b. Should features that were built (and where they differ from the design)
* **Waitlist.** A waitlist offer is a real reservation in status `OFFERED` (1 unit, `WAITLIST_OFFER_MINUTES`, default 5). The hand-over happens inside the same database transaction that frees the unit, so a freed unit never becomes public while someone is waiting. A customer who misses or declines leaves the queue; rejoining puts them at the end. Added tables/columns: `waitlist_entries`, status `OFFERED` on reservations and their history (migration `20261208000001`).
* **Notifications are in-app only.** No Mailpit and no seventh container (migration `20261209000001`, table `notifications`).
* **Real-time uses PostgreSQL LISTEN/NOTIFY, not Redis.** Triggers notify on commit only (migration `20261210000001`). This keeps Redis limited to BullMQ and login counters, as the design says. Pages fall back to a 30 s poll only while the stream is disconnected.
* **Analytics** are computed from the existing tables (no new tables). Definitions of every rate and which date each one uses are in the README, decision 8.

## 5. Small additions
* The frontend calls the API through a same-origin `/api` proxy so the session cookie is first-party.
* Replayed idempotent responses carry the header `Idempotent-Replayed: true`.
* Load script: `backend/scripts/loadgen.js` (not named `*test*` because Node's test runner would execute it). It seeds its own users, runs early-bird, double-click, replay and greedy-customer cases, then verifies oversell, limit breaches, double charges and reconciliation from the database.
