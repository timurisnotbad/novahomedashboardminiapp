import sys; sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from backend import database, inbox, crm, wazzup, config
database.init_db(); inbox.init_db(); crm.init_db(); wazzup.init_db()
config.WAZZUP_API_KEY = "k"; config.WEBAPP_URL = "https://crm.example.com"

# error bodies → readable text
assert wazzup._error_text({"error": "POST_MESSAGE_ERROR", "description": "Channel is not available", "data": {"channelId": "c1"}}) == 'POST_MESSAGE_ERROR · Channel is not available · {"channelId": "c1"}'
assert wazzup._error_text({"error": {"error": "X", "description": "Y"}}) == "X · Y"
assert wazzup._error_text({"error": "ONLY"}) == "ONLY"
assert wazzup._error_text([]) == ""


class R:
    def __init__(self, code, body):
        import json
        self.status_code, self.text = code, json.dumps(body)
    def json(self):
        import json
        return json.loads(self.text)


STATE = {"st": "phoneUnavailable"}
def fake(method, url, timeout=20, headers=None, json=None):
    if url.endswith("/channels"):
        return R(200, [{"channelId": "ch1", "transport": "whatsapp", "plainId": "998901112233", "state": STATE["st"]}])
    return R(400, {"error": "POST_MESSAGE_ERROR", "description": "Message was not sent"})
wazzup.requests.request = fake

with database.get_conn() as conn:
    conn.execute("INSERT INTO inbox_chats (channel, jid, phone, name, last_at) VALUES ('wz', '77057788366@c.us', '77057788366', 'A', '2026-12-10T10:00:00')")
    cid = conn.execute("SELECT id FROM inbox_chats WHERE jid = '77057788366@c.us'").fetchone()[0]
    conn.execute("INSERT OR REPLACE INTO wazzup_chats (chat_id, channel_id, chat_type, ext_chat_id) VALUES (?, 'ch1', 'whatsapp', '77057788366')", (cid,))
try:
    wazzup.send({"jid": "77057788366@c.us", "text": "Здравствуйте"}); raise SystemExit("must fail")
except inbox.BridgeError as e:
    t = str(e)
    assert t.startswith("Wazzup: POST_MESSAGE_ERROR · Message was not sent — канал 998901112233 в Wazzup: телефон"), t
STATE["st"] = "active"
try:
    wazzup.send({"jid": "77057788366@c.us", "text": "Здравствуйте"}); raise SystemExit("must fail")
except inbox.BridgeError as e:
    assert str(e) == "Wazzup: POST_MESSAGE_ERROR · Message was not sent", str(e)
assert wazzup._state["send_error"]["text"].startswith("Wazzup: POST_MESSAGE_ERROR"), wazzup._state
ch = wazzup.channels(force=True); assert ch[0]["state_text"] == "", ch
STATE["st"] = "notEnoughMoney"; ch = wazzup.channels(force=True); assert ch[0]["state_text"] == "в Wazzup не оплачен тариф", ch
assert wazzup.status()["send_error"]["text"].startswith("Wazzup:"), wazzup.status()
print("v129 tests OK")
