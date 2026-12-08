'use strict';

// One place that reads process.env. Every other file imports this object,
// so a missing or invalid setting fails loudly at startup, not later at 3 AM.

function required(name) {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`Environment variable ${name} must be an integer`);
  return n;
}

function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1';
}

const env = Object.freeze({
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  logLevel: process.env.LOG_LEVEL || 'info',

  apiPort: int('API_PORT', 4000),
  workerHealthPort: int('WORKER_HEALTH_PORT', 4100),

  databaseUrl: required('DATABASE_URL'),
  dbPoolMax: int('DB_POOL_MAX', 20),

  redisUrl: required('REDIS_URL'),

  sessionCookieName: process.env.SESSION_COOKIE_NAME || 'dealdrop_session',
  sessionCookieSecure: bool('SESSION_COOKIE_SECURE', false),
  sessionTtlHours: int('SESSION_TTL_HOURS', 24),
  bcryptCost: int('BCRYPT_COST', 10),
  loginRateLimitMax: int('LOGIN_RATE_LIMIT_MAX', 10),
  loginRateLimitWindowSeconds: int('LOGIN_RATE_LIMIT_WINDOW_SECONDS', 60),

  paymentMockUrl: process.env.PAYMENT_MOCK_URL || 'http://payment-mock:5000',
  paymentClientTimeoutMs: int('PAYMENT_CLIENT_TIMEOUT_MS', 5000),
  paymentNotSubmittedGraceSeconds: int('PAYMENT_NOT_SUBMITTED_GRACE_SECONDS', 60),
  paymentMaxWaitMinutes: int('PAYMENT_MAX_WAIT_MINUTES', 30),
  apiAllowRandomPayments: bool('API_ALLOW_RANDOM_PAYMENTS', false),

  // How long a waitlist customer has to take a released unit before it moves to the next person.
  // Real-time stream (SSE)
  sseHeartbeatMs: Math.max(50, int('SSE_HEARTBEAT_MS', 15000)),
  sseCoalesceMs: Math.max(0, int('SSE_COALESCE_MS', 250)),
  sseMaxPerUser: Math.max(1, int('SSE_MAX_PER_USER', 5)),

  waitlistOfferMinutes: Math.max(1, int('WAITLIST_OFFER_MINUTES', 5)),
});

module.exports = env;
