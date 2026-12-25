"""Synchronisation with the Realty Calendar API.

In DEMO_MODE (no RC token configured) a realistic dataset is generated relative
to today's date so the dashboard is fully populated for development and demos.
"""
import json
import logging
import random
import re
import time
from datetime import date, datetime, timedelta

import requests

from . import config, database

logger = logging.getLogger("nova.rc")


def _short_code(title: str) -> str:
    """Normalize an RC apartment title to the short code used everywhere in
    the dashboard: 'NEST B-003' -> 'B-003'. Falls back to the full title when
    no code pattern is found."""
    m = re.search(r"\b([A-Za-zА-Яа-я])\s*-?\s*(\d{3})\b", title)
    if not m:
        return title
    letter = m.group(1).upper().translate(str.maketrans({"А": "A", "В": "B", "Б": "B", "С": "C", "Е": "E"}))
    return f"{letter}-{m.group(2)}"


def refresh_apartments() -> None:
    """Auto-discover the apartment list from Realty Calendar, so units added
    there show up in the dashboard and cleaning lists without code changes.
    Keeps the current (static) map on any error, so sync never breaks."""
    try:
        resp = requests.get(
            f"{config.RC_BASE_URL}/v2/apartments", headers=_headers(), timeout=30
        )
        resp.raise_for_status()
        data = resp.json()
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "apartment auto-discovery failed (%s) — keeping known list of %d",
            exc, len(config.APARTMENTS),
        )
        return
    if isinstance(data, list):
        items = data
    elif isinstance(data, dict):
        items = data.get("apartments") or data.get("items") or data.get("data") or []
    else:
        logger.warning("apartment auto-discovery: unexpected payload %s — keeping known list", type(data).__name__)
        return
    found: dict[int, str] = {}
    for it in items:
        if not isinstance(it, dict):
            continue
        aid = it.get("id") or it.get("apartment_id")
        title = str(it.get("title") or it.get("name") or it.get("short_title") or "").strip()
        if isinstance(aid, int) and title:
            found[aid] = _short_code(title)
    if not found:
        logger.warning(
            "apartment auto-discovery returned nothing usable — keeping %d known",
            len(config.APARTMENTS),
        )
        return
    # Two RC objects with the same title would merge into one apartment in the
    # dashboard (names are the key for cleanings, sessions, statistics). Keep
    # them apart with a stable suffix by id order: "BLV 2A-156", "BLV 2A-156 ·2".
    seen: dict[str, int] = {}
    for aid in sorted(found):
        name = found[aid]
        n = seen.get(name, 0) + 1
        seen[name] = n
        if n > 1:
            found[aid] = f"{name} ·{n}"
            logger.warning("RC apartments: duplicate title %r (id %s) renamed to %r", name, aid, found[aid])
    added = set(found) - set(config.APARTMENTS)
    config.APARTMENTS.clear()
    config.APARTMENTS.update(found)
    config.TOTAL_APARTMENTS = len(found)
    try:  # the bot process and every page use this list: units removed in RC disappear everywhere
        from . import crm
        crm.set_setting("rc_apartments", json.dumps(sorted(set(found.values())), ensure_ascii=False))
    except Exception as exc:  # noqa: BLE001
        logger.warning("could not store the RC apartment list: %s", exc)
    if added:
        logger.info(
            "RC apartments: %d total, NEW: %s",
            len(found), ", ".join(found[a] for a in sorted(added)),
        )
    else:
        logger.info("RC apartments: %d total", len(found))


def _headers() -> dict:
    return {
        "Accept": "application/json",
        "x-user-token": config.RC_TOKEN,
        "x-locale": "ru",
        "Cookie": "; ".join(f"{k}={v}" for k, v in config.RC_COOKIES.items()),
        "Referer": "https://realtycalendar.ru/chessmate/",
    }


def refresh_booking(bid: int) -> None:
    """Re-read one booking's apartment for its dates (seconds, not a full sync)."""
    with database.get_conn() as conn:
        cur = conn.execute("SELECT apartment_id, begin_date, end_date FROM bookings WHERE id = ?", (bid,)).fetchone()
    if not cur or config.DEMO_MODE:
        return
    d0 = date.fromisoformat(cur["begin_date"][:10]) - timedelta(days=1)
    d1 = date.fromisoformat(cur["end_date"][:10]) + timedelta(days=1)
    rows = fetch_bookings(d0, d1, [cur["apartment_id"]])
    if rows:
        database.upsert_bookings(rows)


RAW_EXTRA = ("apartment_name", "client_name", "client_phone", "client_email", "client_phone2")


def fetch_raw_event(bid: int) -> dict | None:
    """The calendar's own full object for one booking (for a full-object PUT)."""
    with database.get_conn() as conn:
        cur = conn.execute("SELECT apartment_id, begin_date, end_date FROM bookings WHERE id = ?", (bid,)).fetchone()
    if not cur or config.DEMO_MODE:
        return None
    d0 = date.fromisoformat(cur["begin_date"][:10]) - timedelta(days=1)
    d1 = date.fromisoformat(cur["end_date"][:10]) + timedelta(days=1)
    for ev in fetch_bookings(d0, d1, [cur["apartment_id"]]):
        if ev.get("id") == bid:
            return {k: v for k, v in ev.items() if k not in RAW_EXTRA}
    return None


KNOWN_STATUSES = ["booked", "paid", "confirmed", "prepaid", "not_confirmed"]
# status values RC might use for a guest who checked in / out; the probe keeps the ones that return events
CANDIDATE_STATUSES = KNOWN_STATUSES + ["check_in", "checked_in", "checkin", "arrived", "in_house", "living", "settled", "check_out", "checked_out", "checkout",
                                       "departed", "completed", "finished", "closed", "done", "archived", "expired", "pending", "request", "reserved", "blocked",
                                       "cancelled", "canceled", "declined", "rejected", "no_show"]


def statuses_to_request() -> list[str] | None:
    """The explicit status list for RC: the known five plus whatever the probe discovered; None = probe never ran."""
    from . import crm
    raw = crm.get_setting("rc_statuses", "")
    if not raw:
        return None
    try:
        extra = [s for s in json.loads(raw) if isinstance(s, str) and not database.is_cancelled_status(s)]
    except ValueError:
        extra = []
    return list(dict.fromkeys(KNOWN_STATUSES + extra))


def _get_events(params: dict, timeout: int = 30):
    resp = requests.get(f"{config.RC_BASE_URL}/v2/event_calendars", params=params, headers=_headers(), timeout=timeout)
    return resp


def _count_events(data) -> tuple[int, dict]:
    n, seen = 0, {}
    for item in (data.get("items") or []) if isinstance(data, dict) else []:
        for ev in item.get("events") or []:
            if isinstance(ev, dict) and not ev.get("is_delete"):
                n += 1
                st = str(ev.get("status") or "").lower()
                seen[st] = seen.get(st, 0) + 1
    return n, seen


def probe_statuses(days_back: int = 45) -> dict:
    """Ask RC for the last `days_back` days once per candidate status (and once without a filter); remember the
    statuses that return events so the regular sync requests them explicitly. Returns a report for the UI."""
    from . import crm
    today = date.today()
    base = {"apartment_ids": ",".join(str(i) for i in config.APARTMENTS.keys()),
            "begin_date": (today - timedelta(days=days_back)).strftime("%d.%m.%Y"), "end_date": (today - timedelta(days=1)).strftime("%d.%m.%Y")}
    report = {"from": (today - timedelta(days=days_back)).isoformat(), "to": (today - timedelta(days=1)).isoformat(), "rows": [], "discovered": [], "seen": {}}
    try:
        r = _get_events(base, timeout=40)
        n, seen = _count_events(r.json() if r.status_code == 200 else {})
        report["rows"].append({"status": "(без фильтра)", "http": r.status_code, "events": n, "seen": seen})
        for k, v in seen.items():
            report["seen"][k] = report["seen"].get(k, 0) + v
    except Exception as exc:  # noqa: BLE001
        report["rows"].append({"status": "(без фильтра)", "http": 0, "events": 0, "error": str(exc)[:120]})
    for st in CANDIDATE_STATUSES:
        try:
            r = _get_events({**base, "statuses[]": [st]}, timeout=25)
            n, seen = _count_events(r.json() if r.status_code == 200 else {})
            row = {"status": st, "http": r.status_code, "events": n, "seen": seen}
            if r.status_code == 200 and n and not database.is_cancelled_status(st):
                # the answer must really be about this status (RC may ignore an unknown value and return everything)
                if seen.get(st, 0) > 0 or (len(seen) == 1 and st in KNOWN_STATUSES):
                    report["discovered"].append(st)
            report["rows"].append(row)
            for k, v in seen.items():
                report["seen"][k] = report["seen"].get(k, 0) + v
        except Exception as exc:  # noqa: BLE001
            report["rows"].append({"status": st, "http": 0, "events": 0, "error": str(exc)[:120]})
    # every status value RC itself showed in any answer is worth requesting too
    for k in report["seen"]:
        if k and k not in report["discovered"] and not database.is_cancelled_status(k):
            report["discovered"].append(k)
    extra = [s for s in report["discovered"] if s not in KNOWN_STATUSES]
    crm.set_setting("rc_statuses", json.dumps(extra))
    crm.set_setting("rc_statuses_probed", today.isoformat())
    report["request"] = statuses_to_request()
    logger.info("RC status probe: seen %s, extra statuses %s", report["seen"], extra)
    return report
# statuses that mean «no booking»; everything else (checked-in, checked-out, whatever RC adds) is a booking
CANCELLED_STATUSES = ["cancelled", "canceled", "declined", "rejected", "deleted", "removed", "canceled_by_guest", "no_show"]
CANCELLED_EVERY_S = 900  # the mirror window is asked for cancellations this often
_cancelled_at = 0.0
_status_seen: dict = {}
# ids the calendar itself returned as deleted / cancelled during the last fetches (archived by the sync)
cancelled_seen: set = set()


def fetch_bookings(date_from: date, date_to: date, apartment_ids: list | None = None) -> list[dict]:
    """Fetch all bookings from Realty Calendar for the date range.

    Dates are sent as DD.MM.YYYY and apartment_ids as a comma-separated string,
    exactly as the RC API expects. No status filter: a booking whose status RC
    changed (guest checked in / out, a new status) must not vanish from the CRM;
    only cancelled ones are dropped. If RC refuses the unfiltered call, the old
    five-status list is used."""
    apt_ids = ",".join(str(i) for i in (apartment_ids or config.APARTMENTS.keys()))
    params = {
        "apartment_ids": apt_ids,
        "begin_date": date_from.strftime("%d.%m.%Y"),
        "end_date": date_to.strftime("%d.%m.%Y"),
    }
    wanted = statuses_to_request()
    if wanted:
        resp = _get_events({**params, "statuses[]": wanted})
    else:
        resp = _get_events(params)
        if resp.status_code in (400, 422):
            resp = _get_events({**params, "statuses[]": KNOWN_STATUSES})
    resp.raise_for_status()

    data = resp.json()
    if not isinstance(data, dict):
        raise RuntimeError(f"RC returned unexpected payload ({type(data).__name__})")
    bookings: list[dict] = []
    for item in data.get("items") or []:
        if not isinstance(item, dict):
            continue
        apt_id = item.get("apartment_id")
        apt_name = config.APARTMENTS.get(apt_id, str(apt_id))
        for event in item.get("events") or []:
            if not isinstance(event, dict):
                continue
            st = str(event.get("status") or "").lower()
            if event.get("is_delete") or database.is_cancelled_status(st):
                if isinstance(event.get("id"), int):
                    cancelled_seen.add(event["id"])
                continue
            _status_seen[st] = _status_seen.get(st, 0) + 1
            if st and st not in KNOWN_STATUSES and _status_seen[st] == 1:
                logger.info("RC status «%s» seen for the first time (booking %s) — kept as a booking", st, event.get("id"))
            if not event.get("begin_date") or not event.get("end_date"):
                logger.warning("RC event %s without dates skipped", event.get("id"))
                continue
            client = event.get("client") or {}
            if not event.get("prepayment"):
                for k in ("paid", "payed", "paid_amount", "payments_sum", "payed_amount", "total_paid"):
                    if isinstance(event.get(k), (int, float)) and event[k]:
                        event["prepayment"] = event[k]
                        break
                pays = event.get("payments")
                if isinstance(pays, list) and pays and not event.get("prepayment"):
                    try:
                        event["prepayment"] = sum(float(p.get("amount") or p.get("sum") or 0) for p in pays if isinstance(p, dict))
                    except (TypeError, ValueError):
                        pass
            bookings.append({
                **event,
                "apartment_id": apt_id,
                "apartment_name": apt_name,
                "client_name": client.get("fio"),
                "client_phone": client.get("phone"),
            })
    return bookings


def fetch_cancelled(date_from: date, date_to: date) -> int:
    """Ask RC for the cancelled bookings of the range and remember their ids (clean_up archives them).

    The regular request names the statuses of live bookings, so a booking cancelled on the day of arrival or later just
    stopped coming and stayed in the statistics for ever. Only events that say themselves «cancelled» / is_delete are
    believed: if RC ignores the filter and returns live bookings, nothing happens."""
    base = {"apartment_ids": ",".join(str(i) for i in config.APARTMENTS.keys()),
            "begin_date": date_from.strftime("%d.%m.%Y"), "end_date": date_to.strftime("%d.%m.%Y")}
    found = set()
    for wanted in (CANCELLED_STATUSES, ["cancelled"], ["canceled"]):  # an unknown name may make RC refuse the whole list
        resp = _get_events({**base, "statuses[]": wanted})
        if resp.status_code in (400, 422):
            continue
        resp.raise_for_status()
        data = resp.json()
        for item in (data.get("items") or []) if isinstance(data, dict) else []:
            for ev in (item.get("events") or []) if isinstance(item, dict) else []:
                if isinstance(ev, dict) and isinstance(ev.get("id"), int) and (ev.get("is_delete") or database.is_cancelled_status(ev.get("status"))):
                    found.add(ev["id"])
        if wanted is CANCELLED_STATUSES or found:
            break
    cancelled_seen.update(found)
    return len(found)


def _cancelled_window(d0: date, d1: date) -> None:
    global _cancelled_at
    if time.time() - _cancelled_at < CANCELLED_EVERY_S:
        return
    try:
        n = fetch_cancelled(d0, d1)
        _cancelled_at = time.time()
        logger.info("sync: RC reports %d cancelled bookings in the window", n)
    except Exception as exc:  # noqa: BLE001 — the live bookings are already saved
        logger.warning("cancelled bookings request failed: %s", exc)


def sync_to_db() -> int:
    """Main sync entry point — called on startup and every N minutes.

    Both the demo seeder and the live RC fetch return the *complete* set of
    bookings for the working window, so we always do a full refresh. This keeps
    the table an exact mirror of the source: bookings cancelled in RC disappear,
    and switching from DEMO_MODE to live data never leaves stale rows behind.
    """
    today = date.today()
    try:
        if config.DEMO_MODE:
            d0, d1 = today - timedelta(days=7), today + timedelta(days=13)
            bookings = generate_demo_bookings(today)
        else:
            refresh_apartments()  # pick up units newly added in RC
            d0, d1 = today - timedelta(days=config.SYNC_DAYS_BACK), today + timedelta(days=config.SYNC_DAYS_AHEAD)
            bookings = fetch_bookings(d0, d1)
            # An expired session sometimes yields "200 OK, 0 items" rather than
            # an error. 18 units never have zero bookings for a month — treat
            # that as a failed sync instead of wiping the calendar.
            if not bookings and database.count_bookings() > 0:
                raise RuntimeError("RC returned 0 bookings — keeping the previous data (token/cookies?)")
        # Window mirror instead of DELETE-all: history outside the window stays,
        # readers never see an empty table mid-sync, and a booking has to be
        # missing twice in a row before it is treated as cancelled.
        stats = database.replace_window_bookings(bookings, d0.isoformat(), d1.isoformat())
        try:
            restored = database.restore_started_cancelled()
            if restored:
                logger.info("sync: %d started stays restored from the cancelled archive", restored)
        except Exception as exc:  # noqa: BLE001
            logger.warning("restore of archived stays failed: %s", exc)
        if not config.DEMO_MODE:
            _cancelled_window(d0, d1)
            database.drop_vanished(bookings, d0.isoformat(), d1.isoformat())
        clean_up()
        try:
            from . import inbox
            inbox._phone_cache["at"] = 0.0  # noqa: SLF001 — phone → booking index follows the calendar at once
            inbox._name_cache["at"] = 0.0  # noqa: SLF001
        except Exception:  # noqa: BLE001
            pass
        if stats["removed"] or stats["missing"]:
            logger.info("sync: %d written, %d removed, %d missing (pending)", stats["written"], stats["removed"], stats["missing"])
        database.log_sync(len(bookings), True)
        if not config.DEMO_MODE:
            _sync_history(today)
        return len(bookings)
    except Exception:  # noqa: BLE001 - log failure, keep the app alive
        database.log_sync(0, False)
        raise


def clean_up() -> None:
    """Cancelled-in-RC bookings and stale copies out of the mirror (see database.drop_shadowed)."""
    try:
        ids = list(cancelled_seen) + database.cancelled_ids_stored()
        cancelled_seen.clear()
        n = database.drop_ids(ids)
        if n:
            logger.info("sync: %d bookings cancelled in RC archived", n)
        database.drop_shadowed()
    except Exception as exc:  # noqa: BLE001
        logger.warning("booking clean-up failed: %s", exc)


HISTORY_DAYS = 1100   # three years: every past guest becomes a client card
HISTORY_CHUNK = 60


def _sync_history(today: date) -> None:
    """Once a day pull the past year so the CRM keeps a guest's previous stays
    (the regular sync covers [-SYNC_DAYS_BACK, +SYNC_DAYS_AHEAD]). Fetched in
    60-day chunks: one request for 400 days used to time out and the past never
    arrived. A failed chunk is retried on the next sync; the day is marked done
    only when every chunk came through."""
    from . import crm  # noqa: WPS433 - lazy, crm imports database
    if (crm.get_setting("rc_statuses_probed") or "")[:10] != today.isoformat():
        try:
            rep = probe_statuses()
            if rep.get("discovered"):
                crm.set_setting("rc_history_synced", "")  # new statuses → pull the history again with them
        except Exception as exc:  # noqa: BLE001
            logger.warning("RC status probe failed: %s", exc)
    key = "rc_history_synced"
    # the first history run with cancellations (v154) does not wait for tomorrow
    if (crm.get_setting(key) or "")[:10] == today.isoformat() and crm.get_setting("rc_cancelled_history", ""):
        return
    end = today - timedelta(days=config.SYNC_DAYS_BACK + 1)
    start = today - timedelta(days=HISTORY_DAYS)
    total, ok = 0, True
    cur = start
    while cur <= end:
        nxt = min(cur + timedelta(days=HISTORY_CHUNK - 1), end)
        try:
            rows = fetch_bookings(cur, nxt)
            if rows:
                database.upsert_bookings(rows)
                database.drop_vanished(rows, cur.isoformat(), nxt.isoformat())
            try:
                fetch_cancelled(cur, nxt)
            except Exception as exc:  # noqa: BLE001 — the stays themselves are in; tomorrow again
                logger.warning("cancelled bookings %s..%s: %s", cur, nxt, exc)
            clean_up()
            total += len(rows)
        except Exception as exc:  # noqa: BLE001
            ok = False
            logger.warning("history sync %s..%s failed: %s", cur, nxt, exc)
        cur = nxt + timedelta(days=1)
    if ok:
        crm.set_setting(key, today.isoformat())
        crm.set_setting("rc_cancelled_history", today.isoformat())
        logger.info("history sync: %d past bookings", total)
        try:
            n = crm.import_clients()  # the past guests just fetched → client cards
            if n:
                logger.info("clients from history: +%d", n)
        except Exception as exc:  # noqa: BLE001
            logger.warning("client import after history failed: %s", exc)


# ---------------------------------------------------------------------------
# Demo data generator
# ---------------------------------------------------------------------------
_DEMO_GUESTS = [
    ("Иванов Иван", "+998901234567"), ("Петров Петр", "+998901112233"),
    ("Сидоров Алексей", "+998907778899"), ("John Smith", "+441234567890"),
    ("Talgat Ergeshov", "+998935556677"), ("Igor Hasanov", None),
    ("Moldir Kadyrova", "+998977654321"), ("Anna Lee", "+821012345678"),
    ("Дмитрий Волков", "+998901010101"), ("Sofia Rossi", "+390612345678"),
    ("Ахмед Каримов", "+998935553311"), ("Emma Brown", "+15551234567"),
    ("Нурбек Асанов", "+996555112233"), ("Chen Wei", "+8613800138000"),
    ("Ольга Смирнова", "+998901239876"), ("David Kim", None),
]


def generate_demo_bookings(today: date) -> list[dict]:
    """Build a deterministic-ish but varied dataset around `today`."""
    rng = random.Random(today.toordinal())  # stable within a day
    bookings: list[dict] = []
    bid = 172428000
    sources = [None, 2, 3]

    apt_items = list(config.APARTMENTS.items())
    # ~70% occupancy target: place staggered stays across the week window.
    for apt_id, apt_name in apt_items:
        cursor = today - timedelta(days=6)
        end_window = today + timedelta(days=10)
        while cursor < end_window:
            if rng.random() < 0.35:  # gap between stays
                cursor += timedelta(days=rng.randint(1, 3))
                continue
            nights = rng.randint(2, 5)
            begin = cursor
            end = begin + timedelta(days=nights)
            source = rng.choice(sources)
            amount = round(nights * rng.choice([60, 75, 90, 110]), 1)
            # Guests currently in-house and today's arrivals may owe money.
            if source is None or rng.random() < 0.4:
                debt = amount if rng.random() < 0.45 else 0
            else:
                debt = 0
            guest = rng.choice(_DEMO_GUESTS)
            bookings.append({
                "id": bid,
                "apartment_id": apt_id,
                "apartment_name": apt_name,
                "begin_date": begin.isoformat(),
                "end_date": end.isoformat(),
                "status": rng.choice(["booked", "paid", "confirmed", "prepaid"]),
                "days_count": nights,
                "amount": amount,
                "price": amount,
                "debt": debt,
                "prepayment": 0 if debt else amount,
                "prepayment_progress": 0.0 if debt else 100.0,
                "is_external": source is not None,
                "source_id": source,
                "client_name": guest[0],
                "client_phone": guest[1],
                "arrival_time": rng.choice(["13:00", "14:00", "15:00", "16:00"]),
                "departure_time": rng.choice(["11:00", "12:00"]),
                "short_notes": rng.choice(["", "Гостей 2", "Гостей 3", "Поздний заезд"]),
                "is_delete": False,
            })
            bid += 1
            cursor = end  # next stay starts at checkout (turnover)

    # A couple of brand-new bookings within the last 24h (future stays).
    for _ in range(2):
        apt_id, apt_name = rng.choice(apt_items)
        begin = today + timedelta(days=rng.randint(5, 12))
        nights = rng.randint(2, 4)
        guest = rng.choice(_DEMO_GUESTS)
        amount = round(nights * 90, 1)
        b = {
            "id": bid,
            "apartment_id": apt_id,
            "apartment_name": apt_name,
            "begin_date": begin.isoformat(),
            "end_date": (begin + timedelta(days=nights)).isoformat(),
            "status": "booked",
            "days_count": nights,
            "amount": amount,
            "price": amount,
            "debt": amount,
            "prepayment": 0,
            "prepayment_progress": 0.0,
            "is_external": True,
            "source_id": 2,
            "client_name": guest[0],
            "client_phone": guest[1],
            "arrival_time": "16:00",
            "departure_time": "11:00",
            "short_notes": "Новая бронь",
            "is_delete": False,
            "_created_recently": True,
        }
        bookings.append(b)
        bid += 1

    # Mark ~half the bookings as recently-created for the "new in 24h" feed.
    now = datetime.now()
    for b in bookings:
        if b.pop("_created_recently", False):
            b["created_at"] = now.isoformat(timespec="seconds")
    return bookings
