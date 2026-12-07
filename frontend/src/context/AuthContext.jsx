import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, get, post, setUnauthorizedHandler } from '../lib/api.js';
import { useToast } from './ToastContext.jsx';

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const toast = useToast();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Who am I? (The cookie is sent automatically; if there is no valid session the API answers 401.)
  useEffect(() => {
    let alive = true;
    get('/auth/me')
      .then((data) => { if (alive) setUser(data.user); })
      .catch(() => {})
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  // Any other API call that answers 401 means the session ended (logged out elsewhere, deactivated, expired).
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser((current) => {
        if (current) toast.info('Your session ended. Please log in again.');
        return null;
      });
    });
  }, [toast]);

  const login = useCallback(async (email, password) => {
    const data = await post('/auth/login', { email, password });
    setUser(data.user);
    return data.user;
  }, []);

  const register = useCallback(async (name, email, password) => {
    const data = await post('/auth/register', { name, email, password });
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try { await api('POST', '/auth/logout'); } catch (e) { /* the cookie is cleared by the server; we leave anyway */ }
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, loading, login, register, logout }), [user, loading, login, register, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
