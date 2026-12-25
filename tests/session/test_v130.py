import sys; sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from fastapi.testclient import TestClient
from backend import database, inbox, crm, wazzup, config
from backend.main import app
database.init_db(); inbox.init_db(); crm.init_db(); wazzup.init_db()
config.WAZZUP_API_KEY = "k"; config.WEBAPP_URL = "https://crm.example.com"
wazzup.configured = lambda: True
wazzup.default_channel = lambda t: "ch1"
WZ, BR = [], []
wazzup._api = lambda method, path, timeout=30, json=None: WZ.append(json) or {"messageId": "m%d" % len(WZ)}
BST = {"status": "connected"}
inbox.bridge_status = lambda fresh=False: dict(BST)
inbox._bridge = lambda method, path, payload=None, timeout=20: BR.append((path, payload)) or {"id": "B%d" % len(BR)}

JID = "77000000366@s.whatsapp.net"
with database.get_conn() as conn:
    conn.execute("INSERT INTO inbox_chats (channel, jid, phone, name, last_at) VALUES ('wz', ?, '77000000366', 'Гость Т', '2026-12-10T10:00:00')", (JID,))
    cid = conn.execute("SELECT id FROM inbox_chats WHERE jid = ?", (JID,)).fetchone()[0]
    conn.execute("INSERT OR REPLACE INTO wazzup_chats (chat_id, channel_id, chat_type, ext_chat_id) VALUES (?, 'ch1', 'whatsapp', '77000000366')", (cid,))
def chan():
    with database.get_conn() as conn:
        return conn.execute("SELECT channel FROM inbox_chats WHERE id = ?", (cid,)).fetchone()[0]

# switch off (default): a Wazzup chat goes through Wazzup
assert inbox.wa_direct() is False
r = inbox._dispatch_send("wz", {"jid": JID, "text": "a"}); assert r["id"] == "wz:m1" and not BR and chan() == "wz", (r, BR)

# switch on: through the bridge, the chat becomes a direct one
crm.set_setting("wa_direct", "1")
r = inbox._dispatch_send("wz", {"jid": JID, "text": "b"}); assert r == {"id": "B1"} and BR[0] == ("/send", {"jid": JID, "text": "b", "account": "main"}) and len(WZ) == 1, (r, BR, WZ)
assert chan() == "wa", chan()

# bridge down: Wazzup is still the fallback
BST["status"] = "offline"
with database.get_conn() as conn:
    conn.execute("UPDATE inbox_chats SET channel = 'wz' WHERE id = ?", (cid,))
r = inbox._dispatch_send("wz", {"jid": JID, "text": "c"}); assert r["id"].startswith("wz:") and len(BR) == 1, (r, BR)
# groups / Instagram via Wazzup are never rerouted
BST["status"] = "connected"
try:
    inbox._dispatch_send("wzig", {"jid": "wzig:123", "text": "d"})
except inbox.BridgeError:
    pass  # no such Wazzup chat here; what matters is that the bridge was not used
assert len(BR) == 1, BR

# Wazzup webhook copies of WhatsApp messages are skipped while the bridge has the number
seen = []
orig = inbox.store_message
inbox.store_message = lambda msg, notify=True: seen.append(msg["id"]) or {"chat_id": cid}
wazzup._handle({"messages": [
    {"chatType": "whatsapp", "chatId": "77000000366", "messageId": "x1", "type": "text", "text": "hi", "dateTime": "2026-12-10T10:00:00Z"},
    {"chatType": "instagram", "chatId": "555", "messageId": "x2", "type": "text", "text": "ig", "dateTime": "2026-12-10T10:00:00Z"}]})
assert seen == ["wz:x2"], seen
BST["status"] = "offline"; seen.clear()
wazzup._handle({"messages": [{"chatType": "whatsapp", "chatId": "77000000366", "messageId": "x3", "type": "text", "text": "hi", "dateTime": "2026-12-10T10:00:00Z"}]})
assert seen == ["wz:x3"], seen
inbox.store_message = orig

# API: admin toggles, the channels page reports it
with TestClient(app, base_url="https://testserver") as c:
    c.post("/api/crm/login", json={"email": config.CRM_ADMIN_EMAIL, "password": config.CRM_ADMIN_PASSWORD})
    r = c.post("/api/crm/channels/whatsapp/direct", json={"on": False}); assert r.status_code == 200 and r.json()["direct"] is False, r.text
    assert c.get("/api/crm/channels").json()["whatsapp"]["direct"] is False
    c.post("/api/crm/channels/whatsapp/direct", json={"on": True})
    assert c.get("/api/crm/channels").json()["whatsapp"]["direct"] is True
assert inbox.wa_direct() is True
print("v130 tests OK")
