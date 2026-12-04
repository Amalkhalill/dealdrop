'use strict';

const express = require('express');
const pinoHttp = require('pino-http');
const config = require('./config');
const logger = require('./logger');
const { openDb } = require('./db');

const db = openDb(config.dbPath);
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }));

// Charge endpoints (POST /charges, GET /charges/:key, POST /charges/:key/refund)
// are added in Batch 6. Only /health exists in Batch 1.
app.get('/health', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', checks: { sqlite: 'up' } });
  } catch (err) {
    res.status(503).json({ status: 'degraded', checks: { sqlite: 'down' } });
  }
});

app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  logger.error({ err }, 'Unhandled error');
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
});

const server = app.listen(config.port, () => logger.info({ port: config.port }, 'Payment mock listening'));

function shutdown(signal) {
  logger.info({ signal }, 'Shutting down payment mock');
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));