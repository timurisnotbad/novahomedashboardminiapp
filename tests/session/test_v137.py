"""v137: several WhatsApp numbers on the QR bridge — chats remember their number, replies/edits/reads go through it,
CRM adds a number and logs out of one."""
import sys; sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from fastapi.testclient import TestClient
from backend import database, inbox, crm, config
from backend.main import app

client = TestClient(app)
client.__enter__()
r = client.post("/api/crm/login", json={"email": "admin@novahome.uz", "password": "secret123"})
assert r.status_code == 200, r.text

ACC = {"main": {"id": "main", "status": "connected", "me": {"id": "998900000001@s.whatsapp.net"}, "linked": True},
       "2": {"id": "2", "status": "connected", "me": {"id": "998900000002@s.whatsapp.net"}, "linked": True}}
CALLS = []
def fake_bridge(method, path, payload=None, timeout=20):
    CALLS.append((path, dict(payload or {})))
    if path == "/status":
        return {**ACC["main"], "accounts": list(ACC.values())}
    if path == "/send":
        return {"id": "S%d" % len(CALLS), "account": (payload or {}).get("account") or "main"}
    if path == "/accounts":
        ACC["3"] = {"id": "3", "status": "starting", "linked": False, "events": []}
        return {"id": "3"}
    if path == "/logout":
        a = payload.get("account")
        if a != "main":
            ACC.pop(a, None)
            return {"ok": True, "removed": True}
        return {"ok": True}
    if path == "/check":
        return {"exists": True, "jid": "998905555555@s.whatsapp.net"}
    return {"ok": True}
inbox._bridge = fake_bridge
inbox._bridge_cache.update(at=0.0, st=None)

def hook(ev):
    r = client.post("/api/inbox/hook", json=ev, headers={"X-Inbox-Secret": config.INBOX_SECRET})
    assert r.status_code == 200, r.text

JID = "998907777777@s.whatsapp.net"
hook({"event": "message", "account": "2", "notify": False,
      "message": {"id": "IN1", "jid": JID, "from_me": False, "push_name": "Гость", "at": "2026-12-20T10:00:00Z", "kind": "text", "text": "Здравствуйте"}})
with database.get_conn() as conn:
    ch = conn.execute("SELECT * FROM inbox_chats WHERE jid = ?", (JID,)).fetchone()
    m = conn.execute("SELECT * FROM inbox_messages WHERE wa_id = 'IN1'").fetchone()
cid = ch["id"]
assert ch["wa_account"] == "2" and m["wa_account"] == "2", dict(ch)
assert inbox.get_chat(cid)["channel_name"] == "WhatsApp №2"

# reply goes through number 2
inbox._bridge_cache.update(at=0.0, st=None)
out = inbox.send(cid, "Админ", "Добрый день")
sends = [p for path, p in CALLS if path == "/send"]
assert sends[-1]["account"] == "2", sends[-1]
with database.get_conn() as conn:
    assert conn.execute("SELECT wa_account FROM inbox_messages WHERE id = ?", (out["id"],)).fetchone()[0] == "2"

# read receipts through number 2
import time
with database.get_conn() as conn:
    conn.execute("UPDATE inbox_chats SET receipt_pending = 1 WHERE id = ?", (cid,))
inbox._safe_read("wa", JID, ["IN1"], "2")
assert [p for path, p in CALLS if path == "/read"][-1]["account"] == "2"

# edit our message → number 2
inbox.edit_sent(out["id"], "Добрый день!", {"owner": True, "name": "Админ"})
assert [p for path, p in CALLS if path == "/edit"][-1]["account"] == "2"

# the same guest writes the main number later: the chat continues there; an older history copy does not flip it back
hook({"event": "message", "account": "main", "notify": True,
      "message": {"id": "IN2", "jid": JID, "from_me": False, "at": "2026-12-20T12:00:00Z", "kind": "text", "text": "Это я с основного"}})
hook({"event": "history", "account": "2", "messages": [{"id": "OLD", "jid": JID, "from_me": False, "at": "2026-12-01T12:00:00Z", "kind": "text", "text": "старое"}]})
with database.get_conn() as conn:
    assert conn.execute("SELECT wa_account FROM inbox_chats WHERE id = ?", (cid,)).fetchone()[0] is None
assert inbox.get_chat(cid)["channel_name"] == "WhatsApp"
inbox.send(cid, "Админ", "ок")
assert [p for path, p in CALLS if path == "/send"][-1]["account"] == "main"

# number 2 not connected: a clear error, no silent fallback
with database.get_conn() as conn:
    conn.execute("UPDATE inbox_chats SET wa_account = '2' WHERE id = ?", (cid,))
ACC["2"]["status"] = "reconnecting"
inbox._bridge_cache.update(at=0.0, st=None)
try:
    inbox.send(cid, "Админ", "не дойдёт"); raise SystemExit("must fail")
except inbox.BridgeError as e:
    assert "WhatsApp №2 не подключён" in str(e), e

# missed call on number 2: the chat switches to it
ACC["2"]["status"] = "connected"
inbox._bridge_cache.update(at=0.0, st=None)
with database.get_conn() as conn:
    conn.execute("UPDATE inbox_chats SET wa_account = NULL WHERE id = ?", (cid,))
crm.set_setting("missed_call_reply", "0")
hook({"event": "call", "account": "2", "jid": JID, "id": "CALL1", "status": "timeout"})
with database.get_conn() as conn:
    assert conn.execute("SELECT wa_account FROM inbox_chats WHERE id = ?", (cid,)).fetchone()[0] == "2"

# CRM: the page lists the added number, «Добавить номер», QR poll, «Выйти»
d = client.get("/api/crm/channels").json()["whatsapp"]
assert d["multi"] and [a["id"] for a in d["accounts"]] == ["2"] and d["accounts"][0]["label"] == "WhatsApp №2" and d["accounts"][0]["chats"] == 1, d["accounts"]
r = client.post("/api/crm/channels/whatsapp/accounts"); assert r.status_code == 200 and r.json()["id"] == "3", r.text
q = client.get("/api/crm/channels/whatsapp/qr").json()
assert [a["id"] for a in q["accounts"]] == ["main", "2", "3"], q
r = client.post("/api/crm/channels/whatsapp/logout", json={"account": "2"}); assert r.json() == {"ok": True, "removed": True}, r.text
assert CALLS[-1] == ("/logout", {"account": "2"}) or ("/logout", {"account": "2"}) in CALLS
r = client.post("/api/crm/channels/whatsapp/logout"); assert r.status_code == 200 and ("/logout", {"account": "main"}) in CALLS, r.text

# number 2 is gone: its chats are answered from the main number
inbox._bridge_cache.update(at=0.0, st=None)
inbox.send(cid, "Админ", "с основного")
assert [p for path, p in CALLS if path == "/send"][-1]["account"] == "main"
with database.get_conn() as conn:
    assert conn.execute("SELECT wa_account FROM inbox_chats WHERE id = ?", (cid,)).fetchone()[0] is None

# new chat from an added number
chans = inbox.new_chat_channels()
assert any(c["code"] == "wa:3" for c in chans) is False  # number 3 is not connected yet
ACC["3"].update(status="connected", me={"id": "998900000003@s.whatsapp.net"}, linked=True)
inbox._bridge_cache.update(at=0.0, st=None)
assert any(c["code"] == "wa:3" and "998900000003" == c.get("number") for c in inbox.new_chat_channels())
c = inbox.start_chat("+998 90 555 55 55", "Новый", "wa:3")
assert c["wa_account"] == "3" and c["channel_name"] == "WhatsApp №3", c
assert [p for path, p in CALLS if path == "/check"][-1]["account"] == "3"

# an older bridge without accounts still works (main only)
inbox._bridge = lambda method, path, payload=None, timeout=20: {"status": "connected", "me": {"id": "1@s.whatsapp.net"}} if path == "/status" else {"id": "X"}
inbox._bridge_cache.update(at=0.0, st=None)
assert [a["id"] for a in inbox.bridge_accounts()] == ["main"]
client.__exit__(None, None, None)
print("OK v137")
