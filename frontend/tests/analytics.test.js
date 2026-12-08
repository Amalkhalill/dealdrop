import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayString, formatDuration, formatRate, resolveRange, startOfLocalDay } from '../src/lib/analytics.js';

const NOW = new Date(2026, 11, 8, 15, 30); // 8 Dec 2026, 15:30 local time

test('formatRate: null is a dash (no data), 0 is 0%', () => {
  assert.equal(formatRate(null), '—');
  assert.equal(formatRate(undefined), '—');
  assert.equal(formatRate(0), '0%');
  assert.equal(formatRate(0.3333), '33.3%');
  assert.equal(formatRate(0.5), '50%');
  assert.equal(formatRate(1), '100%');
});

test('formatDuration: seconds, minutes, hours, days; null is a dash; 0 is a real answer', () => {
  assert.equal(formatDuration(null), '—');
  assert.equal(formatDuration(0), '0 s');
  assert.equal(formatDuration(9), '9 s');
  assert.equal(formatDuration(125), '2 min 5 s');
  assert.equal(formatDuration(3 * 3600 + 20 * 60 + 40), '3 h 20 min');
  assert.equal(formatDuration(2 * 86400 + 5 * 3600), '2 d 5 h');
});

test('resolveRange: all time sends nothing', () => {
  assert.deepEqual(resolveRange({ preset: 'all' }, NOW), { query: '', error: null, label: 'All time' });
  assert.equal(resolveRange({ preset: 'custom', from: '', to: '' }, NOW).query, '');
});

test('resolveRange: "last 7 days" = 7 whole local days including today; the end is the start of tomorrow', () => {
  const r = resolveRange({ preset: '7d' }, NOW);
  const q = new URLSearchParams(r.query.slice(1));
  assert.equal(new Date(q.get('from')).getTime(), new Date(2026, 11, 2).getTime());
  assert.equal(new Date(q.get('to')).getTime(), new Date(2026, 11, 9).getTime());
  assert.equal(r.label, '2026-12-02 to 2026-12-08');
  const r30 = resolveRange({ preset: '30d' }, NOW);
  assert.equal(new Date(new URLSearchParams(r30.query.slice(1)).get('from')).getTime(), new Date(2026, 10, 9).getTime());
});

test('resolveRange: a custom end date includes that whole day (the API end is exclusive)', () => {
  const r = resolveRange({ preset: 'custom', from: '2026-12-01', to: '2026-12-01' }, NOW);
  const q = new URLSearchParams(r.query.slice(1));
  assert.equal(new Date(q.get('from')).getTime(), new Date(2026, 11, 1).getTime());
  assert.equal(new Date(q.get('to')).getTime(), new Date(2026, 11, 2).getTime(), 'one-day range = [1 Dec, 2 Dec)');
  const openEnd = resolveRange({ preset: 'custom', from: '2026-12-01', to: '' }, NOW);
  assert.equal(new URLSearchParams(openEnd.query.slice(1)).get('to'), null);
  const openStart = resolveRange({ preset: 'custom', from: '', to: '2026-12-03' }, NOW);
  assert.equal(new URLSearchParams(openStart.query.slice(1)).get('from'), null);
});

test('resolveRange: a start after the end is an error and sends no query', () => {
  const r = resolveRange({ preset: 'custom', from: '2026-12-05', to: '2026-12-01' }, NOW);
  assert.equal(r.query, '');
  assert.match(r.error, /must not be after/);
});

test('day helpers round-trip and month ends work', () => {
  assert.equal(dayString(NOW), '2026-12-08');
  assert.equal(dayString(startOfLocalDay('2026-12-31')), '2026-12-31');
  const r = resolveRange({ preset: 'custom', from: '2026-12-31', to: '2026-12-31' }, NOW);
  assert.equal(new Date(new URLSearchParams(r.query.slice(1)).get('to')).getTime(), new Date(2027, 0, 1).getTime());
});
