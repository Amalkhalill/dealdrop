'use strict';

const express = require('express');
const pinoHttp = require('pino-http');
const { decideOutcome, last4, normalizeCard } = require('./outcome');
const { createStore } = require('./charges');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errorBody = (code, message) => ({ error: { code, message } });

function parseCharge(body) {
  const b = body && typeof body === 'object' ? body : {};
  const key = typeof b.idempotency_key === 'string' ? b.idempotency_key.trim() : '';
  const reservationId = b.reservation_id === undefined || b.reservation_id === null ? '' : String(b.reservation_id).trim();
  const amount = Number(b.amount);
  const card = typeof b.card_number === 'string' ? normalizeCard(b.card_number) : '';
  if (!key || key.length > 200) return { error: 'idempotency_key is required (at most 200 characters)' };
  if (!reservationId) return { error: 'reservation_id is required' };
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'amount must be a positive number' };
  if (!/^[0-9]{12,19}$/.test(card)) return { error: 'card_number must have 12 to 19 digits' };
  return { value: { key, reservationId, amount, card } };
}

function createApp({ db, config, logger }) {
  const store = createStore(db, { noResponseMs: config.noResponseMs });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }));

  app.get('/health', (req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ status: 'ok', checks: { sqlite: 'up' } });
    } catch (err) {
      res.status(503).json({ status: 'degraded', checks: { sqlite: 'down' } });
    }
  });

  // POST /charges: create a charge. The SAME idempotency key never creates a second charge: it
  // returns the original record.
  app.post('/charges', async (req, res) => {
    const parsed = parseCharge(req.body);
    if (parsed.error) return res.status(400).json(errorBody('INVALID_REQUEST', parsed.error));
    const { key, reservationId, amount, card } = parsed.value;

    const existing = store.get(key);
    if (existing) return res.status(200).json({ charge: store.view(existing) });

    const outcome = decideOutcome(card, {
      randomMode: config.randomMode,
      randomRequested: req.get('X-Payment-Mode') === 'random',
      declineRate: config.randomDeclineRate,
      timeoutRate: config.randomTimeoutRate,
    });
    const { created, charge } = store.create({ key, reservationId, amount, cardLast4: last4(card), outcome });
    // Only the key and the outcome are logged. The card number is never logged or stored.
    req.log.info({ idempotencyKey: key, outcome: outcome.kind, created }, 'charge');

    if (config.responseDelayMs > 0) await sleep(config.responseDelayMs);
    // The silent card: the record already exists as "pending", but the ANSWER is held back.
    // The caller's own timeout fires first and it must ask again later (GET /charges/:key).
    if (created && outcome.kind === 'delayed_approval') await sleep(config.noResponseMs);

    return res.status(created ? 201 : 200).json({ charge: store.view(store.get(key) || charge) });
  });

  app.get('/charges/:key', (req, res) => {
    const row = store.get(req.params.key);
    if (!row) return res.status(404).json(errorBody('NOT_FOUND', 'No charge with this idempotency key'));
    return res.json({ charge: store.view(row) });
  });

  // POST /charges/:key/refund: safe to repeat.
  app.post('/charges/:key/refund', (req, res) => {
    const result = store.refund(req.params.key);
    if (!result) return res.status(404).json(errorBody('NOT_FOUND', 'No charge with this idempotency key'));
    if (!result.ok) return res.status(409).json(errorBody('NOT_REFUNDABLE', `A ${result.charge.status} charge cannot be refunded`));
    return res.json({ charge: store.view(result.charge) });
  });

  // POST /charges/:key/cancel: stops a charge that is still pending. The answer always shows the
  // charge as it is NOW, so the caller can tell: cancelled (done), or already approved/declined.
  app.post('/charges/:key/cancel', (req, res) => {
    const result = store.cancel(req.params.key);
    if (!result) return res.status(404).json(errorBody('NOT_FOUND', 'No charge with this idempotency key'));
    return res.json({ charge: store.view(result.charge), cancel_applied: result.applied });
  });

  app.use((req, res) => res.status(404).json(errorBody('NOT_FOUND', 'Route not found')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json(errorBody('INVALID_JSON', 'Request body is not valid JSON'));
    logger.error({ err }, 'Unhandled error');
    return res.status(500).json(errorBody('INTERNAL_ERROR', 'Something went wrong'));
  });

  return app;
}

module.exports = { createApp };
