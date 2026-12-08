// The browser side of the real-time stream (Server-Sent Events). Plain JavaScript, no React, so it
// can be tested with node. It owns ONE EventSource, reconnects, and tells listeners what happened:
//
//   { type: 'status', status }   'idle' | 'connecting' | 'open' | 'closed'
//   { type: 'deal',   data }     a deal's stock / status / times changed (public)
//   { type: 'user',   data }     something about MY reservation / waitlist place / notifications
//   { type: 'resync' }           events may have been missed: refetch what is on screen
//
// A notification is only a hint. The page refetches through the normal, permission-checked API.

export const RETRY_DELAYS_MS = [2000, 5000, 10000, 30000];
const EVENT_SOURCE_CLOSED = 2; // EventSource.CLOSED

// Topics a page can listen to:
//   'deal'               any deal            'deal:5'             deal 5
//   'user'               any private event   'user:reservation'   one kind (reservation | waitlist | notification)
//   'user:waitlist@5'    only events about deal 5
export function matchesTopic(topic, event) {
  if (!event || (event.type !== 'deal' && event.type !== 'user')) return false;
  const [kind, rest] = topic.split(':', 2);
  if (kind !== event.type) return false;
  if (rest === undefined) return true;
  const data = event.data || {};
  if (event.type === 'deal') return String(data.id) === rest;
  const [type, dealId] = rest.split('@');
  if (type && data.type !== type) return false;
  if (dealId !== undefined && String(data.deal_id) !== dealId) return false;
  return true;
}

export function createRealtimeClient({
  url = '/api/events',
  EventSourceImpl = globalThis.EventSource,
  onSessionEnded = () => {},
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (t) => clearTimeout(t),
} = {}) {
  const listeners = new Set();
  let source = null;
  let status = 'idle';
  let stopped = true;
  let everOpened = false;
  let attempt = 0;
  let retryTimer = null;

  const emit = (event) => { for (const l of [...listeners]) { try { l(event); } catch (err) { /* a broken listener must not stop the others */ } } };
  function setStatus(next) { if (next !== status) { status = next; emit({ type: 'status', status }); } }
  const parse = (m) => { try { return JSON.parse(m.data); } catch (err) { return null; } };

  function closeSource() {
    if (source) { source.onerror = null; source.close(); source = null; }
  }

  function connect() {
    if (stopped || !EventSourceImpl) return;
    setStatus('connecting');
    const es = new EventSourceImpl(url, { withCredentials: true });
    source = es;

    es.addEventListener('ready', () => {
      attempt = 0;
      setStatus('open');
      // The very first open is the normal start. Every later open follows an interruption: refetch.
      if (everOpened) emit({ type: 'resync' });
      everOpened = true;
    });
    es.addEventListener('deal', (m) => { const data = parse(m); if (data) emit({ type: 'deal', data }); });
    es.addEventListener('user', (m) => { const data = parse(m); if (data) emit({ type: 'user', data }); });
    es.addEventListener('resync', () => emit({ type: 'resync' }));
    es.addEventListener('logout', () => { // the server ended my session (logout elsewhere, account deactivated)
      stopped = true;
      closeSource();
      setStatus('closed');
      onSessionEnded();
    });
    es.addEventListener('bye', (m) => {
      const data = parse(m) || {};
      if (data.reason === 'too_many_connections') { // too many tabs: stop, or two tabs would kick each other forever
        stopped = true;
        closeSource();
        setStatus('closed');
      }
      // 'server_shutdown': the browser reconnects by itself (the error handler below takes over).
    });
    es.onerror = () => {
      if (stopped) return;
      setStatus('connecting');
      // readyState CLOSED = the browser gave up (for example HTTP 401/500): we retry ourselves, slowly.
      // Otherwise the browser is already retrying on its own (the server told it to wait 3 s).
      if (es.readyState === EVENT_SOURCE_CLOSED) {
        closeSource();
        const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
        attempt += 1;
        retryTimer = schedule(() => { retryTimer = null; connect(); }, delay);
      }
    };
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      attempt = 0;
      connect();
    },
    stop() {
      stopped = true;
      if (retryTimer) { cancel(retryTimer); retryTimer = null; }
      closeSource();
      everOpened = false;
      setStatus('idle');
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getStatus: () => status,
  };
}

// A deal event carries the newest numbers: copy them onto the deal shown on screen.
const DEAL_FIELDS = ['status', 'available_stock', 'held_stock', 'sold_stock', 'total_stock', 'go_live_at', 'ends_at'];
export function mergeDeal(deal, payload) {
  const next = { ...deal };
  for (const f of DEAL_FIELDS) if (payload[f] !== undefined) next[f] = payload[f];
  return next;
}
