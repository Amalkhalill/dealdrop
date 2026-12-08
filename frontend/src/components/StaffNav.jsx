import { Link, useRouter } from '../lib/router.jsx';

// Sub-navigation shown on every staff page. The Users tab is for Admins only.
export function StaffNav({ role }) {
  const { pathname } = useRouter();
  const items = [
    { to: '/staff', label: 'Dashboard', exact: true },
    { to: '/staff/deals', label: 'Deals' },
    { to: '/staff/reservations', label: 'Reservations' },
    { to: '/staff/analytics', label: 'Analytics' },
    { to: '/staff/reconciliation', label: 'Reconciliation' },
  ];
  if (role === 'admin') items.push({ to: '/staff/users', label: 'Users' });
  const isActive = (i) => (i.exact ? pathname === i.to : pathname === i.to || pathname.startsWith(`${i.to}/`));
  return (
    <div className="tabs-scroll">
      <nav className="tabs" aria-label="Staff sections">
        {items.map((i) => (
          <Link key={i.to} to={i.to} className={`tab ${isActive(i) ? 'tab-active' : ''}`}>{i.label}</Link>
        ))}
      </nav>
    </div>
  );
}
