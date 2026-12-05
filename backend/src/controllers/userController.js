'use strict';

const userService = require('../services/userService');

async function create(req, res) {
  const user = await userService.createStaff(req.valid.body);
  res.status(201).json({ user });
}

async function list(req, res) {
  res.json(await userService.listUsers(req.valid.query));
}

async function update(req, res) {
  const user = await userService.updateUser(req.valid.params.id, req.valid.body);
  res.json({ user });
}

module.exports = { create, list, update };