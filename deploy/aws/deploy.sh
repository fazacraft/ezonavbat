#!/bin/sh
# Deploy navbat-bot to the beluga.uz AWS box: sh deploy/aws/deploy.sh
set -eu
# Since 2026-12-07 the bot runs on the Mac (launchd uz.beluga.navbat, scripts/run-local.sh).
# Starting it on AWS takes the webhook away from the Mac — only when moving back on purpose:
#   launchctl bootout gui/$(id -u)/uz.beluga.navbat   (and copy local/data/navbat.sqlite* to the server volume)
if [ "${MOVE_TO_AWS:-}" != "1" ]; then
  echo "Bot hozir Mac'da ishlaydi. AWS'ga qaytarish uchun: MOVE_TO_AWS=1 sh deploy/aws/deploy.sh" >&2
  exit 1
fi
HOST=ec2-user@3.107.42.27
KEY="$HOME/Downloads/beluga.pem"
cd "$(dirname "$0")/../.."
npm test >/dev/null
rsync -az --delete -e "ssh -i $KEY" \
  --exclude node_modules --exclude .env --exclude .git --exclude .tgcloud --exclude local/data \
  --exclude deploy/aws/.env ./ "$HOST:/opt/navbat/"
ssh -i "$KEY" "$HOST" 'cd /opt/navbat && docker compose -f deploy/aws/docker-compose.yml up -d --build && sleep 3 && docker logs --tail 5 navbat-navbat-1'
