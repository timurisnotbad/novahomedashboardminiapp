#!/bin/sh
# Runs the three Nova processes in one container. The server ending ends the
# container and Docker restarts it (restart: unless-stopped); the bot and the
# WhatsApp bridge are started again right here when they end.
set -e
mkdir -p /data/inbox_media /data/wa-auth /data/tg /data/logs
# the WhatsApp QR session and the Telegram session live on the data volume
rm -rf /app/wa-bridge/auth && ln -s /data/wa-auth /app/wa-bridge/auth
rm -rf /app/data && ln -s /data /app/data
# logs and the bot's «I am alive» mark must survive an update of the container
rm -rf /app/logs && ln -s /data/logs /app/logs

keep() {  # keep <name> <command…>: run it for ever, the pid is in /tmp/nova-<name>.pid
  name=$1; shift
  while :; do
    "$@" &
    echo $! > "/tmp/nova-$name.pid"
    code=0; wait $! || code=$?
    echo "$(date '+%F %T') $name stopped (code $code), starting again in ${KEEP_PAUSE:-10} s"
    sleep "${KEEP_PAUSE:-10}"
  done
}

cd /app
python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000 &
SERVER=$!
if python -c "import sys; from backend import config; sys.exit(0 if config.BOT_TOKEN else 1)" 2>/dev/null; then
  keep bot python bot.py &
fi
if [ "${WA_BRIDGE:-1}" = "1" ]; then
  (cd wa-bridge && keep bridge node bridge.mjs) &
fi
wait $SERVER
