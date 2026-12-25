"""v152: the owner's Claude chat takes the week's chats with a narrow key and hands in a review; the CRM counts the scores."""
import sys, json
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from datetime import datetime, timedelta
from fastapi.testclient import TestClient
from backend import alerts, chat_review, config, crm, database, inbox, review_agent as ra
from backend.main import app
database.init_db(); crm.init_db(); inbox.init_db()
assert [ra.score(b, 40) for b in (0, 1, 2, 4, 8, 12, 16, 20, 26, 32, 40)] == [10, 9, 9, 8, 7, 6, 5, 4, 3, 2, 1] and ra.score(0, 2) is None
told = []; alerts.broadcast = lambda kind, text, **k: told.append(text) if "Разбор переписок" in text else None  # an outage notice at start is not ours
day = (datetime.now() - timedelta(days=2)).strftime("%Y-%m-%d")
with database.get_conn() as c:
    c.execute("DELETE FROM inbox_messages"); c.execute("DELETE FROM inbox_chats"); chat_review._ensure(c); c.execute("DELETE FROM chat_reviews")
    for i in range(1, 7):
        c.execute("INSERT INTO inbox_chats (id, channel, jid, name) VALUES (?, 'wa', ?, ?)", (900 + i, f"r{i}", f"Гость {i}"))
        rows = [("in", "", f"Есть квартира? +998 90 123 45 6{i}", f"{day}T10:00:00")]
        if i < 6: rows.append(("out", "Алина" if i < 5 else "Диёр", f"Да, есть за {50 + i}$ норм", f"{day}T10:{10 + i}:00"))
        for n, (d, a, t, at) in enumerate(rows):
            c.execute("INSERT INTO inbox_messages (chat_id, wa_id, direction, author, kind, text, at, rev) VALUES (?, ?, ?, ?, 'text', ?, ?, 1)", (900 + i, f"r{i}-{n}", d, a, t, at))
with TestClient(app, base_url="https://testserver") as c, TestClient(app, base_url="https://testserver") as m, TestClient(app, base_url="https://testserver") as x:
    c.post("/api/crm/login", json={"email": config.CRM_ADMIN_EMAIL, "password": config.CRM_ADMIN_PASSWORD})
    crm.create_user("Менеджер Тест", "m@novahome.uz", "secret123"); assert m.post("/api/crm/login", json={"email": "m@novahome.uz", "password": "secret123"}).status_code == 200
    # the key: admin only, shown once, stored as a hash, opens only the review
    assert m.post("/api/crm/reviews/key").status_code == 403 and x.get("/api/review-agent/status").status_code == 401
    assert x.get("/api/review-agent/status", headers={"Authorization": "Bearer "}).status_code == 401
    k1 = c.post("/api/crm/reviews/key").json()["key"]; k = c.post("/api/crm/reviews/key").json()["key"]
    H = {"Authorization": f"Bearer {k}"}
    assert x.get("/api/review-agent/status", headers={"Authorization": f"Bearer {k1}"}).status_code == 401 and x.get("/api/review-agent/status", headers=H).json()["last"] is None
    with database.get_conn() as conn: assert not any(k in str(tuple(r)) for r in conn.execute("SELECT * FROM crm_settings"))
    for u in ("/api/crm/reviews", "/api/crm/clients", "/api/crm/dashboard", "/api/inbox/chats"): assert x.get(u, headers=H).status_code in (401, 403), u
    # chats out
    r = x.post("/api/review-agent/start?days=7", headers=H); assert r.headers["cache-control"] == "no-store"; d = r.json()
    assert d["chats"] == 6 and "+998" not in d["text"] and d["previous"] is None and "remarks" in d["schema"]["properties"], d
    assert c.get("/api/crm/reviews").json()["review"] is None and c.get("/api/crm/reviews").json()["history"] == [], "a draft is not shown"
    stats = chat_review.get(d["id"])["stats"]["people"]
    lone = next(l for l in chat_review.get(d["id"])["chat_map"] if l not in stats); al = [l for l, p in stats.items() if p == ["Алина"]]; di = next(l for l, p in stats.items() if p == ["Диёр"])
    good = {"summary": "Отвечают быстро и вежливо, но не предлагают бронь.", "strengths": ["цена сразу"], "recommendations": ["Предлагать бронь"],
            "problems": [{"title": "Сленг", "chat": al[0], "quote": f"$ норм", "better": "Да, квартира свободна", "why": "понятнее"}],
            "managers": [{"name": "Алина", "good": "быстро", "tip": "без сленга"}, {"name": "Диёр", "good": "цена", "tip": "бронь"}],
            "lost": [{"chat": lone, "what": "не ответили", "do": "написать на +998 90 123 45 67"}], "phrases": [{"situation": "Цена", "phrase": "Закрепить за вами?"}],
            "sales_chats": al + [di, lone], "remarks": [{"criterion": "clean", "chat": l, "manager": "Алина", "note": "сленг «норм»"} for l in al[:2]] + [{"criterion": "sales", "chat": lone, "note": "гость без ответа"}]}
    put = lambda b, i=d["id"]: x.post(f"/api/review-agent/{i}", headers=H, json=b)
    # every mistake is named, nothing is published
    bad = {**good, "problems": [{**good["problems"][0], "quote": "такого не писали"}], "lost": [{**good["lost"][0], "chat": "Чат 99"}], "managers": [{"name": "Кто-то", "good": "a", "tip": "b"}],
           "remarks": good["remarks"] + [good["remarks"][0], {"criterion": "clean", "chat": di, "manager": "Алина", "note": "abc"}, {"criterion": "clean", "chat": lone, "note": "abc"}]}
    e = put(bad); assert e.status_code == 422 and all(w in e.json()["detail"] for w in ("такого не писали", "Чат 99", "Кто-то", "второе замечание", "там не отвечал", "не указан сотрудник")), e.text
    assert put({**good, "scores": {"politeness": 10}}).status_code == 422 and put(good, 99999).status_code == 422 and not told
    assert c.get("/api/crm/reviews").json()["review"] is None
    # the review in: the scores are counted here
    o = put(good); assert o.status_code == 200, o.text; o = o.json()
    assert o["scores"] == {"politeness": 10, "clean": 5, "sales": 7, "clarity": 10, "speed": 8} and o["counts"]["sales"] == {"n": 6, "bad": 1} and o["counts"]["clean"] == {"n": 5, "bad": 2}, o
    assert {q["name"]: (q["politeness"], q["clean"], q["sales"]) for q in o["managers"]} == {"Алина": (10, 4, 10), "Диёр": (None, None, None)}, o
    assert len(told) == 1 and "None" not in told[0]
    assert put(good).status_code == 200 and len(told) == 1  # a correction is not announced twice
    # everybody sees it; money and keys only the admin
    v = m.get("/api/crm/reviews").json(); assert v["review"]["report"]["scores"]["clean"] == 5 and "cost" not in v["review"] and "agent" not in v and "+998" not in json.dumps(v), v
    assert m.get(f"/api/crm/reviews/{d['id']}").status_code == 200 and m.get("/api/crm/analytics/replies").status_code == 200 and m.get("/api/crm/dashboard").json()["review"]["review"]["scores"]["clean"] == 5
    a = c.get("/api/crm/reviews").json(); assert a["agent"]["on"] and a["agent"]["used"] and a["public"] and a["history"][0]["source"] == "claude"
    assert x.post("/api/review-agent/start", headers=H).json()["previous"]["scores"]["clean"] == 5
    assert m.get(f"/api/crm/reviews/{d['id'] + 1}").status_code == 404  # somebody else's draft
    crm.set_setting("chat_review_auto", "1"); assert not chat_review.due(), "the paid run waits: this week is reviewed"
    c.post("/api/crm/reviews/public", json={"on": False}); assert m.get("/api/crm/reviews").status_code == 403 and "review" not in m.get("/api/crm/dashboard").json() and c.get("/api/crm/reviews").status_code == 200
    c.request("DELETE", "/api/crm/reviews/key"); assert x.get("/api/review-agent/status", headers=H).status_code == 401
    assert m.get("/api/crm/reviews/export.txt").status_code == 403
print("OK v152")
