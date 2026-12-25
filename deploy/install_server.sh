#!/usr/bin/env bash
# Nova Home — one-command install on a fresh Ubuntu/Debian VPS.
#
#   curl -fsSL https://raw.githubusercontent.com/timurisnotbad/novahomedashboardminiapp/claude/fervent-planck-gno50t/deploy/install_server.sh | bash -s -- app.novahomedashboard.com
#
# What it does: installs Docker, clones the project to /opt/novahome, takes the
# office computer's data from /root/nova-transfer.zip when it is there (made by
# export_for_server.bat: database, chats, media, WhatsApp/Telegram logins, .env),
# builds the image, starts the app behind Caddy with a free HTTPS certificate
# and installs the auto-update (every 10 minutes, rollback when the new version
# does not start). Re-running = update / repair.
set -euo pipefail

DOMAIN="${1:-}"
BRANCH="${NOVA_BRANCH:-claude/fervent-planck-gno50t}"
REPO="${NOVA_REPO:-https://github.com/timurisnotbad/novahomedashboardminiapp.git}"
DIR=/opt/novahome
TRANSFER="${NOVA_TRANSFER:-/root/nova-transfer.zip}"

if [ -z "$DOMAIN" ]; then
  echo "Укажите домен: bash install_server.sh app.ваш-домен.com"; exit 1
fi
if [ "$(id -u)" -ne 0 ]; then echo "Запустите от root (или через sudo)"; exit 1; fi
export DEBIAN_FRONTEND=noninteractive

echo "[1/7] Docker и утилиты..."
APT="apt-get -o DPkg::Lock::Timeout=600"   # a fresh server is often busy with its own updates for a few minutes
$APT update -qq
$APT install -y -qq git curl unzip ca-certificates python3 >/dev/null
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null 2>&1 || true
# 1 GB swap: the image build (pip + npm) needs more than a 1 GB server has
if [ ! -f /swapfile ] && [ "$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)" -lt 3000 ]; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab || true
fi

echo "[2/7] Код проекта → $DIR (ветка $BRANCH)"
if [ -s /root/.ssh/nova_deploy ] && [ -s /root/.ssh/nova_deploy.hosts ]; then  # the repository may be private: the server's own read-only key (autoupdate.sh)
  export GIT_SSH_COMMAND="ssh -i /root/.ssh/nova_deploy -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile=/root/.ssh/nova_deploy.hosts"
  if git ls-remote -q git@github.com:timurisnotbad/novahomedashboardminiapp.git >/dev/null 2>&1; then
    REPO=git@github.com:timurisnotbad/novahomedashboardminiapp.git
    if [ -d "$DIR/.git" ]; then git -C "$DIR" remote set-url origin "$REPO"; fi
  fi
fi
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" reset -q --hard FETCH_HEAD
else
  git clone -q --branch "$BRANCH" "$REPO" "$DIR"
fi
cd "$DIR"
echo "$BRANCH" > deploy/.branch

echo "[3/7] Данные с офисного компьютера"
IMPORT=""
if [ -f "$TRANSFER" ]; then
  IMPORT=$(mktemp -d)
  unzip -q -o "$TRANSFER" -d "$IMPORT"
  echo "  найден $TRANSFER — база, чаты и входы будут перенесены"
  if [ -f "$IMPORT/.env" ] && [ ! -f .env ]; then
    cp "$IMPORT/.env" .env
    echo "  .env взят с офисного компьютера"
  fi
else
  echo "  $TRANSFER нет — установка с пустой базой (архив можно загрузить и запустить команду ещё раз)"
fi

echo "[4/7] Настройки .env"
[ -f .env ] || cp .env.example .env
sed -i 's/\r$//; 1s/^\xEF\xBB\xBF//' .env   # Windows line endings / Notepad BOM
python3 setup_env.py >/dev/null 2>&1 || true
set_env() {  # KEY VALUE: replace the line or append it
  if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi
}
set_env WEBAPP_URL "https://$DOMAIN"
set_env UPDATE_AUTO 0          # the app's own Windows updater is off: this server updates itself (autoupdate.sh)
# Windows paths from the office computer mean nothing here: the container sets its own
sed -i -E '/^(DB_PATH|INBOX_MEDIA_DIR|WA_BRIDGE_URL|INBOX_BACKEND_URL)=/d' .env
chmod 600 .env
echo "CRM_DOMAIN=$DOMAIN" > deploy/.env

cd deploy
COMPOSE="docker compose --env-file .env -f docker-compose.yml"

echo "[5/7] Сборка (первый раз 3–7 минут)..."
$COMPOSE build
$COMPOSE up --no-start   # creates the data volume the way Docker Compose expects it

if [ -n "$IMPORT" ]; then
  echo "[6/7] Перенос данных в хранилище сервера..."
  $COMPOSE stop nova >/dev/null 2>&1 || true
  docker run --rm -v deploy_nova-data:/data -v "$IMPORT":/import -v "$DIR/deploy/import_data.sh":/import_data.sh:ro \
    --entrypoint sh novahome-app /import_data.sh
  rm -rf "$IMPORT"
  mv "$TRANSFER" "$TRANSFER.imported-$(date +%Y%m%d-%H%M)"
  echo "  готово (архив переименован, повторно не применится)"
else
  echo "[6/7] Перенос данных — пропущен"
fi
$COMPOSE up -d

echo "[7/7] Автообновление и проверка..."
chmod +x "$DIR/deploy/autoupdate.sh"
cat > /etc/cron.d/novahome <<CRON
# Nova Home: new release from GitHub within 10 minutes, rollback if it does not start
*/10 * * * * root bash $DIR/deploy/autoupdate.sh >> /var/log/novahome-update.log 2>&1
CRON
chmod 644 /etc/cron.d/novahome

ok=""
for i in $(seq 1 30); do
  if $COMPOSE exec -T nova python -c "import urllib.request,sys; sys.stdout.write(urllib.request.urlopen('http://localhost:8000/api/health', timeout=5).read().decode())" >/dev/null 2>&1; then ok=1; break; fi
  sleep 5
done
IP=$(curl -fsS -4 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')
echo
if [ -n "$ok" ]; then
  echo "Готово. Сервер работает."
  echo "  Адрес CRM: https://$DOMAIN/crm/"
  echo "  Домен $DOMAIN должен указывать на IP этого сервера: $IP"
  echo "  (сертификат HTTPS появится сам через 1–2 минуты после этого)"
  echo "  Логи: cd $DIR/deploy && docker compose logs -f nova"
else
  echo "Сервер не ответил за 2,5 минуты. Логи: cd $DIR/deploy && docker compose logs --tail 80 nova"
fi
