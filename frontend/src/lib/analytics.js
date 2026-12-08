// Pure helpers for the analytics screens (no React), so they can be tested with node.

export const PRESETS = [
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom' },
];

const pad = (n) => String(n).padStart(2, '0');
// "2026-12-08" for the browser's LOCAL calendar day.
export const dayString = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// "2026-12-08" -> midnight at the start of that day in the user's own time zone.
export function startOfLocalDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);

// Turns the choice on screen into the API query. The API range is [from, to): `to` is NOT included,
// so "until 8 Dec" is sent as "before the start of 9 Dec". Instants are exact, so the server never guesses a time zone.
//   { query: '?from=...&to=...' | '', error: string | null, label: string }
export function resolveRange({ preset, from, to }, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start = null;
  let endExclusive = null;
  let label = 'All time';

  if (preset === '7d' || preset === '30d') {
    const days = preset === '7d' ? 7 : 30;
    start = addDays(today, -(days - 1));
    endExclusive = addDays(today, 1);
    label = `${dayString(start)} to ${dayString(today)}`;
  } else if (preset === 'custom') {
    if (!from && !to) return { query: '', error: null, label: 'All time' };
    if (from && to && from > to) return { query: '', error: 'The start date must not be after the end date.', label: '' };
    if (from) start = startOfLocalDay(from);
    if (to) endExclusive = addDays(startOfLocalDay(to), 1);
    label = `${from || 'the beginning'} to ${to || 'now'}`;
  }

  const params = [];
  if (start) params.push(`from=${encodeURIComponent(start.toISOString())}`);
  if (endExclusive) params.push(`to=${encodeURIComponent(endExclusive.toISOString())}`);
  return { query: params.length ? `?${params.join('&')}` : '', error: null, label };
}

// A rate is a fraction 0..1, or null when there is nothing to divide by (shown as a dash, never as 0%).
export function formatRate(rate) {
  if (rate === null || rate === undefined) return '—';
  const percent = Math.round(rate * 1000) / 10;
  return `${percent}%`;
}

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined) return '—';
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}
