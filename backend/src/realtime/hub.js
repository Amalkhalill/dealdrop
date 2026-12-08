'use strict';

// The real-time hub: keeps the list of open browser streams (SSE) of THIS API instance and forwards
// PostgreSQL announcements to them.
//
//   PostgreSQL --NOTIFY--> pg listener --> hub --SSE--> browsers connected to this instance
//
// What lives in memory here is only "who is connected to me right now" (sockets cannot live anywhere
// else). No business data is kept: every instance gets every announcement from PostgreSQL, so two
// API instances behave the same. This file has no database or HTTP imports, so it is easy to test.

const { randomUUID } = require('node:crypto');

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const MAX_BUFFERED_BYTES = 256 * 1024; // a browser that cannot keep up is dropped, not waited for

function createHub({
  connect, // async ({ onNotification(channel, payload), onClose(err) }) => { close() }
  validateSession, // async (sessionId) => user | null   (checked again on every heartbeat)
  heartbeatMs = 15000,
  coalesceMs = 250,
  maxPerUser = 5,
  reconnectMinMs = 500,
  reconnectMaxMs = 10000,
  log = { info() {}, warn() {}, error() {} },
}) {
  const clients = new Map(); // id -> { id, userId, sessionId, res }
  const byUser = new Map(); // userId -> Set of client ids
  const dealState = new Map(); // dealId -> { last, timer, pending }
  let listener = null;
  let heartbeat = null;
  let reconnectTimer = null;
  let stopped = true;
  let everConnected = false;
  let attempts = 0;

  // ---------------------------------------------------------------- clients
  function write(client, text) {
    try {
      if (client.res.writableEnded || client.res.destroyed) { remove(client); return false; } // eslint-disable-line no-use-before-define
      client.res.write(text);
      if (client.res.writableLength > MAX_BUFFERED_BYTES) { end(client, null); return false; } // eslint-disable-line no-use-before-define
      return true;
    } catch (err) {
      remove(client); // eslint-disable-line no-use-before-define
      return false;
    }
  }

  function remove(client) {
    if (!clients.delete(client.id)) return;
    const set = byUser.get(client.userId);
    if (set) { set.delete(client.id); if (set.size === 0) byUser.delete(client.userId); }
  }

  function end(client, lastEvent) {
    remove(client);
    try {
      if (lastEvent && !client.res.writableEnded) client.res.write(frame(lastEvent.event, lastEvent.data));
      if (!client.res.writableEnded) client.res.end();
    } catch (err) { /* the socket is already gone */ }
  }

  // Called by the HTTP route after it has written the SSE headers.
  function add({ userId, sessionId, res }) {
    const client = { id: randomUUID(), userId, sessionId, res };
    clients.set(client.id, client);
    if (!byUser.has(userId)) byUser.set(userId, new Set());
    byUser.get(userId).add(client.id);

    // Too many tabs open: the oldest stream is closed (the browser would just reconnect to a fresh one).
    const mine = byUser.get(userId);
    while (mine && mine.size > maxPerUser) {
      const oldest = clients.get(mine.values().next().value);
      end(oldest, { event: 'bye', data: { reason: 'too_many_connections' } });
    }
    write(client, `retry: 3000\n\n${frame('ready', { user_id: userId, server_time: new Date().toISOString() })}`);
    return () => remove(client);
  }

  // ---------------------------------------------------------------- announcements
  function sendDeal(payload) {
    const text = frame('deal', payload);
    for (const client of [...clients.values()]) write(client, text);
  }

  // Public deal changes. A rush produces hundreds of changes per second for one deal: the first goes
  // out at once, the rest are merged and only the NEWEST state is sent after `coalesceMs`.
  function onDeal(payload) {
    if (!payload || typeof payload.id !== 'number') return;
    const now = Date.now();
    const state = dealState.get(payload.id) || { last: 0, timer: null, pending: null };
    dealState.set(payload.id, state);
    const wait = state.last + coalesceMs - now;
    if (wait <= 0 && !state.timer) {
      state.last = now;
      sendDeal(payload);
      return;
    }
    state.pending = payload;
    if (!state.timer) {
      state.timer = setTimeout(() => {
        state.timer = null;
        const latest = state.pending;
        state.pending = null;
        if (latest) { state.last = Date.now(); sendDeal(latest); }
      }, Math.max(wait, 0));
    }
  }

  // Private changes: only the streams of that one user (all their tabs) get it.
  function onUser(payload) {
    if (!payload || typeof payload.user_id !== 'number') return;
    const ids = byUser.get(payload.user_id);
    if (!ids || ids.size === 0) return;
    const { user_id: userId, ...visible } = payload; // eslint-disable-line no-unused-vars
    const text = frame('user', visible);
    for (const id of [...ids]) { const c = clients.get(id); if (c) write(c, text); }
  }

  function onNotification(channel, raw) {
    let payload;
    try { payload = JSON.parse(raw); } catch (err) { log.warn({ channel }, 'realtime: ignored a payload that is not JSON'); return; }
    if (channel === 'dd_deal') onDeal(payload);
    else if (channel === 'dd_user') onUser(payload);
  }

  // ---------------------------------------------------------------- listener connection
  async function openListener() {
    if (stopped) return;
    let handle = null;
    try {
      handle = await connect({
        onNotification,
        onClose: (err) => {
          // Ignore a close that belongs to an old or not-yet-ready connection.
          if (!handle || listener !== handle) return;
          listener = null;
          if (!stopped) { log.warn({ err: err && err.message }, 'realtime: listener lost, reconnecting'); scheduleReconnect(); } // eslint-disable-line no-use-before-define
        },
      });
      if (stopped) { await handle.close(); return; }
      listener = handle;
      const wasReconnect = everConnected;
      everConnected = true;
      attempts = 0;
      log.info({}, 'realtime: listening to PostgreSQL');
      // Announcements sent while we were disconnected are lost: tell every browser to refetch.
      if (wasReconnect) for (const c of [...clients.values()]) write(c, frame('resync', { reason: 'listener_reconnected' }));
    } catch (err) {
      log.warn({ err: err.message }, 'realtime: cannot listen yet');
      scheduleReconnect(); // eslint-disable-line no-use-before-define
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    attempts += 1;
    const delay = Math.min(reconnectMaxMs, reconnectMinMs * 2 ** (attempts - 1));
    reconnectTimer = setTimeout(() => { reconnectTimer = null; openListener(); }, delay);
  }

  // ---------------------------------------------------------------- heartbeat + session re-check
  async function beat() {
    const all = [...clients.values()];
    for (const c of all) write(c, ': ping\n\n');
    // A logout, a deactivated account or an expired session must close an already open stream.
    const sessions = new Map();
    for (const c of all) { if (!sessions.has(c.sessionId)) sessions.set(c.sessionId, []); sessions.get(c.sessionId).push(c); }
    const ids = [...sessions.keys()];
    for (let i = 0; i < ids.length; i += 20) {
      // eslint-disable-next-line no-await-in-loop
      await Promise.all(ids.slice(i, i + 20).map(async (sessionId) => {
        let user = null;
        try { user = await validateSession(sessionId); } catch (err) { return; } // database hiccup: keep the stream, retry next beat
        if (!user) for (const c of sessions.get(sessionId)) end(c, { event: 'logout', data: { reason: 'session_ended' } });
      }));
    }
  }

  // ---------------------------------------------------------------- lifecycle
  async function start() {
    if (!stopped) return;
    stopped = false;
    everConnected = false;
    attempts = 0;
    heartbeat = setInterval(() => { beat().catch((err) => log.error({ err: err.message }, 'realtime: heartbeat failed')); }, heartbeatMs);
    heartbeat.unref();
    await openListener();
  }

  async function stop() {
    stopped = true;
    clearInterval(heartbeat); heartbeat = null;
    clearTimeout(reconnectTimer); reconnectTimer = null;
    for (const s of dealState.values()) clearTimeout(s.timer);
    dealState.clear();
    for (const c of [...clients.values()]) end(c, { event: 'bye', data: { reason: 'server_shutdown' } });
    const l = listener; listener = null;
    if (l) await l.close();
  }

  return { start, stop, add, onNotification, stats: () => ({ clients: clients.size, users: byUser.size, listening: !!listener }) };
}

module.exports = { createHub, frame };
