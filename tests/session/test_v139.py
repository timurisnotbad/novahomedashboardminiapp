"""v139: cleaning time estimated between reports, checkouts vs cleanings by day, check-in location,
team KPI with fines / bonuses / salary in CRM, every cleaning report logged."""
import sys
sys.path.insert(0, "/home/user/novahomedashboardminiapp")

from datetime import date
from backend import config, crm, database, staff_report

database.init_db(); crm.init_db()
with database.get_conn() as conn:
    for t in ("cleaning_sessions", "attendance", "penalties", "salary_payments", "staff_terms", "cleaning_reports"):
        conn.execute(f"DELETE FROM {t}")
    conn.execute("DELETE FROM bookings WHERE id >= 990000")
    # Мадина (id 2) never sends «до»: arrives 09:00, reports A-207 at 10:00, B-905 at 11:05, A-210 at 15:30 (gap 265 → no estimate)
    for apt, uid, who, wd, s, f, dur, nb in [
        ("A-207", 2, "Мадина", "2026-12-03", None, "2026-12-03T10:00:00", None, 1),
        ("B-905", 2, "Мадина", "2026-12-03", None, "2026-12-03T11:05:00", None, 1),
        ("A-210", 2, "Мадина", "2026-12-03", None, "2026-12-03T15:30:00", None, 1),
        ("A-207", 1, "Дилноза", "2026-12-05", "2026-12-05T10:00:00", "2026-12-05T10:50:00", 50, 0),
        ("B-905", 1, "Дилноза", "2026-12-06", None, "2026-12-06T09:30:00", None, 1),   # next-day cleaning of the 5th
        ("B-110", 1, "Дилноза", "2026-12-06", None, "2026-12-06T12:00:00", None, 1),   # no checkout → extra
    ]:
        conn.execute("INSERT INTO cleaning_sessions (apartment, staff_id, staff_name, work_date, started_at, finished_at, duration_min, no_before, forced) "
                     "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)", (apt, uid, who, wd, s, f, dur, nb))
    conn.execute("INSERT INTO attendance (staff_id, staff_name, work_date, arrived_at, lat, lng, on_time, late_minutes, status) "
                 "VALUES (2, 'Мадина', '2026-12-03', '2026-12-03T09:00:00', ?, ?, 1, 0, 'ok')", (config.WORK_LAT, config.WORK_LNG))
    conn.execute("INSERT INTO attendance (staff_id, staff_name, work_date, arrived_at, lat, lng, on_time, late_minutes, status) "
                 "VALUES (1, 'Дилноза', '2026-12-05', '2026-12-05T09:40:00', ?, ?, 0, 40, 'late')", (config.WORK_LAT + 0.02, config.WORK_LNG))
    conn.execute("INSERT INTO attendance (staff_id, staff_name, work_date, arrived_at, on_time, late_minutes, status) "
                 "VALUES (1, 'Дилноза', '2026-12-04', NULL, 0, 0, 'absent')")
    for i, (apt, b0, b1, syn) in enumerate([
        ("A-207", "2026-12-01", "2026-12-03", "2026-12-07T10:00:00"),
        ("B-905", "2026-12-01", "2026-12-03", "2026-12-07T10:00:00"),
        ("B-071", "2026-12-01", "2026-12-03", "2026-12-07T10:00:00"),   # nobody cleaned → missed
        ("A-207", "2026-12-03", "2026-12-05", "2026-12-07T10:00:00"),
        ("B-905", "2026-12-03", "2026-12-05", "2026-12-07T10:00:00"),
        ("B-905", "2026-12-02", "2026-12-05", "2026-12-07T08:00:00"),   # old copy of the same stay → ignored
        ("A-066", "2026-12-04", "2026-12-07", "2026-12-07T10:00:00"),   # today, before 18:00 → waiting
    ]):
        conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, client_name, is_delete, synced_at) "
                     "VALUES (?, 1, ?, ?, ?, ?, 0, ?)", (990000 + i, apt, b0, b1, f"Гость {i}", syn))

from backend.routers import control
d = control.cleaning_stats("2026-12")
log = {(r["apartment"], r["date"]): r for r in d["log"]}
assert log[("A-207", "2026-12-03")]["est_min"] is None, "the first apartment of the day is not estimated (waiting for checkout)"
assert log[("B-905", "2026-12-03")]["est_min"] == 65 and log[("B-905", "2026-12-03")]["est_from"] == "prev"
assert log[("A-210", "2026-12-03")]["est_min"] is None, "a gap over 3 h is not a cleaning time"
assert log[("A-207", "2026-12-05")]["est_min"] is None, "an exact duration is not estimated"
assert log[("B-110", "2026-12-06")]["est_min"] == 150
apts = {a["apartment"]: a for a in d["apartments"]}
assert apts["A-207"]["avg"] == 50 and apts["A-207"]["est_med"] == 50 and apts["A-207"]["est_n"] == 1, apts["A-207"]
assert apts["A-210"]["est_med"] is None and apts["B-905"]["est_med"] == 65
mad = next(s for s in d["staff"] if s["staff"] == "Мадина")
assert mad["avg"] is None and mad["est_med"] == 65 and mad["est_n"] == 1, mad
assert d["avg"] == 50 and d["est_n"] == 3 and d["est_avg"] == 88 and d["est_med"] == 65, d

staff_report.TODAY = date(2026, 12, 7)
staff_report.DONE_BY_HOUR = 25  # «today» is never past the evening check in this test
r = staff_report.cleaning_days("2026-12-01", "2026-12-31")
days = {x["date"]: x for x in r["days"]}
assert r["to"] == "2026-12-07"
d3 = days["2026-12-03"]
assert d3["due"] == 3 and [x["apartment"] for x in d3["done"]] == ["A-207", "B-905"] and [x["apartment"] for x in d3["missed"]] == ["B-071"], d3
assert [x["apartment"] for x in d3["extra"]] == ["A-210"], d3
d5 = days["2026-12-05"]
assert d5["due"] == 2, "the old copy of the B-905 stay must not add a checkout"
assert [x["apartment"] for x in d5["done"]] == ["A-207"] and [x["apartment"] for x in d5["late"]] == ["B-905"] and not d5["missed"], d5
assert [x["apartment"] for x in days["2026-12-06"]["extra"]] == ["B-110"]
assert [x["apartment"] for x in days["2026-12-07"]["waiting"]] == ["A-066"] and not days["2026-12-07"]["missed"]
assert r["totals"] == {"due": 6, "done": 3, "late": 1, "missed": 1, "waiting": 1, "extra": 2, "missed_days": 1, "unnumbered": 0}, r["totals"]

a = control.attendance_stats("2026-12")
loc = {x["staff"]: x for x in a["log"] if x["time"]}
assert loc["Мадина"]["dist_m"] == 0 and not loc["Мадина"]["far"]
assert 2000 < loc["Дилноза"]["dist_m"] < 2400 and loc["Дилноза"]["far"], loc["Дилноза"]
assert next(x for x in a["rows"] if x["staff"] == "Дилноза")["far"] == 1

for em in ("t139a@novahome.uz", "t139m@novahome.uz"):
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_users WHERE email = ?", (em,))
crm.create_user("Тест Админ", "t139a@novahome.uz", "pass-12345", "admin")
crm.create_user("Тест Менеджер", "t139m@novahome.uz", "pass-12345", "manager")
from backend.routers import crm as crm_api
crm_api.STAFF_TODAY = date(2026, 12, 7)
from fastapi.testclient import TestClient
from backend.main import app
with TestClient(app) as cl:
    cl.post("/api/crm/login", json={"email": "t139m@novahome.uz", "password": "pass-12345"})
    for u in ("/api/crm/staff/days?month=2026-12", "/api/crm/staff/team?month=2026-12"):
        assert cl.get(u).status_code == 403, u
    assert cl.post("/api/crm/staff/penalties", json={"staff": "Мадина", "amount": 1}).status_code == 403
    cl.cookies.clear()
    cl.post("/api/crm/login", json={"email": "t139a@novahome.uz", "password": "pass-12345"})
    dd = cl.get("/api/crm/staff/days?month=2026-12").json()
    assert dd["totals"]["missed"] == 1 and dd["period"]["to"] == "2026-12-07", dd["totals"]
    assert cl.post("/api/crm/staff/penalties", json={"staff": "Мадина", "amount": 0}).status_code == 400
    f = cl.post("/api/crm/staff/penalties", json={"kind": "fine", "staff": "Дилноза", "amount": 50000, "reason": "опоздание"}).json()
    cl.post("/api/crm/staff/penalties", json={"kind": "bonus", "staff": "Мадина", "amount": 100000, "reason": "чистота"})
    assert cl.post("/api/crm/staff/terms", json={"staff": "Мадина", "salary": 3000000}).status_code == 200
    p = cl.post("/api/crm/staff/pay", json={"staff": "Мадина", "amount": 1000000, "note": "аванс"}).json()
    t = cl.get("/api/crm/staff/team?month=2026-12").json()
    ppl = {x["staff"]: x for x in t["people"]}
    m, dl = ppl["Мадина"], ppl["Дилноза"]
    assert m["salary"] == 3000000 and m["bonuses"] == 100000 and m["paid"] == 1000000 and m["balance"] == 2100000, m
    assert m["cleanings"] == 3 and m["timed"] == 0 and m["est_med"] == 65, m
    parts = {x["key"]: x["pct"] for x in m["parts"]}
    assert parts == {"presence": 100, "on_time": 100, "reports": 0} and m["kpi"] == 67, m
    parts = {x["key"]: x["pct"] for x in dl["parts"]}
    assert parts == {"presence": 50, "on_time": 0, "reports": 33} and dl["kpi"] == 28 and dl["fines"] == 50000 and dl["far"] == 1, dl
    assert t["totals"]["fines"] == 50000 and t["totals"]["balance"] == 2100000 - 50000 and len(t["penalties"]) == 2 and len(t["payments"]) == 1, t["totals"]
    assert t["shift_start"] == config.SHIFT_START and "Мадина" in t["names"]
    cl.delete(f"/api/crm/staff/penalties/{f['id']}"); cl.delete(f"/api/crm/staff/pay/{p['id']}")
    t = cl.get("/api/crm/staff/team?month=2026-12").json()
    assert t["totals"]["fines"] == 0 and t["totals"]["paid"] == 0
    c = cl.get("/api/crm/staff/cleaning?month=2026-12").json()
    assert c["est_avg"] == 88 and "est_avg" in c["prev"], c["prev"]

database.log_cleaning_report("2026-12-07T10:00:00", "A-207", 2, "Мадина", "finish", 1, "✅ ПОСЛЕ")
with database.get_conn() as conn:
    assert conn.execute("SELECT COUNT(*) FROM cleaning_reports").fetchone()[0] == 1
with database.get_conn() as conn:
    conn.execute("DELETE FROM bookings WHERE id >= 990000")
print("v139 tests OK")
