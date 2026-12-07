import { useEffect, useState } from 'react';

// Returns `value` only after it has stopped changing for `delay` ms (used by search boxes).
export function useDebounced(value, delay = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}
