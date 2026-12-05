'use strict';

const dealService = require('../services/dealService');

async function list(req, res) {
  res.json(await dealService.listDeals(req.user, req.valid.query));
}

async function get(req, res) {
  res.json(await dealService.getDeal(req.user, req.valid.params.id));
}

async function create(req, res) {
  const deal = await dealService.createDeal(req.user, req.valid.body);
  res.status(201).json({ deal });
}

async function update(req, res) {
  const deal = await dealService.updateDeal(req.user, req.valid.params.id, req.valid.body);
  res.json({ deal });
}

async function schedule(req, res) {
  res.json({ deal: await dealService.scheduleDeal(req.user, req.valid.params.id) });
}

async function unschedule(req, res) {
  res.json({ deal: await dealService.unscheduleDeal(req.user, req.valid.params.id) });
}

async function end(req, res) {
  res.json({ deal: await dealService.endDeal(req.user, req.valid.params.id) });
}

module.exports = { list, get, create, update, schedule, unschedule, end };