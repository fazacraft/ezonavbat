# navbat-bot

Daily duty-rotation bot for the office Telegram group, on Telegram Serverless (`tgcloud`).
Every morning it asks E'zoza (private message) to confirm today's person, then announces
in the group. Built for the employees' convenience, not for monitoring them:
- the group never sees *why* someone can't make it — only the new person on duty;
- colleagues swap among themselves with `/almashaylik` (no approval needed, E'zoza is informed);
- the day before, the person gets a private heads-up (only if they linked themselves with `/men`);
- nobody is pre-linked; "who owes a day" and history are visible to admins only.

## How it wakes up
Telegram Serverless has no cron. The moviehub userbot queues `#tick <date> m|e` messages to the
bot as Telegram *scheduled messages* (09:00 and 17:30 Tashkent). Max 100 per chat ≈ 49 days;
the bot reminds the owner 7 days before they run out.

```sh
../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @BOT --dry-run
../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @BOT          # fill up / refill
../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @BOT --list
```

## Files
- `tgcloud/lib/roster.js` — generated: `python3.12 -I scripts/extract_roster.py <xlsx>`
- `tgcloud/lib/schedule.js` — pure rotation logic (anchors + overrides), tested in `test/`
- `tgcloud/lib/bot.js` — flows and commands; `tgcloud/lib/config.js` — ids/roles
- `tgcloud/handlers/{message,callback_query}.js`

## Deploy
```sh
npm test
npx tgcloud push && npx tgcloud migrate
```
Then: add the bot to the group, write `/ulash` there; E'zoza and the owner press /start in the bot.
Switch `APPROVER_ID` in `config.js` from `OWNER_ID` to `EZOZA_ID` when testing is done.
