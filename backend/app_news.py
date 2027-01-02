"""Notifications for the Android app (android/). The app shows the CRM in its own window, without a browser, so web push
does not reach it: it asks GET /api/crm/app/news and the answer is held until there is something to say."""
import logging
import time
from datetime import datetime, timedelta

from . import database

logger = logging.getLogger("nova.app")
SCHEMA = """
CREATE TABLE IF NOT EXISTS crm_app_devices (uid INTEGER NOT NULL, device TEXT NOT NULL, seen TEXT, PRIMARY KEY (uid, device));
CREATE TABLE IF NOT EXISTS crm_app_news (id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL, title TEXT, body TEXT, url TEXT, tag TEXT, at TEXT);
"""
DEVICE_D = 30   # a phone not heard of for so long gets nothing
KEEP_H = 24     # yesterday's «new message» is not news any more
last = 0        # the newest id; waiting requests look at this number, not at the database


def _ago(**kw) -> str:
    return (datetime.now() - timedelta(**kw)).isoformat(timespec="seconds")


def init_db() -> None:
    global last
    with database.get_conn() as conn:
        conn.executescript(SCHEMA)
        row = conn.execute("SELECT seq FROM sqlite_sequence WHERE name = 'crm_app_news'").fetchone()
    last = row[0] if row else 0


_told: dict[str, float] = {}  # phone → when it was told that its login is over


def say_login(device: str) -> bool:
    """One «войдите в CRM» a day for a phone whose session is over (True = tell it now)."""
    if not device:
        return True
    now, key = time.time(), device[:64]
    if now - _told.get(key, 0) < 86400:
        return False
    if len(_told) > 5000:
        _told.clear()
    _told[key] = now
    return True


def touch(uid: int, device: str) -> None:
    now = datetime.now().isoformat(timespec="seconds")
    _told.pop((device or "")[:64], None)
    with database.get_conn() as conn:
        conn.execute("INSERT INTO crm_app_devices (uid, device, seen) VALUES (?, ?, ?) ON CONFLICT(uid, device) DO UPDATE SET seen = excluded.seen",
                     (uid, (device or "app")[:64], now))


def add(uids: list[int] | None, title: str, body: str, url: str = "/crm/", tag: str = "") -> int:
    """One row for every person who has the app; returns how many."""
    global last
    with database.get_conn() as conn:
        have = {r[0] for r in conn.execute("SELECT DISTINCT uid FROM crm_app_devices WHERE seen >= ?", (_ago(days=DEVICE_D),))}
        to = sorted(have if uids is None else have & set(uids))
        for uid in to:
            last = max(last, conn.execute("INSERT INTO crm_app_news (uid, title, body, url, tag, at) VALUES (?, ?, ?, ?, ?, ?)",
                                          (uid, title, body, url, tag, datetime.now().isoformat(timespec="seconds"))).lastrowid)
    return len(to)


def fetch(uid: int, after: int) -> list[dict]:
    """The newest 20, oldest first: a phone that was off does not ring a hundred times."""
    with database.get_conn() as conn:
        rows = conn.execute("SELECT id, title, body, url, tag FROM crm_app_news WHERE uid = ? AND id > ? AND at >= ? ORDER BY id DESC LIMIT 20",
                            (uid, after, _ago(hours=KEEP_H))).fetchall()
    return [dict(r) for r in reversed(rows)]


def clean_up() -> None:
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_app_news WHERE at < ?", (_ago(hours=KEEP_H),))
        conn.execute("DELETE FROM crm_app_devices WHERE seen < ?", (_ago(days=DEVICE_D),))
