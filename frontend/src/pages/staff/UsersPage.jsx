import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { Alert, Button, ConfirmDialog, EmptyState, Field, Icon, LoadingBlock, PageHeader } from '../../components/ui.jsx';
import { Pager } from '../../components/Pager.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { get, patch, post } from '../../lib/api.js';
import { friendlyError } from '../../lib/messages.js';
import { ROLE_LABEL } from '../../lib/staff.js';
import { useDebounced } from '../../lib/useDebounced.js';
import { useFetch } from '../../lib/useFetch.js';

function CreateStaffDialog({ onClose, onCreated }) {
  const toast = useToast();
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'deal_manager' });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setErrors((x) => ({ ...x, [k]: undefined })); };

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function submit(e) {
    e.preventDefault();
    const found = {};
    if (!form.name.trim()) found.name = 'Name is required';
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) found.email = 'Enter a valid email address';
    if (form.password.length < 8) found.password = 'At least 8 characters';
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await post('/users', { name: form.name.trim(), email: form.email.trim(), password: form.password, role: form.role });
      toast.success('Staff account created.');
      onCreated();
    } catch (err) {
      const mapped = {};
      (Array.isArray(err.details) ? err.details : []).forEach((d) => { if (d.path) mapped[d.path] = d.message; });
      if (err.code === 'EMAIL_TAKEN') mapped.email = friendlyError(err);
      setErrors(mapped);
      setServerError(Object.keys(mapped).length ? null : friendlyError(err));
    } finally { setBusy(false); }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="new-staff-title" onSubmit={submit} noValidate>
        <h2 id="new-staff-title">Add a staff account</h2>
        {serverError && <Alert kind="error">{serverError}</Alert>}
        <Field label="Name" htmlFor="s-name" error={errors.name}><input id="s-name" className="input" value={form.name} onChange={set('name')} disabled={busy} autoFocus /></Field>
        <Field label="Email" htmlFor="s-email" error={errors.email}><input id="s-email" type="email" className="input" value={form.email} onChange={set('email')} disabled={busy} autoComplete="off" /></Field>
        <Field label="Temporary password" htmlFor="s-pass" error={errors.password} hint="Share it securely. At least 8 characters.">
          <input id="s-pass" type="password" className="input" value={form.password} onChange={set('password')} disabled={busy} autoComplete="new-password" />
        </Field>
        <Field label="Role" htmlFor="s-role" error={errors.role}>
          <select id="s-role" className="input" value={form.role} onChange={set('role')} disabled={busy}>
            <option value="deal_manager">Deal manager</option>
            <option value="admin">Admin</option>
          </select>
        </Field>
        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" loading={busy}>Create account</Button>
        </div>
      </form>
    </div>
  );
}

export function UsersPage() {
  const { user: me } = useAuth();
  const toast = useToast();
  const [role, setRole] = useState('');
  const [active, setActive] = useState('');
  const [text, setText] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState(null); // { user, change: {is_active} | {role}, title, body }
  const [busy, setBusy] = useState(false);
  const q = useDebounced(text.trim(), 300);
  useEffect(() => { setPage(1); }, [role, active, q]);

  const qs = `page=${page}&page_size=20${role ? `&role=${role}` : ''}${active ? `&is_active=${active}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  const { data, error, loading, reload } = useFetch(() => get(`/users?${qs}`), [qs]);

  async function apply() {
    setBusy(true);
    try {
      await patch(`/users/${confirm.user.id}`, confirm.change);
      toast.success('User updated.');
      reload();
    } catch (err) {
      toast.error(friendlyError(err));
    } finally { setBusy(false); setConfirm(null); }
  }

  const askActive = (u) => setConfirm({
    user: u, change: { is_active: !u.is_active },
    title: u.is_active ? `Deactivate ${u.name}?` : `Reactivate ${u.name}?`,
    body: u.is_active ? 'They lose access immediately, including any session that is already open.' : 'They will be able to log in again.',
    label: u.is_active ? 'Deactivate' : 'Reactivate', danger: u.is_active,
  });
  const askRole = (u, newRole) => {
    if (newRole === u.role) return;
    setConfirm({ user: u, change: { role: newRole }, title: `Change ${u.name} to ${ROLE_LABEL[newRole]}?`, body: 'Their permissions change immediately.', label: 'Change role' });
  };

  return (
    <>
      <PageHeader title="Users" subtitle="Create staff accounts, change roles and deactivate access."
        actions={<Button icon="plus" onClick={() => setCreating(true)}>Add staff</Button>} />
      <StaffNav role={me.role} />

      <div className="toolbar">
        <div className="filters">
          <select className="input" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="">All roles</option>
            {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className="input" aria-label="Account status" value={active} onChange={(e) => setActive(e.target.value)}>
            <option value="">Active and inactive</option>
            <option value="true">Active</option>
            <option value="false">Deactivated</option>
          </select>
        </div>
        <div className="search">
          <Icon name="search" size={16} />
          <input className="input" type="search" placeholder="Search name or email" aria-label="Search users" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </div>

      {loading && !data && <LoadingBlock label="Loading users" />}
      {error && !data && <Alert kind="error" title="Could not load users">{friendlyError(error)}</Alert>}
      {data && data.data.length === 0 && <EmptyState icon="users" title="No users found">Nothing matches these filters.</EmptyState>}
      {data && data.data.length > 0 && (
        <div className="card table-wrap">
          <table className="table">
            <thead><tr><th>User</th><th>Role</th><th>Status</th><th className="num">Actions</th></tr></thead>
            <tbody>
              {data.data.map((u) => {
                const self = u.id === me.id;
                return (
                  <tr key={u.id}>
                    <td><strong>{u.name}</strong>{self && <span className="badge badge-info you">You</span>}<div className="cell-sub">{u.email}</div></td>
                    <td>
                      <select className="input select-sm" aria-label={`Role of ${u.name}`} value={u.role} disabled={self} onChange={(e) => askRole(u, e.target.value)}>
                        {Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </td>
                    <td><span className={`badge ${u.is_active ? 'badge-success' : 'badge-danger'}`}>{u.is_active ? 'Active' : 'Deactivated'}</span></td>
                    <td className="num"><Button size="sm" variant={u.is_active ? 'secondary' : 'primary'} disabled={self} onClick={() => askActive(u)}>{u.is_active ? 'Deactivate' : 'Reactivate'}</Button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={page} pageSize={20} total={data.total} onPage={setPage} />}

      {creating && <CreateStaffDialog onClose={() => setCreating(false)} onCreated={() => { setCreating(false); reload(); }} />}
      {confirm && (
        <ConfirmDialog title={confirm.title} confirmLabel={confirm.label} cancelLabel="Cancel" danger={confirm.danger} busy={busy} onConfirm={apply} onCancel={() => setConfirm(null)}>
          <p>{confirm.body}</p>
        </ConfirmDialog>
      )}
    </>
  );
}
