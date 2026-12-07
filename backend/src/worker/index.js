'use strict';

const http = require('http');
const { Queue, Worker } = require('bullmq');
const env = require('../config/env');
const logger = require('../config/logger');
const { sequelize, connectWithRetry } = require('../db/sequelize');
const { createRedis } = require('../db/redis');
const { runDealTransitions } = require('./jobs/dealTransitions');
const { runHoldExpiry } = require('./jobs/holdExpiry');
const { runPaymentReconcile } = require('./jobs/paymentReconcile');

const QUEUE_NAME = 'dealdrop-sweeps';

// Every repeating job is a "sweep over database state". 
const handlers = {
  'deal-transitions': runDealTransitions,
  'hold-expiry': runHoldExpiry,
  'payment-reconcile': runPaymentReconcile,
};

const SCHEDULES = [
  { id: 'deal-transitions', every: 1000 },
  { id: 'hold-expiry', every: 5000 },
  { id: 'payment-reconcile', every: 5000 },
];

// Schedulers from earlier batches that must be removed (Redis keeps them between restarts).
const REMOVED_SCHEDULER_IDS = ['heartbeat'];

// The sweeps are independent and safe to overlap (atomic UPDATEs, SKIP LOCKED), so a slow
// hold-expiry run can never delay the deal go-live sweep.
const CONCURRENCY = 3;

async function processJob(job) {
  const handler = handlers[job.name];
  if (!handler) throw new Error(`Unknown job name: ${job.name}`);
  return handler(job);
}

// upsertJobScheduler is idempotent: running it at every startup (re)creates the repeating
// schedules, so even if Redis lost its data the worker restores them.
async function registerSchedulers(queue) {
  for (const id of REMOVED_SCHEDULER_IDS) {
    await queue.removeJobScheduler(id);
  }
  for (const schedule of SCHEDULES) {
    await queue.upsertJobScheduler(
      schedule.id,
      { every: schedule.every },
      { name: schedule.id, opts: { removeOnComplete: 5, removeOnFail: 50 } },
    );
  }
}

async function main() {
  await connectWithRetry();

  const queue = new Queue(QUEUE_NAME, { connection: createRedis() });
  const worker = new Worker(QUEUE_NAME, processJob, { connection: createRedis(), concurrency: CONCURRENCY });
  worker.on('failed', (job, err) => logger.error({ jobName: job && job.name, err: err.message }, 'job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'worker error'));
  await registerSchedulers(queue);
  logger.info({ queue: QUEUE_NAME, schedules: SCHEDULES.map((s) => s.id) }, 'DealDrop worker started');

  // Tiny HTTP server only so Docker can health-check the worker.
  const healthRedis = createRedis({ maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const healthServer = http.createServer(async (req, res) => {
    if (req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    const checks = { postgres: 'down', redis: 'down', worker: worker.isRunning() ? 'running' : 'stopped' };
    try { await sequelize.query('SELECT 1'); checks.postgres = 'up'; } catch (e) { /* stays down */ }
    try { await healthRedis.ping(); checks.redis = 'up'; } catch (e) { /* stays down */ }
    const ok = checks.postgres === 'up' && checks.redis === 'up' && checks.worker === 'running';
    res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: ok ? 'ok' : 'degraded', checks }));
  });
  healthServer.listen(env.workerHealthPort);

  async function shutdown(signal) {
    logger.info({ signal }, 'Shutting down worker');
    try {
      await worker.close();
      await queue.close();
      healthServer.close();
      healthRedis.disconnect();
      await sequelize.close();
    } finally {
      process.exit(0);
    }
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'Worker failed to start');
  process.exit(1);
});
