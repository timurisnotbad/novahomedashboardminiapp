"""v125: «Уборки и приходы» in CRM Аналитика — cleaning/attendance stats and the shopping list with the CRM cookie."""
import sys
sys.path.insert(0, "/home/user/novahomedashboardminiapp")

from backend import crm, database

database.init_db(); crm.init_db()
with database.get_conn() as conn:
    conn.execute("DELETE FROM cleaning_sessions"); conn.execute("DELETE FROM attendance"); conn.execute("DELETE FROM supplies")
    for apt, who, wd, s, f, dur, trav, nb, fo in [
        ("A-207", "Дилноза", "2026-12-03", "2026-12-03T10:00", "2026-12-03T11:10", 70, None, 0, 0),
        ("B-905", "Дилноза", "2026-12-03", "2026-12-03T11:30", "2026-12-03T12:20", 50, 20, 0, 0),
        ("A-207", "Мадина", "2026-12-04", None, "2026-12-04T12:00", None, None, 1, 0),
        ("B-905", "Мадина", "2026-11-28", "2026-11-28T10:00", "2026-11-28T11:00", 60, None, 0, 0),
        ("A-207", "Мадина", "2026-11-03", "2026-11-03T10:00", "2026-11-03T11:30", 90, None, 0, 0),
    ]:
        conn.execute("INSERT INTO cleaning_sessions (apartment, staff_id, staff_name, work_date, started_at, finished_at, duration_min, travel_min, no_before, forced) "
                     "VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)", (apt, who, wd, s, f, dur, trav, nb, fo))
    for who, wd, at, on, late, st in [("Дилноза", "2026-12-03", "2026-12-03T08:55:00", 1, 0, "ok"),
                                      ("Дилноза", "2026-12-04", "2026-12-04T09:20:00", 0, 20, "late"),
                                      ("Мадина", "2026-12-04", None, 0, 0, "absent"),
                                      ("Мадина", "2026-11-05", "2026-11-05T09:30:00", 0, 30, "late"),
                                      ("Мадина", "2026-11-20", "2026-11-20T08:50:00", 1, 0, "ok")]:
        conn.execute("INSERT INTO attendance (staff_id, staff_name, work_date, arrived_at, on_time, late_minutes, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (1 if who == "Дилноза" else 2, who, wd, at, on, late, st))

for em in ("t125a@novahome.uz", "t125m@novahome.uz"):
    with database.get_conn() as conn:
        try:
            conn.execute("DELETE FROM crm_users WHERE email = ?", (em,))
        except Exception:  # noqa: BLE001
            pass
crm.create_user("Тест Админ", "t125a@novahome.uz", "pass-12345", "admin")
crm.create_user("Тест Менеджер", "t125m@novahome.uz", "pass-12345", "manager")

from datetime import date
from backend.routers import crm as crm_api
crm_api.STAFF_TODAY = date(2026, 12, 7)
from fastapi.testclient import TestClient
from backend.main import app
with TestClient(app) as cl:
    assert cl.get("/api/crm/staff/cleaning?month=2026-12").status_code == 401
    cl.post("/api/crm/login", json={"email": "t125m@novahome.uz", "password": "pass-12345"})
    assert cl.get("/api/crm/staff/cleaning?month=2026-12").status_code == 403, "managers do not see staff stats"
    cl.cookies.clear()
    r = cl.post("/api/crm/login", json={"email": "t125a@novahome.uz", "password": "pass-12345"})
    assert r.status_code == 200, r.text
    d = cl.get("/api/crm/staff/cleaning?month=2026-12").json()
    assert d["month"] == "2026-12" and d["total"] == 3 and d["avg"] == 60 and d["max"] == 70, d
    dil = next(s for s in d["staff"] if s["staff"] == "Дилноза"); mad = next(s for s in d["staff"] if s["staff"] == "Мадина")
    assert dil["count"] == 2 and dil["travel_avg"] == 20 and mad["no_before"] == 1 and mad["avg"] is None, d["staff"]
    assert [a["apartment"] for a in d["apartments"]] == ["A-207", "B-905"] and len(d["log"]) == 3, d
    # v126: the running month = 1–7 Dec, compared with 1–7 Nov (the 28 Nov cleaning is outside)
    assert d["period"]["current"] and d["period"]["to"] == "2026-12-07" and d["period"]["prev_to"] == "2026-11-07", d["period"]
    assert d["prev"]["total"] == 1 and d["prev"]["avg"] == 90 and d["prev"]["staff"] == {"Мадина": {"count": 1, "avg": 90, "est_med": 90}}, d["prev"]
    n = cl.get("/api/crm/staff/cleaning?month=2026-11").json()
    assert n["total"] == 2 and not n["period"]["current"] and n["period"]["to"] == "2026-11-30" and n["prev"]["total"] == 0, n["period"]
    a = cl.get("/api/crm/staff/attendance?month=2026-12").json()
    dil = next(x for x in a["rows"] if x["staff"] == "Дилноза"); mad = next(x for x in a["rows"] if x["staff"] == "Мадина")
    assert dil == {"staff": "Дилноза", "days": 2, "ok": 1, "late": 1, "late_min": 20, "absent": 0, "avg_arrival": "09:07", "far": 0}, dil
    assert mad["absent"] == 1 and mad["days"] == 0 and len(a["log"]) == 3, a
    assert a["totals"] == {"days": 2, "ok": 1, "late": 1, "late_min": 20, "absent": 1, "ok_pct": 50}, a["totals"]
    assert a["prev"]["days"] == 1 and a["prev"]["late"] == 1 and a["prev"]["ok_pct"] == 0 and a["prev"]["staff"]["Мадина"]["late"] == 1, a["prev"]
    assert cl.post("/api/crm/staff/supplies", json={"item": "  "}).status_code == 400
    sid = cl.post("/api/crm/staff/supplies", json={"item": "Шампунь", "qty": 3, "apartment": "A-207"}).json()["id"]
    cl.post("/api/crm/staff/supplies", json={"item": "шампунь", "qty": 2})
    s = cl.get("/api/crm/staff/supplies").json()
    assert len(s["open"]) == 2 and s["summary"][0]["qty"] == 5 and s["open"][0]["staff_name"] == "Тест Админ", s
    cl.patch(f"/api/crm/staff/supplies/{sid}", json={"bought": True})
    s = cl.get("/api/crm/staff/supplies").json()
    assert len(s["open"]) == 1 and s["bought"][0]["id"] == sid, s
    cl.delete(f"/api/crm/staff/supplies/{sid}")
    assert not cl.get("/api/crm/staff/supplies").json()["bought"]
print("v125/v126 tests OK")
