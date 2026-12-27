"""Booking statistics from the chessboard (RealtyCalendar mirror).

Every booking's price is spread evenly over its nights and each night belongs to
the day it is slept — the usual hotel way, so a stay from 30 Nov to 4 Dec counts
one night in November and three in December.

Metrics for a period [d0, d1):
  occupancy  occupied apartment-nights / available apartment-nights
  revenue    sum of the nightly price of the nights inside the period
  ADR        revenue / nights that have a price (average daily rate)
  RevPAR     revenue / available nights
  ALOS       average nights of the bookings that check in inside the period
  bookings   check-ins inside the period; lead time, average booking value, repeat guests

An apartment is available from its first booking on; a unit whose last stay ended
more than 60 days ago and has nothing ahead is treated as gone after that stay,
so old or removed units do not dilute the occupancy.

Each period is compared with the previous one (week over week, month over month…)
and with the same period a year earlier (for weeks: 52 weeks back, same weekdays)."""
from __future__ import annotations

import io
from collections import defaultdict
from datetime import date, datetime, timedelta

from . import config, database, visits

KINDS = ("week", "month", "quarter", "year", "custom")
MONTHS_NOM = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"]
MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]
WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]
LOS_BUCKETS = [(1, 1, "1 ночь"), (2, 2, "2 ночи"), (3, 4, "3–4 ночи"), (5, 7, "5–7 ночей"), (8, 14, "8–14 ночей"), (15, 10_000, "15+ ночей")]
GONE_AFTER_DAYS = 60
TODAY: date | None = None  # tests pin «today»


def _today() -> date:
    return TODAY or date.today()


# ---------------------------------------------------------------------------
# periods
# ---------------------------------------------------------------------------
def _add_months(d: date, n: int) -> date:
    m = d.month - 1 + n
    return date(d.year + m // 12, m % 12 + 1, 1)


def _shift_year(d: date, years: int) -> date:
    try:
        return d.replace(year=d.year + years)
    except ValueError:  # 29 Feb
        return d.replace(year=d.year + years, day=28)


def period(kind: str, anchor: date, start: date | None = None, end: date | None = None) -> tuple[date, date]:
    """[d0, d1) of the week / month / quarter / year that holds `anchor`, or a custom range (end inclusive)."""
    if kind == "week":
        d0 = anchor - timedelta(days=anchor.weekday())
        return d0, d0 + timedelta(days=7)
    if kind == "month":
        d0 = anchor.replace(day=1)
        return d0, _add_months(d0, 1)
    if kind == "quarter":
        d0 = date(anchor.year, (anchor.month - 1) // 3 * 3 + 1, 1)
        return d0, _add_months(d0, 3)
    if kind == "year":
        return date(anchor.year, 1, 1), date(anchor.year + 1, 1, 1)
    s = start or anchor
    e = end or s
    if e < s:
        s, e = e, s
    return s, e + timedelta(days=1)


def previous(kind: str, d0: date, d1: date) -> tuple[date, date]:
    if kind == "week":
        return d0 - timedelta(days=7), d0
    if kind == "month":
        return _add_months(d0, -1), d0
    if kind == "quarter":
        return _add_months(d0, -3), d0
    if kind == "year":
        return date(d0.year - 1, 1, 1), d0
    n = (d1 - d0).days
    return d0 - timedelta(days=n), d0


def year_ago(kind: str, d0: date, d1: date) -> tuple[date, date]:
    if kind == "week":
        return d0 - timedelta(days=364), d1 - timedelta(days=364)
    if kind in ("month", "quarter", "year"):
        return _shift_year(d0, -1), _shift_year(d1, -1)
    return _shift_year(d0, -1), _shift_year(d0, -1) + (d1 - d0)


def label(kind: str, d0: date, d1: date) -> str:
    last = d1 - timedelta(days=1)
    if kind == "month":
        return f"{MONTHS_NOM[d0.month - 1]} {d0.year}"
    if kind == "quarter":
        return f"{(d0.month - 1) // 3 + 1} квартал {d0.year}"
    if kind == "year":
        return str(d0.year)
    if d0.year == last.year and d0.month == last.month:
        return f"{d0.day}–{last.day} {MONTHS_SHORT[d0.month - 1]} {d0.year}"
    if d0.year == last.year:
        return f"{d0.day} {MONTHS_SHORT[d0.month - 1]} – {last.day} {MONTHS_SHORT[last.month - 1]} {d0.year}"
    return f"{d0.day} {MONTHS_SHORT[d0.month - 1]} {d0.year} – {last.day} {MONTHS_SHORT[last.month - 1]} {last.year}"


# ---------------------------------------------------------------------------
# data
# ---------------------------------------------------------------------------
def _d(s) -> date | None:
    try:
        return date.fromisoformat(str(s)[:10])
    except (TypeError, ValueError):
        return None


def _digits(s) -> str:
    return "".join(ch for ch in str(s or "") if ch.isdigit())[-9:]


class Data:
    """All non-cancelled bookings, spread into apartment-nights."""

    def __init__(self, today: date | None = None):
        self.today = today or _today()
        with database.get_conn() as conn:
            rows = [dict(r) for r in conn.execute(
                "SELECT id, apartment_name, begin_date, end_date, days_count, amount, source_id, client_name, client_phone, client_phone2, client_email, "
                "created_at, first_seen, status, synced_at FROM bookings WHERE COALESCE(is_delete, 0) = 0").fetchall()]
            rows = [r for r in rows if not database.is_cancelled_status(r.get("status"))]
        stale = database.stale_copies([dict(r) for r in rows])  # old copies of moved bookings (normally archived by the sync already)
        self.copies = len(stale)
        rows = [r for r in rows if r["id"] not in stale]
        first_seen_min = min((str(r["first_seen"])[:10] for r in rows if r.get("first_seen")), default="")
        tracked_from = _d(first_seen_min) + timedelta(days=3) if first_seen_min else None
        self.bookings: list[dict] = []
        for r in rows:
            b0, b1 = _d(r["begin_date"]), _d(r["end_date"])
            apt = (r.get("apartment_name") or "").strip()
            if not b0 or not b1 or not apt:
                continue
            n = (b1 - b0).days
            if n <= 0:
                continue
            amount = float(r.get("amount") or 0)
            created = _d(r.get("created_at"))
            if not created:  # the sync date is the creation date only for bookings that appeared after the CRM started watching
                fs = _d(r.get("first_seen"))
                created = fs if fs and tracked_from and fs >= tracked_from else None
            lead = (b0 - created).days if created and created <= b0 else None
            self.bookings.append({
                "id": r["id"], "apartment": apt, "begin": b0, "end": b1, "nights": n, "amount": round(amount, 2),
                "nightly": amount / n if amount > 0 else None, "source": config.SOURCE_NAMES.get(r.get("source_id"), "Другое"),
                "guest": r.get("client_name") or "", "phone": _digits(r.get("client_phone")), "phone2": r.get("client_phone2"), "email": r.get("client_email"), "lead": lead, "created": created,
                "synced": str(r.get("synced_at") or ""),
            })
        # One apartment-night belongs to ONE booking. When the calendar mirror holds several bookings on the same
        # night (an old copy of a moved stay, a re-created booking), the one RealtyCalendar sent most recently wins,
        # then the newer id; a booking left with no night of its own is a copy and is not counted at all.
        owner: dict[tuple, int] = {}
        for b in sorted(self.bookings, key=lambda b: (b["synced"], b["id"]), reverse=True):
            d, kept = b["begin"], 0
            while d < b["end"]:
                if (d, b["apartment"]) not in owner:
                    owner[(d, b["apartment"])] = b["id"]
                    kept += 1
                d += timedelta(days=1)
            b["kept"] = kept
        self.copies += sum(1 for b in self.bookings if not b["kept"])
        self.bookings = [b for b in self.bookings if b["kept"]]
        self.bookings.sort(key=lambda b: (b["begin"], b["apartment"]))
        self.shared_numbers = visits.mark(self.bookings)["shared"]  # people, visits, stays, repeat guests
        # apartment-night grid: (day, apt) -> [occupied, revenue, priced, source of the night]
        self.nights: dict[date, dict[str, list]] = defaultdict(dict)
        for b in self.bookings:
            d = b["begin"]
            while d < b["end"]:
                if owner.get((d, b["apartment"])) == b["id"]:
                    self.nights[d][b["apartment"]] = [1, b["nightly"] or 0.0, 1 if b["nightly"] else 0, b["source"]]
                d += timedelta(days=1)
        # when each apartment is in the portfolio
        first: dict[str, date] = {}
        last: dict[str, date] = {}
        for b in self.bookings:
            first[b["apartment"]] = min(first.get(b["apartment"], b["begin"]), b["begin"])
            last[b["apartment"]] = max(last.get(b["apartment"], b["end"]), b["end"])
        # the units RealtyCalendar lists now; a unit no longer there stops counting after its last stay / today
        from . import services
        current = set(services.current_apartments()) or (set(config.APARTMENTS.values()) if (config.APARTMENTS and not config.DEMO_MODE) else set())
        self.active: dict[str, tuple[date, date | None]] = {}
        for a, f in first.items():
            if current and a not in current:
                gone = min(last[a], self.today)
                if gone <= f:
                    continue
            else:
                gone = last[a] if last[a] < self.today - timedelta(days=GONE_AFTER_DAYS) else None
            self.active[a] = (f, gone)
        self.apartments = sorted(self.active)

    def apts(self, flt: str = "") -> list[str]:
        """'' = all, 'A' / 'B' = a block (prefix before the dash), else one apartment."""
        f = (flt or "").strip()
        if not f:
            return self.apartments
        if f in self.active:
            return [f]
        return [a for a in self.apartments if a.split("-")[0].upper() == f.upper()]

    def on(self, apt: str, d: date) -> bool:
        """The unit is in the portfolio on this night."""
        f, gone = self.active.get(apt, (None, None))
        return f is not None and f <= d and (gone is None or d < gone)

    def available(self, apt: str, d0: date, d1: date) -> int:
        f, gone = self.active.get(apt, (None, None))
        if f is None:
            return 0
        s = max(d0, f)
        e = min(d1, gone) if gone else d1
        return max(0, (e - s).days)


# ---------------------------------------------------------------------------
# metrics
# ---------------------------------------------------------------------------
def _r(v, n=2):
    return round(v, n) if v is not None else None


def metrics(data: Data, d0: date, d1: date, flt: str = "", detail: bool = False) -> dict:
    apts = data.apts(flt)
    aset = set(apts)
    avail = sum(data.available(a, d0, d1) for a in apts)
    occ = paid = 0
    revenue = 0.0
    per_apt = {a: {"apartment": a, "available": data.available(a, d0, d1), "occupied": 0, "paid": 0, "revenue": 0.0, "bookings": 0, "los": 0, "stays": 0} for a in apts} if detail else None
    per_src: dict[str, dict] = {}
    wd = [{"day": WEEKDAYS[i], "available": 0, "occupied": 0, "paid": 0, "revenue": 0.0} for i in range(7)] if detail else None
    d = d0
    while d < d1:
        cells = data.nights.get(d) or {}
        if detail:
            w = wd[d.weekday()]
            for a in apts:
                f, gone = data.active[a]
                if f <= d and (gone is None or d < gone):
                    w["available"] += 1
        for a, (o, rev, pr, src) in cells.items():
            if a not in aset or not data.on(a, d):
                continue
            occ += o
            paid += pr
            revenue += rev
            s = per_src.setdefault(src, {"source": src, "occupied": 0, "paid": 0, "revenue": 0.0, "bookings": 0})
            s["occupied"] += o
            s["paid"] += pr
            s["revenue"] += rev
            if detail:
                pa = per_apt[a]
                pa["occupied"] += o
                pa["paid"] += pr
                pa["revenue"] += rev
                w["occupied"] += o
                w["paid"] += pr
                w["revenue"] += rev
        d += timedelta(days=1)
    arrivals = [b for b in data.bookings if d0 <= b["begin"] < d1 and b["apartment"] in aset and data.on(b["apartment"], b["begin"])]
    for b in arrivals:
        per_src.setdefault(b["source"], {"source": b["source"], "occupied": 0, "paid": 0, "revenue": 0.0, "bookings": 0})["bookings"] += 1
        if detail:
            per_apt[b["apartment"]]["bookings"] += 1
            if b["stay_nights"]:
                per_apt[b["apartment"]]["los"] += b["stay_nights"]
                per_apt[b["apartment"]]["stays"] += 1
    opens = [b for b in arrivals if b["visit_first"]]  # an extension or a second apartment is the same visit
    stays = [b["stay_nights"] for b in arrivals if b["stay_nights"]]
    leads = sorted(b["lead"] for b in opens if b["lead"] is not None)
    valued = [b for b in arrivals if b["amount"] > 0]
    known = [b for b in opens if b["known"]]
    again = [b for b in known if b["repeat"]]
    out = {
        "from": d0.isoformat(), "to": (d1 - timedelta(days=1)).isoformat(), "days": (d1 - d0).days, "apartments": len([a for a in apts if data.available(a, d0, d1)]),
        "available": avail, "occupied": occ, "free": max(0, avail - occ), "paid_nights": paid, "unpriced_nights": occ - paid,
        "revenue": _r(revenue) if avail else None, "occupancy": _r(100 * occ / avail, 1) if avail else None,
        "adr": _r(revenue / paid) if paid else None, "revpar": _r(revenue / avail) if avail else None,
        "bookings": len(arrivals) if avail else None, "alos": _r(sum(stays) / len(stays), 1) if stays else None,
        "lead": _r(sum(leads) / len(leads), 1) if leads else None, "lead_n": len(leads), "lead_mid": leads[len(leads) // 2] if leads else None,
        "avg_booking": _r(sum(b["amount"] for b in valued) / len(valued)) if valued else None,
        "repeat_pct": _r(100 * len(again) / len(known), 1) if known else None,
        "repeat_n": len(again), "visits": len(known), "visits_unknown": len(opens) - len(known), "continued": len(arrivals) - len(opens), "stays": len(stays),
    }
    total_rev = revenue or 0.0
    out["by_source"] = sorted(({**s, "revenue": _r(s["revenue"]), "adr": _r(s["revenue"] / s["paid"]) if s["paid"] else None,
                                "share": _r(100 * s["revenue"] / total_rev, 1) if total_rev else None,
                                "nights_share": _r(100 * s["occupied"] / occ, 1) if occ else None} for s in per_src.values()),
                              key=lambda s: -(s["revenue"] or 0))
    if detail:
        out["by_apartment"] = sorted(({**p, "revenue": _r(p["revenue"]), "occupancy": _r(100 * p["occupied"] / p["available"], 1) if p["available"] else None,
                                       "adr": _r(p["revenue"] / p["paid"]) if p["paid"] else None, "revpar": _r(p["revenue"] / p["available"]) if p["available"] else None,
                                       "alos": _r(p["los"] / p["stays"], 1) if p["stays"] else None} for p in per_apt.values() if p["available"] or p["occupied"]),
                                     key=lambda p: p["apartment"])
        out["by_weekday"] = [{**w, "revenue": _r(w["revenue"]), "occupancy": _r(100 * w["occupied"] / w["available"], 1) if w["available"] else None,
                              "adr": _r(w["revenue"] / w["paid"]) if w["paid"] else None} for w in wd]
        out["los"] = [{"label": lab, "bookings": sum(1 for n in stays if lo <= n <= hi)} for lo, hi, lab in LOS_BUCKETS]
        out["repeat_list"] = [{"guest": b["guest"], "apartment": b["apartment"], "begin": b["begin"].isoformat(), "before": b["prev_visit"].isoformat()} for b in reversed(again)]
    return out


COMPARE = ("revenue", "occupancy", "adr", "revpar", "occupied", "bookings", "alos", "lead", "avg_booking", "repeat_pct", "free")
POINTS = ("occupancy", "repeat_pct")  # percentages compare in points, not in % of %


def delta(cur, base, key: str):
    if cur is None or base is None:
        return None
    if key in POINTS:
        return _r(cur - base, 1)
    if not base:
        return None
    return _r(100 * (cur - base) / abs(base), 1)


def compare(cur: dict, prev: dict, yoy: dict) -> dict:
    return {k: {"value": cur.get(k), "prev": prev.get(k), "yoy": yoy.get(k), "d_prev": delta(cur.get(k), prev.get(k), k),
                "d_yoy": delta(cur.get(k), yoy.get(k), k), "points": k in POINTS} for k in COMPARE}


def fact(d0: date, d1: date, today: date) -> date:
    """End of the part of [d0, d1) that has already happened: a running period counts its nights up to and including
    today's (owner's rule: «10 дней прошло, занято 8 по $10 — выручка $80»); past and future periods are whole."""
    return min(d1, today + timedelta(days=1)) if d0 <= today < d1 else d1


def _same_days(b0: date, b1: date, n: int) -> date:
    """A comparison period cut to the same number of days as a running one (1–7 Dec against 1–7 Nov)."""
    return min(b1, b0 + timedelta(days=n))


def series(data: Data, kind: str, d0: date, flt: str = "", n: int = 13) -> list[dict]:
    """The last `n` weeks or months up to the selected one, each with the same period a year earlier."""
    step = "week" if kind == "week" else "month"
    out = []
    for i in range(n - 1, -1, -1):
        if step == "week":
            s = d0 - timedelta(days=d0.weekday()) - timedelta(days=7 * i)
            e = s + timedelta(days=7)
            lab = f"{s.day} {MONTHS_SHORT[s.month - 1]}"
        else:
            s = _add_months(d0.replace(day=1), -i)
            e = _add_months(s, 1)
            lab = f"{MONTHS_SHORT[s.month - 1]} {str(s.year)[2:]}"
        ys, ye = year_ago(step, s, e)
        fe = fact(s, e, data.today)
        if fe < e:  # the running week / month: its days so far against the same days a year ago
            ye = _same_days(ys, ye, (fe - s).days)
        m = metrics(data, s, fe, flt)
        y = metrics(data, ys, ye, flt)
        out.append({"from": s.isoformat(), "label": lab, "future": s > data.today, "current": s <= data.today < e,
                    **{k: m[k] for k in ("revenue", "occupancy", "adr", "revpar", "bookings", "alos", "occupied")},
                    "yoy": {k: y[k] for k in ("revenue", "occupancy", "adr", "revpar", "bookings")}})
    return out


def report(kind: str = "month", anchor: str = "", start: str = "", end: str = "", flt: str = "") -> dict:
    kind = kind if kind in KINDS else "month"
    data = Data()
    a = _d(anchor) or data.today
    d0, d1 = period(kind, a, _d(start), _d(end))
    if (d1 - d0).days > 3700:
        raise ValueError("Период не длиннее 10 лет")
    p0, p1 = previous(kind, d0, d1)
    y0, y1 = year_ago(kind, d0, d1)
    full1, partial = d1, d0 <= data.today < d1
    if partial:  # only what has happened: nights up to today, compared with the same number of days before
        d1 = fact(d0, d1, data.today)
        p1 = _same_days(p0, p1, (d1 - d0).days)
        y1 = _same_days(y0, y1, (d1 - d0).days)
    cur = metrics(data, d0, d1, flt, detail=True)
    prev = metrics(data, p0, p1, flt, detail=True)
    yoy = metrics(data, y0, y1, flt, detail=True)
    # per apartment and per channel: the same rows a period / a year earlier
    for key, field in (("by_apartment", "apartment"), ("by_source", "source")):
        pm = {x[field]: x for x in prev.get(key) or []}
        ym = {x[field]: x for x in yoy.get(key) or []}
        for x in cur.get(key) or []:
            for k in ("revenue", "occupancy", "adr", "revpar"):
                if k not in x:
                    continue
                x["d_prev_" + k] = delta(x.get(k), (pm.get(x[field]) or {}).get(k), k)
                x["d_yoy_" + k] = delta(x.get(k), (ym.get(x[field]) or {}).get(k), k)
    first = min((b["begin"] for b in data.bookings), default=None)
    ahead = None
    if partial and full1 > d1:  # not revenue yet: what is already booked for the rest of the period
        a = metrics(data, d1, full1, flt)
        ahead = {k: a[k] for k in ("revenue", "occupied", "available", "occupancy")}
    plab = (lambda k, a, b: label("custom", a, b)) if partial else label
    return {
        "kind": kind, "label": label(kind, d0, full1), "from": d0.isoformat(), "to": (d1 - timedelta(days=1)).isoformat(),
        "period_to": (full1 - timedelta(days=1)).isoformat(), "booked_ahead": ahead,
        "prev": {"label": plab(kind, p0, p1), "from": p0.isoformat(), "to": (p1 - timedelta(days=1)).isoformat()},
        "yoy": {"label": plab(kind, y0, y1), "from": y0.isoformat(), "to": (y1 - timedelta(days=1)).isoformat()},
        "filter": flt, "apartments": data.apartments, "data_from": first.isoformat() if first else None,
        "cancelled": database.cancelled_count(d0.isoformat(), full1.isoformat(), data.apts(flt)),
        "shared_numbers": data.shared_numbers, "partial": partial, "future": d0 > data.today, "today": data.today.isoformat(),
        "current": cur, "previous": prev, "year_ago": yoy, "compare": compare(cur, prev, yoy),
        "series": series(data, kind, d0, flt), "last_sync": database.last_sync(), "expected": expected(data, flt),
    }


def expected(data: Data | None = None, flt: str = "", months: int = 3) -> list[dict]:
    """«Ожидаемая выручка»: this month = revenue so far (nights up to today) + what is already booked for the rest;
    the next months = what is booked for them. Nights of bookings without a price are counted apart (`unpriced`).
    `last_year` = the whole same month a year earlier, for scale."""
    data = data or Data()
    t = data.today
    m0 = t.replace(day=1)
    out = []
    for i in range(months):
        s0 = _add_months(m0, i)
        s1 = _add_months(s0, 1)
        f1 = fact(s0, s1, t) if i == 0 else s0
        done = metrics(data, s0, f1, flt) if f1 > s0 else None
        rest = metrics(data, f1, s1, flt)
        whole = metrics(data, s0, s1, flt)
        y0, y1 = year_ago("month", s0, s1)
        ly = metrics(data, y0, y1, flt)
        out.append({
            "month": s0.isoformat()[:7], "label": f"{MONTHS_NOM[s0.month - 1]} {s0.year}", "current": i == 0,
            "days_done": (f1 - s0).days, "days": (s1 - s0).days,
            "fact": done["revenue"] if done else 0.0, "booked": rest["revenue"], "expected": whole["revenue"],
            "occupancy": whole["occupancy"], "occupied": whole["occupied"], "available": whole["available"],
            "booked_occupancy": rest["occupancy"], "unpriced": whole["unpriced_nights"],
            "last_year": ly["revenue"] if ly["available"] else None,
        })
    return out


def on_the_books(data: Data | None = None, flt: str = "") -> list[dict]:
    """Occupancy already booked for the next 30 / 60 / 90 days."""
    data = data or Data()
    t = data.today
    return [{"days": n, **{k: v for k, v in metrics(data, t, t + timedelta(days=n), flt).items() if k in ("occupancy", "revenue", "adr", "occupied", "available", "free")}}
            for n in (7, 30, 60, 90)]


# ---------------------------------------------------------------------------
# Excel
# ---------------------------------------------------------------------------
def export_xlsx(kind: str = "month", anchor: str = "", start: str = "", end: str = "", flt: str = "") -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    rep = report(kind, anchor, start, end, flt)
    data = Data()
    MONEY, PCT, NUM = '#,##0.00 "$"', '0.0"%"', "0.0"
    bold = Font(bold=True)
    head_fill = PatternFill("solid", fgColor="EFEDFD")
    wb = Workbook()

    def sheet(ws, title, headers, rows, formats=None, widths=None):
        ws.title = title
        ws.append(headers)
        for c in ws[1]:
            c.font = bold
            c.fill = head_fill
            c.alignment = Alignment(wrap_text=True, vertical="top")
        for r in rows:
            ws.append(r)
        for i, f in enumerate(formats or []):
            if not f:
                continue
            col = get_column_letter(i + 1)
            for cell in ws[col][1:]:
                cell.number_format = f
        for i, h in enumerate(headers):
            ws.column_dimensions[get_column_letter(i + 1)].width = (widths or {}).get(i, max(11, min(28, len(str(h)) + 2)))
        ws.freeze_panes = "B2"

    names = {"revenue": "Выручка, $", "occupancy": "Загрузка, %", "adr": "ADR (средняя цена ночи), $", "revpar": "RevPAR, $", "occupied": "Занято ночей",
             "bookings": "Заездов (броней)", "alos": "Средняя длина брони, ночей", "lead": "Бронируют заранее, дней", "avg_booking": "Средний чек брони, $",
             "repeat_pct": "Повторные гости, %", "free": "Свободных ночей"}
    fmt = {"revenue": MONEY, "adr": MONEY, "revpar": MONEY, "avg_booking": MONEY, "occupancy": PCT, "repeat_pct": PCT, "alos": NUM, "lead": NUM}
    ws = wb.active
    ws.title = "Сводка"
    ws.append([f"Nova Home — статистика броней: {rep['label']}" + (f" · {rep['filter']}" if rep["filter"] else "")])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([f"Сравнение: предыдущий период — {rep['prev']['label']}; год назад — {rep['yoy']['label']}. Выгружено {datetime.now():%d.%m.%Y %H:%M}."])
    ws.append([])
    ws.append(["Показатель", rep["label"], rep["prev"]["label"], "Изменение", rep["yoy"]["label"], "Изменение к году"])
    for c in ws[4]:
        c.font = bold
        c.fill = head_fill
    for k in COMPARE:
        c = rep["compare"][k]
        unit = " п.п." if c["points"] else " %"
        ws.append([names[k], c["value"], c["prev"], (f"{c['d_prev']:+.1f}{unit}" if c["d_prev"] is not None else "—"),
                   c["yoy"], (f"{c['d_yoy']:+.1f}{unit}" if c["d_yoy"] is not None else "—")])
        row = ws.max_row
        for col in ("B", "C", "E"):
            if k in fmt:
                ws[f"{col}{row}"].number_format = fmt[k]
    ws.column_dimensions["A"].width = 32
    for col in "BCDEF":
        ws.column_dimensions[col].width = 20
    ws.append([])
    ws.append(["Как считается: цена брони делится поровну на её ночи, ночь относится к дате проживания. ADR = выручка / ночи с ценой. "
               "RevPAR = выручка / все доступные ночи. Загрузка = занятые ночи / доступные. Отменённые брони не учитываются. "
               "Текущий месяц/неделя — только прошедшие ночи по сегодня включительно, сравнение — с теми же днями раньше."])

    cur = rep["current"]
    sheet(wb.create_sheet(), "По квартирам",
          ["Квартира", "Доступно ночей", "Занято ночей", "Загрузка, %", "Выручка, $", "ADR, $", "RevPAR, $", "Заездов", "Средняя длина, ночей",
           "Выручка к пред. периоду, %", "Выручка к году, %", "ADR к году, %", "Загрузка к году, п.п."],
          [[a["apartment"], a["available"], a["occupied"], a["occupancy"], a["revenue"], a["adr"], a["revpar"], a["bookings"], a["alos"],
            a.get("d_prev_revenue"), a.get("d_yoy_revenue"), a.get("d_yoy_adr"), a.get("d_yoy_occupancy")] for a in cur.get("by_apartment") or []],
          [None, None, None, PCT, MONEY, MONEY, MONEY, None, NUM, NUM, NUM, NUM, NUM])
    sheet(wb.create_sheet(), "По каналам",
          ["Канал", "Заездов", "Занято ночей", "Доля ночей, %", "Выручка, $", "Доля выручки, %", "ADR, $", "Выручка к году, %", "ADR к году, %"],
          [[s["source"], s["bookings"], s["occupied"], s["nights_share"], s["revenue"], s["share"], s["adr"], s.get("d_yoy_revenue"), s.get("d_yoy_adr")]
           for s in cur.get("by_source") or []],
          [None, None, None, PCT, MONEY, PCT, MONEY, NUM, NUM])
    sheet(wb.create_sheet(), "По дням недели", ["День", "Загрузка, %", "ADR, $", "Выручка, $", "Занято ночей"],
          [[w["day"], w["occupancy"], w["adr"], w["revenue"], w["occupied"]] for w in cur.get("by_weekday") or []], [None, PCT, MONEY, MONEY, None])

    def history(step: str):
        first = min((b["begin"] for b in data.bookings), default=data.today)
        last = max(data.today + timedelta(days=90), max((b["end"] for b in data.bookings), default=data.today))
        rows = []
        if step == "month":
            s = first.replace(day=1)
            while s <= last:
                e = _add_months(s, 1)
                rows.append((s, e, f"{MONTHS_NOM[s.month - 1]} {s.year}"))
                s = e
        else:
            s = max(first, data.today - timedelta(days=7 * 156))
            s = s - timedelta(days=s.weekday())
            while s <= last:
                e = s + timedelta(days=7)
                rows.append((s, e, f"{s:%d.%m.%Y}–{e - timedelta(days=1):%d.%m.%Y}"))
                s = e
        out = []
        prev_m = None
        for s, e, lab in rows:
            y0, y1 = year_ago(step, s, e)
            fe = fact(s, e, data.today)
            if fe < e:
                y1 = _same_days(y0, y1, (fe - s).days)
            m = metrics(data, s, fe, flt)
            y = metrics(data, y0, y1, flt)
            out.append([lab, m["available"], m["occupied"], m["occupancy"], m["revenue"], m["adr"], m["revpar"], m["bookings"], m["alos"],
                        delta(m["revenue"], prev_m["revenue"], "revenue") if prev_m else None,
                        delta(m["revenue"], y["revenue"], "revenue"), delta(m["adr"], y["adr"], "adr"), delta(m["occupancy"], y["occupancy"], "occupancy"),
                        "будущее (уже забронировано)" if s > data.today else (f"идёт сейчас: по {data.today:%d.%m} включительно" if s <= data.today < e else "")])
            prev_m = m
        return out

    hist_head = ["Период", "Доступно ночей", "Занято ночей", "Загрузка, %", "Выручка, $", "ADR, $", "RevPAR, $", "Заездов", "Средняя длина, ночей",
                 "Выручка к пред., %", "Выручка к году, %", "ADR к году, %", "Загрузка к году, п.п.", ""]
    hist_fmt = [None, None, None, PCT, MONEY, MONEY, MONEY, None, NUM, NUM, NUM, NUM, NUM, None]
    sheet(wb.create_sheet(), "По месяцам", hist_head, history("month"), hist_fmt, {0: 18})
    sheet(wb.create_sheet(), "По неделям", hist_head, history("week"), hist_fmt, {0: 24})

    # apartments × months: occupancy and ADR for the last 13 months and 3 ahead
    months = [_add_months(data.today.replace(day=1), i) for i in range(-12, 4)]
    for title, key, f in (("Загрузка кв по месяцам", "occupancy", PCT), ("ADR кв по месяцам", "adr", MONEY), ("Выручка кв по месяцам", "revenue", MONEY)):
        rows = []
        for a in data.apts(flt):
            r = [a]
            for s in months:
                m = metrics(data, s, fact(s, _add_months(s, 1), data.today), a)
                r.append(m[key] if m["available"] else None)
            rows.append(r)
        sheet(wb.create_sheet(), title, ["Квартира"] + [f"{MONTHS_SHORT[s.month - 1]} {s.year}" for s in months], rows, [None] + [f] * len(months))

    d0, d1 = date.fromisoformat(rep["from"]), date.fromisoformat(rep["to"]) + timedelta(days=1)
    aset = set(data.apts(flt))
    bk = [b for b in data.bookings if b["apartment"] in aset and b["begin"] < d1 and b["end"] > d0]
    sheet(wb.create_sheet(), "Брони периода",
          ["№ брони", "Квартира", "Заезд", "Выезд", "Ночей", "Сумма, $", "Цена ночи, $", "Канал", "Гость", "Бронировали заранее, дней", "Повторный гость"],
          [[b["id"], b["apartment"], b["begin"], b["end"], b["nights"], b["amount"] or None, _r(b["nightly"]) if b["nightly"] else None, b["source"],
            b["guest"], b["lead"], "да" if b["repeat"] else "продление" if not b["visit_first"] else ""] for b in bk],
          [None, None, "DD.MM.YYYY", "DD.MM.YYYY", None, MONEY, MONEY], {8: 26})
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Home page numbers
# ---------------------------------------------------------------------------
def home_numbers(data: Data | None = None) -> dict:
    """KPIs for the home page: occupancy today, this month's revenue against the same month a year ago
    (or the previous month when there is no history), the month calendar with occupancy per day."""
    data = data or Data()
    t = data.today
    today = metrics(data, t, t + timedelta(days=1))
    week_ahead = metrics(data, t, t + timedelta(days=7))
    m0, m1 = period("month", t)
    f1 = fact(m0, m1, t)  # the month so far: nights up to and including today
    nd = (f1 - m0).days
    month = metrics(data, m0, f1)
    y0, y1 = year_ago("month", m0, m1)
    ly = metrics(data, y0, _same_days(y0, y1, nd))
    p0, p1 = previous("month", m0, m1)
    pm = metrics(data, p0, _same_days(p0, p1, nd))
    base, base_label = (ly, f"к 1–{nd} {MONTHS_SHORT[y0.month - 1]} {y0.year}") if ly["revenue"] else (pm, f"к 1–{nd} {MONTHS_SHORT[p0.month - 1]}")
    occ_days = []
    d = t - timedelta(days=6)
    while d <= t + timedelta(days=7):
        occ_days.append(metrics(data, d, d + timedelta(days=1))["occupancy"] or 0)
        d += timedelta(days=1)
    rev_months = []
    for i in range(7, -1, -1):
        s = _add_months(m0, -i)
        e = _add_months(s, 1)
        rev_months.append(metrics(data, s, fact(s, e, t))["revenue"] or 0)
    cal = []
    d = m0
    while d < m1:
        m = metrics(data, d, d + timedelta(days=1))
        cal.append({"date": d.isoformat(), "occupancy": m["occupancy"], "free": m["free"]})
        d += timedelta(days=1)
    week_ago = metrics(data, t - timedelta(days=7), t - timedelta(days=6))
    return {
        "occupancy": today["occupancy"], "occupied": today["occupied"], "available": today["available"], "free": today["free"],
        "occupancy_d": delta(today["occupancy"], week_ago["occupancy"], "occupancy"), "week_ahead": week_ahead["occupancy"],
        "month_label": MONTHS_NOM[m0.month - 1], "month_days": nd, "revenue": month["revenue"], "adr": month["adr"], "month_occupancy": month["occupancy"],
        "revenue_d": delta(month["revenue"], base["revenue"], "revenue"), "revenue_base": base_label,
        "spark_occupancy": occ_days, "spark_revenue": rev_months, "calendar": cal, "expected": expected(data),
    }
