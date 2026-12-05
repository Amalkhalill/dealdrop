'use strict';

const reservationService = require('../services/reservationService');

async function reserve(req, res) {
  const { status, body, replayed } = await reservationService.reserve(
    req.user, req.valid.params.id, req.valid.body.quantity, req.idempotencyKey,
  );
  if (replayed) res.set('Idempotent-Replayed', 'true'); // the stored answer of the first request
  res.status(status).json(body);
}

async function cancel(req, res) {
  res.json(await reservationService.cancelReservation(req.user, req.valid.params.id));
}

async function get(req, res) {
  res.json(await reservationService.getReservation(req.user, req.valid.params.id));
}

async function list(req, res) {
  res.json(await reservationService.listReservations(req.user, req.valid.query));
}

module.exports = { reserve, cancel, get, list };