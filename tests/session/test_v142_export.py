"""v142: chats as one downloadable text file (no AI call), auto review off unless switched on."""
import sys
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from datetime import date, timedelta
from backend import chat_review, crm, database, inbox

database.init_db(); crm.init_db(); inbox.init_db()
with database.get_conn() as c:
    c.execute("DELETE FROM inbox_messages"); c.execute("DELETE FROM inbox_chats")
    chat_review._ensure(c); c.execute("DELETE FROM chat_reviews")
    c.execute("DELETE FROM crm_settings WHERE key = 'chat_review_auto'")
crm._settings_cache["at"] = 0
today = date(2026, 12, 21)
chat_review.TODAY = today
assert chat_review.latest()["auto"] is False and not chat_review.due(), "auto review is off by default"
with database.get_conn() as c:
    for i in range(1, 60):
        c.execute("INSERT INTO inbox_chats (id, channel, jid, name, created_at) VALUES (?, 'wa', ?, ?, ?)", (i, f"j{i}", f"Гость {i}", today.isoformat()))
        c.executemany("INSERT INTO inbox_messages (chat_id, direction, author, kind, text, at) VALUES (?, ?, ?, ?, ?, ?)", [
            (i, "in", "", "text", "Есть свободно? +998 90 123 45 67", f"{today - timedelta(days=i % 10)}T10:00:00"),
            (i, "out", "Алина", "text", "Да, 80$ за ночь", f"{today - timedelta(days=i % 10)}T10:12:00")])
name, text = chat_review.export_text(7)
assert name == "nova-chats-2026-12-15_2026-12-21.txt", name
assert "ЗАДАНИЕ" in text and "ПЕРЕПИСКИ" in text and "Алина: " in text and "12 мин" in text
assert "+998" not in text and "[телефон]" in text and "· CRM " in text
n7 = text.count("=== Чат ")
assert n7 == 41, n7  # i % 10 in 0..6 for i = 1..59: 5 + 6*6
name30, t30 = chat_review.export_text(30)
assert t30.count("=== Чат ") == 59 and name30.startswith("nova-chats-2026-11-22"), (t30.count("=== Чат "), name30)
assert chat_review.export_text(999)[0].startswith("nova-chats-2026-11-21")  # capped at 31 days
# the AI request keeps its small limits and no CRM ids
assert "· CRM " not in chat_review.collect("2026-12-14", "2026-12-21")["text"]

for em in ("t142a@novahome.uz", "t142m@novahome.uz"):
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_users WHERE email = ?", (em,))
crm.create_user("Тест Админ", "t142a@novahome.uz", "pass-12345", "admin")
crm.create_user("Тест Менеджер", "t142m@novahome.uz", "pass-12345", "manager")
from fastapi.testclient import TestClient
from backend.main import app
with TestClient(app) as cl:
    cl.post("/api/crm/login", json={"email": "t142m@novahome.uz", "password": "pass-12345"})
    assert cl.get("/api/crm/reviews/export.txt").status_code == 403
    cl.cookies.clear()
    cl.post("/api/crm/login", json={"email": "t142a@novahome.uz", "password": "pass-12345"})
    r = cl.get("/api/crm/reviews/export.txt?days=14")
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"] and "nova-chats-2026-12-08" in r.headers["content-disposition"]
    assert r.headers["content-type"].startswith("text/plain") and "ПЕРЕПИСКИ" in r.text
print("OK v142 export")
