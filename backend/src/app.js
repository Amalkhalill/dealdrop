'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const pinoHttp = require('pino-http');
const swaggerUi = require('swagger-ui-express');
const logger = require('./config/logger');
const { sequelize } = require('./db/sequelize');
const { createRedis } = require('./db/redis');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const routes = require('./routes');
const openapiSpec = require('./openapi');

// A small dedicated Redis client for health pings only.
const healthRedis = createRedis({ maxRetriesPerRequest: 1, enableOfflineQueue: false });

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(pinoHttp({
    logger,
    autoLogging: { ignore: (req) => req.url === '/health' || req.url.startsWith('/docs') },
  }));

  // GET /health -> 200 when PostgreSQL and Redis both answer, otherwise 503.
  app.get('/health', async (req, res) => {
    const checks = { postgres: 'down', redis: 'down' };
    try { await sequelize.query('SELECT 1'); checks.postgres = 'up'; } catch (e) { /* stays down */ }
    try { await healthRedis.ping(); checks.redis = 'up'; } catch (e) { /* stays down */ }
    const ok = checks.postgres === 'up' && checks.redis === 'up';
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', checks });
  });

  // API documentation: interactive UI at /docs, raw spec at /openapi.json
  app.get('/openapi.json', (req, res) => res.json(openapiSpec));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec, { customSiteTitle: 'DealDrop API docs' }));

  app.use(routes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp, healthRedis };