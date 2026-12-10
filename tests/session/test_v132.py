import sys; sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from backend import database, inbox, crm, wazzup, config
database.init_db(); inbox.init_db(); crm.init_db(); wazzup.init_db()
config.WAZZUP_API_KEY = "k"; config.WEBAPP_URL = "https://crm.example.com"
wazzup.configured = lambda: True
wazzup.default_channel = lambda t: "ch1"
CH = [{"channelId": "ch1", "transport": "whatsapp", "plainId": "998900115074", "state": "grace"}]
wazzup.channels = lambda force=False: CH
def wz_fail(method, path, timeout=30, json=None):
    raise inbox.BridgeError('Wazzup: POST_MESSAGE_ERROR · Can not send message · [{"code": "CHANNEL_NO_MONEY"}]')
wazzup._api = wz_fail
BR = []
BST = {"status": "connected", "me": {"id": "998900115074:7@s.whatsapp.net"}}
inbox.bridge_status = lambda fresh=False: dict(BST)
inbox._bridge = lambda method, path, payload=None, timeout=20: BR.append(payload) or {"id": "B%d" % len(BR)}

JID = "998901234567@s.whatsapp.net"
with database.get_conn() as conn:
    conn.execute("INSERT INTO inbox_chats (channel, jid, phone, name, last_at) VALUES ('wz', ?, '998901234567', 'Тимур', '2026-12-10T10:00:00')", (JID,))
    cid = conn.execute("SELECT id FROM inbox_chats WHERE jid = ?", (JID,)).fetchone()[0]
    conn.execute("INSERT OR REPLACE INTO wazzup_chats (chat_id, channel_id, chat_type, ext_chat_id) VALUES (?, 'ch1', 'whatsapp', '998901234567')", (cid,))
def chan():
    with database.get_conn() as conn:
        return conn.execute("SELECT channel FROM inbox_chats WHERE id = ?", (cid,)).fetchone()[0]

assert wazzup.number_for_jid(JID) == "998900115074"
# direct switch OFF, Wazzup unpaid, bridge linked to the same number → goes out directly
crm.set_setting("wa_direct", "0")
r = inbox._dispatch_send("wz", {"jid": JID, "text": "a"}); assert r == {"id": "B1"} and chan() == "wa", (r, chan())

# a different number on the bridge: no silent switch to another number
with database.get_conn() as conn:
    conn.execute("UPDATE inbox_chats SET channel = 'wz' WHERE id = ?", (cid,))
BST["me"] = {"id": "998977777777@s.whatsapp.net"}
try:
    inbox._dispatch_send("wz", {"jid": JID, "text": "b"}); raise SystemExit("must fail")
except inbox.BridgeError as e:
    assert "CHANNEL_NO_MONEY" in str(e) and len(BR) == 1, (e, BR)

# direct switch ON: any linked number is the owner's choice
crm.set_setting("wa_direct", "1")
BST["status"] = "offline"  # bridge down at first try → Wazzup → fails → still down: clear reason
try:
    inbox._dispatch_send("wz", {"jid": JID, "text": "c"}); raise SystemExit("must fail")
except inbox.BridgeError as e:
    assert str(e).startswith("WhatsApp напрямую не подключён: окно «Nova WhatsApp»") and "CHANNEL_NO_MONEY" in str(e), str(e)
BST["status"] = "qr"
try:
    inbox._dispatch_send("wz", {"jid": JID, "text": "c"}); raise SystemExit("must fail")
except inbox.BridgeError as e:
    assert "отсканируйте QR" in str(e), str(e)

# grace state in words
assert "льготные дни" in wazzup.STATE_TEXT["grace"]
# non-WhatsApp chats are never rerouted
try:
    inbox._dispatch_send("wzig", {"jid": "wzig:1", "text": "x"})
except inbox.BridgeError:
    pass
assert len(BR) == 1
print("v132 tests OK")
