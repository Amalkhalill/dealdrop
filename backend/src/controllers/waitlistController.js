'use strict';

const waitlistService = require('../services/waitlistService');
const offerService = require('../services/offerService');

async function join(req, res) {
  const { status, body, replayed } = await waitlistService.join(req.user, req.valid.params.id, req.idempotencyKey);
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(status).json(body);
}

async function leave(req, res) {
  const { status, body, replayed } = await waitlistService.leave(req.user, req.valid.params.id, req.idempotencyKey);
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(status).json(body);
}

async function get(req, res) {
  res.json(await waitlistService.getWaitlist(req.user, req.valid.params.id));
}

async function acceptOffer(req, res) {
  const { status, body, replayed } = await offerService.acceptOffer(req.user, req.valid.params.id, req.idempotencyKey);
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(status).json(body);
}

async function declineOffer(req, res) {
  const { status, body, replayed } = await offerService.declineOffer(req.user, req.valid.params.id, req.idempotencyKey);
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(status).json(body);
}

module.exports = { join, leave, get, acceptOffer, declineOffer };
