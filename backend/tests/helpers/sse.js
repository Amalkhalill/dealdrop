'use strict';

// A tiny SSE client for tests: opens GET <path> with a session cookie and collects the events.
const { getBaseUrl } = require('./http');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function openStream(cookie, { baseUrl = getBaseUrl(), path = '/events' } = {}) {
  const controller = new AbortController();
  const res = await fetch(baseUrl + path, { headers: cookie ? { Cookie: cookie } : {}, signal: controller.signal });
  const stream = { status: res.status, headers: res.headers, events: [], closed: false, comments: 0 };
  if (res.status !== 200) { await res.text(); return stream; }

  const decoder = new TextDecoder();
  let buffer = '';
  stream.done = (async () => {
    try {
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let cut;
        while ((cut = buffer.indexOf('\n\n')) !== -1) { // eslint-disable-line no-cond-assign
          const raw = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          if (raw.startsWith(':')) { stream.comments += 1; continue; }
          const lines = raw.split('\n');
          const ev = lines.find((l) => l.startsWith('event: '));
          const data = lines.find((l) => l.startsWith('data: '));
          if (ev && data) stream.events.push({ event: ev.slice(7), data: JSON.parse(data.slice(6)) });
        }
      }
    } catch (err) { /* aborted by close() or the server ended the stream */ }
    stream.closed = true;
  })();

  stream.of = (type) => stream.events.filter((e) => e.event === type).map((e) => e.data);
  stream.waitFor = async (predicate, timeoutMs = 5000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const hit = stream.events.find(predicate);
      if (hit) return hit;
      await sleep(25); // eslint-disable-line no-await-in-loop
    }
    throw new Error(`timed out waiting for an event; got: ${JSON.stringify(stream.events)}`);
  };
  stream.waitClosed = async (timeoutMs = 5000) => {
    const until = Date.now() + timeoutMs;
    while (!stream.closed && Date.now() < until) await sleep(25); // eslint-disable-line no-await-in-loop
    return stream.closed;
  };
  stream.close = () => { controller.abort(); return stream.done; };
  return stream;
}

module.exports = { openStream, sleep };
