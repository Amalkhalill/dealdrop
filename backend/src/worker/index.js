'use strict';

const http = require('http');
const { Queue, Worker } = require('bullmq');
const env = require('../config/env');
const logger = require('../config/logger');
const { sequelize, connectWithRetry } = require('../db/sequelize');
const { createRedis } = require('../db/redis');
const scheduler = require('./scheduler');

async function main() {
  await connectWithRetry();

  const queue = new Queue(scheduler.QUEUE_NAME, { connection: createRedis() });
  const worker = new Worker(scheduler.QUEUE_NAME, (job) => scheduler.processJob(job), scheduler.workerOptions(createRedis()));
  worker.on('failed', (job, err) => logger.error({ jobName: job && job.name, attempt: job && job.attemptsMade, err: err.message }, 'job failed'));
  worker.on('stalled', (jobId) => logger.warn({ jobId }, 'job stalled (a worker died mid-job); it will run again'));
  worker.on('error', (err) => logger.error({ err: err.message }, 'worker error'));
  await scheduler.registerSchedulers(queue);
  logger.info({ queue: scheduler.QUEUE_NAME, schedules: scheduler.SCHEDULES.map((s) => s.id) }, 'DealDrop worker started');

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
      await worker.close(); // waits for the running sweeps to finish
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
