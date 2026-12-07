'use strict';

const paymentService = require('../services/paymentService');

async function pay(req, res) {
  const { status, body, replayed } = await paymentService.pay(
    req.user,
    req.valid.params.id,
    { cardNumber: req.valid.body.card_number, paymentMode: req.valid.body.payment_mode },
    req.idempotencyKey,
  );
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(status).json(body);
}

module.exports = { pay };
