"""v167: older WhatsApp messages from the phone; pages of a chat go by time; old answers do not cancel an alert."""
import os, sys
from datetime import datetime, timedelta
sys.path.insert(0, os.getcwd())
from fastapi.testclient import TestClient
from backend import database, inbox
from backend.main import app
J = "85200000002@s.whatsapp.net"
with TestClient(app):
    now = datetime.now().replace(microsecond=0)
    def msg(i, d, out=False, **k): return {"id": f"T167M{i:011d}", "jid": J, "from_me": out, "at": (now - timedelta(days=d, minutes=-i % 50)).isoformat(), "kind": "text", "text": f"м{i}", **k}
    cid = inbox.store_message(msg(1, 0))["chat_id"]
    with database.get_conn() as c: c.execute("UPDATE inbox_chats SET notify_stage = 1 WHERE id = ?", (cid,))
    inbox.store_history([msg(i, 100 - i % 90, out=i % 2 == 0) for i in range(2, 152)])
    with database.get_conn() as c: r = c.execute("SELECT * FROM inbox_chats WHERE id = ?", (cid,)).fetchone()
    assert (r["unread"], r["last_text"], r["notify_stage"]) == (1, "м1", 1), dict(r)
    page = inbox.messages(cid); seen = list(page)
    assert len(page) == 60 and page[-1]["text"] == "м1"
    while len(page) == 60: page = inbox.messages(cid, page[0]["id"]); seen = page + seen
    assert len(seen) == 151 == len({m["id"] for m in seen}) and [m["at"] for m in seen] == sorted(m["at"] for m in seen)
    # the request starts from the oldest real WhatsApp message of the same number
    with database.get_conn() as c: c.execute("UPDATE inbox_messages SET wa_id = 'aaaa-bbbb-cccc-dddd' WHERE id = ?", (seen[0]["id"],))
    got = []; inbox._bridge = lambda m, p, b=None, timeout=0: {"status": "connected"} if p == "/status" else got.append((p, b)) or {"count": 3, "answered": True}
    inbox._bridge_cache["at"] = 0
    assert inbox.phone_history(cid)["count"] == 3
    p, b = got[0]; assert p == "/history" and b["jid"] == J and b["account"] == "main" and datetime.fromisoformat(b["at"]).replace(tzinfo=None).isoformat() == seen[1]["at"], (b, seen[1])
    def fails(text):
        try: inbox.phone_history(cid)
        except inbox.BridgeError as e: assert text in str(e), e
        else: raise AssertionError(text)
    inbox._bridge = lambda *a, **k: {"status": "connecting"}; inbox._bridge_cache["at"] = 0; fails("не подключён")
    with database.get_conn() as c: c.execute("UPDATE inbox_chats SET channel = 'wz' WHERE id = ?", (cid,))
    fails("по QR-коду")
print("v167 OK")
