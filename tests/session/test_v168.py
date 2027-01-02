"""v168: all conversations of a period in parts for the review key."""
import os, re, sys
from datetime import datetime, timedelta
sys.path.insert(0, os.getcwd())
from fastapi.testclient import TestClient
from backend import database, inbox, review_agent
from backend.main import app
with TestClient(app) as c:
    U = "/api/review-agent/chats"; assert c.get(U).status_code == 401
    with database.get_conn() as q: q.execute("DELETE FROM inbox_messages")
    t = datetime.now() - timedelta(days=2)
    for i in range(200):
        for k in range(4):
            inbox.store_message({"id": f"T168{i:04d}{k}AAAA", "jid": f"8520001{i:04d}@s.whatsapp.net", "from_me": bool(k % 2) and i % 3 > 0, "at": (t + timedelta(minutes=k)).isoformat(),
                                 "kind": "text", "text": f"Сообщение {i}-{k} +998 90 123 45 67 " + "слово " * 90}, history=True)
    H = {"Authorization": "Bearer " + review_agent.new_key()}
    from backend import chat_review
    with database.get_conn() as q: chat_review._ensure(q); before = q.execute("SELECT COUNT(*) FROM chat_reviews").fetchone()[0]
    d = c.get(U, headers=H, params={"days": 31}).json(); assert d["parts"] > 1 and d["chats"] == d["guests"] == 200, {k: d[k] for k in ("parts", "chats", "guests")}
    text = "\n\n".join(c.get(U, headers=H, params={"days": 31, "part": n}).json()["text"] for n in range(1, d["parts"] + 1))
    assert sorted(int(x) for x in re.findall(r"=== Чат (\d+) ·", text)) == list(range(1, 201)) and "123 45 67" not in text and "· CRM " in text
    with database.get_conn() as q: assert q.execute("SELECT COUNT(*) FROM chat_reviews").fetchone()[0] == before
print("v168 OK")
