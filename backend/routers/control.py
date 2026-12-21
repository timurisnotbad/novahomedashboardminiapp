"""«Контроль» (owner-only): attendance statistics, cleaning-session
statistics (durations, travel time between apartments) and the shopping list."""
from datetime import date, datetime
from statistics import median

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from .. import auth, database, supplies

router = APIRouter(prefix="/control", tags=["control"], dependencies=[Depends(auth.owner_guard)])


def _month(ym: str | None) -> str:
    if ym and len(ym) == 7 and ym[4] == "-":
        return ym
    return date.today().strftime("%Y-%m")


def _upto(rows: list[dict], upto: int) -> list[dict]:
    """Rows of the month up to and including day `upto` (0 = the whole month)."""
    if not upto:
        return rows
    return [r for r in rows if (r.get("work_date") or "")[8:10].isdigit() and int(r["work_date"][8:10]) <= upto]


def _hhmm(ts: str | None) -> str | None:
    return (ts or "")[11:16] or None


# ---------------------------------------------------------------------------
# Attendance
# ---------------------------------------------------------------------------
def _att_status(r: dict) -> str:
    st = r.get("status")
    if st:
        return st
    if not r.get("arrived_at"):
        return "absent"
    return "ok" if r.get("on_time") else "late"


def _place(r: dict) -> dict:
    """Where the check-in was sent from: coordinates and the distance to the work point (WORK_LAT/LNG)."""
    from math import asin, cos, radians, sin, sqrt
    from .. import config
    lat, lng = r.get("lat"), r.get("lng")
    if lat is None or lng is None or not r.get("arrived_at"):
        return {}
    try:
        la1, lo1, la2, lo2 = map(radians, (float(lat), float(lng), config.WORK_LAT, config.WORK_LNG))
    except (TypeError, ValueError):
        return {}
    a = sin((la2 - la1) / 2) ** 2 + cos(la1) * cos(la2) * sin((lo2 - lo1) / 2) ** 2
    dist = int(round(2 * 6371000 * asin(sqrt(a))))
    return {"lat": round(float(lat), 6), "lng": round(float(lng), 6), "dist_m": dist,
            "far": dist > config.WORK_RADIUS_M}


@router.get("/attendance")
def attendance_stats(month: str = "", upto: int = 0):
    ym = _month(month)
    rows = _upto(database.attendance_month(ym), upto)
    per: dict[str, dict] = {}
    for r in rows:
        name = r.get("staff_name") or str(r.get("staff_id"))
        p = per.setdefault(name, {"staff": name, "ok": 0, "late": 0, "late_min": 0,
                                  "absent": 0, "arrivals": []})
        st = _att_status(r)
        p[st if st in ("ok", "late", "absent") else "ok"] += 1
        if st == "late":
            p["late_min"] += int(r.get("late_minutes") or 0)
        if r.get("arrived_at"):
            t = r["arrived_at"][11:16]
            try:
                hh, mm = (int(x) for x in t.split(":"))
                p["arrivals"].append(hh * 60 + mm)
            except ValueError:
                pass
    summary = []
    for p in sorted(per.values(), key=lambda x: x["staff"].lower()):
        avg = None
        if p["arrivals"]:
            m = int(sum(p["arrivals"]) / len(p["arrivals"]))
            avg = f"{m // 60:02d}:{m % 60:02d}"
        summary.append({
            "staff": p["staff"], "days": p["ok"] + p["late"], "ok": p["ok"],
            "late": p["late"], "late_min": p["late_min"], "absent": p["absent"],
            "avg_arrival": avg,
        })
    log = [{
        "date": r.get("work_date"), "staff": r.get("staff_name") or str(r.get("staff_id")),
        "time": _hhmm(r.get("arrived_at")), "status": _att_status(r),
        "late_minutes": int(r.get("late_minutes") or 0),
        **_place(r),
    } for r in rows]
    for p in summary:
        p["far"] = sum(1 for x in log if x["staff"] == p["staff"] and x.get("far"))
    log.sort(key=lambda x: (x["date"] or "", x["time"] or "99:99"), reverse=True)
    return {"month": ym, "rows": summary, "log": log}


# ---------------------------------------------------------------------------
# Cleaning sessions
# ---------------------------------------------------------------------------
def _stats(values: list[int]) -> dict:
    if not values:
        return {"avg": None, "med": None, "min": None, "max": None}
    return {
        "avg": int(round(sum(values) / len(values))),
        "med": int(round(median(values))),
        "min": min(values), "max": max(values),
    }


# Almost every report comes without «до» (owner, v138-v139): the exact duration is unknown, but the
# time since the same cleaner's previous report that day is a fair upper estimate of how long the next
# apartment took (the walk between apartments included). The first apartment of the day gets no estimate:
# cleaners check in and then wait for the guests to leave. Apartments and people show the median.
EST_MIN, EST_MAX = 10, 180


def _ts(v):
    try:
        return datetime.fromisoformat(str(v)[:19]) if v else None
    except ValueError:
        return None


def estimates(sessions: list[dict]) -> dict:
    """{session id: {"min": N, "from": "prev"}} for finished sessions without a real duration."""
    days: dict[tuple, list[dict]] = {}
    for s in sessions:
        if s.get("finished_at"):
            days.setdefault((s.get("staff_id"), s.get("work_date")), []).append(s)
    out = {}
    for key, lst in days.items():
        lst.sort(key=lambda x: str(x.get("finished_at")))
        prev_end = None
        for s in lst:
            end = _ts(s.get("finished_at"))
            exact = s.get("duration_min") is not None and not s.get("forced") and s.get("started_at")
            if not exact and end:
                ref, src = prev_end, "prev"
                if ref and ref < end:
                    gap = int((end - ref).total_seconds() // 60)
                    if EST_MIN <= gap <= EST_MAX:
                        out[s.get("id")] = {"min": gap, "from": src}
            prev_end = end or prev_end
    return out


@router.get("/cleaning")
def cleaning_stats(month: str = "", upto: int = 0):
    ym = _month(month)
    sessions = _upto(database.cleaning_sessions_month(ym), upto)
    est = estimates(sessions)
    by_apt: dict[str, dict] = {}
    by_staff: dict[str, dict] = {}
    for s in sessions:
        apt = s.get("apartment") or "—"
        who = s.get("staff_name") or str(s.get("staff_id") or "—")
        dur = s.get("duration_min")
        trav = s.get("travel_min")
        e = est.get(s.get("id"))
        a = by_apt.setdefault(apt, {"apartment": apt, "count": 0, "durations": [], "est": []})
        a["count"] += 1
        if dur is not None and not s.get("forced"):
            a["durations"].append(int(dur))
            a["est"].append(int(dur))
        elif e:
            a["est"].append(e["min"])
        p = by_staff.setdefault(who, {"staff": who, "count": 0, "durations": [], "travels": [],
                                      "no_before": 0, "forced": 0, "est": []})
        p["count"] += 1
        if dur is not None and not s.get("forced"):
            p["durations"].append(int(dur))
            p["est"].append(int(dur))
        elif e:
            p["est"].append(e["min"])
        if trav is not None:
            p["travels"].append(int(trav))
        if s.get("no_before"):
            p["no_before"] += 1
        if s.get("forced"):
            p["forced"] += 1
    apts = []
    for a in sorted(by_apt.values(), key=lambda x: x["apartment"]):
        es = _stats(a["est"])
        apts.append({"apartment": a["apartment"], "count": a["count"], **_stats(a["durations"]),
                     "est_avg": es["avg"], "est_med": es["med"], "est_min": es["min"], "est_max": es["max"],
                     "est_n": len(a["est"])})
    staff = []
    for p in sorted(by_staff.values(), key=lambda x: x["staff"].lower()):
        st = _stats(p["durations"])
        tr = _stats(p["travels"])
        staff.append({
            "staff": p["staff"], "count": p["count"], "timed": len(p["durations"]),
            "avg": st["avg"], "med": st["med"], "min": st["min"], "max": st["max"],
            "travel_avg": tr["avg"], "travel_max": tr["max"], "travel_n": len(p["travels"]),
            "no_before": p["no_before"], "forced": p["forced"],
            "est_avg": _stats(p["est"])["avg"], "est_med": _stats(p["est"])["med"], "est_n": len(p["est"]),
            "est_min": _stats(p["est"])["min"], "est_max": _stats(p["est"])["max"],
        })
    log = [{
        "id": s.get("id"), "date": s.get("work_date"), "apartment": s.get("apartment"),
        "staff": s.get("staff_name") or "", "start": _hhmm(s.get("started_at")),
        "end": _hhmm(s.get("finished_at")), "duration_min": s.get("duration_min"),
        "travel_min": s.get("travel_min"), "no_before": bool(s.get("no_before")),
        "forced": bool(s.get("forced")), "open": s.get("finished_at") is None,
        "est_min": (est.get(s.get("id")) or {}).get("min"), "est_from": (est.get(s.get("id")) or {}).get("from"),
    } for s in sessions]
    all_d = [int(s["duration_min"]) for s in sessions
             if s.get("duration_min") is not None and not s.get("forced")]
    all_e = all_d + [e["min"] for e in est.values()]
    es = _stats(all_e)
    return {"month": ym, "total": len(sessions), **_stats(all_d),
            "est_avg": es["avg"], "est_med": es["med"], "est_min": es["min"], "est_max": es["max"], "est_n": len(all_e),
            "apartments": apts, "staff": staff, "log": log}


# ---------------------------------------------------------------------------
# Supplies
# ---------------------------------------------------------------------------
@router.get("/supplies")
def list_supplies():
    open_rows = database.open_supplies()
    return {
        "open": open_rows,
        "summary": supplies.aggregate(open_rows),
        "bought": database.bought_supplies(),
    }


class SupplyIn(BaseModel):
    item: str
    qty: int = 1
    apartment: str | None = None


@router.post("/supplies")
def add_supply(body: SupplyIn):
    item = body.item.strip()
    if not item:
        return {"success": False}
    sid = database.add_supply(body.apartment or None, item, body.qty, "владелец",
                              datetime.now().isoformat(timespec="minutes"))
    return {"success": True, "id": sid}


class SupplyPatch(BaseModel):
    bought: bool


@router.patch("/supplies/{supply_id}")
def patch_supply(supply_id: int, body: SupplyPatch):
    database.set_supply_bought(supply_id, body.bought)
    return {"success": True}


@router.delete("/supplies/{supply_id}")
def delete_supply(supply_id: int):
    database.delete_supply(supply_id)
    return {"success": True}
