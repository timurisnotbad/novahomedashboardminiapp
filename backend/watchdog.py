"""Outage alerts (runs inside the server every minute).

1. Local watch: the bot writes logs/bot-heartbeat.txt every minute. When the
   mark gets older than BOT_DOWN_AFTER_MIN the owners get a Telegram message
   ("бот не отвечает с 03:12"), and another one when it is back. Sending goes
   straight to the Bot API over HTTPS, so it works while the bot process is
   dead — only the server and the internet must be alive. On the cloud server
   the bot is restarted first and the owners hear about it only if that did
   not help. After a pause of this process itself (sleep, restart) the old
   mark says nothing about the bot, so there is a grace period.
2. Outside watch: ping HEARTBEAT_URL_SERVER (healthchecks.io). When the PC is
   off or offline the pings stop and healthchecks.io alerts you instead.
"""
import logging
import os
import signal
from datetime import datetime, timedelta
from pathlib import Path

import requests

from . import config, logsetup, standby

logger = logging.getLogger("nova.watchdog")

HEARTBEAT_PATH: Path = logsetup.LOG_DIR / "bot-heartbeat.txt"

BOT_PID = Path("/tmp/nova-bot.pid")  # written by deploy/entrypoint.sh, which starts the bot again when it ends
REVIVE_MIN = 7  # cloud server: minutes the restarted bot gets before the owners hear about it

_state = {"bot_down_since": None, "alerted": False, "ping_fail_logged": False, "last_check": None, "grace_until": None, "revived": None}


def read_heartbeat():
    """(timestamp, polling_ok) from the bot's mark, or (None, None)."""
    try:
        txt = HEARTBEAT_PATH.read_text(encoding="utf-8").strip()
        ts = datetime.fromisoformat(txt.split()[0])  # "2026-09-19T03:19:30 polling=ok"
        return ts, "polling=ok" in txt
    except Exception:  # noqa: BLE001
        return None, None


def ping(url: str) -> bool:
    if not url:
        return False
    try:
        requests.get(url, timeout=10)
        _state["ping_fail_logged"] = False
        return True
    except requests.RequestException as exc:
        if not _state["ping_fail_logged"]:
            logger.warning("heartbeat ping failed: %s", exc)
            _state["ping_fail_logged"] = True
        return False


def check_bot(now: datetime | None = None) -> str | None:
    """Return the alert text sent this round (for tests), else None."""
    now = now or datetime.now()
    ts, _ok = read_heartbeat()
    if ts is None:
        return None  # the bot never ran on this version yet — nothing to compare
    age_min = (now - ts).total_seconds() / 60
    # this process itself was asleep or has just started: the bot slept too, give it time to make a new mark
    last, _state["last_check"] = _state["last_check"], now
    if last is None or (now - last).total_seconds() > 150:
        _state["grace_until"] = now + timedelta(minutes=config.BOT_DOWN_AFTER_MIN)
    owners = None  # alerts.broadcast sends «system» notices to the owners in private
    if age_min >= config.BOT_DOWN_AFTER_MIN:
        if not _state["alerted"]:
            if now < _state["grace_until"]:
                return None
            if standby.CLOUD:
                if _state["revived"] is None:
                    _state["revived"] = now
                    revive()
                if (now - _state["revived"]).total_seconds() < REVIVE_MIN * 60:
                    return None
            _state["alerted"] = True
            _state["bot_down_since"] = ts
            text = (f"🔴 Бот не отвечает с {ts:%H:%M} ({int(age_min)} мин). Сервер работает и уже перезапускал бота сам, но это не помогло.\n"
                    f"На компьютере ничего запускать не нужно: перешлите это сообщение в чат с Claude.") if standby.CLOUD else (
                f"🔴 Бот не отвечает с {ts:%H:%M} ({int(age_min)} мин). Сервер и компьютер работают.\n"
                f"Что делать: на компьютере запустить restart_all.bat. "
                f"Если окно «Nova Bot» открыто — посмотреть, что в нём написано.")
            from . import alerts
            alerts.broadcast("system", text, base=owners)
            logger.warning("bot heartbeat is %d min old — owners alerted", age_min)
            return text
        return None
    _state["revived"] = None
    if _state["alerted"]:
        _state["alerted"] = False
        since = _state["bot_down_since"]
        gap = f" (не работал с {since:%H:%M})" if since else ""
        text = f"🟢 Бот снова в сети{gap}."
        from . import alerts
        alerts.broadcast("system", text, base=owners)
        logger.info("bot heartbeat back — owners told")
        return text
    return None


def revive() -> bool:
    """Cloud server: end a bot that hangs; the loop in entrypoint.sh starts a new one in 10 seconds."""
    try:
        os.kill(int(BOT_PID.read_text().strip()), signal.SIGKILL)
        logger.warning("the bot is silent — restarted")
        return True
    except (OSError, ValueError, AttributeError) as exc:
        logger.warning("the bot is silent, nothing to restart: %s", exc)
        return False


def tick() -> None:
    """Scheduler entry point: every minute."""
    try:
        from . import uptime
        uptime.beat()  # the black box: a gap in these marks = the server or the computer was off
    except Exception:  # noqa: BLE001
        logger.exception("uptime beat failed")
    try:
        check_bot()
    except Exception:  # noqa: BLE001
        logger.exception("bot watch failed")
    if config.HEARTBEAT_URL_SERVER:
        ping(config.HEARTBEAT_URL_SERVER)
