import { useEffect, useState } from 'react';
import { get } from '../lib/api.js';
import { useFetch } from '../lib/useFetch.js';
import { patchDealList } from '../lib/dealLive.js';
import { friendlyError } from '../lib/messages.js';
import { DealCard, DealCardSkeleton } from '../components/DealCard.jsx';
import { Alert, Button, EmptyState, Icon, PageHeader } from '../components/ui.jsx';

const TABS = [
  { key: 'LIVE', label: 'Live now', sort: 'go_live_desc', empty: ['No deals are live right now', 'Check the Upcoming tab: the next drop may be minutes away.'] },
  { key: 'SCHEDULED', label: 'Upcoming', sort: 'go_live_asc', empty: ['No upcoming deals', 'New drops are scheduled by our team. Check back soon.'] },
  { key: 'SOLD_OUT', label: 'Sold out', sort: 'go_live_desc', empty: ['Nothing is sold out', 'When a deal sells out it shows up here. Units can return if a hold expires.'] },
  { key: 'ENDED', label: 'Ended', sort: 'go_live_desc', empty: ['No ended deals yet', 'Finished deals will be listed here.'] },
];
const PAGE_SIZE = 9;

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function DealsPage() {
  const [tab, setTab] = useState('LIVE');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(search.trim(), 300);
  const current = TABS.find((t) => t.key === tab);

  useEffect(() => { setPage(1); }, [tab, q]);

  const { data, error, loading, reload, patch } = useFetch(
    () => get(`/deals?status=${tab}&sort=${current.sort}&page=${page}&page_size=${PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    [tab, page, q],
    { live: ['deal'], onEvent: (e) => patchDealList(patch)(e) },
  );

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  // When an upcoming deal's countdown ends, give the worker a moment to flip it to LIVE, then refresh.
  const onGoLive = () => setTimeout(reload, 1500);

  return (
    <>
      <PageHeader title="Flash deals" subtitle="Limited stock, exact go-live times. Reserve a unit, then pay before your hold runs out." />

      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Deal status">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key}
              className={`tab ${tab === t.key ? 'tab-active' : ''}`} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </div>
        <div className="search">
          <Icon name="search" size={16} />
          <input className="input" type="search" placeholder="Search deals" aria-label="Search deals" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      {error && !data && (
        <Alert kind="error" title="Could not load deals" action={<Button variant="secondary" size="sm" onClick={reload}>Retry</Button>}>
          {friendlyError(error)}
        </Alert>
      )}

      {loading && !data && !error && <div className="grid-deals">{[0, 1, 2].map((i) => <DealCardSkeleton key={i} />)}</div>}

      {data && data.data.length === 0 && (
        <EmptyState icon="tag" title={q ? 'No deals match your search' : current.empty[0]}>{q ? 'Try a different word.' : current.empty[1]}</EmptyState>
      )}

      {data && data.data.length > 0 && (
        <>
          <div className="grid-deals">{data.data.map((d) => <DealCard key={d.id} deal={d} onGoLive={onGoLive} />)}</div>
          {totalPages > 1 && (
            <div className="pager">
              <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <span>Page {page} of {totalPages}</span>
              <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
