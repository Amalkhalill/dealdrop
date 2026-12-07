import { useCallback, useEffect, useRef, useState } from 'react';

// Loads data when the page opens (and whenever `deps` change) and, if `interval` is set, quietly
// refreshes it. Until real-time push arrives (a later phase), this keeps stock and holds fresh.
//   const { data, error, loading, reload } = useFetch(() => get('/deals'), [tab], { interval: 5000 });
export function useFetch(fn, deps, { interval, enabled = true } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: enabled });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const latest = useRef(0); // ignore answers of outdated requests

  const run = useCallback(async (silent) => {
    const id = ++latest.current;
    if (!silent) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fnRef.current();
      if (id === latest.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (id !== latest.current) return;
      // A failed quiet refresh keeps the data we already have on screen.
      setState((s) => ({ data: silent ? s.data : null, error, loading: false }));
    }
  }, []);

  useEffect(() => {
    if (!enabled) { setState({ data: null, error: null, loading: false }); return undefined; }
    setState({ data: null, error: null, loading: true });
    run(true);
    const timer = interval ? setInterval(() => run(true), interval) : null;
    return () => { latest.current += 1; if (timer) clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, interval]);

  const reload = useCallback(() => run(true), [run]);
  return { ...state, reload };
}
