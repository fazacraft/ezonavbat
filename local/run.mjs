// Run the tgcloud bot outside tgcloud (same handlers, sdk = Bot API + SQLite).
//
//   Webhook (production):  WEBHOOK_URL=https://host/navbat/tg WEBHOOK_SECRET=... PORT=8090 \
//                          node --env-file=.env --import ./local/loader.mjs local/run.mjs --webhook [--cron]
//   Long polling (dev):    node --env-file=.env --import ./local/loader.mjs local/run.mjs [--cron]
//
// --cron: fire the 09:00 / 17:30 (Tashkent) ticks in-process (no userbot needed).

import http from 'node:http';
import { api } from 'sdk';
import onMessage from '../tgcloud/handlers/message.js';
import onCallback from '../tgcloud/handlers/callback_query.js';
import { USERBOT_ID } from '../tgcloud/lib/config.js';
import { todayISO } from '../tgcloud/lib/schedule.js';
import { setupCommands } from '../tgcloud/lib/bot.js';

const CRON = process.argv.includes('--cron');
const WEBHOOK = process.argv.includes('--webhook');
const ALLOWED = ['message', 'callback_query'];

// Updates are handled one at a time, in order (state is a single JSON document).
let queue = Promise.resolve();
function dispatch(u) {
  queue = queue.then(async () => {
    const who = u.message?.from?.username || u.callback_query?.from?.username || u.message?.from?.id || '';
    console.log(new Date().toISOString().slice(0, 19), u.message ? `msg ${who}: ${(u.message.text || '').slice(0, 60)}` : `cb ${who}: ${u.callback_query?.data}`);
    try {
      if (u.message) await onMessage(u.message, { update: u });
      else if (u.callback_query) await onCallback(u.callback_query, { update: u });
    } catch (e) {
      console.error('handler error', e);
    }
  });
  return queue;
}

const me = await api.getMe();
await setupCommands().catch((e) => console.error('setMyCommands', e.description || e.message));

if (CRON) {
  const fired = new Set();
  const tick = () => {
    const hm = new Date(Date.now() + 5 * 3600000).toISOString().slice(11, 16);
    const d = todayISO();
    for (const [kind, at] of [['m', '09:00'], ['e', '17:30']]) {
      const key = `${d}:${kind}`;
      if (hm >= at && !fired.has(key)) {
        fired.add(key);
        dispatch({ message: { message_id: 0, date: Math.floor(Date.now() / 1000), from: { id: USERBOT_ID, is_bot: false, first_name: 'cron' }, chat: { id: USERBOT_ID, type: 'private' }, text: `#tick ${d} ${kind}` } });
      }
    }
  };
  setInterval(tick, 30000);
  tick();
}

if (WEBHOOK) {
  const { WEBHOOK_URL, WEBHOOK_SECRET } = process.env;
  const PORT = Number(process.env.PORT || 8090);
  if (!WEBHOOK_URL || !WEBHOOK_SECRET) throw new Error('WEBHOOK_URL and WEBHOOK_SECRET are required');
  const path = new URL(WEBHOOK_URL).pathname;

  http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') { res.end('ok'); return; }
    if (req.method !== 'POST' || req.url !== path || req.headers['x-telegram-bot-api-secret-token'] !== WEBHOOK_SECRET) {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => {
      res.writeHead(200).end(); // answer Telegram right away; work happens in the queue
      try { dispatch(JSON.parse(body)); } catch (e) { console.error('bad update', e.message); }
    });
  }).listen(PORT, process.env.HOST || '0.0.0.0', async () => {
    // a fresh tunnel hostname may take a few seconds to resolve for Telegram
    for (let attempt = 1; ; attempt++) {
      try {
        await api.setWebhook({ url: WEBHOOK_URL, secret_token: WEBHOOK_SECRET, allowed_updates: ALLOWED, max_connections: 5 });
        break;
      } catch (e) {
        if (attempt >= 18) throw e;
        console.error('setWebhook', e.description || e.message, '— retrying');
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    console.log(`@${me.username} webhook ${WEBHOOK_URL} (port ${PORT})${CRON ? ' + cron' : ''}`);
  });
} else {
  await api.deleteWebhook({ drop_pending_updates: false });
  console.log(`@${me.username} polling${CRON ? ' + cron' : ''} — Ctrl+C to stop`);
  let offset = 0;
  for (;;) {
    try {
      const updates = await api.getUpdates({ offset, timeout: 50, allowed_updates: ALLOWED });
      for (const u of updates) { offset = u.update_id + 1; await dispatch(u); }
    } catch (e) {
      console.error('poll error', e.description || e.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
