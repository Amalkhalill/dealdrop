'use strict';

const { reconcileDuePayments } = require('../../services/paymentReconcileService');

// Runs every 5 seconds. For every PENDING payment that is due, ask the payment provider what
// happened and finish the job. If the provider is down nothing is released: we just try again
// later (with growing pauses). Work missed while the worker was down is done after it restarts.
async function runPaymentReconcile() {
  return reconcileDuePayments();
}

module.exports = { runPaymentReconcile };
