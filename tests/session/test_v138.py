"""v138: guests backup (Excel), nightly DB copies, cleaning «103 … 103» timed as one cleaning."""
import sys, io, json, datetime
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from fastapi.testclient import TestClient
from backend import database, config, backup
from backend.main import app

client = TestClient(app)
client.__enter__()
assert client.post("/api/crm/login", json={"email": config.CRM_ADMIN_EMAIL, "password": config.CRM_ADMIN_PASSWORD}).status_code == 200

# bookings: one live, one removed from the calendar, same guest phone; one guest without phone
database.upsert_bookings([
    {"id": 9001, "apartment_id": 1, "apartment_name": "B-103", "begin_date": "2026-11-01", "end_date": "2026-11-04", "status": "booked",
     "days_count": 3, "amount": 300, "client_name": "Иван Петров", "client_phone": "+998 77 123 45 09"},
    {"id": 9002, "apartment_id": 1, "apartment_name": "B-103", "begin_date": "2026-12-01", "end_date": "2026-12-03", "status": "booked",
     "days_count": 2, "amount": 200, "client_name": "=HYPERLINK(1)", "client_email": "x@y.z"},
])
with database.get_conn() as conn:
    conn.execute("INSERT OR REPLACE INTO bookings_cancelled (id, data, cancelled_at) VALUES (?, ?, ?)",
                 (9003, json.dumps({"id": 9003, "apartment_name": "A-066", "begin_date": "2025-05-01", "end_date": "2025-05-05",
                                    "days_count": 4, "amount": 400, "client_name": "Ivan Petrov", "client_phone": "998771234509",
                                    "_reason": "cancelled in RC"}), "2026-12-10T10:00:00"))
r = client.get("/api/crm/backup/guests.xlsx")
assert r.status_code == 200 and r.headers["content-type"].startswith("application/vnd.openxml"), r.status_code
from openpyxl import load_workbook
wb = load_workbook(io.BytesIO(r.content))
assert wb.sheetnames[:1] == ["Клиенты"] and {"Все брони", "Удалены из календаря", "Гости из всех броней", "О файле"} <= set(wb.sheetnames), wb.sheetnames
gone = list(wb["Удалены из календаря"].values)
assert any(row[0] == 9003 and row[-1] == "отменена в календаре" for row in gone[1:]), gone
g = {row[2]: row for row in list(wb["Гости из всех броней"].values)[1:]}
iv = g["+998771234509"]
assert iv[4] == 2 and iv[5] == 7 and "Ivan Petrov" in (iv[0], iv[1]) and iv[10] == 1 and iv[7] == "2025-05-01", iv
assert any(str(row[0]).startswith("'=") for row in list(wb["Гости из всех броней"].values)[1:]), "formula guard"
assert client.get("/api/crm/backup/guests.xlsx", cookies={}).status_code == 200

# nightly copy of the database
p = backup.make_db_backup(force=True)
assert p and p.exists() and p.stat().st_size > 10000
assert backup.make_db_backup() is None  # once a day
st = client.get("/api/crm/backup/status").json()
assert st["count"] >= 1 and st["last"] == datetime.date.today().isoformat(), st
import sqlite3
con = sqlite3.connect(str(p)); assert con.execute("PRAGMA journal_mode").fetchone()[0] == "delete"; assert con.execute("SELECT COUNT(*) FROM bookings WHERE id = 9001").fetchone()[0] == 1
con.close()
for f in backup.backup_dir().glob("nova-*"):
    f.unlink()

# cleaning: «103» on arrival, extra video 5 min later, «103» when done 50 min later → one timed cleaning
import bot
t0 = datetime.datetime(2026, 12, 21, 11, 0)
r1 = bot._session_step("B-103", "finish", 555, "Мафтуна", t0)
assert "без отчёта «до»" in r1["caption"], r1
r2 = bot._session_step("B-103", "finish", 555, "Мафтуна", t0 + datetime.timedelta(minutes=5))
assert "доп. видео" in r2["caption"], r2
r3 = bot._session_step("B-103", "finish", 777, "Другая", t0 + datetime.timedelta(minutes=50))
assert "доп. видео" in r3["caption"], r3  # someone else's report does not close it
r4 = bot._session_step("B-103", "finish", 555, "Мафтуна", t0 + datetime.timedelta(minutes=50))
assert r4.get("ok") and "50 мин" in r4["reply"] or "0:50" in r4["reply"], r4
s = database.session_for("B-103", "2026-12-21")
assert s["no_before"] == 0 and s["duration_min"] == 50 and s["started_at"].startswith("2026-12-21T11:00"), s
from backend.routers import control
d = control.cleaning_stats("2026-12")
row = [x for x in d["staff"] if x["staff"] == "Мафтуна"][0]
assert row["no_before"] == 0 and row["avg"] == 50, row
# a normal «до» → «после» still works
bot._session_step("B-135", "start", 555, "Мафтуна", t0 + datetime.timedelta(hours=2))
r = bot._session_step("B-135", "finish", 555, "Мафтуна", t0 + datetime.timedelta(hours=2, minutes=40))
assert r.get("ok") and database.session_for("B-135", "2026-12-21")["duration_min"] == 40, r
client.__exit__(None, None, None)
print("OK v138")
