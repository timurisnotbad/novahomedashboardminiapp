#!/usr/bin/env bash
# Nova Home cloud server: install a newer release from GitHub (cron, every 10 minutes).
# Same rule as on the office computer: only a commit with a bumped APP_VERSION is
# installed; a version whose /api/health does not answer with that number within
# 4 minutes is rolled back and never tried again.
set -uo pipefail
DIR=/opt/novahome
cd "$DIR" || exit 0
exec 9>/tmp/novahome-update.lock
flock -n 9 || exit 0

BRANCH=$(cat deploy/.branch 2>/dev/null || echo claude/fervent-planck-gno50t)
STATE=deploy/.update-skip
ver() { grep -oE '^APP_VERSION = "[0-9]+"' "$1" | grep -oE '[0-9]+'; }

git fetch -q origin "$BRANCH" || exit 0
CUR=$(ver backend/config.py)
NEW=$(git show FETCH_HEAD:backend/config.py | grep -oE '^APP_VERSION = "[0-9]+"' | grep -oE '[0-9]+')
SKIP=$(cat "$STATE" 2>/dev/null || echo 0)
[ -n "$NEW" ] && [ -n "$CUR" ] || exit 0
[ "$NEW" -gt "$CUR" ] && [ "$NEW" -gt "$SKIP" ] || exit 0

echo "$(date '+%F %T') обновление v$CUR → v$NEW"
OLD=$(git rev-parse HEAD)
git reset -q --hard FETCH_HEAD
cd deploy
COMPOSE="docker compose --env-file .env -f docker-compose.yml"
health() { $COMPOSE exec -T nova python -c "import urllib.request,sys; sys.stdout.write(urllib.request.urlopen('http://localhost:8000/api/health', timeout=5).read().decode())" 2>/dev/null; }

if $COMPOSE up -d --build; then
  for i in $(seq 1 48); do  # 4 minutes
    if health | grep -q "\"$NEW\""; then echo "$(date '+%F %T') v$NEW работает"; exit 0; fi
    sleep 5
  done
fi

echo "$(date '+%F %T') v$NEW не запустилась — откат на v$CUR"
echo "$NEW" > "$DIR/$STATE"
cd "$DIR" && git reset -q --hard "$OLD" && cd deploy && $COMPOSE up -d --build
