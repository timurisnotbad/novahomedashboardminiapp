"""v162: repeat guests = people who came back, not lines of the calendar."""
import os, sys, tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ.setdefault("DB_PATH", str(Path(tempfile.mkdtemp()) / "t.db"))
from backend import config, crm, database, inbox, stats
database.init_db(); inbox.init_db(); crm.init_db(); crm.set_setting("rc_apartments", "[]"); config.APARTMENTS.clear()
S = date(2026, 11, 1); stats.TODAY = date(2026, 12, 27); now = datetime.now().isoformat(); n = [0]
with database.get_conn() as c: c.execute("DELETE FROM bookings")
def bk(apt, b, e, name, phone="", mail="", made=None):
    n[0] += 1
    with database.get_conn() as c:
        c.execute("INSERT INTO bookings(id, apartment_id, apartment_name, begin_date, end_date, amount, client_name, client_phone, client_email, created_at, first_seen, synced_at, is_delete) VALUES(?,1,?,?,?,?,?,?,?,?,?,?,0)",
                  (n[0], apt, (S + timedelta(days=b)).isoformat(), (S + timedelta(days=e)).isoformat(), 100, name, phone, mail, (S + timedelta(days=b if made is None else made)).isoformat(), now, now))
def rep(a=0, b=29, flt=""): return stats.report("custom", "", (S + timedelta(days=a)).isoformat(), (S + timedelta(days=b)).isoformat(), flt)["current"]
def is_(m, again, visits, **k):
    assert (m["repeat_n"], m["visits"]) == (again, visits), (m["repeat_n"], m["visits"], m["repeat_list"])
    for a, v in k.items(): assert m[a] == v, (a, m[a], v)

bk("A-1", 0, 2, "Олег Тестов", "+998 90 111 22 33", made=-10)          # stays 2 nights, extends twice, moves: ONE visit of 5 nights
bk("A-1", 2, 3, "Олег Тестов", "998901112233"); bk("A-2", 3, 5, "Oleg Testov", "901112233")
is_(rep(), 0, 1, alos=5.0, lead=10.0, continued=2, bookings=3)
bk("A-3", 1, 4, "Олег Тестов", "998901112233")                          # a second apartment during the same visit
is_(rep(), 0, 1, continued=3, alos=4.0)
bk("A-1", 10, 12, "Олег", "998901112233")                               # left and came back
is_(rep(), 1, 2, repeat_pct=50.0); assert rep()["repeat_list"][0]["before"] == (S + timedelta(days=5)).isoformat()
for i, nm in enumerate(["Анна Пробная", "Борис Пример", "Clara Sample", "Денис Образец"]):   # an agent's number under many names
    bk("B-1", i * 2, i * 2 + 1, nm, "998935550011")
is_(rep(), 1, 6); bk("B-1", 20, 22, "Анна Пробная", "998935550011"); is_(rep(), 2, 7)       # …and one of these people did come back
bk("B-2", 0, 1, "Emma Modelova"); bk("B-2", 8, 9, "Modelova Emma"); is_(rep(), 3, 9)         # Booking.com: no phone, the full name
bk("B-3", 0, 1, "Гость"); bk("B-3", 8, 9, "Гость"); is_(rep(), 3, 9, visits_unknown=2)      # nobody knows who
bk("B-4", 0, 1, "Тимур Макетов", "998971112201"); bk("B-4", 8, 9, "Тимур Макетов", "998971112202"); is_(rep(), 3, 11)  # namesakes
bk("B-5", 0, 1, "", "998000000000"); bk("B-5", 8, 9, "", "998000000000"); is_(rep(), 3, 11, visits_unknown=4)          # a dummy number
bk("B-6", -300, -298, "Инна Старая", "", "inna@example.com"); bk("B-6", 5, 6, "Inna S", "", "INNA@example.com"); is_(rep(), 4, 12)
m = rep(); assert sum(x["bookings"] for x in m["los"]) == m["stays"]; assert rep(flt="B-6")["repeat_pct"] == 100.0
assert len(stats.export_xlsx("custom", "", S.isoformat(), stats.TODAY.isoformat())) > 5000 if hasattr(stats, "export_xlsx") else True
print("v162 OK")
