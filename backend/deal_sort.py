"""Deals of the board sort themselves (v160, the owner: «сам анализировал, какие
чаты какой секции принадлежат, и сам их переносил»).

A deal born from a chat has no booking, so `crm_ext.booking_flow` never touched
it. Here every such deal gets its stage from, in this order:
  1. the guest's booking: pinned to the chat, the same phone or name, or the
     apartment and dates the team writes into the chat name («051кв 23.12-25.12»);
  2. the conversation of the last days: card details sent → «Ожидает оплаты»,
     price / photos / dates → «Подбор», nothing yet → «Новый запрос»;
  3. silence longer than `deal_quiet_days` or a plain refusal → «Отказ».
Plain rules, no AI bill. A move here is silent: stage actions do not run, nothing
is ever sent to a guest. What a person sets by hand stays until the state itself
changes. Runs after every sync; switched by the «booking_flow» setting."""
from __future__ import annotations

import logging
import re
from datetime import date, datetime, timedelta

from . import crm, crm_ext, database, inbox

logger = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS crm_deal_auto (
    deal_id INTEGER PRIMARY KEY,
    state TEXT,                -- unpaid booked living out | pay pick new lost
    stage_id INTEGER,          -- the stage this module put the deal into
    linked INTEGER DEFAULT 0,  -- the booking was found by this module
    why TEXT,
    at TEXT
);
"""

QUIET_DAYS = 14
NAMES = dict(crm_ext.FLOW_STAGES, pay=("Ожидает оплаты",), pick=("Подбор",))

_TITLE = re.compile(r"(?<!\d)([abав])?\s*-?\s*(\d{1,3})\s*(?:кв|apt|ap)?\.?\s*[ ,:|-]*\s+(\d{1,2})[./](\d{1,2})(?:[./]\d{2,4})?\s*[-–—]\s*(\d{1,2})[./](\d{1,2})", re.I)
_CARD = re.compile(r"(?<!\d)(?:\d{4}[ -]?){3}\d{4}(?!\d)")
_PAY = re.compile(r"реквизит|предоплат|оплатить|для оплаты|ссылк\w+ на оплату|payment link|pre-?pay|deposit|to pay|oldindan to.?lov|to.?lov uchun|karta raqam", re.I)
_PRICE = re.compile(r"\d[\d  .,]*\s*(?:\$|usd|дол+ар|сум|so.?m|uzs|тыс)|\$\s*\d|за ночь|за сутки|per night|kecha(?:si)?ga|свободн\w+ (?:квартир|студи|апартамент|дат)|available", re.I)
_ASK = re.compile(r"\d{1,2}[./]\d{1,2}|\d{1,2}\s*(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|yanvar|fevral|iyun|iyul|avgust|sentabr|oktabr|noyabr|dekabr)"
                  r"|свобод|забронир|брон[ьи]|сколько стоит|цена|на сутки|available|book|price|how much|narx|bo.?sh", re.I)
_NO = re.compile(r"не актуальн|неактуальн|уже (?:нашли|нашел|нашёл|забронировали друг|сняли)|нашли друг|передумал|не нужно уже|no longer need|found another|booked another|not interested|kerak emas", re.I)


def init_db() -> None:
    with database.get_conn() as conn:
        conn.executescript(SCHEMA)


def _title_stay(*names: str) -> dict | None:
    """«051кв 23.12-25.12», «B-031 30.12-02.01» → apartment number and the dates nearest to today."""
    for nm in names:
        m = _TITLE.search(nm or "")
        if not m:
            continue
        try:
            block, num, d1, m1, d2, m2 = m.group(1), int(m.group(2)), *map(int, m.groups()[2:])
            t = date.today()
            best = min((date(y, m1, d1) for y in (t.year - 1, t.year, t.year + 1)), key=lambda x: abs((x - t).days))
            end = date(best.year + (1 if (m2, d2) < (m1, d1) else 0), m2, d2)
        except ValueError:
            continue
        if not 0 < (end - best).days <= 120:
            continue
        return {"block": {"а": "A", "в": "B"}.get((block or "").lower(), (block or "").upper()), "num": num, "begin": best.isoformat(), "end": end.isoformat()}
    return None


def _by_title(conn, ts: dict) -> dict | None:
    lo, hi = ((date.fromisoformat(ts["begin"]) + timedelta(days=k)).isoformat() for k in (-1, 1))
    rows = [dict(r) for r in conn.execute("SELECT * FROM bookings WHERE COALESCE(is_delete, 0) = 0 AND begin_date BETWEEN ? AND ?", (lo, hi)).fetchall()
            if not database.is_cancelled_status(r["status"])]
    hit = []
    for r in rows:
        m = re.search(r"([A-Za-zА-Яа-я])?\D*?(\d+)", r["apartment_name"] or "")
        if m and int(m.group(2)) == ts["num"] and (not ts["block"] or (m.group(1) or "").upper().translate({0x410: "A", 0x412: "B"}) == ts["block"]):
            hit.append(r)
    return hit[0] if len(hit) == 1 else None


def _booking_state(b: dict, today: str) -> str:
    if b["end_date"] <= today:
        return "out"
    if b["begin_date"] <= today:
        return "living"
    return "unpaid" if crm._pay_state(b) == "unpaid" else "booked"  # noqa: SLF001


def talk_state(msgs: list[dict]) -> tuple[str, str]:
    """(state, why) from the messages of an open conversation, oldest first."""
    pay = pick = no = -1
    for i, m in enumerate(msgs):
        t = m["text"] or ""
        if m["direction"] == "in":
            if _NO.search(t):
                no = i
        elif m["author"] != crm_ext.AUTHOR and m["author"] != "Автоответ":
            if _CARD.search(t) or _PAY.search(t):
                pay = i
            if _PRICE.search(t) or m["kind"] in ("image", "video"):
                pick = i
    if no >= 0 and no > max(pay, pick):
        return "lost", "гость отказался"
    if pay >= 0:
        return "pay", "гостю отправили оплату"
    if pick >= 0:
        return "pick", "гостю назвали цену или варианты"
    return "new", "новый запрос"


def _messages(conn, ids: list[int], since: str) -> list[dict]:
    if not ids:
        return []
    qs = ",".join("?" * len(ids))
    rows = conn.execute(f"SELECT direction, author, kind, text, at FROM inbox_messages WHERE chat_id IN ({qs}) AND at > ? ORDER BY at DESC, id DESC LIMIT 60", (*ids, since)).fetchall()  # noqa: S608
    return [dict(r) for r in reversed(rows)]


def _decide(conn, d: dict, chats: list[dict], quiet: int) -> tuple[str, str, dict | None]:
    today, now = date.today(), datetime.now()
    t = today.isoformat()
    names = [x for c in chats for x in (c["name"], c["push_name"])] + [d["title"]]
    b = None
    for c in chats:
        for s in inbox._stays_for_chat(c["id"], c["phone"] or "")[:1]:  # noqa: SLF001
            if b is None or (s["when"] != "past" and b["end_date"] <= t):
                r = conn.execute("SELECT * FROM bookings WHERE id = ?", (s["id"],)).fetchone()
                b = dict(r) if r and not database.is_cancelled_status(r["status"]) else b
    ts = _title_stay(*names)
    if ts and (b is None or b["end_date"] < ts["begin"]):
        b = _by_title(conn, ts) or b
    if b is None and ts:  # the calendar does not hold it (older than the mirror): the dates themselves still say it
        b = {"id": None, "apartment_name": "", "begin_date": ts["begin"], "end_date": ts["end"], "status": "paid"}
    if b is None and d["checkin"] and d["checkout"] and d["stage_name"] in crm_ext.FLOW_STAGES["booked"] + crm_ext.FLOW_STAGES["living"]:
        b = {"id": None, "apartment_name": d["apartment"] or "", "begin_date": d["checkin"], "end_date": d["checkout"], "status": "paid"}
        if b["begin_date"] > t:
            b = None  # typed by hand and not booked yet: the conversation decides
    last = max([c["last_at"] or "" for c in chats], default="")
    fresh = (now - timedelta(days=quiet)).isoformat(timespec="seconds")
    if b is not None:
        st = _booking_state(b, t)
        why = f"бронь {b['apartment_name'] or ''} {crm._dm(b['begin_date'])}–{crm._dm(b['end_date'])}".replace("  ", " ")  # noqa: SLF001
        if st != "out":
            return st, why, b
        # the guest is back with a new question two days or more after check-out
        after = (date.fromisoformat(b["end_date"][:10]) + timedelta(days=2)).isoformat()
        if last > max(after, fresh):
            msgs = _messages(conn, [c["id"] for c in chats], max(after, fresh))
            if any(m["direction"] == "in" and _ASK.search(m["text"] or "") for m in msgs):
                s2, w2 = talk_state(msgs)
                return s2, ("гость вернулся, " + w2 if s2 != "lost" else w2), None
        return "out", why, b
    if not chats:
        return "", "", None
    if last < fresh:
        return "lost", f"тишина больше {quiet} дн.", None
    s, w = talk_state(_messages(conn, [c["id"] for c in chats], fresh))
    return s, w, None


def run() -> int:
    """Put every chat deal where it belongs; returns how many were moved."""
    if crm.get_setting("booking_flow", "1") != "1":
        return 0
    init_db()
    try:
        quiet = max(3, int(crm.get_setting("deal_quiet_days", str(QUIET_DAYS)) or QUIET_DAYS))
    except ValueError:
        quiet = QUIET_DAYS
    moved = 0
    with database.get_conn() as conn:
        deals = [dict(r) for r in conn.execute(
            "SELECT d.*, s.kind, s.name AS stage_name, a.deal_id AS known, a.state, a.stage_id AS auto_stage, a.linked FROM crm_deals d "
            "JOIN crm_stages s ON s.id = d.stage_id LEFT JOIN crm_deal_auto a ON a.deal_id = d.id").fetchall()]
        stages: dict = {}
        for r in conn.execute("SELECT id, pipeline_id, name, kind FROM crm_stages ORDER BY sort, id").fetchall():
            stages.setdefault(r["pipeline_id"], []).append(dict(r))
        chats: dict = {}
        for r in conn.execute("SELECT l.deal_id, c.id, c.name, c.push_name, c.phone, c.last_at FROM crm_deal_chats l JOIN inbox_chats c ON c.id = l.chat_id").fetchall():
            chats.setdefault(r["deal_id"], []).append(dict(r))
        live = {r[0] for r in conn.execute("SELECT id FROM bookings WHERE COALESCE(is_delete, 0) = 0").fetchall()}
        taken = {d["booking_id"]: d["id"] for d in deals if d["booking_id"]}
    cancelled = crm_ext.FLOW_STAGES["cancelled"]

    def stage_of(pid: int, state: str) -> dict | None:
        lst = stages.get(pid) or []
        if state == "new":
            return next((s for s in lst if s["kind"] == "open"), None)
        if state == "lost":
            return next((s for s in lst if s["kind"] == "lost" and s["name"] not in cancelled), None)
        return next((s for n in NAMES.get(state, ()) for s in lst if s["name"] == n), None)

    for d in deals:
        try:
            if d["booking_id"] and d["booking_id"] in live and not d["linked"]:
                continue  # booking_flow leads a deal the team tied to its booking
            if d["booking_id"] and d["booking_id"] not in live and (d["checkout"] or "9999") > date.today().isoformat():
                continue  # cancelled or not synced yet: booking_flow decides
            if d["stage_name"] in cancelled:
                continue
            with database.get_conn() as conn:
                state, why, b = _decide(conn, d, chats.get(d["id"]) or [], quiet)
                if not state:
                    continue
                first = stage_of(d["pipeline_id"], "new")
                untouched = bool(first and d["stage_id"] == first["id"])
                if d["known"]:
                    if state == d["state"] and not (b and b["id"] and not d["booking_id"] and b["id"] not in taken):
                        continue
                elif not untouched and not (state in ("living", "out") and d["kind"] != "lost"):
                    # somebody has already sorted this one: remember where it stands, move it when things change
                    conn.execute("INSERT OR REPLACE INTO crm_deal_auto (deal_id, state, stage_id, linked, why, at) VALUES (?, ?, ?, 0, ?, ?)",
                                 (d["id"], state, None, "", crm._now()))  # noqa: SLF001
                    continue
                by_hand = d["known"] and d["auto_stage"] != d["stage_id"]
                if by_hand and (state == "lost" or (state in ("new", "pick") and d["kind"] != "lost")):
                    # a person chose the stage: talk alone does not overrule it, a payment or a booking does
                    conn.execute("UPDATE crm_deal_auto SET state = ? WHERE deal_id = ?", (state, d["id"]))
                    continue
                target = stage_of(d["pipeline_id"], state)
                if not target:
                    continue
                linked = d["linked"] or 0
                if b and b["id"] and b["id"] != d["booking_id"] and b["id"] not in taken and (not d["booking_id"] or linked):
                    # tied only to a booking no other deal holds (two deals of one booking get merged elsewhere)
                    conn.execute("UPDATE crm_deals SET booking_id = ?, apartment = ?, checkin = ?, checkout = ?, amount = ? WHERE id = ?",
                                 (b["id"], b["apartment_name"], b["begin_date"], b["end_date"], b.get("amount"), d["id"]))
                    taken[b["id"]], linked = d["id"], 1
                elif state in ("new", "pick", "pay", "lost") and linked and d["booking_id"]:
                    # a new request of a returning guest: the finished stay stays in the guest card
                    conn.execute("UPDATE crm_deals SET booking_id = NULL, apartment = NULL, checkin = NULL, checkout = NULL, amount = NULL WHERE id = ?", (d["id"],))
                    linked = 0
                closed = None
                if target["kind"] in ("won", "lost"):  # the day it really ended, not the day of sorting
                    ended = b["end_date"] if b and state == "out" else max([c["last_at"] or "" for c in chats.get(d["id"]) or []], default="")
                    closed = min(ended or crm._now(), crm._now())  # noqa: SLF001
                conn.execute("UPDATE crm_deals SET stage_id = ?, closed_at = ?, flow_key = ? WHERE id = ?",
                             (target["id"], closed, state if state in crm_ext.FLOW_STAGES else None, d["id"]))
                conn.execute("INSERT OR REPLACE INTO crm_deal_auto (deal_id, state, stage_id, linked, why, at) VALUES (?, ?, ?, ?, ?, ?)",
                             (d["id"], state, target["id"], linked, why, crm._now()))  # noqa: SLF001
                moved += target["id"] != d["stage_id"]
        except Exception:  # noqa: BLE001
            logger.exception("deal sort failed for %s", d["id"])
    if moved:
        logger.info("deals sorted by chats and bookings: %s", moved)
    return moved


def why(did: int) -> str:
    """Why the deal stands where it stands ('' when a person put it there)."""
    try:
        with database.get_conn() as conn:
            r = conn.execute("SELECT a.why FROM crm_deal_auto a JOIN crm_deals d ON d.id = a.deal_id WHERE a.deal_id = ? AND a.stage_id = d.stage_id", (did,)).fetchone()
        return (r["why"] or "") if r else ""
    except Exception:  # noqa: BLE001 — before the first run
        return ""
