import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { get } from '../lib/api.js';
import { createRealtimeClient } from '../lib/realtimeClient.js';
import { useAuth } from './AuthContext.jsx';

// One live stream (SSE) per browser tab, opened while someone is logged in.
// Pages do not use this directly: they pass `live: [...]` to useFetch.
const RealtimeContext = createContext({ status: 'idle', subscribe: () => () => {} });
export const useRealtime = () => useContext(RealtimeContext);

export function RealtimeProvider({ children }) {
  const { user } = useAuth();
  const userId = user ? user.id : null;
  const [status, setStatus] = useState('idle');
  const clientRef = useRef(null);
  if (!clientRef.current) {
    clientRef.current = createRealtimeClient({
      // The server says my session ended: asking /auth/me answers 401, and AuthContext then logs me out cleanly.
      onSessionEnded: () => { get('/auth/me').catch(() => {}); },
    });
  }

  useEffect(() => {
    const client = clientRef.current;
    const off = client.subscribe((e) => { if (e.type === 'status') setStatus(e.status); });
    if (userId) client.start(); else client.stop();
    return () => { off(); client.stop(); };
  }, [userId]);

  const value = useMemo(() => ({ status, subscribe: (fn) => clientRef.current.subscribe(fn) }), [status]);
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}
