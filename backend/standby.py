"""One Nova at a time (v153).

After the move to the cloud server the old copy on the office computer could come back (autostart, restart_all.bat).
Two copies share one bot token, one Telegram account and one RealtyCalendar: bookings are announced twice, Telegram
gives a part of the cleaners' reports to the wrong copy, and every sleep of that computer looks like «Бот не отвечает».

So a copy that is NOT the cloud server asks the public address (WEBAPP_URL) who answers there. A cloud server says
`"cloud": true` in /api/health — then this copy steps aside: no bot, no scheduler, no messages, only a page with the
link. The mark is kept in data/standby.json, so it also holds without internet, and it disappears by itself when the
public address leads to a copy that is not the cloud. NOVA_STANDBY=0 in .env switches the whole thing off."""
import json
import logging
import os
import threading
import time
from datetime import datetime

import requests

from . import config

logger = logging.getLogger("nova.standby")

CLOUD = os.environ.get("NOVA_DOCKER", "").strip() == "1"
MARK = config.DATA_DIR / "standby.json"
CHECK_S = 300


def enabled() -> bool:
    return not CLOUD and os.environ.get("NOVA_STANDBY", "").strip() != "0"


def address() -> str:
    base = (config.WEBAPP_URL or "").split("?")[0].rstrip("/")
    return base if base.startswith("https://") else ""


def is_on() -> bool:
    return enabled() and MARK.exists()


def probe() -> bool | None:
    """Is a cloud server behind the public address? None = nobody understandable answered."""
    try:
        d = requests.get(f"{address()}{config.API_PREFIX}/health", timeout=10).json()
        return bool(d.get("cloud")) if d.get("status") == "ok" else None
    except Exception:  # noqa: BLE001 — offline, tunnel page, not JSON
        return None


def check() -> bool:
    """Ask, remember, answer is_on()."""
    if not enabled() or not address():
        return False
    found = probe()
    try:
        if found and not MARK.exists():
            MARK.parent.mkdir(parents=True, exist_ok=True)
            MARK.write_text(json.dumps({"since": datetime.now().isoformat(timespec="seconds"), "cloud": address()}), encoding="utf-8")
            logger.warning("Nova already runs on the cloud server %s — this copy steps aside", address())
        elif found is False and MARK.exists():
            MARK.unlink()
            logger.warning("%s is not the cloud server any more — this copy works again", address())
    except OSError as exc:
        logger.warning("standby mark: %s", exc)
    return is_on()


def watch(active: bool) -> None:
    """Background thread of the server: when the answer changes, restart into the other mode."""
    def loop():
        n = 0
        while True:
            time.sleep(CHECK_S)
            n += 1
            try:
                from . import updater
                if check() != active:
                    if not updater.restart():
                        os._exit(3)  # start_server.bat starts it again
                    return
                if active and n % 2 == 0:
                    updater.nightly()  # a sleeping copy still gets new versions
            except Exception as exc:  # noqa: BLE001
                logger.warning("standby watch: %s", exc)
    if enabled() and address():
        threading.Thread(target=loop, name="standby", daemon=True).start()


def page() -> str:
    url = f"{address()}/crm/"
    return ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Nova Home</title>"
            "<body style='font:17px/1.5 system-ui;display:grid;place-items:center;min-height:90vh;text-align:center'><div>"
            f"<h2>Nova работает на облачном сервере</h2><p>Эта копия на компьютере отдыхает, чтобы не мешать.</p><p><a href='{url}'>Открыть CRM</a></p></div>")
