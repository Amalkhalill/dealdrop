import { useCallback, useEffect, useRef, useState } from 'react';
import { useRealtime } from '../context/RealtimeContext.jsx';
import { matchesTopic } from './realtimeClient.js';

// Loads data when the page opens (and whenever `deps` change) and keeps it fresh.
//   const { data, error, loading, reload, patch } = useFetch(() => get('/deals'), [tab], { live: ['deal'] });
//
// Options
//   live       topics from the real-time stream (see realtimeClient.matchesTopic). A matching event reloads the
//              data, at most once per `throttleMs` (randomised a little so 1,000 browsers do not all ask at the
//              same instant). While the stream is NOT connected we fall back to a slow poll (`fallbackInterval`).
//   onEvent    (event) => void, called right away for every matching event: use it with `patch` to show new
//              numbers instantly while the reload confirms them.
//   interval   plain polling for a page that has no live topic.
export function useFetch(fn, deps, {
  interval, enabled = true, live, onEvent, fallbackInterval = 30000, throttleMs = 800,
} = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: enabled });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const latest = useRef(0); // ignore answers of outdated requests
  const { status, subscribe } = useRealtime();
  const topics = live ? live.join('|') : '';

  const run = useCallback(async (silent) => {
    const id = ++latest.current;
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fnRef.current();
      if (id === latest.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (id !== latest.current) return;
      // A failed quiet refresh keeps the data we already have, unless the thing is gone (404) or no longer ours.
      const gone = error && (error.status === 404 || error.status === 403);
      setState((s) => ({ data: silent && !gone ? s.data : null, error, loading: false }));
    }
  }, []);

  // 1. Load when the page opens or the inputs change.
  useEffect(() => {
    if (!enabled) { setState({ data: null, error: null, loading: false }); return undefined; }
    setState({ data: null, error: null, loading: true });
    run(true);
    return () => { latest.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled]);

  // 2. Keeping it fresh: the stream when it is open, a slow poll when it is not. Never resets the data.
  const streamOpen = status === 'open';
  useEffect(() => {
    if (!enabled) return undefined;
    const every = live ? (streamOpen ? 0 : fallbackInterval) : interval;
    if (!every) return undefined;
    const timer = setInterval(() => run(true), every);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, live ? streamOpen : false, interval, fallbackInterval, run, ...deps]);

  // 3. Events from the stream.
  const wasOpen = useRef(streamOpen);
  useEffect(() => {
    if (!enabled || !live) return undefined;
    let timer = null;
    const scheduleReload = () => {
      if (timer) return; // one reload is already planned: it will fetch the newest state anyway
      timer = setTimeout(() => { timer = null; run(true); }, throttleMs * (0.75 + Math.random() * 0.75));
    };
    // The stream (re)opened after being down: we may have missed events.
    if (streamOpen && !wasOpen.current) scheduleReload();
    wasOpen.current = streamOpen;

    const list = topics.split('|');
    const off = subscribe((event) => {
      if (event.type === 'resync') { scheduleReload(); return; }
      if (event.type !== 'deal' && event.type !== 'user') return;
      if (!list.some((t) => matchesTopic(t, event))) return;
      if (onEventRef.current) onEventRef.current(event);
      scheduleReload();
    });
    return () => { off(); if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, topics, streamOpen, subscribe, throttleMs, run]);

  const reload = useCallback(() => run(true), [run]);
  // Change the data on screen without a request (for example a deal's stock from a live event).
  const patch = useCallback((change) => setState((s) => (s.data ? { ...s, data: change(s.data) } : s)), []);
  return { ...state, reload, patch };
}
