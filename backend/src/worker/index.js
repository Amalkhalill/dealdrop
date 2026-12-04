'use strict';

const http = require('http');
const { Queue, Worker } = require('bullmq');
const env = require('../config/env');
const logger = require('../config/logger');
const { sequelize, connectWithRetry } = require('../db/sequelize');
const { createRedis } = require('../db/redis');

const QUEUE_NAME = 'dealdrop-sweeps';

// Each job "name" will become one sweep over database state (Batch 4 and 7).
// "heartbeat" is a real BullMQ repeatable job whose only purpose is to prove that
// Redis + BullMQ + the worker process work together. It is REMOVED in Batch 4.
async function processJob(job) {
  switch (job.name) {
    case 'heartbeat':
      logger.info({ jobId: job.id }, 'worker heartbeat (BullMQ is running)');
      return { ok: true };
    default:
      throw new Error(`Unknown job name: ${job.name}`);
  }
}

// upsertJobScheduler is idempotent: running it at every startup (re)creates the
// repeating schedules, so even if Redis lost its data the worker restores them.
async function registerSchedulers(queue) {
  await queue.upsertJobScheduler(
    'heartbeat',
    { every: 5000 },
    { name: 'heartbeat', opts: { removeOnComplete: 10, removeOnFail: 50 } },
  );
}

async function main() {
  await connectWithRetry();

  const queue = new Queue(QUEUE_NAME, { connection: createRedis() });
  const worker = new Worker(QUEUE_NAME, processJob, { connection: createRedis(), concurrency: 1 });
  worker.on('failed', (job, err) => logger.error({ jobName: job && job.name, err: err.message }, 'job failed'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'worker error'));
  await registerSchedulers(queue);
  logger.info({ queue: QUEUE_NAME }, 'DealDrop worker started');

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