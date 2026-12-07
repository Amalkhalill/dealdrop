import { useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { Alert, Button, EmptyState, Field, LoadingBlock, PageHeader } from '../../components/ui.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { get, patch, post } from '../../lib/api.js';
import { friendlyError } from '../../lib/messages.js';
import { Link, useRouter } from '../../lib/router.jsx';
import { canManageDeal, fromLocalInput, isEditableStatus, toLocalInput } from '../../lib/staff.js';
import { useFetch } from '../../lib/useFetch.js';

const hourFromNow = (h) => toLocalInput(new Date(Math.ceil((Date.now() + h * 3600e3) / 900e3) * 900e3).toISOString());

function emptyForm() {
  return {
    title: '', description: '', image_url: '', original_price: '', deal_price: '', total_stock: '',
    go_live_at: hourFromNow(1), ends_at: hourFromNow(3), per_customer_limit: '2', hold_minutes: '10',
  };
}

function formFromDeal(d) {
  return {
    title: d.title, description: d.description || '', image_url: d.image_url || '',
    original_price: String(d.original_price), deal_price: String(d.deal_price), total_stock: String(d.total_stock),
    go_live_at: toLocalInput(d.go_live_at), ends_at: toLocalInput(d.ends_at),
    per_customer_limit: String(d.per_customer_limit), hold_minutes: String(d.hold_minutes),
  };
}

// Mirrors the server rules so people get instant feedback. The server still checks everything.
function validate(f) {
  const e = {};
  const int = (v) => /^\d+$/.test(String(v).trim());
  const money = (v) => /^\d+(\.\d{1,2})?$/.test(String(v).trim()) && Number(v) > 0;
  if (!f.title.trim()) e.title = 'Title is required';
  if (f.image_url.trim() && !/^https?:\/\/\S+$/i.test(f.image_url.trim())) e.image_url = 'Must start with http:// or https://';
  if (!money(f.original_price)) e.original_price = 'Enter a price like 99.99';
  if (!money(f.deal_price)) e.deal_price = 'Enter a price like 49.99';
  if (!e.original_price && !e.deal_price && Number(f.deal_price) > Number(f.original_price)) e.deal_price = 'Deal price cannot be higher than the original price';
  if (!int(f.total_stock) || Number(f.total_stock) < 1) e.total_stock = 'Whole number, at least 1';
  if (!int(f.per_customer_limit) || Number(f.per_customer_limit) < 1) e.per_customer_limit = 'Whole number, at least 1';
  else if (!e.total_stock && Number(f.per_customer_limit) > Number(f.total_stock)) e.per_customer_limit = 'Cannot be more than the total stock';
  if (!int(f.hold_minutes) || Number(f.hold_minutes) < 1 || Number(f.hold_minutes) > 1440) e.hold_minutes = 'Between 1 and 1440 minutes';
  if (!f.go_live_at) e.go_live_at = 'Pick a go-live time';
  if (!f.ends_at) e.ends_at = 'Pick an end time';
  if (f.go_live_at && f.ends_at && new Date(f.go_live_at) >= new Date(f.ends_at)) e.ends_at = 'End time must be after the go-live time';
  return e;
}

function toPayload(f) {
  return {
    title: f.title.trim(), description: f.description.trim(), image_url: f.image_url.trim() || null,
    original_price: Number(f.original_price), deal_price: Number(f.deal_price), total_stock: Number(f.total_stock),
    go_live_at: fromLocalInput(f.go_live_at), ends_at: fromLocalInput(f.ends_at),
    per_customer_limit: Number(f.per_customer_limit), hold_minutes: Number(f.hold_minutes),
  };
}

function DealForm({ initial, id }) {
  const { navigate } = useRouter();
  const toast = useToast();
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (key) => (e) => { setForm((f) => ({ ...f, [key]: e.target.value })); setErrors((x) => ({ ...x, [key]: undefined })); };

  async function submit(e) {
    e.preventDefault();
    setServerError(null);
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const body = toPayload(form);
      const res = id ? await patch(`/deals/${id}`, body) : await post('/deals', body);
      toast.success(id ? 'Deal saved.' : 'Deal created as a draft. Schedule it when you are ready.');
      navigate(`/staff/deals/${res.deal.id}`);
    } catch (err) {
      const mapped = {};
      const rest = [];
      (Array.isArray(err.details) ? err.details : []).forEach((d) => { if (d.path && form[d.path] !== undefined) mapped[d.path] = d.message; else rest.push(d.message); });
      setErrors(mapped);
      setServerError(rest.length ? rest.join(' ') : (Object.keys(mapped).length ? 'Please fix the highlighted fields.' : friendlyError(err)));
    } finally { setBusy(false); }
  }

  const input = (key, props = {}) => <input id={key} className="input" value={form[key]} onChange={set(key)} disabled={busy} {...props} />;

  return (
    <form className="card form-card" onSubmit={submit} noValidate>
      {serverError && <Alert kind="error" title="Could not save the deal">{serverError}</Alert>}
      <div className="form-grid">
        <div className="span-2"><Field label="Title" htmlFor="title" error={errors.title}>{input('title', { maxLength: 200, autoFocus: true })}</Field></div>
        <div className="span-2"><Field label="Description" htmlFor="description" error={errors.description}>
          <textarea id="description" className="input" rows={3} value={form.description} onChange={set('description')} disabled={busy} maxLength={5000} />
        </Field></div>
        <div className="span-2"><Field label="Image URL" htmlFor="image_url" error={errors.image_url} hint="Optional. A picture link starting with https://">{input('image_url', { type: 'url', placeholder: 'https://…' })}</Field></div>
        <Field label="Original price (USD)" htmlFor="original_price" error={errors.original_price}>{input('original_price', { inputMode: 'decimal' })}</Field>
        <Field label="Deal price (USD)" htmlFor="deal_price" error={errors.deal_price}>{input('deal_price', { inputMode: 'decimal' })}</Field>
        <Field label="Total stock" htmlFor="total_stock" error={errors.total_stock} hint="Fixed once the deal goes live.">{input('total_stock', { inputMode: 'numeric' })}</Field>
        <Field label="Limit per customer" htmlFor="per_customer_limit" error={errors.per_customer_limit} hint="Active holds + confirmed orders.">{input('per_customer_limit', { inputMode: 'numeric' })}</Field>
        <Field label="Goes live" htmlFor="go_live_at" error={errors.go_live_at} hint="Your local time.">{input('go_live_at', { type: 'datetime-local' })}</Field>
        <Field label="Ends" htmlFor="ends_at" error={errors.ends_at}>{input('ends_at', { type: 'datetime-local' })}</Field>
        <Field label="Hold time (minutes)" htmlFor="hold_minutes" error={errors.hold_minutes} hint="How long a customer has to pay.">{input('hold_minutes', { inputMode: 'numeric' })}</Field>
      </div>
      <div className="form-actions">
        <Link to={id ? `/staff/deals/${id}` : '/staff/deals'} className="btn btn-secondary"><span>Cancel</span></Link>
        <Button type="submit" loading={busy}>{id ? 'Save changes' : 'Create draft'}</Button>
      </div>
    </form>
  );
}

export function DealFormPage({ id }) {
  const { user } = useAuth();
  const { data, error, loading } = useFetch(() => get(`/deals/${id}`), [id], { enabled: Boolean(id) });
  const title = id ? 'Edit deal' : 'New deal';

  let body;
  if (!id) body = <DealForm initial={emptyForm()} />;
  else if (loading) body = <LoadingBlock label="Loading deal" />;
  else if (error) body = <Alert kind="error" title="Could not load the deal">{friendlyError(error)}</Alert>;
  else if (data) {
    const deal = data.deal;
    if (!canManageDeal(user, deal)) body = <EmptyState icon="lock" title="Not your deal">Deal managers can only edit deals they created.</EmptyState>;
    else if (!isEditableStatus(deal.status)) {
      body = <EmptyState icon="lock" title="This deal can no longer be edited" action={<Link to={`/staff/deals/${id}`} className="btn btn-primary"><span>Back to the deal</span></Link>}>
        Once a deal is live, its stock and price are locked so customers are never surprised.
      </EmptyState>;
    } else body = <DealForm key={deal.id} id={id} initial={formFromDeal(deal)} />;
  }

  return (
    <>
      <PageHeader title={title} subtitle={id ? 'Only Draft and Upcoming deals can be edited.' : 'New deals start as drafts. Nothing is visible to customers until you schedule it.'} />
      <StaffNav role={user.role} />
      {body}
    </>
  );
}
