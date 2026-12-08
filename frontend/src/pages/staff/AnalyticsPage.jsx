import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { Alert, Button, DealBadge, EmptyState, LoadingBlock, PageHeader } from '../../components/ui.jsx';
import { BasisNotes, Headline, RangeBar, useRange } from '../../components/AnalyticsParts.jsx';
import { Pager } from '../../components/Pager.jsx';
import { StaffNav } from '../../components/StaffNav.jsx';
import { get } from '../../lib/api.js';
import { formatDuration, formatRate } from '../../lib/analytics.js';
import { formatDateTime } from '../../lib/format.js';
import { friendlyError } from '../../lib/messages.js';
import { Link } from '../../lib/router.jsx';
import { useFetch } from '../../lib/useFetch.js';

const PAGE_SIZE = 10;

export function AnalyticsPage() {
  const { user } = useAuth();
  const { range, setRange, resolved } = useRange('all');
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [resolved.query]);

  const sep = resolved.query ? '&' : '?';
  const { data, error, loading, reload } = useFetch(
    () => get(`/analytics/deals${resolved.query}${sep}page=${page}&page_size=${PAGE_SIZE}`),
    [resolved.query, page],
    { live: ['deal'], throttleMs: 5000, enabled: !resolved.error },
  );
  const s = data && data.summary;

  return (
    <>
      <PageHeader title="Analytics"
        subtitle={user.role === 'admin' ? 'How every deal performed.' : 'How your deals performed.'} />
      <StaffNav role={user.role} />
      <RangeBar range={range} setRange={setRange} resolved={resolved} />

      {error && !data && <Alert kind="error" title="Could not load analytics" action={<Button variant="secondary" size="sm" onClick={reload}>Retry</Button>}>{friendlyError(error)}</Alert>}
      {loading && !data && !error && !resolved.error && <LoadingBlock label="Loading analytics" />}

      {data && (
        <>
          <p className="muted range-label">
            {s.deals} deal(s) went live in this range. Rates below add up the counts of all of them (not an average of percentages).
          </p>
          <Headline reservations={s.reservations} payments={s.payments} waitlist={s.waitlist}
            soldOutSeconds={s.average_time_to_sell_out_seconds}
            soldOutNote={s.sold_out_deals ? `Average of ${s.sold_out_deals} sold-out deal(s)` : 'No deal has sold out yet'} />

          <h2 className="section-title">Per deal</h2>
          {data.data.length === 0 ? (
            <EmptyState icon="chart" title="No deals in this range">Try a wider date range. Deals are listed by their go-live time, and drafts are left out.</EmptyState>
          ) : (
            <div className="card table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Deal</th><th>Go-live</th><th className="num">Sell-out time</th><th className="num">Conversion</th>
                    <th className="num">Expired holds</th><th className="num">Payment failures</th><th className="num">Waitlist</th>
                  </tr>
                </thead>
                <tbody>
                  {data.data.map((d) => (
                    <tr key={d.deal.id}>
                      <td>
                        <Link to={`/staff/deals/${d.deal.id}`}><strong>{d.deal.title}</strong></Link>
                        <div className="cell-sub">#{d.deal.id} · <DealBadge status={d.deal.status} /></div>
                      </td>
                      <td>{formatDateTime(d.deal.go_live_at)}</td>
                      <td className="num">{formatDuration(d.time_to_sell_out.seconds)}</td>
                      <td className="num">{formatRate(d.reservations.conversion_rate)}<span className="cell-sub">{d.reservations.confirmed} of {d.reservations.finished}</span></td>
                      <td className="num">{formatRate(d.reservations.expired_rate)}<span className="cell-sub">{d.reservations.expired} of {d.reservations.finished}</span></td>
                      <td className="num">{formatRate(d.payments.failure_rate)}<span className="cell-sub">{d.payments.declined + d.payments.abandoned} of {d.payments.attempts} attempts</span></td>
                      <td className="num">{formatRate(d.waitlist.conversion_rate)}<span className="cell-sub">{d.waitlist.accepted} of {d.waitlist.decided} offers</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager page={page} pageSize={PAGE_SIZE} total={data.total} onPage={setPage} />
          <BasisNotes basis={data.basis} />
        </>
      )}
    </>
  );
}
