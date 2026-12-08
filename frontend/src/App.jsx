import { Layout } from './components/Layout.jsx';
import { EmptyState, LoadingBlock } from './components/ui.jsx';
import { useAuth } from './context/AuthContext.jsx';
import { Link, matchPath, Redirect, useRouter } from './lib/router.jsx';
import { LoginPage, RegisterPage } from './pages/AuthPages.jsx';
import { CheckoutPage } from './pages/CheckoutPage.jsx';
import { DealDetailPage } from './pages/DealDetailPage.jsx';
import { DealsPage } from './pages/DealsPage.jsx';
import { ReservationDetailPage } from './pages/ReservationDetailPage.jsx';
import { ReservationsPage } from './pages/ReservationsPage.jsx';
import { AnalyticsPage } from './pages/staff/AnalyticsPage.jsx';
import { DealFormPage } from './pages/staff/DealFormPage.jsx';
import { ReconciliationPage } from './pages/staff/ReconciliationPage.jsx';
import { StaffDashboard } from './pages/staff/StaffDashboard.jsx';
import { StaffDealDetailPage } from './pages/staff/StaffDealDetailPage.jsx';
import { StaffDealsPage } from './pages/staff/StaffDealsPage.jsx';
import { StaffReservationsPage } from './pages/staff/StaffReservationsPage.jsx';
import { UsersPage } from './pages/staff/UsersPage.jsx';

// access: 'public' (login/register), 'user' (any signed-in role), 'customer' (customers only),
// 'staff' (admin + deal manager), 'admin' (admin only).
// This only decides what to SHOW. The API enforces every permission again on the server.
const ROUTES = [
  { path: '/', access: 'user', render: () => <Redirect to="/deals" /> },
  { path: '/login', access: 'public', render: () => <LoginPage /> },
  { path: '/register', access: 'public', render: () => <RegisterPage /> },
  { path: '/deals', access: 'user', render: () => <DealsPage /> },
  { path: '/deals/:id', access: 'user', render: (p) => <DealDetailPage key={p.id} id={p.id} /> },
  { path: '/reservations', access: 'customer', render: () => <ReservationsPage /> },
  { path: '/reservations/:id', access: 'customer', render: (p) => <ReservationDetailPage key={p.id} id={p.id} /> },
  { path: '/reservations/:id/checkout', access: 'customer', render: (p) => <CheckoutPage key={p.id} id={p.id} /> },
  { path: '/staff', access: 'staff', render: () => <StaffDashboard /> },
  { path: '/staff/deals', access: 'staff', render: () => <StaffDealsPage /> },
  { path: '/staff/deals/new', access: 'staff', render: () => <DealFormPage /> },
  { path: '/staff/deals/:id', access: 'staff', render: (p) => <StaffDealDetailPage key={p.id} id={p.id} /> },
  { path: '/staff/deals/:id/edit', access: 'staff', render: (p) => <DealFormPage key={p.id} id={p.id} /> },
  { path: '/staff/reservations', access: 'staff', render: () => <StaffReservationsPage /> },
  { path: '/staff/analytics', access: 'staff', render: () => <AnalyticsPage /> },
  { path: '/staff/reconciliation', access: 'staff', render: () => <ReconciliationPage /> },
  { path: '/staff/users', access: 'admin', render: () => <UsersPage /> },
];

function NotFound() {
  return <EmptyState icon="box" title="Page not found" action={<Link to="/deals" className="btn btn-primary"><span>Go to deals</span></Link>}>The page you are looking for does not exist.</EmptyState>;
}

export default function App() {
  const { user, loading } = useAuth();
  const { pathname, search } = useRouter();

  let match = null;
  for (const route of ROUTES) {
    const params = matchPath(route.path, pathname);
    if (params) { match = { route, params }; break; }
  }

  let content;
  if (loading) content = <LoadingBlock label="Starting" />;
  else if (!match) content = <NotFound />;
  else if (match.route.access === 'public') {
    content = user ? <Redirect to={user.role === 'customer' ? '/deals' : '/staff'} /> : match.route.render(match.params);
  } else if (!user) {
    content = <Redirect to={`/login?next=${encodeURIComponent(pathname + search)}`} />;
  } else if (match.route.access === 'customer' && user.role !== 'customer') {
    content = <EmptyState icon="lock" title="Customers only" action={<Link to="/staff" className="btn btn-primary"><span>Staff home</span></Link>}>Reservations and checkout belong to customer accounts.</EmptyState>;
  } else if (match.route.access === 'staff' && user.role === 'customer') {
    content = <EmptyState icon="lock" title="Staff only" action={<Link to="/deals" className="btn btn-primary"><span>Back to deals</span></Link>}>This area is for staff accounts.</EmptyState>;
  } else if (match.route.access === 'admin' && user.role !== 'admin') {
    content = <EmptyState icon="lock" title="Admins only" action={<Link to="/staff" className="btn btn-primary"><span>Staff home</span></Link>}>Only administrators can manage users.</EmptyState>;
  } else {
    content = match.route.render(match.params);
  }

  return <Layout>{content}</Layout>;
}
