'use strict';

const hub = require('../realtime');

// GET /events : a Server-Sent Events stream (one long-lived HTTP response).
// authenticate has already checked the session cookie, so only a logged-in user gets here.
function stream(req, res) {
  req.socket.setTimeout(0);
  req.socket.setNoDelay(true);
  req.socket.setKeepAlive(true);
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // tell proxies (nginx) not to hold the stream back
  });
  res.flushHeaders();
  const forget = hub.add({ userId: req.user.id, sessionId: req.sessionId, res });
  req.on('close', forget);
}

module.exports = { stream };
