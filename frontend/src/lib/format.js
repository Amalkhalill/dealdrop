const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const formatMoney = (value) => money.format(Number(value));

export function formatDateTime(iso) {
  return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

export function discountPercent(original, price) {
  const o = Number(original);
  const p = Number(price);
  if (!o || p >= o) return 0;
  return Math.round(((o - p) / o) * 100);
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function formatCard(raw) {
  return String(raw).replace(/\D/g, '').slice(0, 19).replace(/(.{4})/g, '$1 ').trim();
}
