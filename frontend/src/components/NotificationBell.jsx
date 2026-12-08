import { useEffect, useRef, useState } from 'react';
import { get, post } from '../lib/api.js';
import { useFetch } from '../lib/useFetch.js';
import { friendlyError } from '../lib/messages.js';
import { useRouter } from '../lib/router.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Icon } from './ui.jsx';

function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

// Where a notification leads when it is clicked.
const target = (n) => (n.kind === 'OFFER_RECEIVED' && n.reservation_id ? `/reservations/${n.reservation_id}` : n.deal_id ? `/deals/${n.deal_id}` : '/deals');

// Customers only. Polls the in-app inbox (real-time push replaces this in a later batch).
export function NotificationBell() {
  const { navigate } = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const seen = useRef(null); // highest notification id already shown to the customer
  const { data, reload } = useFetch(() => get('/notifications?limit=15'), [], { live: ['user:notification'] });

  // A brand-new offer pops up as a toast, so it is not missed while looking at another page.
  useEffect(() => {
    if (!data) return;
    const newest = data.data.length ? data.data[0].id : 0;
    if (seen.current !== null) {
      data.data.filter((n) => n.id > seen.current && !n.read_at).reverse()
        .forEach((n) => toast.info(`${n.title}. ${n.kind === 'OFFER_RECEIVED' ? 'Open your notifications to accept it.' : ''}`.trim()));
    }
    seen.current = Math.max(seen.current || 0, newest);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const unread = data ? data.unread_count : 0;
  const items = data ? data.data : [];

  async function openItem(n) {
    setOpen(false);
    try { if (!n.read_at) await post(`/notifications/${n.id}/read`); } catch (err) { toast.error(friendlyError(err)); }
    reload();
    navigate(target(n));
  }
  async function readAll() {
    try { await post('/notifications/read-all'); } catch (err) { toast.error(friendlyError(err)); }
    reload();
  }

  return (
    <div className="bell-wrap" ref={box}>
      <button type="button" className="bell-btn" aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open}
        onClick={() => { setOpen((v) => !v); reload(); }}>
        <Icon name="bell" size={20} />
        {unread > 0 && <span className="bell-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="bell-panel card" role="dialog" aria-label="Notifications">
          <div className="bell-head">
            <strong>Notifications</strong>
            <button type="button" className="link-btn" disabled={unread === 0} onClick={readAll}>Mark all as read</button>
          </div>
          {items.length === 0 && <p className="bell-empty">Nothing yet. If you join a waitlist, offers show up here.</p>}
          <ul className="bell-list">
            {items.map((n) => (
              <li key={n.id}>
                <button type="button" className={`bell-item ${n.read_at ? '' : 'bell-item-unread'}`} onClick={() => openItem(n)}>
                  <span className="bell-dot" aria-hidden="true" />
                  <span className="bell-text">
                    <strong>{n.title}</strong>
                    <span>{n.body}</span>
                    <small>{ago(n.created_at)}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
