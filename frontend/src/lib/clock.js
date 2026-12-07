import { useEffect, useState } from 'react';

// Countdowns must follow the SERVER's clock (the database decides when a hold ends), not the
// visitor's computer, which may be minutes off. Every API answer that carries "server_time"
// updates this offset.
let offsetMs = 0;
export function syncServerTime(serverTimeIso) {
  const t = new Date(serverTimeIso).getTime();
  if (!Number.isNaN(t)) offsetMs = t - Date.now();
}
export const nowMs = () => Date.now() + offsetMs;

// One shared 1-second ticker for the whole page (not one timer per countdown).
const listeners = new Set();
let timer = null;
function subscribe(fn) {
  listeners.add(fn);
  if (!timer) timer = setInterval(() => listeners.forEach((l) => l(nowMs())), 1000);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && timer) { clearInterval(timer); timer = null; }
  };
}

export function useNow() {
  const [now, setNow] = useState(nowMs());
  useEffect(() => { setNow(nowMs()); return subscribe(setNow); }, []);
  return now;
}

export function msUntil(iso, now = nowMs()) {
  return new Date(iso).getTime() - now;
}

const two = (n) => String(n).padStart(2, '0');
export function splitDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return { days: Math.floor(total / 86400), hours: Math.floor((total % 86400) / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60 };
}
// 2d 03:12:45   /   1:05:09   /   09:41
export function formatDuration(ms) {
  const { days, hours, minutes, seconds } = splitDuration(ms);
  if (days > 0) return `${days}d ${two(hours)}:${two(minutes)}:${two(seconds)}`;
  if (hours > 0) return `${hours}:${two(minutes)}:${two(seconds)}`;
  return `${two(minutes)}:${two(seconds)}`;
}
export { two };
