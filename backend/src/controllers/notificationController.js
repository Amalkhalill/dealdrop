'use strict';

const service = require('../services/notificationService');

async function list(req, res) { res.json(await service.listFor(req.user, req.valid.query)); }
async function markRead(req, res) { res.json(await service.markRead(req.user, req.valid.params.id)); }
async function markAllRead(req, res) { res.json(await service.markAllRead(req.user)); }

module.exports = { list, markRead, markAllRead };
