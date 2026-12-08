import { useEffect, useState } from 'react';
import { Link, useRouter } from '../lib/router.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { Button, Icon } from './ui.jsx';
import { NotificationBell } from './NotificationBell.jsx';
import { useRealtime } from '../context/RealtimeContext.jsx';

const LIVE_LABEL = {
  open: ['live-on', 'Live', 'Updates arrive instantly.'],
  connecting: ['live-wait', 'Reconnecting', 'Live updates are reconnecting. The page refreshes every 30 seconds meanwhile.'],
  closed: ['live-off', 'Offline', 'Live updates are off in this tab (too many tabs open, or you were signed out). The page refreshes every 30 seconds.'],
};

function LiveIndicator() {
  const { status } = useRealtime();
  const item = LIVE_LABEL[status];
  if (!item) return null;
  return (
    <span className={`live-pill ${item[0]}`} title={item[2]} role="status" aria-label={`${item[1]}. ${item[2]}`}>
      <span className="live-dot" aria-hidden="true" />
      <span className="live-text">{item[1]}</span>
    </span>
  );
}

const ROLE_LABEL = { admin: 'Admin', deal_manager: 'Deal manager', customer: 'Customer' };

export function Layout({ children }) {
  const { user, logout } = useAuth();
  const { pathname, navigate } = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [pathname]); // close the mobile menu after navigating

  const links = [{ to: '/deals', label: 'Deals' }];
  if (user && user.role === 'customer') links.push({ to: '/reservations', label: 'My reservations' });
  if (user && user.role !== 'customer') links.push({ to: '/staff', label: 'Staff' });

  const active = (to) => (pathname === to || pathname.startsWith(`${to}/`));

  return (
    <div className="app">
      <header className="navbar">
        <div className="container navbar-inner">
          <Link to="/deals" className="brand" aria-label="DealDrop home">
            <span className="brand-mark"><Icon name="bolt" size={18} /></span>
            <span>DealDrop</span>
          </Link>

          {user && (
            <>
              <nav className={`nav ${open ? 'nav-open' : ''}`} aria-label="Main">
                {links.map((l) => (
                  <Link key={l.to} to={l.to} className={`nav-link ${active(l.to) ? 'nav-link-active' : ''}`}>{l.label}</Link>
                ))}
                <div className="nav-user-mobile">
                  <span>{user.name}</span>
                  <Button variant="secondary" size="sm" onClick={logout}>Log out</Button>
                </div>
              </nav>
              <LiveIndicator />
              {user.role === 'customer' && <NotificationBell />}
              <div className="nav-user">
                <div className="avatar" aria-hidden="true">{user.name.slice(0, 1).toUpperCase()}</div>
                <div className="nav-user-text">
                  <strong>{user.name}</strong>
                  <small>{ROLE_LABEL[user.role] || user.role}</small>
                </div>
                <Button variant="ghost" size="sm" onClick={logout}>Log out</Button>
              </div>
              <button type="button" className="menu-toggle" aria-label="Menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
                <Icon name={open ? 'x' : 'menu'} size={22} />
              </button>
            </>
          )}
          {!user && (
            <div className="nav-user">
              <Button variant="ghost" size="sm" onClick={() => navigate('/login')}>Log in</Button>
              <Button size="sm" onClick={() => navigate('/register')}>Sign up</Button>
            </div>
          )}
        </div>
      </header>

      <main className="container main">{children}</main>

      <footer className="footer">
        <div className="container">DealDrop · flash deals with limited stock · demo project, no real payments</div>
      </footer>
    </div>
  );
}
