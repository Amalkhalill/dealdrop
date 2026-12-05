'use strict';

const crypto = require('crypto');

// JSON with the keys in alphabetical order, so {a:1,b:2} and {b:2,a:1} give the same text.
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

// SHA-256 of "which endpoint, which deal/reservation, which payload".
// The same Idempotency-Key with a different hash is a DIFFERENT request -> 409.
// (A card number is never part of a payload; only the last 4 digits would be.)
function hashRequest({ endpoint, targetId, payload }) {
  return crypto.createHash('sha256').update(`${endpoint}\n${targetId}\n${canonicalJson(payload)}`).digest('hex');
}

module.exports = { canonicalJson, hashRequest };