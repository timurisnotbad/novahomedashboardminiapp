"""v154: a cancelled booking counts nowhere, whenever it was cancelled."""
import os, sys, tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ.setdefault("DB_PATH", str(Path(tempfile.mkdtemp()) / "t.db"))
from backend import config, crm, database, rc_sync, stats
database.init_db(); crm.init_db()
with database.get_conn() as c:
    for t in ("bookings", "bookings_cancelled", "bookings_missing"): c.execute(f"DELETE FROM {t}")
T = date.today(); d = lambda n: (T + timedelta(days=n)).isoformat()
APT = [f"T-{i:03d}" for i in range(1, 9)]
config.APARTMENTS.clear(); config.APARTMENTS.update({i + 1: a for i, a in enumerate(APT)}); config.DEMO_MODE = False
crm.set_setting("rc_apartments", "[]")
def ev(i, a, b, e, status="booked"): return {"id": i, "begin_date": d(b), "end_date": d(e), "amount": 100, "status": status, "client": {"fio": f"Гость {i}", "phone": None}, "apartment_id": a}

# what RealtyCalendar holds: 20 real stays, 20 cancelled ones the mirror already has
real = [ev(100 + i, i % 8 + 1, -58 + 7 * (i // 8) , -56 + 7 * (i // 8)) for i in range(20)]
off = [ev(200 + i, i % 8 + 1, -55 + 7 * (i // 8), -53 + 7 * (i // 8)) for i in range(20)]
rc = {"live": real + off, "cancelled": [], "mode": "ok"}; asked = []
class R:
    def __init__(s, evs, code=200): s.status_code, s.evs = code, evs
    def raise_for_status(s):
        if s.status_code >= 400: raise RuntimeError(s.status_code)
    def json(s):
        by = {}
        for e in s.evs: by.setdefault(e["apartment_id"], []).append(e)
        return {"items": [{"apartment_id": a, "events": v} for a, v in by.items()]}
def fake(params, timeout=30):
    st = params.get("statuses[]"); asked.append(st); iso = lambda s: "-".join(reversed(s.split("."))); lo, hi = iso(params["begin_date"]), iso(params["end_date"])
    inside = lambda l: [dict(e) for e in l if e["begin_date"] <= hi and e["end_date"] >= lo]
    if st and any(database.is_cancelled_status(x) for x in st):
        if rc["mode"] == "refuse" and len(st) > 1: return R([], 422)
        if rc["mode"] == "none": return R([], 422)
        if rc["mode"] == "ignore": return R(inside(rc["live"]))
        return R([{**e, "status": "cancelled"} for e in inside(rc["cancelled"])])
    return R(inside(rc["live"]))
rc_sync._get_events = fake; rc_sync.refresh_apartments = lambda: None; rc_sync.probe_statuses = lambda *a: {}
crm.set_setting("rc_statuses", "[]")   # the probe has run: only the live statuses are requested
def count(): 
    m = stats.metrics(stats.Data(), T - timedelta(days=62), T + timedelta(days=30)); return m["bookings"], m["revenue"]
def sync(): rc_sync._cancelled_at = 0; rc_sync.sync_to_db()
sync(); assert count() == (40, 4000.0), count()

rc.update(live=real, cancelled=off)            # 20 of them get cancelled after the stay had begun
sync(); assert count() == (20, 2000.0), count()
assert database.cancelled_count(d(-62), d(1)) == 20 and database.cancelled_count(d(-62), d(1), ["T-001"]) == 3
sync(); assert count()[0] == 20
rep = stats.report("custom", "", d(-62), d(0)); assert rep["current"]["bookings"] == 20 and rep["cancelled"] == 20

# RC refuses unknown names in the list → asked one by one; RC ignores the filter → nobody is lost
b = ev(301, 1, -2, 1); rc.update(live=real + [b], cancelled=[]); sync(); assert count()[0] == 21
rc.update(live=real, cancelled=[b], mode="refuse"); asked.clear(); sync(); assert count()[0] == 20 and ["cancelled"] in asked
rc.update(live=real, cancelled=[], mode="ignore"); sync(); assert count()[0] == 20

# RC says nothing about cancellations: a stay absent for a day while its neighbours are there is cancelled…
b = ev(302, 5, -54, -52); rc.update(live=real + [b], mode="none"); sync(); assert count()[0] == 21
rc["live"] = real; sync(); sync(); assert count()[0] == 21                            # not at once
with database.get_conn() as c: c.execute("UPDATE bookings_missing SET since = ?", ((datetime.now() - timedelta(hours=21)).isoformat(timespec="seconds"),))
sync(); assert count()[0] == 20
# …and when the calendar returns no past stays at all, every one of them is kept
rc["live"] = [ev(400, 2, 3, 5)]; sync()
with database.get_conn() as c: c.execute("UPDATE bookings_missing SET since = ?", ((datetime.now() - timedelta(days=3)).isoformat(timespec="seconds"),))
sync(); sync(); assert count()[0] == 21, count()
# a booking that comes back counts again
rc["live"] = real + [ev(302, 5, -54, -52), ev(400, 2, 3, 5)]; sync(); assert count()[0] == 22

# unknown wording of a cancelled status, stored earlier or arriving now
with database.get_conn() as c: c.execute("UPDATE bookings SET status = 'cancelled_by_ota' WHERE id = 302")
assert count()[0] == 21; rc_sync.clean_up(); assert not database.cancelled_ids_stored()
for s, v in (("not_confirmed", False), ("booked", False), ("paid", False), ("check_in", False), (None, False), ("Canceled_by_guest", True), ("no-show", True), ("annulled", True)): assert database.is_cancelled_status(s) is v, s
# old history: cancellations of past years too
old = ev(500, 3, -300, -297); rc.update(live=real + [old], cancelled=[], mode="ok"); crm.set_setting("rc_history_synced", ""); sync()
def q():
    with database.get_conn() as c: return c.execute("SELECT COUNT(*) FROM bookings WHERE id = 500").fetchone()[0]
assert q(); rc.update(live=real, cancelled=[old]); crm.set_setting("rc_cancelled_history", ""); sync(); assert not q()
print("ALL OK")
