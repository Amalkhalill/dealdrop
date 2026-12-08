# AI usage note

## Tools
* **Claude (Anthropic), via Claude Code**, in a project that contained the assignment brief and my submitted Day 1 design document. Model: Claude Sonnet 5.5.
* Claude was also used in chat to explain concepts and to help prepare the final design document and a study guide for the demo.

## What it was used for
* Generating the implementation batch by batch from the submitted design: backend, worker, payment mock, React frontend, migrations, seeders, tests, load script and README.
* Explaining concepts to me (atomic UPDATE, row locks, advisory locks, idempotency, why a payment timeout is not a decline, how the ledger proves reconciliation).
* Reviewing contradictions in my design before coding them (the live-stock rule and the payment max-wait rule); the decisions are recorded in `docs/DESIGN_CHANGES.md`.
* Drafting documentation (README, design document appendix, this note).

## How the output was checked
* I ran every batch in Docker on my own machine and ran the test suites myself. On a fresh `docker compose down -v` then `docker compose up -d --build`: 282 API tests, 19 payment-mock tests and 17 frontend tests pass.
* I ran the 1,000-customer load test myself (50 units: 0 oversells, 0 customer-limit breaches, ledger reconciliation balanced).
* I used the customer and staff screens by hand: register, reserve, pay, cancel, create, schedule, edit and end deals.
* I told the assistant when a result did not match what I expected and it was fixed in the next batch.

## What I changed in the AI's output
I did not treat the AI's output as final. I set the rules it had to follow, reviewed the work batch by batch, and asked for corrections when something did not match the requirements.

**Must phase (my decisions and instructions)**
* **Design is the blueprint:** I submitted my own Day 1 design first and required the AI to implement it, not redesign it. Any contradiction had to be raised and explained before coding, not changed silently.
* **Fixed stack and architecture:** React/Vite, Express, PostgreSQL with Sequelize, critical SQL as parameterized raw SQL, Redis/BullMQ, a separate worker, a separate payment mock with SQLite, bcrypt with database sessions, Docker Compose. PostgreSQL is the only source of truth, with no business state in memory so that several API instances work.
* **Order and discipline:** all Must requirements first, then Should, then Could. Small batches, each waiting for my confirmation. No placeholders or fake success responses, and nothing is called tested unless it was actually run.
* **Contradictions I had resolved before coding:** the live-deal stock rule (live stock is immutable) and the payment max-wait rule (units are released only after the mock confirms a cancel, and a late approval is refunded).
* **Payment safety rules:** never hold a database transaction or lock during the HTTP call to the mock; use one shared payment-result function for the API and the worker; handle payment versus expiry with a row lock and the database clock; treat a timeout as unknown, not as a decline.
* **Stock rules:** a single atomic UPDATE for allocation, the invariant available + held + sold = total, and the customer limit counting active holds, pending payments and confirmed orders.
* **Quality and tests:** I required tests for concurrency, limits, idempotency, expiry, payment outcomes, worker crash, two API instances and reconciliation, plus a 1,000-customer load script, and a professional responsive UI.

**Should phase**
* I decided the order (waitlist, then real-time updates, then analytics) and that the Could features would not be built within the assignment scope.
* I asked for these rules to be clarified before coding: the SOLD_OUT waitlist handoff, how the stock counters behave during an offer, and payment timeout handling. They are reflected in the code and in `docs/DESIGN_CHANGES.md`.

**Testing and feedback**
* I reviewed the test results after each batch and reported unexpected results for investigation. This helped refine the implementation, especially concurrent waitlist joins and reservation releases.

**What I studied**
* PostgreSQL transactions, atomic stock updates, row locking, idempotency, reservation and payment state transitions, and ledger reconciliation, using the related SQL, service, policy and worker files.

## Declaration
I used AI assistance to generate and review parts of this project. I also reviewed the implementation, ran the project and its tests, made the design decisions above, and studied the main technical flows. I understand the key mechanisms that prevent overselling, duplicate reservations, unauthorised reservation access and payment/expiry race conditions, and I am prepared to explain the design decisions and main flows in the demonstration.
