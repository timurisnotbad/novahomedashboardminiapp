"""v163: the weekly review as slides for the staff group: no names, posted once, who has seen it."""
import json, os, sys
from datetime import date, datetime, timedelta
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from fastapi.testclient import TestClient
from backend import chat_review, config, crm, database, inbox, notify, scheduler, talk_slides as ts
from backend.main import app
database.init_db(); crm.init_db(); inbox.init_db(); scheduler.start = lambda *a, **k: None
config.BOT_TOKEN = "1:test"; config.NOTIFY_CHAT_IDS = [-1001234, -1005678, 55]
T = date.today(); mon = T - timedelta(days=T.weekday())
REP = {"summary": "s", "scores": {}, "strengths": [], "managers": [{"name": "Алина", "good": "a", "tip": "b"}], "lost": [],
       "problems": [{"title": "Алине надо отвечать быстрее", "chat": "Чат 1", "quote": "ок", "better": "Да", "why": "x"},
                    {"title": "Код в чате", "chat": "Чат 1", "quote": "код от двери 4821", "better": "Инструкция ниже", "why": "x"},
                    {"title": "Сказали цену без варианта", "chat": "Чат 1", "quote": "Ольга, 60$ за ночь 👍", "better": "Ольга, студия на ваши даты свободна: 60$ за ночь. Закрепить за вами?", "why": "Гость видит следующий шаг"},
                    {"title": "Нет и всё", "chat": "Чат 2", "quote": "На эти даты занято", "better": "На 28-е занято, свободна соседняя студия. Прислать фото?", "why": "У Алины гость ушёл"},
                    {"title": "Третий пример", "chat": "Чат 2", "quote": "a", "better": "b", "why": "c"}],
       "recommendations": ["Предлагать другой вариант (Чат 2)", "Алина: писать без сокращений", "Отвечать за 15 минут"],
       "phrases": [{"situation": "Гость замолчал", "phrase": "Добрый день! Держу для вас студию до вечера, закрепить?"}]}
def review(rep=REP, to=mon - timedelta(days=1)):
    with database.get_conn() as c:
        chat_review._ensure(c)
        return c.execute("INSERT INTO chat_reviews (created_at, period_from, period_to, status, report, chat_map, stats, source) VALUES (?,?,?,'ok',?,?,'{}','claude')",
                         (datetime.now().isoformat(), (to - timedelta(days=6)).isoformat(), to.isoformat(), json.dumps(rep, ensure_ascii=False), json.dumps({"Чат 1": 7701, "Чат 2": 7702}))).lastrowid
with database.get_conn() as c:
    chat_review._ensure(c); ts._ensure(c)
    for t in ("chat_reviews", "talk_posts", "talk_seen"): c.execute(f"DELETE FROM {t}")
    c.execute("DELETE FROM inbox_chats WHERE id IN (7701, 7702)")
    c.execute("INSERT INTO inbox_chats (id, channel, jid, name) VALUES (7701, 'wa', 's1', 'Ольга Образцова'), (7702, 'wa', 's2', '051кв')")
old = review()
c0 = ts.content(chat_review.get(old)); s = json.dumps(c0, ensure_ascii=False)
assert [e["title"] for e in c0["examples"]] == ["Сказали цену без варианта", "Нет и всё"], c0
assert "Ольга" not in s and "Алин" not in s and "4821" not in s and "👍" not in s and "Чат" not in s and c0["examples"][1]["why"] == "" and len(c0["rules"]) == 2, s
pics = ts.slides(chat_review.get(old)); assert len(pics) == 4 and all(p[:4] == b"\x89PNG" and len(p) < 400_000 for p in pics)
long = {**REP, "problems": [{"title": "Очень длинное название замечания " * 4, "chat": "Чат 1", "quote": "длинный текст " * 40, "better": "слово" * 90, "why": "почему " * 60}], "recommendations": ["правило " * 50] * 3}
assert len(ts._draw(json.dumps(ts.content({**chat_review.get(old), "report": long})))) == 3
assert ts.slides({**chat_review.get(old), "report": {**REP, "problems": []}}) == []

albums, calls, ok = [], [], {"v": True}
def album(cid, thread, p):
    if not ok["v"]: raise RuntimeError("Telegram не принял слайды: bad")
    albums.append((cid, thread, len(p))); return 500
def call(method, payload, token=None): calls.append((method, payload)); return {"title": f"Группа {payload['chat_id']}"} if method == "getChat" else {"message_id": 501}
private = []; ts._album = album; notify._call = call; notify.send = lambda text, targets=None, **k: private.append((text, targets))
at = lambda h=10, d=0: datetime.combine(mon + timedelta(days=d), datetime.min.time()).replace(hour=h)
ts.auto(at()); assert not albums, "a review from before the feature stays"
new = review(); ts.auto(at()); ts.auto(at(11)); assert albums == [(-1001234, None, 4)], albums
m = next(b for a, b in reversed(calls) if a == "sendMessage"); assert m["reply_markup"]["inline_keyboard"][0][0]["callback_data"] == f"talk:{new}"
uid = crm.create_user("Менеджер Слайд", "slide@novahome.uz", "secret123"); uid = uid["id"] if isinstance(uid, dict) else uid
with database.get_conn() as c: c.execute("UPDATE crm_users SET tg_id = 9001 WHERE id = ?", (uid,)); c.execute("UPDATE talk_posts SET sent_at = ?", (at().isoformat(),))
assert ts.mark_seen(new, -1009, 1, "Чужой") is None and "Посмотрели (1): Дилноза" in ts.mark_seen(new, -1001234, 1, "Дилноза") and ts.mark_seen(new, -1001234, 1, "Дилноза") is None
ts.auto(at(12)); assert not private
ts.auto(at(11, 1)); ts.auto(at(12, 1)); assert len(private) == 1 and 9001 in private[0][1] and "t.me/c/1234/500" in private[0][0], private
try: ts.send(new); raise SystemExit("posted twice")
except ValueError as e: assert "уже" in str(e)
n3 = review(); ok["v"] = False; ts.auto(at()); assert ts.post_of(n3) is None; ok["v"] = True; ts.auto(at(11)); assert ts.post_of(n3)   # refused → tried again next hour
n4 = review(to=mon - timedelta(days=20)); ts.auto(at()); assert ts.post_of(n4) is None                                                  # an old period is not posted
with TestClient(app, base_url="https://testserver") as a, TestClient(app, base_url="https://testserver") as u, TestClient(app, base_url="https://testserver") as x:
    a.post("/api/crm/login", json={"email": config.CRM_ADMIN_EMAIL, "password": config.CRM_ADMIN_PASSWORD}); u.post("/api/crm/login", json={"email": "slide@novahome.uz", "password": "secret123"})
    p = f"/api/crm/reviews/{new}/slides"
    assert x.get(p).status_code == 401 and x.get(p + "/1.png").status_code == 401 and u.get(p).json() == {"count": 4} and u.get(p + "/4.png").headers["content-type"] == "image/png" and u.get(p + "/5.png").status_code == 404
    d = a.get(p).json(); assert d["seen"][0]["name"] == "Дилноза" and "Менеджер Слайд" in d["waiting"] and len(d["chats"]) == 2, d
    assert u.post(p + "/send").status_code == 403 and u.post("/api/crm/reviews/slides", json={"on": False}).status_code == 403 and a.post("/api/crm/reviews/slides", json={"chat": 55}).status_code == 400
    assert a.post("/api/crm/reviews/slides", json={"chat": -1005678, "on": False}).json() == {"on": False, "chat": -1005678}
    assert a.post(p + "/send").status_code == 400 and a.post(p + "/send?again=true").status_code == 200 and albums[-1][0] == -1005678
    k = len(albums); n5 = review(); ts.auto(at()); assert len(albums) == k, "switched off"
print("v163 OK")
