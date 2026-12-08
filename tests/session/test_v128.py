"""v128: «Скорость реакции на обращение» — first reply to a new client / a client back after 24 h of silence,
and what happened next at each speed (kept talking, booked, dropped off)."""
import sys
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from datetime import datetime

from backend import analytics, crm, database

database.init_db(); crm.init_db()
from backend import inbox  # noqa: E402
inbox.init_db() if hasattr(inbox, "init_db") else None
analytics.NOW = datetime(2026, 12, 8, 12, 0)

with database.get_conn() as conn:
    conn.execute("DELETE FROM inbox_messages"); conn.execute("DELETE FROM inbox_chats")
    conn.execute("DELETE FROM bookings")
    for cid, ch, phone, name in [(1, "wa", "998901112233", "Анна"), (2, "ig", "", "Борис"), (3, "wa", "998935550000", "Вера"),
                                 (4, "tg", "", "Глеб"), (5, "wa", "998977770000", "")]:
        conn.execute("INSERT INTO inbox_chats (id, channel, phone, name, last_at, created_at) VALUES (?, ?, ?, ?, '2026-12-08T00:00:00', '2026-11-01T00:00:00')",
                     (cid, ch, phone, name))
    msgs = [
        # chat 1: new client, answered in 3 min, wrote again, booked next day
        (1, "in", "", "2026-12-01T10:00:00", "text"), (1, "out", "Алия", "2026-12-01T10:03:00", "text"), (1, "in", "", "2026-12-01T10:10:00", "text"),
        # chat 2: new client, answered after 3 h, silent afterwards → dropped off
        (2, "in", "", "2026-12-02T11:00:00", "text"), (2, "out", "Алия", "2026-12-02T14:00:00", "text"),
        # chat 3: old conversation, back after a long pause; the auto-reply does not count, Тимур answers in 20 min
        (3, "in", "", "2026-10-01T10:00:00", "text"), (3, "out", "Тимур", "2026-10-01T10:05:00", "text"),
        (3, "in", "", "2026-12-03T09:00:00", "text"), (3, "out", "Автоответ", "2026-12-03T09:00:30", "text"),
        (3, "out", "Тимур", "2026-12-03T09:20:00", "text"), (3, "in", "", "2026-12-03T09:30:00", "text"),
        (3, "in", "", "2026-12-03T15:00:00", "text"),  # within 24 h — same conversation, not a new inquiry
        # chat 4: at night, still unanswered → waiting (not yet lost)
        (4, "in", "", "2026-12-07T23:30:00", "text"),
        # chat 5: a missed call long ago, never answered → lost
        (5, "in", "", "2026-11-01T10:00:00", "call"),
    ]
    for cid, d, au, at, kind in msgs:
        conn.execute("INSERT INTO inbox_messages (chat_id, direction, author, kind, text, at, status, rev) VALUES (?, ?, ?, ?, 'x', ?, 'read', 1)", (cid, d, au, kind, at))
    conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, days_count, amount, client_phone, created_at, first_seen, is_delete) "
                 "VALUES (901, 1, 'A-207', '2026-12-20', '2026-12-23', 'paid', 3, 300, '+998 90 111 22 33', '2026-12-02T09:00:00', '2026-12-02', 0)")
    # chat 3's guest booked long before this inquiry: that booking is not counted for it
    conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, days_count, amount, client_phone, created_at, first_seen, is_delete) "
                 "VALUES (902, 1, 'B-905', '2026-11-05', '2026-11-07', 'paid', 2, 200, '998935550000', '2026-10-01T09:00:00', '2026-10-01', 0)")

L = analytics.lead_stats(30)
t = L["total"]
assert L["from"] == "2026-11-09" and L["to"] == "2026-12-08", (L["from"], L["to"])
assert t["n"] == 4, t  # the 1 Nov call is outside 30 days
L = analytics.lead_stats(40)
t = L["total"]
assert t["n"] == 5 and t["answered"] == 3 and t["lost"] == 2 and t["lost_pct"] == 40, t
assert L["new"]["n"] == 4 and L["return"]["n"] == 1 and L["return"]["median"] == 20, (L["new"], L["return"])
assert L["new"]["median"] == 91.5 and L["new"]["within5"] == 25, L["new"]
bands = {b["band"]: b for b in L["bands"]}
assert bands["до 5 мин"] == {"band": "до 5 мин", "n": 1, "continued": 100, "booked": 100, "lost": 0}, bands["до 5 мин"]
assert bands["15–60 мин"]["n"] == 1 and bands["15–60 мин"]["continued"] == 100 and bands["15–60 мин"]["booked"] == 0, bands["15–60 мин"]
assert bands["1–3 ч"] == {"band": "1–3 ч", "n": 1, "continued": 0, "booked": 0, "lost": 1}, bands["1–3 ч"]
assert bands["нет ответа"]["n"] == 2 and bands["нет ответа"]["lost"] == 1, bands["нет ответа"]
people = {p["name"]: p for p in L["people"]}
assert set(people) == {"Алия", "Тимур"} and people["Алия"]["n"] == 2 and people["Тимур"]["median"] == 20, people
assert L["night"]["n"] == 1 and L["day"]["n"] == 4, (L["night"], L["day"])
lost = {x["chat_id"]: x for x in L["lost"]}
assert set(lost) == {2, 4, 5} and lost[4]["waiting"] and not lost[4]["lost"] and lost[5]["call"] and lost[2]["minutes"] == 180, lost
assert [x["chat_id"] for x in L["lost"]] == [4, 2, 5], "newest first"
assert lost[5]["name"] == "+998977770000" and lost[2]["kind"] == "new"

from fastapi.testclient import TestClient  # noqa: E402
from backend.main import app  # noqa: E402
with database.get_conn() as conn:
    conn.execute("DELETE FROM crm_users WHERE email = 't128a@novahome.uz'")
crm.create_user("Тест Админ", "t128a@novahome.uz", "pass-12345", "admin")
with TestClient(app) as cl:
    cl.post("/api/crm/login", json={"email": "t128a@novahome.uz", "password": "pass-12345"})
    r = cl.get("/api/crm/analytics?days=40")
    assert r.status_code == 200 and r.json()["leads"]["total"]["n"] == 5, r.text[:300]
print("v128 tests OK")
