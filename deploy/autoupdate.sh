#!/usr/bin/env bash
# Nova Home cloud server: install a newer release from GitHub (cron, every 10 minutes).
# Same rule as on the office computer: only a commit with a bumped APP_VERSION is
# installed; a version whose /api/health does not answer with that number within
# 4 minutes is rolled back and never tried again.
set -uo pipefail
DIR=${NOVA_DIR:-/opt/novahome}
cd "$DIR" || exit 0
exec 9>"${NOVA_LOCK:-/tmp/novahome-update.lock}"
flock -n 9 || exit 0

BRANCH=$(cat deploy/.branch 2>/dev/null || echo claude/fervent-planck-gno50t)
STATE=deploy/.update-skip
ver() { grep -oE '^APP_VERSION = "[0-9]+"' "$1" | grep -oE '[0-9]+'; }

COMPOSE="docker compose --env-file .env -f docker-compose.yml"

# The repository may be private: the server reads it with its own read-only «deploy key». The key pair is made here,
# the private half never leaves the server; the CRM shows the public half and whether it works (/data/deploy.json).
# While the repository is still public and the key is not added yet, the old anonymous address is used.
SSH_URL=${NOVA_SSH_URL:-git@github.com:timurisnotbad/novahomedashboardminiapp.git}
WEB_URL=${NOVA_WEB_URL:-https://github.com/timurisnotbad/novahomedashboardminiapp.git}
KEY=${NOVA_KEY:-/root/.ssh/nova_deploy}
export GIT_TERMINAL_PROMPT=0
mkdir -p "$(dirname "$KEY")" && chmod 700 "$(dirname "$KEY")"
[ -s "$KEY" ] || ssh-keygen -q -t ed25519 -N "" -C "nova-server" -f "$KEY" </dev/null
echo "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl" > "$KEY.hosts"
export GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KEY.hosts"
BYKEY=false; OPEN=false
[ -n "$(timeout 30 git -c credential.helper= ls-remote -q "$WEB_URL" "refs/heads/$BRANCH" 2>/dev/null)" ] && OPEN=true
timeout 120 git fetch -q "$SSH_URL" "$BRANCH" 2>/dev/null && BYKEY=true
printf '{"key":"%s","by_key":%s,"open":%s,"at":%s}\n' "$(cat "$KEY.pub" 2>/dev/null)" "$BYKEY" "$OPEN" "$(date +%s)" \
  | (cd deploy && $COMPOSE exec -T nova sh -c 'cat > /data/deploy.json.new && mv /data/deploy.json.new /data/deploy.json') >/dev/null 2>&1 || true
if [ "$BYKEY" = false ]; then timeout 120 git fetch -q "$WEB_URL" "$BRANCH" || exit 0; fi
CUR=$(ver backend/config.py)
NEW=$(git show FETCH_HEAD:backend/config.py | grep -oE '^APP_VERSION = "[0-9]+"' | grep -oE '[0-9]+')
SKIP=$(cat "$STATE" 2>/dev/null || echo 0)
[ -n "$NEW" ] && [ -n "$CUR" ] || exit 0
[ "$NEW" -gt "$CUR" ] && [ "$NEW" -gt "$SKIP" ] || exit 0

echo "$(date '+%F %T') обновление v$CUR → v$NEW"
OLD=$(git rev-parse HEAD)
git reset -q --hard FETCH_HEAD
cd deploy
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
