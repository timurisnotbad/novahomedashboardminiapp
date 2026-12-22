"""Bookings made on novahome.uz → proper guest fields in RealtyCalendar.

The site's booking server creates the RC booking with every guest detail in
the note («Бронь с сайта novahome.uz · CODE / Гость: … / Телефон: … / Email: …»)
while RC's own fields Имя / Телефон / Эл. почта stay empty. After every sync
this module reads such notes, writes name, phone and e-mail into the RC fields
(rc_push.update_booking, no confirmation e-mail to the guest) and leaves in the
note only what has no field of its own (site code, contact app, comment…).
Then the CRM makes a guest card from the booking like from any other.

Each booking is tried at most MAX_TRIES times (table site_rc_fill); setting
`site_fill_rc` = "0" switches it off.
"""
import logging
import re
from datetime import date, datetime, timedelta

from . import config, database

logger = logging.getLogger("nova.site.bookings")

MARK = "бронь с сайта"
MAX_TRIES = 3
PER_RUN = 10
DAYS_BACK = 60

SCHEMA = """
CREATE TABLE IF NOT EXISTS site_rc_fill (
    booking_id INTEGER PRIMARY KEY,
    status TEXT,          -- ok | error | skip
    tries INTEGER DEFAULT 0,
    fields TEXT,
    error TEXT,
    at TEXT
);
"""

_LABELS = {
    "name": ("гость", "имя", "фио", "guest", "name", "ism", "mehmon"),
    "phone": ("телефон", "тел", "phone", "tel", "telefon"),
    "email": ("email", "e-mail", "эл. почта", "почта", "mail"),
}
_APPS = ("telegram", "whatsapp", "viber", "imo", "signal", "звонок", "call")
_EMAIL = re.compile(r"[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}")


def init_db() -> None:
    with database.get_conn() as conn:
        conn.executescript(SCHEMA)


def enabled() -> bool:
    from . import crm
    return crm.get_setting("site_fill_rc", "1") == "1"


def _label(line: str) -> tuple[str | None, str]:
    if ":" not in line:
        return None, line
    head, _, value = line.partition(":")
    key = head.strip().lower().strip("•-* ")
    for field, names in _LABELS.items():
        if key in names:
            return field, value.strip()
    return None, line


def parse(notes: str | None) -> dict | None:
    """Guest data from a site booking note, or None when the note is not one.
    Returns {name, phone, email, app, rest} — rest = the note lines that have
    no RC field (they stay in the note)."""
    text = (notes or "").replace("\r\n", "\n").replace("\r", "\n")
    lines = [ln.strip() for ln in text.split("\n")]
    if not any(MARK in ln.lower() for ln in lines):
        return None
    out = {"name": "", "phone": "", "email": "", "app": "", "rest": []}
    for ln in lines:
        field, value = _label(ln)
        if field == "name" and value and not out["name"]:
            out["name"] = " ".join(value.split())
            continue
        if field == "email" and value:
            m = _EMAIL.search(value)
            if m and not out["email"]:
                out["email"] = m.group(0)
                continue
        if field == "phone" and value:
            app = re.search(r"\(([^)]*)\)", value)
            num = re.sub(r"\(.*?\)", "", value)
            digits = re.sub(r"\D", "", num)
            if 7 <= len(digits) <= 15 and not out["phone"]:
                out["phone"] = digits
                if app and app.group(1).strip().lower() in _APPS:
                    out["app"] = app.group(1).strip()
                elif app and app.group(1).strip():
                    out["rest"].append("Связь: " + app.group(1).strip())
                continue
        out["rest"].append(ln)
    while out["rest"] and not out["rest"][-1]:
        out["rest"].pop()
    while out["rest"] and not out["rest"][0]:
        out["rest"].pop(0)
    return out


def _empty_name(v: str | None) -> bool:
    v = (v or "").strip()
    return not v or v.startswith("+") or re.sub(r"[\d\s\-()]", "", v) == ""


def plan(row: dict) -> dict:
    """Changes (rc_push field names) for one booking row; {} when nothing to do."""
    p = parse(row.get("short_notes"))
    if not p:
        return {}
    changes: dict = {}
    filled = set()
    if p["name"] and _empty_name(row.get("client_name")):
        changes["guest"] = p["name"]
    if p["name"] and (changes.get("guest") or (row.get("client_name") or "").strip()):
        filled.add("name")
    have_phone = re.sub(r"\D", "", row.get("client_phone") or "")
    if p["phone"] and not have_phone:
        changes["phone"] = p["phone"]
    if p["phone"] and (changes.get("phone") or have_phone):
        filled.add("phone")
    if p["email"] and not (row.get("client_email") or "").strip():
        changes["email"] = p["email"]
    if p["email"] and (changes.get("email") or (row.get("client_email") or "").strip()):
        filled.add("email")
    if not changes:
        return {}
    # the note keeps only what has no field of its own
    rest = list(p["rest"])
    if p["app"]:
        rest.insert(1 if rest else 0, "Связь: " + p["app"])
    for field, label in (("name", "Гость"), ("phone", "Телефон"), ("email", "Email")):
        if p[field] and field not in filled:  # nowhere else to keep it
            rest.append(f"{label}: {p[field]}")
    notes = "\n".join(rest).strip()
    if notes != (row.get("short_notes") or "").replace("\r\n", "\n").strip():
        changes["notes"] = notes
    return changes


def _candidates(limit: int) -> list[dict]:
    since = (date.today() - timedelta(days=DAYS_BACK)).isoformat()
    with database.get_conn() as conn:
        rows = conn.execute(
            "SELECT b.* FROM bookings b LEFT JOIN site_rc_fill f ON f.booking_id = b.id "
            "WHERE COALESCE(b.is_delete, 0) = 0 AND b.end_date >= ? AND LOWER(COALESCE(b.short_notes, '')) LIKE ? "
            "AND (f.booking_id IS NULL OR (f.status = 'error' AND f.tries < ?)) "
            "ORDER BY b.begin_date DESC LIMIT ?",
            (since, "%сайт%", MAX_TRIES, limit * 3)).fetchall()
    return [dict(r) for r in rows]


def _mark(bid: int, status: str, fields: str = "", error: str = "") -> None:
    now = datetime.now().isoformat(timespec="seconds")
    with database.get_conn() as conn:
        conn.execute(
            "INSERT INTO site_rc_fill (booking_id, status, tries, fields, error, at) VALUES (?, ?, 1, ?, ?, ?) "
            "ON CONFLICT(booking_id) DO UPDATE SET status = excluded.status, tries = site_rc_fill.tries + 1, "
            "fields = excluded.fields, error = excluded.error, at = excluded.at",
            (bid, status, fields, error[:500], now))


def run(limit: int = PER_RUN) -> dict:
    """Fill RC guest fields for site bookings. Called after every RC sync."""
    from . import rc_push
    if config.DEMO_MODE or not enabled():
        return {"ok": 0, "errors": 0, "skipped": 0}
    ok = errors = skipped = done = 0
    for row in _candidates(limit):
        if done >= limit:
            break
        if parse(row.get("short_notes")) is None:
            continue  # «сайт» somewhere else in a hand-written note
        changes = plan(row)
        if not changes:
            _mark(row["id"], "skip")
            skipped += 1
            continue
        done += 1
        names = ",".join(sorted(changes))
        try:
            rc_push.update_booking(row["id"], changes, "Сайт novahome.uz")
            _mark(row["id"], "ok", names)
            ok += 1
        except rc_push.RCError as exc:
            msg = str(exc)
            # RC saved the fields but echoes the note back reformatted: not worth another write
            if "значения не изменились" in msg and msg.split(":", 1)[-1].split(".")[0].strip() == "notes":
                _mark(row["id"], "ok", names, msg)
                ok += 1
                continue
            _mark(row["id"], "error", names, msg)
            errors += 1
            logger.warning("Site booking %s: RC fields not filled: %s", row["id"], msg)
        except Exception as exc:  # noqa: BLE001
            _mark(row["id"], "error", names, str(exc))
            errors += 1
            logger.warning("Site booking %s: %s", row["id"], exc)
    if ok or errors:
        logger.info("Site bookings → RC fields: %s filled, %s failed", ok, errors)
    return {"ok": ok, "errors": errors, "skipped": skipped}


def recent(limit: int = 20) -> list[dict]:
    with database.get_conn() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM site_rc_fill ORDER BY at DESC LIMIT ?", (limit,)).fetchall()]
