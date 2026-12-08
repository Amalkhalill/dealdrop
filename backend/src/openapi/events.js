'use strict';

const { resp } = require('./common');

const paths = {
  '/events': {
    get: {
      tags: ['Realtime'],
      summary: 'Live updates (Server-Sent Events stream)',
      description:
        'A long-lived text/event-stream response for the logged-in user. Events:\n\n' +
        '- `ready`: the stream is open (`user_id`, `server_time`).\n' +
        '- `deal`: a visible deal changed: `{ id, status, available_stock, held_stock, sold_stock, total_stock, go_live_at, ends_at }`. ' +
        'A deal that went back to draft arrives as `{ id, status: "DRAFT" }`. Several quick changes of one deal are merged: the newest state always arrives.\n' +
        '- `user`: private to you: `{ type: "reservation" | "waitlist" | "notification", id, deal_id, status | kind }`. ' +
        'It is a hint to refetch; the details come from the normal endpoints.\n' +
        '- `resync`: the server lost its database listener for a moment: refetch what the page shows.\n' +
        '- `logout` / `bye`: the server closed the stream (session ended, too many open tabs, server shutdown).\n\n' +
        'A comment line (`: ping`) is sent every few seconds as a heartbeat. At most 5 streams per user; the oldest is closed.',
      security: [{ cookieAuth: [] }],
      responses: {
        200: { description: 'The event stream', content: { 'text/event-stream': { schema: { type: 'string' } } } },
        401: resp('Unauthorized'),
      },
    },
  },
};

module.exports = { paths };
