# Runs the tgcloud handlers outside tgcloud: Bot API webhook + SQLite (node:sqlite), no npm deps.
FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY tgcloud ./tgcloud
COPY local ./local
ENV NODE_ENV=production DB_PATH=/app/data/navbat.sqlite PORT=8090
EXPOSE 8090
CMD ["node", "--no-deprecation", "--no-warnings", "--import", "./local/loader.mjs", "local/run.mjs", "--webhook", "--cron"]
