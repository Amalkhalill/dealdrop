// The only place that talks to the API. Every call goes to /api/... (same origin, see vite.config.js),
// so the HttpOnly session cookie is sent automatically. JavaScript never sees the cookie.
import { syncServerTime } from './clock.js';

export class ApiError extends Error {
  constructor(status, code, message, details, body, retryAfter) {
    super(message);
    this.name = 'ApiError';
    this.status = status; // 0 = the server could not be reached
    this.code = code;
    this.details = details;
    this.body = body; // the whole JSON body (a declined payment also carries payment + reservation)
    this.retryAfter = retryAfter;
  }
}

let onUnauthorized = null;
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

// Returns { status, data }. Throws ApiError for every non-2xx answer.
export async function api(method, path, { body, headers, signal } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Cannot reach the server. Check your connection and try again.');
  }

  let data = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
  if (data && data.server_time) syncServerTime(data.server_time); // keeps every countdown on the SERVER's clock

  if (!res.ok) {
    const error = (data && data.error) || {};
    if (res.status === 401 && onUnauthorized && !path.startsWith('/auth/')) onUnauthorized();
    throw new ApiError(
      res.status,
      error.code || 'ERROR',
      error.message || `Request failed (${res.status})`,
      error.details,
      data,
      Number(res.headers.get('Retry-After')) || undefined,
    );
  }
  return { status: res.status, data };
}

export const get = async (path, options) => (await api('GET', path, options)).data;
export const post = async (path, body, options) => (await api('POST', path, { body, ...options })).data;
export const patch = async (path, body, options) => (await api('PATCH', path, { body, ...options })).data;

// One random key per user ACTION. Re-sending the same key is how a retry avoids creating a duplicate.
export function newIdempotencyKey() {
  if (globalThis.crypto && globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
