'use strict';

const analyticsService = require('../services/analyticsService');

async function list(req, res) {
  res.json(await analyticsService.listAnalytics(req.user, req.valid.query));
}

async function one(req, res) {
  res.json(await analyticsService.dealAnalytics(req.user, req.valid.params.id, req.valid.query));
}

module.exports = { list, one };
