"""Queue the bot's daily wake-ups as Telegram *scheduled messages* from the moviehub userbot.

Telegram Serverless has no cron, so the userbot schedules "#tick <date> m|e" messages to the
bot in advance; Telegram delivers each one on time and the bot's message handler runs.
Telegram allows at most 100 scheduled messages per chat → 2 ticks/day ≈ 49 days.
Re-run before they run out (the bot reminds the owner ~7 days ahead). Idempotent.

    cd ~/personal_project/navbat-bot
    ../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @bot_username            # fill up
    ../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @bot_username --dry-run
    ../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @bot_username --list
    ../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @bot_username --test-in 2   # one tick in 2 min
    ../moviehub/.venv/bin/python -I scripts/schedule_ticks.py --whoami

Uses the same session as moviehub/scripts/botdrive.py (~/.cache/maverick-userbot).
Don't run it while the same session is live elsewhere (AUTH_KEY_DUPLICATED).
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import re
import sys
from pathlib import Path

MOVIEHUB = Path(__file__).resolve().parents[2] / "moviehub"
sys.path.insert(0, str(MOVIEHUB))

from pyrogram import Client  # noqa: E402
from pyrogram.errors import FloodWait  # noqa: E402
from pyrogram.raw.functions.messages import GetScheduledHistory  # noqa: E402

from scripts.botdrive import SESSION_NAME, WORKDIR, ensure_file_session, load_env  # noqa: E402

TZ = dt.timezone(dt.timedelta(hours=5), "Asia/Tashkent")
MAX_SCHEDULED = 100
TICK_RE = re.compile(r"^#tick (\d{4}-\d{2}-\d{2}) ([me])\b")


def hm(s: str) -> dt.time:
    h, m = s.split(":")
    return dt.time(int(h), int(m), tzinfo=TZ)


async def scheduled(app: Client, bot: str) -> list[tuple[str, int]]:
    peer = await app.resolve_peer(bot)
    res = await app.invoke(GetScheduledHistory(peer=peer, hash=0))
    return [(getattr(m, "message", "") or "", m.date) for m in getattr(res, "messages", [])]


async def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("bot", nargs="?", help="@bot_username")
    p.add_argument("--env", type=Path, default=MOVIEHUB / ".env")
    p.add_argument("--days", type=int, default=49)
    p.add_argument("--morning", default="09:00")
    p.add_argument("--evening", default="17:30")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--list", action="store_true", help="show what is already scheduled")
    p.add_argument("--whoami", action="store_true", help="print the userbot's user id")
    p.add_argument("--test-in", type=int, metavar="MIN", help="schedule one '#tick <today> m' in MIN minutes")
    args = p.parse_args()
    if not args.whoami and not args.bot:
        p.error("bot username is required")

    env = load_env(args.env)
    for key in ("API_ID", "API_HASH", "SESSION_STRING"):
        if not env.get(key):
            raise SystemExit(f"{key} missing in {args.env}")
    await ensure_file_session(env["SESSION_STRING"])
    app = Client(SESSION_NAME, api_id=int(env["API_ID"]), api_hash=env["API_HASH"],
                 workdir=str(WORKDIR), no_updates=True)

    async with app:
        me = await app.get_me()
        if args.whoami:
            print(f"userbot: id={me.id} username=@{me.username} name={me.first_name}")
            return

        now = dt.datetime.now(TZ)
        existing = await scheduled(app, args.bot)
        ticks = {}
        for text, ts in existing:
            m = TICK_RE.match(text)
            if m:
                ticks[(m.group(1), m.group(2))] = ts

        if args.list:
            for (d, k), ts in sorted(ticks.items()):
                print(d, k, dt.datetime.fromtimestamp(ts, TZ).strftime("%H:%M"))
            print(f"{len(existing)} scheduled in total ({len(ticks)} ticks)")
            return

        if args.test_in:
            when = now + dt.timedelta(minutes=args.test_in)
            text = f"#tick {when.date().isoformat()} m test"
            if args.dry_run:
                print("would schedule", text, when.isoformat())
                return
            await app.send_message(args.bot, text, schedule_date=when)
            print("scheduled", text, "at", when.strftime("%H:%M:%S"))
            return

        free = MAX_SCHEDULED - len(existing)
        wanted = []
        for i in range(args.days):
            day = now.date() + dt.timedelta(days=i)
            for kind, t in (("m", hm(args.morning)), ("e", hm(args.evening))):
                when = dt.datetime.combine(day, t)
                if when <= now + dt.timedelta(minutes=1) or (day.isoformat(), kind) in ticks:
                    continue
                wanted.append((day.isoformat(), kind, when))
        todo = wanted[:max(free, 0)]
        print(f"already scheduled: {len(ticks)} ticks ({len(existing)} messages); "
              f"missing: {len(wanted)}; will add: {len(todo)}")

        added = 0
        for d, kind, when in todo:
            text = f"#tick {d} {kind}"
            if args.dry_run:
                print("  would schedule", text, when.strftime("%Y-%m-%d %H:%M"))
                continue
            try:
                await app.send_message(args.bot, text, schedule_date=when)
            except FloodWait as e:
                print(f"FloodWait {e.value}s — waiting")
                await asyncio.sleep(e.value + 1)
                await app.send_message(args.bot, text, schedule_date=when)
            added += 1
            await asyncio.sleep(0.4)

        if args.dry_run:
            return
        covered = set(ticks) | {(d, k) for d, k, _ in todo}
        last_full = None
        day = now.date()
        while (day.isoformat(), "e") in covered or (day == now.date() and now.time() > hm(args.evening).replace(tzinfo=None)):
            last_full = day.isoformat()
            day += dt.timedelta(days=1)
        if last_full:
            await app.send_message(args.bot, f"#ticks_until {last_full}")
        print(f"added {added}; ticks cover through {last_full}")


if __name__ == "__main__":
    asyncio.run(main())
