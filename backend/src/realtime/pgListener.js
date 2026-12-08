'use strict';

// One dedicated PostgreSQL connection that only LISTENs. (A pooled connection cannot be used: LISTEN
// belongs to one session, and the pool would hand that session to other queries.)

const { Client } = require('pg');

const CHANNELS = ['dd_deal', 'dd_user'];
const KEEPALIVE_MS = 30000;

async function connectListener({ databaseUrl, onNotification, onClose }) {
  const client = new Client({ connectionString: databaseUrl, keepAlive: true, application_name: `dealdrop-realtime-${process.pid}` });
  let closed = false;
  let keepalive = null;
  const finish = (err) => {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    onClose(err);
  };
  client.on('error', finish);
  client.on('end', () => finish(null));
  client.on('notification', (msg) => onNotification(msg.channel, msg.payload));

  await client.connect();
  for (const channel of CHANNELS) await client.query(`LISTEN ${channel}`); // eslint-disable-line no-await-in-loop

  // The connection may have died while we were still setting up: report it instead of returning a dead handle.
  if (closed) throw new Error('listener connection lost while starting');

  // A half-dead TCP connection raises no error by itself: ask the database every 30 s.
  keepalive = setInterval(() => { client.query('SELECT 1').catch((err) => { finish(err); client.end().catch(() => {}); }); }, KEEPALIVE_MS);
  keepalive.unref();

  return {
    async close() {
      closed = true;
      clearInterval(keepalive);
      await client.end().catch(() => {});
    },
  };
}

module.exports = { connectListener, CHANNELS };
