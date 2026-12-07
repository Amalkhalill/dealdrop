'use strict';

// Every endpoint the server really has must be documented in the OpenAPI spec, and the spec must not
// describe endpoints that do not exist. The route list is read from the route files, so a new
// route without documentation fails this test.
// No database or Redis is needed. The spec only needs the environment variables to load.

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused:unused@localhost:5432/unused';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const spec = require('../src/openapi');

const ROUTES_DIR = path.join(__dirname, '..', 'src', 'routes');
const METHODS = ['get', 'post', 'patch', 'put', 'delete'];
// Routes that are registered in app.js, not in the route files.
const APP_LEVEL = [['get', '/health']];
// Served by the documentation tooling itself.
const NOT_API = ['/docs', '/openapi.json'];

function routesFromSource() {
  const found = [];
  for (const file of fs.readdirSync(ROUTES_DIR).filter((f) => f.endsWith('.js') && f !== 'index.js')) {
    const source = fs.readFileSync(path.join(ROUTES_DIR, file), 'utf8');
    const pattern = /router\.(get|post|patch|put|delete)\(\s*'([^']+)'/g;
    let m;
    while ((m = pattern.exec(source)) !== null) {
      found.push({ method: m[1], path: m[2].replace(/:([A-Za-z_]+)/g, '{$1}'), file });
    }
  }
  return found;
}

const operations = () => Object.entries(spec.paths).flatMap(([p, item]) => METHODS.filter((m) => item[m]).map((m) => ({ method: m, path: p, op: item[m] })));

test('the route scan finds the routes (guards this test against silently scanning nothing)', () => {
  const routes = routesFromSource();
  assert.ok(routes.length >= 18, `only ${routes.length} routes found; the regular expression probably stopped matching`);
  assert.ok(routes.some((r) => r.method === 'post' && r.path === '/reservations/{id}/pay'));
  assert.ok(routes.some((r) => r.method === 'get' && r.path === '/deals/{id}/ledger'));
});

test('every route in the code is documented in the OpenAPI spec', () => {
  const missing = routesFromSource()
    .filter((r) => !(spec.paths[r.path] && spec.paths[r.path][r.method]))
    .map((r) => `${r.method.toUpperCase()} ${r.path} (${r.file})`);
  assert.deepEqual(missing, [], `undocumented endpoints:\n${missing.join('\n')}`);
});

test('the spec documents no endpoint that does not exist', () => {
  const real = new Set([...routesFromSource().map((r) => `${r.method} ${r.path}`), ...APP_LEVEL.map(([m, p]) => `${m} ${p}`)]);
  const stale = operations().filter((o) => !real.has(`${o.method} ${o.path}`) && !NOT_API.includes(o.path)).map((o) => `${o.method.toUpperCase()} ${o.path}`);
  assert.deepEqual(stale, [], `documented but not implemented:\n${stale.join('\n')}`);
});

test('every operation has a summary, a tag and a success response', () => {
  const problems = [];
  for (const { method, path: p, op } of operations()) {
    const label = `${method.toUpperCase()} ${p}`;
    if (!op.summary) problems.push(`${label}: no summary`);
    if (!op.tags || op.tags.length === 0) problems.push(`${label}: no tag`);
    const codes = Object.keys(op.responses || {});
    if (!codes.some((c) => /^2\d\d$/.test(c))) problems.push(`${label}: no 2xx response`);
  }
  assert.deepEqual(problems, []);
});

test('every protected operation documents the 401 answer, and Idempotency-Key is documented where it is required', () => {
  const problems = [];
  for (const { method, path: p, op } of operations()) {
    const label = `${method.toUpperCase()} ${p}`;
    const secured = Array.isArray(op.security) && op.security.length > 0;
    if (secured && !(op.responses && op.responses[401])) problems.push(`${label}: secured but no 401 response`);
  }
  for (const target of ['/deals/{id}/reservations', '/reservations/{id}/pay']) {
    const op = spec.paths[target] && spec.paths[target].post;
    assert.ok(op, `${target} missing`);
    const params = JSON.stringify(op.parameters || []);
    assert.ok(/Idempotency-Key/.test(params), `${target} does not document the Idempotency-Key header`);
  }
  assert.deepEqual(problems, []);
});
