"""Staff control for the CRM (v139): which checkouts were cleaned day by day, and the team card
(attendance + cleanings + fines/bonuses + salary, with a transparent KPI).

The owner's words: «есть дни, где не выполнены некоторые уборки — не показываются»; «локации
сотрудников, KPI, штрафы». The numbers come from the same tables as the Telegram «Контроль»."""
from __future__ import annotations

from datetime import date, datetime, timedelta

from . import config, database

TODAY = None  # tests pin "today"
DONE_BY_HOUR = 18  # a checkout of today counts as missed only after this hour (CLEANING_CHECK time)


def _today() -> date:
    return TODAY or date.today()


def _checkouts(d0: str, d1: str) -> list[dict]:
    """Bookings ending between d0 and d1 (inclusive), without old copies, one per apartment and day."""
    with database.get_conn() as conn:
        rows = [dict(r) for r in conn.execute(
            "SELECT * FROM bookings WHERE COALESCE(is_delete, 0) = 0 AND end_date >= ? AND end_date <= ? "
            "AND begin_date < end_date", (d0, d1 + "T99")).fetchall()]
    try:
        stale = database.stale_copies(rows)
    except Exception:  # noqa: BLE001
        stale = {}
    seen, out = set(), []
    for r in sorted(rows, key=lambda x: str(x.get("synced_at") or ""), reverse=True):
        if r["id"] in stale:
            continue
        key = (r.get("apartment_name") or "", str(r["end_date"])[:10])
        if key in seen:
            continue
        seen.add(key)
        out.append(r)
    return out


def _sessions(d0: str, d1: str) -> list[dict]:
    with database.get_conn() as conn:
        return [dict(r) for r in conn.execute(
            "SELECT * FROM cleaning_sessions WHERE work_date >= ? AND work_date <= ? ORDER BY work_date, id",
            (d0, d1)).fetchall()]


def cleaning_days(d0: str, d1: str) -> dict:
    """Day by day: checkouts (= cleanings that were due) against the cleaning reports.
    A checkout is done by a report for that apartment the same day, or the next day (late);
    a report with no checkout is «без выезда» (mid-stay or general cleaning, or a wrong number)."""
    today = _today()
    end = min(date.fromisoformat(d1), today)
    d1 = end.isoformat()
    nxt = (end + timedelta(days=1)).isoformat()
    outs = _checkouts(d0, d1)
    sess = _sessions(d0, nxt)
    used: set[int] = set()
    by_key: dict[tuple, list[dict]] = {}
    for s in sess:
        by_key.setdefault((s.get("apartment") or "", s.get("work_date")), []).append(s)

    def take(apt, day):
        for s in by_key.get((apt, day), []):
            if s["id"] not in used:
                used.add(s["id"])
                return s
        return None

    days: dict[str, dict] = {}

    def day_of(ds):
        return days.setdefault(ds, {"date": ds, "due": 0, "done": [], "late": [], "missed": [], "waiting": [], "extra": [],
                                    "unnumbered": []})

    pend = []
    for b in sorted(outs, key=lambda x: (str(x["end_date"])[:10], x.get("apartment_name") or "")):
        ds, apt = str(b["end_date"])[:10], b.get("apartment_name") or ""
        dd = day_of(ds)
        dd["due"] += 1
        s = take(apt, ds)
        if s:
            dd["done"].append(_srow(apt, s, b))
        else:
            pend.append((ds, apt, b))
    for ds, apt, b in pend:  # cleaned the next morning
        dd = day_of(ds)
        nd = (date.fromisoformat(ds) + timedelta(days=1)).isoformat()
        s = take(apt, nd)
        if s:
            dd["late"].append(_srow(apt, s, b))
        elif ds == today.isoformat() and datetime.now().hour < DONE_BY_HOUR:
            dd["waiting"].append(_brow(apt, b))
        else:
            dd["missed"].append(_brow(apt, b))
    for s in sess:
        if s["id"] in used or s.get("work_date") > d1:
            continue
        day_of(s["work_date"])["extra"].append(_srow(s.get("apartment") or "—", s, None))
    # кружки that never got an apartment number (kept since v140): the owner says which apartment it was
    try:
        orphans = database.unnumbered_reports(d0, d1 + "T99")
    except Exception:  # noqa: BLE001
        orphans = []
    for r in orphans:
        day_of(str(r["at"])[:10])["unnumbered"].append(
            {"id": r["id"], "staff": r.get("staff_name") or "", "time": _hm(r.get("at")), "apartment": ""})
    lst = sorted(days.values(), key=lambda x: x["date"], reverse=True)
    for dd in lst:
        for k in ("done", "late", "missed", "waiting", "extra"):
            dd[k].sort(key=lambda x: x["apartment"])
    tot = {"due": sum(d["due"] for d in lst), "done": sum(len(d["done"]) for d in lst),
           "late": sum(len(d["late"]) for d in lst), "missed": sum(len(d["missed"]) for d in lst),
           "waiting": sum(len(d["waiting"]) for d in lst), "extra": sum(len(d["extra"]) for d in lst),
           "missed_days": sum(1 for d in lst if d["missed"]),
           "unnumbered": sum(len(d["unnumbered"]) for d in lst)}
    try:
        from . import services
        apts = services.apartment_names()
    except Exception:  # noqa: BLE001
        apts = []
    return {"from": d0, "to": d1, "totals": tot, "days": lst, "apartments": apts}


def mark_cleaned(apartment: str, day: str, staff: str, time: str = "") -> int:
    """The owner knows a cleaning was done though no report came: count it (no timing)."""
    hm = time if len(time or "") == 5 and time[2] == ":" else "12:00"
    sid = database.add_closed_session(apartment, None, staff or "Отмечено в CRM", day, f"{day}T{hm}:00")
    database.set_cleaning_status(apartment, day, "done")
    return sid


def assign_report(report_id: int, apartment: str) -> int:
    """A кружок without a number: the owner says which apartment it was → a cleaning at the time of the кружок."""
    r = database.get_cleaning_report(report_id)
    if not r or r.get("resolved") != 0:
        raise ValueError("Этот кружок уже привязан или убран из списка")
    at = str(r["at"])[:19]
    day = at[:10]
    same = [s for s in database.sessions_for_date(day) if s.get("apartment") == apartment]
    if same:  # already counted that day (e.g. a later report with the number) — just attach the кружок
        sid = same[0]["id"]
    else:
        sid = database.add_closed_session(apartment, r.get("staff_id"), r.get("staff_name") or "", day, at)
        database.set_cleaning_status(apartment, day, "done")
    database.resolve_reports([report_id], apartment, "квартиру указали в CRM")
    return sid


def _hm(v) -> str | None:
    return str(v)[11:16] if v and len(str(v)) >= 16 else None


def _srow(apt: str, s: dict, b: dict | None) -> dict:
    return {"id": s.get("id"), "apartment": apt, "staff": s.get("staff_name") or "", "date": s.get("work_date"),
            "end": _hm(s.get("finished_at")), "start": _hm(s.get("started_at")),
            "guest": (b or {}).get("client_name") or ""}


def _brow(apt: str, b: dict) -> dict:
    return {"apartment": apt, "guest": b.get("client_name") or "", "departure": b.get("departure_time") or ""}


# ---------------------------------------------------------------------------
# Team: KPI + fines/bonuses + salary for a month
# ---------------------------------------------------------------------------
def _pct(a, b):
    return round(a / b * 100) if b else None


def team(ym: str) -> dict:
    from .routers import control, payroll
    att = control.attendance_stats(ym)
    cl = control.cleaning_stats(ym)
    pay = payroll.payroll(ym)
    pens = database.penalties_month(ym)
    a_by = {r["staff"]: r for r in att["rows"]}
    c_by = {r["staff"]: r for r in cl["staff"]}
    p_by = {r["staff"]: r for r in pay["rows"]}
    names = sorted(set(a_by) | set(c_by) | set(p_by), key=str.lower)
    people = []
    for n in names:
        a, c, p = a_by.get(n, {}), c_by.get(n, {}), p_by.get(n, {})
        days, absent = a.get("days", 0), a.get("absent", 0)
        cnt, timed = c.get("count", 0), c.get("timed", 0)
        parts = []
        if days + absent:
            parts.append({"key": "presence", "label": "Явка", "pct": _pct(days, days + absent), "text": f"{days} из {days + absent} дн."})
        if days:
            parts.append({"key": "on_time", "label": "Вовремя", "pct": _pct(a.get("ok", 0), days), "text": f"{a.get('ok', 0)} из {days}"})
        if cnt:
            parts.append({"key": "reports", "label": "Отчёт «до» и «после»", "pct": _pct(timed, cnt), "text": f"{timed} из {cnt}"})
        vals = [x["pct"] for x in parts if x["pct"] is not None]
        people.append({
            "staff": n, "kpi": round(sum(vals) / len(vals)) if vals else None, "parts": parts,
            "days": days, "ok": a.get("ok", 0), "late": a.get("late", 0), "late_min": a.get("late_min", 0),
            "absent": absent, "far": a.get("far", 0), "avg_arrival": a.get("avg_arrival"),
            "cleanings": cnt, "timed": timed, "avg": c.get("avg"), "est_avg": c.get("est_avg"), "est_med": c.get("est_med"),
            "salary": p.get("salary", 0), "fines": p.get("fines", 0), "bonuses": p.get("bonuses", 0),
            "due": p.get("due", 0), "paid": p.get("paid", 0), "balance": p.get("balance", 0),
        })
    people.sort(key=lambda x: (-(x["cleanings"] + x["days"]), x["staff"].lower()))
    return {
        "month": ym, "people": people,
        "penalties": sorted(pens, key=lambda x: (str(x.get("at") or ""), x.get("id") or 0), reverse=True),
        "payments": sorted(pay["payments"], key=lambda x: (str(x.get("at") or ""), x.get("id") or 0), reverse=True),
        "names": pay["names"], "shift_start": config.SHIFT_START,
        "totals": {"fines": sum(x["fines"] for x in people), "bonuses": sum(x["bonuses"] for x in people),
                   "salary": sum(x["salary"] for x in people), "paid": sum(x["paid"] for x in people),
                   "balance": sum(x["balance"] for x in people)},
    }
