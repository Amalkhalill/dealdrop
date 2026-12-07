import { useAuth } from '../context/AuthContext.jsx';
import { Link } from '../lib/router.jsx';
import { Alert, PageHeader } from '../components/ui.jsx';

// Staff screens (deal management, users, ledger, reconciliation) are built in the next batch.
export function StaffHomePage() {
  const { user } = useAuth();
  const roleName = user.role === 'admin' ? 'Admin' : 'Deal manager';
  return (
    <>
      <PageHeader title={`Welcome, ${user.name}`} subtitle={`You are signed in as ${roleName}.`} />
      <Alert kind="info" title="Staff tools are coming in the next release">
        Deal creation and scheduling, user management, the stock ledger and the reconciliation report are not part of this release yet.
        Until then you can browse the same deal pages customers see.
      </Alert>
      <p><Link to="/deals" className="btn btn-primary"><span>Browse deals</span></Link></p>
    </>
  );
}
