#!/bin/sh
# The bot on this Mac: long polling (the bot asks Telegram for updates — no public URL, no tunnel),
# in-process cron for the 09:00 / 17:30 ticks, local model for free text.
#   sh scripts/run-local.sh            (launchd: deploy/mac/uz.beluga.navbat.plist restarts it if it exits)
# After sleep / network loss polling simply resumes; updates wait on Telegram's side (up to 24 h).
set -eu
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
mkdir -p local/data

# keep the Mac awake (on power) while the bot runs
caffeinate -is -w $$ &

export AI=1
exec node --no-deprecation --no-warnings --env-file=.env --import ./local/loader.mjs local/run.mjs --cron
