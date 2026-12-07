import { useState } from 'react';
import { Link, useRouter } from '../lib/router.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { friendlyError } from '../lib/messages.js';
import { Alert, Button, Field, Icon } from '../components/ui.jsx';

const DEMO = [
  { label: 'Customer', email: 'customer01@dealdrop.test', password: 'Customer@12345' },
  { label: 'Deal manager', email: 'manager@dealdrop.test', password: 'Manager@12345' },
  { label: 'Admin', email: 'admin@dealdrop.test', password: 'Admin@12345' },
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Only follow "?next=/something" when it is a path on this site (never another website).
function safeNext(search) {
  const next = new URLSearchParams(search).get('next');
  return next && next.startsWith('/') && !next.startsWith('//') ? next : null;
}

function AuthShell({ title, subtitle, children, footer }) {
  return (
    <div className="auth-wrap">
      <div className="auth-intro">
        <div className="brand-mark brand-mark-lg"><Icon name="bolt" size={26} /></div>
        <h1>Flash deals. Real stock. Reserve in seconds.</h1>
        <p>Limited units go live at an exact time. Hold yours, pay within the timer, and the system guarantees nobody gets more than exists.</p>
        <ul className="ticks">
          <li><Icon name="check" /> Units are held for you while you pay</li>
          <li><Icon name="check" /> Never oversold, never charged twice</li>
          <li><Icon name="check" /> Live countdowns on the server's clock</li>
        </ul>
      </div>
      <div className="card auth-card">
        <h2>{title}</h2>
        <p className="muted">{subtitle}</p>
        {children}
        <div className="auth-footer">{footer}</div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { login } = useAuth();
  const { search, navigate } = useRouter();
  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    const next = {};
    if (!EMAIL.test(form.email.trim())) next.email = 'Enter a valid email address';
    if (!form.password) next.password = 'Enter your password';
    setErrors(next);
    setFormError('');
    if (Object.keys(next).length) return;

    setBusy(true);
    try {
      const user = await login(form.email.trim(), form.password);
      navigate(safeNext(search) || (user.role === 'customer' ? '/deals' : '/staff'), { replace: true });
    } catch (err) {
      setFormError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Log in to reserve deals and manage your holds."
      footer={<>New to DealDrop? <Link to="/register">Create an account</Link></>}
    >
      <form onSubmit={submit} noValidate>
        {formError && <Alert kind="error">{formError}</Alert>}
        <Field label="Email" htmlFor="email" error={errors.email}>
          <input id="email" type="email" autoComplete="email" className="input" value={form.email} onChange={set('email')} placeholder="you@example.com" />
        </Field>
        <Field label="Password" htmlFor="password" error={errors.password}>
          <input id="password" type="password" autoComplete="current-password" className="input" value={form.password} onChange={set('password')} placeholder="Your password" />
        </Field>
        <Button type="submit" block size="lg" loading={busy}>Log in</Button>
      </form>

      <div className="demo-box">
        <small>Demo accounts (click to fill)</small>
        <div className="demo-buttons">
          {DEMO.map((d) => (
            <button key={d.label} type="button" className="chip" onClick={() => setForm({ email: d.email, password: d.password })}>{d.label}</button>
          ))}
        </div>
      </div>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const { navigate } = useRouter();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = 'Enter your name';
    if (!EMAIL.test(form.email.trim())) next.email = 'Enter a valid email address';
    if (form.password.length < 8) next.password = 'Use at least 8 characters';
    else if (new TextEncoder().encode(form.password).length > 72) next.password = 'Use at most 72 bytes';
    if (form.confirm !== form.password) next.confirm = 'The passwords do not match';
    setErrors(next);
    setFormError('');
    if (Object.keys(next).length) return;

    setBusy(true);
    try {
      await register(form.name.trim(), form.email.trim(), form.password);
      navigate('/deals', { replace: true });
    } catch (err) {
      // The API can point at the exact field that is wrong.
      if (err.code === 'VALIDATION_ERROR' && Array.isArray(err.details)) {
        const fields = {};
        err.details.forEach((d) => { if (d.path) fields[d.path] = d.message; });
        setErrors(fields);
      }
      setFormError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="It takes a few seconds. No payment details needed."
      footer={<>Already have an account? <Link to="/login">Log in</Link></>}
    >
      <form onSubmit={submit} noValidate>
        {formError && <Alert kind="error">{formError}</Alert>}
        <Field label="Full name" htmlFor="name" error={errors.name}>
          <input id="name" className="input" autoComplete="name" value={form.name} onChange={set('name')} placeholder="Sara Khan" />
        </Field>
        <Field label="Email" htmlFor="reg-email" error={errors.email}>
          <input id="reg-email" type="email" className="input" autoComplete="email" value={form.email} onChange={set('email')} placeholder="you@example.com" />
        </Field>
        <Field label="Password" htmlFor="reg-password" error={errors.password} hint="At least 8 characters">
          <input id="reg-password" type="password" className="input" autoComplete="new-password" value={form.password} onChange={set('password')} />
        </Field>
        <Field label="Confirm password" htmlFor="confirm" error={errors.confirm}>
          <input id="confirm" type="password" className="input" autoComplete="new-password" value={form.confirm} onChange={set('confirm')} />
        </Field>
        <Button type="submit" block size="lg" loading={busy}>Create account</Button>
      </form>
    </AuthShell>
  );
}
