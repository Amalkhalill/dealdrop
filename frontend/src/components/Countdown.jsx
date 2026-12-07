import { useEffect, useRef } from 'react';
import { formatDuration, msUntil, splitDuration, two, useNow } from '../lib/clock.js';

// Counts down to an ISO time on the SERVER's clock. onDone fires once when it reaches zero.
function useDone(remaining, onDone, key) {
  const fired = useRef(null);
  useEffect(() => {
    if (remaining <= 0 && fired.current !== key) {
      fired.current = key;
      if (onDone) onDone();
    }
    if (remaining > 0) fired.current = null;
  }, [remaining, onDone, key]);
}

export function Countdown({ to, onDone, className = '' }) {
  const now = useNow();
  const remaining = msUntil(to, now);
  useDone(remaining, onDone, to);
  return <time className={`countdown ${remaining <= 60000 ? 'countdown-urgent' : ''} ${className}`} dateTime={to}>{formatDuration(remaining)}</time>;
}

// Big boxes for "goes live in ..."
export function CountdownBoxes({ to, onDone }) {
  const now = useNow();
  const remaining = msUntil(to, now);
  useDone(remaining, onDone, to);
  const { days, hours, minutes, seconds } = splitDuration(remaining);
  const boxes = [['Days', days], ['Hours', hours], ['Min', minutes], ['Sec', seconds]];
  return (
    <div className="countdown-boxes" role="timer" aria-label="Time until go-live">
      {boxes.map(([label, value]) => (
        <div className="cd-box" key={label}><strong>{two(value)}</strong><span>{label}</span></div>
      ))}
    </div>
  );
}

// A bar that drains while a hold runs down.
export function HoldBar({ from, to }) {
  const now = useNow();
  const total = new Date(to).getTime() - new Date(from).getTime();
  const left = Math.max(0, msUntil(to, now));
  const pct = total > 0 ? Math.min(100, (left / total) * 100) : 0;
  return (
    <div className={`progress ${left <= 60000 ? 'progress-danger' : 'progress-brand'}`} aria-hidden="true">
      <div className="progress-bar" style={{ width: `${pct}%` }} />
    </div>
  );
}
