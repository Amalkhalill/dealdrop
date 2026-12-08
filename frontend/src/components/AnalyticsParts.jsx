import { useMemo, useState } from 'react';
import { Alert, Button, LoadingBlock } from './ui.jsx';
import { get } from '../lib/api.js';
import { formatDuration, formatRate, PRESETS, resolveRange } from '../lib/analytics.js';
import { friendlyError } from '../lib/messages.js';
import { useFetch } from '../lib/useFetch.js';

// The date range chosen on screen, and the API query it turns into.
export function useRange(initial = 'all') {
  const [range, setRange] = useState({ preset: initial, from: '', to: '' });
  const resolved = useMemo(() => resolveRange(range), [range]);
  return { range, setRange, resolved };
}

export function RangeBar({ range, setRange, resolved }) {
  const set = (patch) => setRange((r) => ({ ...r, ...patch }));
  return (
    <div className="range-bar">
      <div className="tabs-scroll range-tabs">
        <div className="tabs" role="tablist" aria-label="Date range">
          {PRESETS.map((p) => (
            <button key={p.key} type="button" role="tab" aria-selected={range.preset === p.key}
              className={`tab ${range.preset === p.key ? 'tab-active' : ''}`} onClick={() => set({ preset: p.key })}>{p.label}</button>
          ))}
        </div>
      </div>
      {range.preset === 'custom' && (
        <div className="range-dates">
          <label>From <input className="input" type="date" value={range.from} max={range.to || undefined} onChange={(e) => set({ from: e.target.value })} /></label>
          <label>To (included) <input className="input" type="date" value={range.to} min={range.from || undefined} onChange={(e) => set({ to: e.target.value })} /></label>
        </div>
      )}
      {resolved.error
        ? <p className="field-error-text" role="alert">{resolved.error}</p>
        : <p className="muted range-label">Showing: {resolved.label}</p>}
    </div>
  );
}

export function MetricCard({ label, value, sub, note }) {
  return (
    <div className="card metric-card">
      <span className="muted">{label}</span>
      <strong className={value === '—' ? 'metric-empty' : ''}>{value}</strong>
      {sub && <small>{sub}</small>}
      {note && <small className="muted">{note}</small>}
    </div>
  );
}

export function BasisNotes({ basis }) {
  if (!basis) return null;
  return (
    <details className="card basis-card">
      <summary>How these numbers are measured</summary>
      <ul>
        {Object.entries(basis).map(([key, text]) => <li key={key}>{text}</li>)}
      </ul>
      <p className="muted">A dash means there is nothing to measure yet (the denominator is 0). It is not the same as 0%.</p>
    </details>
  );
}

const count = (n, whole) => `${n} of ${whole}`;

// Five headline numbers. `s` is either one deal's analytics or the summary of many deals.
export function Headline({ reservations, payments, waitlist, soldOutSeconds, soldOutNote }) {
  return (
    <div className="metric-grid">
      <MetricCard label="Time to sell out" value={formatDuration(soldOutSeconds)} sub={soldOutNote} />
      <MetricCard label="Reservation conversion" value={formatRate(reservations.conversion_rate)}
        sub={reservations.finished ? `${count(reservations.confirmed, reservations.finished)} holds ended in a purchase` : 'No finished holds yet'} />
      <MetricCard label="Expired-hold rate" value={formatRate(reservations.expired_rate)}
        sub={reservations.finished ? `${count(reservations.expired, reservations.finished)} holds ran out` : 'No finished holds yet'} />
      <MetricCard label="Payment attempt failure rate" value={formatRate(payments.failure_rate)}
        sub={payments.attempts ? `${payments.declined + payments.abandoned} failed of ${payments.attempts} attempts` : 'No payment attempts yet'}
        note="A retry counts as a new attempt" />
      <MetricCard label="Waitlist conversion" value={formatRate(waitlist.conversion_rate)}
        sub={waitlist.decided ? `${count(waitlist.accepted, waitlist.decided)} offers were taken` : 'No waitlist decisions yet'} />
    </div>
  );
}

function Breakdown({ title, items }) {
  return (
    <div className="card breakdown">
      <h3>{title}</h3>
      <dl>
        {items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
    </div>
  );
}

// The "Analytics" tab of one deal.
export function DealAnalyticsPanel({ dealId }) {
  const { range, setRange, resolved } = useRange('all');
  const { data, error, loading, reload } = useFetch(
    () => get(`/deals/${dealId}/analytics${resolved.query}`),
    [dealId, resolved.query],
    { live: ['deal'], throttleMs: 5000, enabled: !resolved.error },
  );
  const a = data && data.analytics;

  return (
    <>
      <RangeBar range={range} setRange={setRange} resolved={resolved} />
      {error && !data && <Alert kind="error" title="Could not load analytics" action={<Button variant="secondary" size="sm" onClick={reload}>Retry</Button>}>{friendlyError(error)}</Alert>}
      {loading && !data && !error && !resolved.error && <LoadingBlock label="Loading analytics" />}
      {a && (
        <>
          <Headline reservations={a.reservations} payments={a.payments} waitlist={a.waitlist}
            soldOutSeconds={a.time_to_sell_out.seconds}
            soldOutNote={a.time_to_sell_out.seconds === null ? 'Never ran out of units' : 'From go-live until the last unit was reserved'} />
          <div className="breakdown-grid">
            <Breakdown title="Holds" items={[['Confirmed', a.reservations.confirmed], ['Cancelled', a.reservations.cancelled], ['Expired', a.reservations.expired], ['Still open', a.reservations.open]]} />
            <Breakdown title="Payment attempts" items={[['Approved', a.payments.approved], ['Declined', a.payments.declined], ['Abandoned', a.payments.abandoned], ['Refunded', a.payments.refunded], ['Pending', a.payments.pending]]} />
            <Breakdown title="Waitlist" items={[['Joined', a.waitlist.joined], ['Accepted', a.waitlist.accepted], ['Missed or declined', a.waitlist.missed], ['Left the queue', a.waitlist.cancelled], ['Closed', a.waitlist.closed], ['Waiting now', a.waitlist.waiting + a.waitlist.offered]]} />
          </div>
          <BasisNotes basis={data.basis} />
        </>
      )}
    </>
  );
}
