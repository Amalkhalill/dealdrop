import { useEffect, useRef } from 'react';

// Small inline SVG icons (no icon library needed).
const PATHS = {
  bolt: 'M13 2 4 14h6l-1 8 9-12h-6z',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  check: 'M5 12.5 10 17.5 19 7.5',
  x: 'M6 6l12 12M18 6 6 18',
  alert: 'M12 8v5m0 3h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  info: 'M12 11v6m0-10h.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
  tag: 'M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM8 8h.01',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  menu: 'M4 7h16M4 12h16M4 17h16',
  card: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
  lock: 'M6 11V8a6 6 0 0 1 12 0v3M5 11h14v10H5z',
  box: 'M21 8 12 3 3 8m18 0-9 5m9-5v8l-9 5m0-8L3 8m9 5v8M3 8v8l9 5',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 3.1a4 4 0 0 1 0 7.8M22 21a7 7 0 0 0-4-6.3',
  book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19V5M9 7h6M9 11h6',
  scale: 'M12 3v18M5 7h14M5 7l-3 8a3 3 0 0 0 6 0zM19 7l-3 8a3 3 0 0 0 6 0zM8 21h8',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm9 16-4-4',
  chart: 'M4 20V10M10 20V4M16 20v-8M22 20H2',
  bell: 'M6 9a6 6 0 0 1 12 0c0 6 2 7.5 2 7.5H4S6 15 6 9zM10 20a2 2 0 0 0 4 0',
  hourglass: 'M6 3h12M6 21h12M8 3v3a4 4 0 0 0 1.6 3.2L12 12l2.4-2.8A4 4 0 0 0 16 6V3M8 21v-3a4 4 0 0 1 1.6-3.2L12 12l2.4 2.8A4 4 0 0 1 16 18v3',
};

export function Icon({ name, size = 18, className = '' }) {
  return (
    <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Spinner({ label = 'Loading' }) {
  return <span className="spinner" role="status" aria-label={label} />;
}

export function Button({ variant = 'primary', size, block, loading, icon, children, className = '', ...rest }) {
  const classes = ['btn', `btn-${variant}`, size ? `btn-${size}` : '', block ? 'btn-block' : '', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={classes} disabled={loading || rest.disabled} {...rest}>
      {loading ? <Spinner /> : icon ? <Icon name={icon} /> : null}
      <span>{children}</span>
    </button>
  );
}

export function Alert({ kind = 'info', title, children, action }) {
  return (
    <div className={`alert alert-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon name={kind === 'success' ? 'check' : kind === 'info' ? 'info' : 'alert'} size={20} />
      <div className="alert-body">
        {title && <strong>{title}</strong>}
        <div>{children}</div>
      </div>
      {action}
    </div>
  );
}

export function EmptyState({ icon = 'box', title, children, action }) {
  return (
    <div className="empty">
      <div className="empty-icon"><Icon name={icon} size={28} /></div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ProgressBar({ value, max, tone }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={`progress ${tone ? `progress-${tone}` : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <div className="progress-bar" style={{ width: `${pct}%` }} />
    </div>
  );
}

// ---- status badges: one place decides the wording and colour of every status -------------
const DEAL = {
  DRAFT: ['Draft', 'neutral'], SCHEDULED: ['Upcoming', 'info'], LIVE: ['Live', 'success'],
  SOLD_OUT: ['Sold out', 'warning'], ENDED: ['Ended', 'neutral'],
};
const RESERVATION = {
  ACTIVE_HOLD: ['On hold', 'info'], PAYMENT_PENDING: ['Payment processing', 'warning'],
  CONFIRMED: ['Confirmed', 'success'], CANCELLED: ['Cancelled', 'neutral'], EXPIRED: ['Expired', 'danger'],
  OFFERED: ['Waitlist offer', 'info'],
};
const PAYMENT = {
  PENDING: ['Processing', 'warning'], APPROVED: ['Approved', 'success'], DECLINED: ['Declined', 'danger'],
  ABANDONED: ['Not completed', 'neutral'], REFUNDED: ['Refunded', 'neutral'],
};

function makeBadge(table) {
  return function StatusBadge({ status }) {
    const [label, tone] = table[status] || [status, 'neutral'];
    return <span className={`badge badge-${tone}`}>{status === 'LIVE' && <span className="dot" />}{label}</span>;
  };
}
export const DealBadge = makeBadge(DEAL);
export const ReservationBadge = makeBadge(RESERVATION);
export const PaymentBadge = makeBadge(PAYMENT);
export const dealStatusLabel = (s) => (DEAL[s] ? DEAL[s][0] : s);
export const reservationStatusLabel = (s) => (RESERVATION[s] ? RESERVATION[s][0] : s);

// ---- confirmation dialog -------------------------------------------------------------------
export function ConfirmDialog({ title, children, confirmLabel = 'Confirm', cancelLabel = 'Keep it', danger, busy, onConfirm, onCancel }) {
  const confirmRef = useRef(null);
  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h2 id="dialog-title">{title}</h2>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>{cancelLabel}</Button>
          <button ref={confirmRef} type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy && <Spinner />}<span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function Field({ label, error, hint, children, htmlFor }) {
  return (
    <div className={`field ${error ? 'field-error' : ''}`}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error && <small className="hint">{hint}</small>}
      {error && <small className="error-text" role="alert">{error}</small>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function LoadingBlock({ label = 'Loading' }) {
  return <div className="loading-block"><Spinner label={label} /><span>{label}…</span></div>;
}
