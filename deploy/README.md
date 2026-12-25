# Nova Home в облаке (Linux-сервер, работает круглосуточно)

CRM, Telegram-боты, чаты и WhatsApp переезжают с офисного ноутбука на арендованный
сервер. Адрес остаётся тем же (`https://app.novahomedashboard.com/crm/`), база, чаты,
входы WhatsApp и Telegram переносятся. Ноутбук больше не нужен, кроме Chrome с
расширением Booking.com (оно просто шлёт данные на тот же адрес).

## 1. Арендовать сервер (5 минут, ~$5–7 в месяц)

Любой хостинг с Ubuntu 24.04: Hetzner Cloud (CX22), DigitalOcean (Basic $6),
Timeweb Cloud. Параметры: **2 ГБ памяти и больше**, диск 20+ ГБ, образ **Ubuntu 24.04**,
вход по **паролю root**. После создания хостинг покажет **IP-адрес** и пароль root
(или пришлёт их письмом).

## 2. Переезд — одна кнопка на ноутбуке

На ноутбуке в папке Nova дважды щёлкнуть **`move_to_cloud.bat`** и ответить на вопросы:

1. IP сервера.
2. Домен — Enter (оставить `app.novahomedashboard.com`).
3. Дважды ввести пароль root (символы не видны — это нормально).

Скрипт сам:
- останавливает Nova на ноутбуке и убирает её из автозапуска (одна и та же сессия
  WhatsApp/Telegram не может работать в двух местах);
- упаковывает базу, файлы из чатов, вход WhatsApp, вход Telegram, ключи из CRM и `.env`
  в `nova-transfer.zip`;
- отправляет архив на сервер и запускает там установку: Docker, сборка, перенос данных,
  HTTPS-сертификат, автообновление (новая версия ставится сама в течение 10 минут,
  если не запустилась — откатывается).

Если что-то пошло не так — на ноутбуке запустить `restart_all.bat`, всё вернётся как было.

## 3. Направить домен на сервер (Cloudflare, 3 минуты)

1. dash.cloudflare.com → домен `novahomedashboard.com`.
2. Если домен шёл через туннель: **Zero Trust → Networks → Tunnels** → туннель →
   **Public Hostname** → удалить строку `app.novahomedashboard.com`.
3. **DNS → Records**: запись `app` (если осталась CNAME на туннель — удалить) →
   **Add record**: тип **A**, имя `app`, IPv4 = IP сервера, **Proxy status: DNS only**
   (серое облако) → Save.
4. Через 1–3 минуты открыть `https://app.novahomedashboard.com/crm/` — сертификат
   сервер получит сам.

После этого: CRM → Подключения — проверить WhatsApp и Telegram. Если WhatsApp просит
QR — отсканировать заново (Каналы → «WhatsApp напрямую»).

## Ручная установка (без ноутбука)

```
ssh root@IP
curl -fsSL https://raw.githubusercontent.com/timurisnotbad/novahomedashboardminiapp/claude/fervent-planck-gno50t/deploy/install_server.sh | bash -s -- app.novahomedashboard.com
```

Если перед этим положить архив в `/root/nova-transfer.zip` (на ноутбуке:
`python export_for_server.py --stop`, затем `scp nova-transfer.zip root@IP:/root/`),
данные перенесутся. Повторный запуск команды = обновление/починка, данные не трогаются.

## Закрытый репозиторий

Сервер читает код своим ключом «только чтение» (`/root/.ssh/nova_deploy`, создаёт `autoupdate.sh`). Подключить и закрыть:
CRM → Подключения → Обновления → «Закрыть код». Закрывать можно только после «Сервер подключён».

- Починка на том же сервере: `bash /opt/novahome/deploy/install_server.sh app.novahomedashboard.com` (команда с `curl` выше
  для закрытого репозитория не работает).
- Новый сервер: сначала на время открыть репозиторий или скопировать на него `/root/.ssh/nova_deploy*`.

## Команды на сервере

```
cd /opt/novahome/deploy
docker compose logs -f nova                   # живой журнал сервера, ботов и WhatsApp
docker compose restart nova                   # перезапуск
docker compose exec nova python diagnose.py   # самопроверка
nano /opt/novahome/.env                       # ключи; после правки: docker compose restart nova
tail -50 /var/log/novahome-update.log         # журнал автообновлений
```

Резервная копия базы: `docker compose cp nova:/data/nova_dashboard.db ./backup.db`
