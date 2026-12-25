"""v141: weekly AI review of the chats — collect (no phones/e-mails, reply times, labels), structured report stored,
weekly due() rule, CRM endpoints (admin only, background run), owner notice on the automatic run."""
import json, sys, time, types
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from datetime import date, datetime, timedelta
from backend import ai, chat_review, config, crm, database, inbox

database.init_db(); crm.init_db(); inbox.init_db()
with database.get_conn() as c:
    c.execute("DELETE FROM inbox_messages"); c.execute("DELETE FROM inbox_chats")
    chat_review._ensure(c); c.execute("DELETE FROM chat_reviews")
crm.set_setting("chat_review_auto", "1")
today = date(2026, 12, 21)  # Monday
chat_review.TODAY = today
day = (today - timedelta(days=2)).isoformat()
with database.get_conn() as c:
    for i in range(1, 6):
        c.execute("INSERT INTO inbox_chats (id, channel, jid, name, created_at) VALUES (?, 'wa', ?, ?, ?)", (i, f"j{i}", f"Гость {i}", day))
    rows = []
    for i in range(1, 5):
        rows += [(i, "in", "", "text", f"Здравствуйте, есть квартира на 25-27 декабря? мой номер +998 90 123 45 67, mail a@b.uz", f"{day}T10:00:00"),
                 (i, "out", "ИИ-ассистент", "text", "Сейчас уточню", f"{day}T10:01:00"),
                 (i, "out", "Алина", "text", "Да, есть A-207, 80$ за ночь", f"{day}T10:25:00"),
                 (i, "in", "", "audio", "", f"{day}T10:30:00")]
    rows += [(5, "in", "", "text", "Сколько стоит?", f"{day}T22:00:00")]  # nobody answered
    rows += [(1, "in", "", "text", "старое сообщение", "2026-12-01T10:00:00")]  # outside the week
    c.executemany("INSERT INTO inbox_messages (chat_id, direction, author, kind, text, at) VALUES (?, ?, ?, ?, ?, ?)", rows)

d = chat_review.collect((today - timedelta(days=7)).isoformat(), (today - timedelta(days=1)).isoformat())
assert d["chats"] == 5 and d["guests"] == 5 and d["unanswered"] == 1, d
assert "+998" not in d["text"] and "123 45 67" not in d["text"] and "a@b.uz" not in d["text"] and "[телефон]" in d["text"], d["text"][:300]
assert "(ответ через 25 мин)" in d["text"] and "[Алина]" in d["text"] and "[голосовое]" in d["text"] and "старое" not in d["text"]
assert set(d["chat_map"].values()) == {1, 2, 3, 4, 5} and d["chat_map"]["Чат 5"] == 5, d["chat_map"]
assert d["stats"] == [{"name": "Алина", "messages": 4, "chats": 4, "reply_med": 25, "replies": 4}], d["stats"]

REPORT = {"summary": "Отвечают вежливо, но долго.", "scores": {"politeness": 8, "speed": 5, "sales": 6, "clarity": 8},
          "strengths": ["цена сразу"], "recommendations": ["Отвечать за 10 минут", "Просить предоплату"],
          "problems": [{"title": "Нет следующего шага", "chat": "Чат 2", "quote": "Да, есть A-207", "better": "Да, A-207 свободна — забронировать?", "why": "гость не знает, что дальше"}],
          "managers": [{"name": "Алина", "politeness": 8, "sales": 6, "good": "быстро называет цену", "tip": "спрашивать даты и число гостей"}],
          "lost": [{"chat": "Чат 5", "what": "спросил цену ночью, ответа нет", "do": "написать сейчас с ценой"}],
          "phrases": [{"situation": "цена", "phrase": "За ночь 80$, за 2 ночи 160$. Забронировать?"}]}
calls = []
class FakeMsgs:
    def create(self, **kw):
        calls.append(kw)
        return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(REPORT, ensure_ascii=False))],
                                     usage=types.SimpleNamespace(input_tokens=20000, output_tokens=2000, cache_read_input_tokens=0, cache_creation_input_tokens=0))
class FakeClient:
    messages = FakeMsgs()
    def with_options(self, **kw): return self
ai._client = lambda: FakeClient()
config.ANTHROPIC_API_KEY = "sk-ant-test"
sent = []
from backend import alerts
alerts.broadcast = lambda kind, text, base=None, uids=None, topic=None: sent.append((kind, text, base))

assert chat_review.due(), "Monday, no review yet"
chat_review.weekly()
L = chat_review.latest()
r = L["review"]
assert r and r["status"] == "ok" and r["report"]["scores"]["speed"] == 5 and r["chat_map"]["Чат 5"] == 5 and r["auto"] == 1, r
assert r["period_from"] == "2026-12-14" and r["period_to"] == "2026-12-20" and r["cost"] > 0
assert calls[0]["output_config"]["format"]["type"] == "json_schema" and "Чат 1" in calls[0]["messages"][0]["content"]
assert sent and sent[0][0] == "system" and "Вежливость 8/10" in sent[0][1] and "Отвечать за 10 минут" in sent[0][1], sent
assert not chat_review.due(), "already reviewed this week"
chat_review.TODAY = today + timedelta(days=7)
with database.get_conn() as c:
    c.execute("UPDATE chat_reviews SET created_at = ?", ((datetime.now() - timedelta(days=7)).isoformat(timespec="seconds"),))
assert chat_review.due(), "next Monday"
crm.set_setting("chat_review_auto", "0")
assert not chat_review.due(), "switched off"
crm.set_setting("chat_review_auto", "1")
with database.get_conn() as c:
    c.execute("UPDATE chat_reviews SET created_at = ?", (f"{today}T09:47:00",))
chat_review.TODAY = today + timedelta(days=3)  # Thursday after Monday's review → nothing
assert not chat_review.due()
chat_review.TODAY = today + timedelta(days=8)  # Monday was missed (server down) → Tuesday catches up
assert chat_review.due()
chat_review.TODAY = today

# the home page: the same review in a few lines
b = chat_review.brief()
assert b["review"]["scores"]["speed"] == 5 and len(b["review"]["recommendations"]) <= 3 and not b["running"] and "chat_map" not in b["review"], b

# no key → an error row explains it, no request
config.ANTHROPIC_API_KEY = ""
e = chat_review.run()
assert e["status"] == "error" and "ключа" in e["error"] and len(calls) == 1
config.ANTHROPIC_API_KEY = "sk-ant-test"

for em in ("t141a@novahome.uz", "t141m@novahome.uz"):
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_users WHERE email = ?", (em,))
crm.create_user("Тест Админ", "t141a@novahome.uz", "pass-12345", "admin")
crm.create_user("Тест Менеджер", "t141m@novahome.uz", "pass-12345", "manager")
from fastapi.testclient import TestClient
from backend.main import app
with TestClient(app) as cl:
    cl.post("/api/crm/login", json={"email": "t141m@novahome.uz", "password": "pass-12345"})
    assert cl.get("/api/crm/reviews").status_code == 200 and cl.post("/api/crm/reviews/run").status_code == 403
    cl.cookies.clear()
    cl.post("/api/crm/login", json={"email": "t141a@novahome.uz", "password": "pass-12345"})
    g = cl.get("/api/crm/reviews").json()
    assert g["review"]["id"] == r["id"] and g["last_error"]["status"] == "error" and g["auto"] is True
    st = cl.post("/api/crm/reviews/run").json()
    assert st["started"]
    for _ in range(300):
        if not cl.get("/api/crm/reviews").json()["running"]:
            break
        time.sleep(0.1)
    g = cl.get("/api/crm/reviews").json()
    assert g["review"]["id"] != r["id"] and g["review"]["auto"] == 0 and g["last_error"] is None and len(sent) == 1, "manual run: no Telegram notice"
    assert cl.get(f"/api/crm/reviews/{r['id']}").json()["report"]["summary"] == REPORT["summary"]
    assert cl.get("/api/crm/reviews/999999").status_code == 404
    assert cl.post("/api/crm/reviews/auto", json={"on": False}).json()["auto"] is False and crm.get_setting("chat_review_auto") == "0"
crm.set_setting("chat_review_auto", "1")
print("v141 tests OK")
