'use strict';

const { runDealTransitions } = require('./jobs/dealTransitions');
const { runHoldExpiry } = require('./jobs/holdExpiry');
const { runPaymentReconcile } = require('./jobs/paymentReconcile');

// Everything about WHAT the worker runs and WHEN, kept apart from starting the process so tests
// can use it (index.js starts the real worker; the tests start their own on a test queue).

const QUEUE_NAME = 'dealdrop-sweeps';

// Every repeating job is a "sweep over database state": it asks PostgreSQL "what is due?" and
// does it. Nothing is remembered in Redis or in memory, so a sweep that was missed (worker down,
// Redis wiped) is simply done by the next sweep.
const handlers = {
  'deal-transitions': runDealTransitions,
  'hold-expiry': runHoldExpiry,
  'payment-reconcile': runPaymentReconcile,
};

const SCHEDULES = [
  { id: 'deal-transitions', every: 1000 }, // go-live and end times
  { id: 'hold-expiry', every: 5000 },
  { id: 'payment-reconcile', every: 5000 },
];

// Schedulers from earlier versions that must be removed (Redis keeps them between restarts).
const REMOVED_SCHEDULER_IDS = ['heartbeat'];

// If a sweep throws (database restarting, a deadlock that survived its retries ...), BullMQ runs
// it again: up to 5 attempts, waiting 1 s, 2 s, 4 s, 8 s (exponential backoff). Sweeps are safe
// to repeat: every step re-checks the database state inside its own transaction.
const JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1000 },
  removeOnComplete: 5,
  removeOnFail: 50,
};

// The three sweeps are independent and safe to overlap (atomic UPDATEs, SKIP LOCKED), so a slow
// payment poll can never delay the deal go-live sweep.
const CONCURRENCY = 3;

// Crash safety inside BullMQ: a job keeps a 30 s lock while it runs. If the worker process dies
// mid-job the lock expires, BullMQ notices ("stalled", checked every 15 s) and hands the job to a
// worker again. It is safe because the half-done work was inside a database transaction that
// PostgreSQL rolled back when the connection died.
const workerOptions = (connection) => ({
  connection,
  concurrency: CONCURRENCY,
  lockDuration: 30000,
  stalledInterval: 15000,
  maxStalledCount: 3,
});

async function processJob(job, handlerMap = handlers) {
  const handler = handlerMap[job.name];
  if (!handler) throw new Error(`Unknown job name: ${job.name}`);
  return handler(job);
}

// upsertJobScheduler is idempotent: running it at EVERY startup (re)creates the repeating
// schedules, so even if Redis lost all its data, the next worker start restores them.
async function registerSchedulers(queue) {
  for (const id of REMOVED_SCHEDULER_IDS) {
    await queue.removeJobScheduler(id);
  }
  for (const schedule of SCHEDULES) {
    await queue.upsertJobScheduler(
      schedule.id,
      { every: schedule.every },
      { name: schedule.id, opts: JOB_OPTIONS },
    );
  }
}

module.exports = {
  QUEUE_NAME, handlers, SCHEDULES, REMOVED_SCHEDULER_IDS, JOB_OPTIONS, CONCURRENCY,
  workerOptions, processJob, registerSchedulers,
};
