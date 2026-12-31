"""v164: names of the WhatsApp numbers and from which of them a new chat may be started."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from fastapi.testclient import TestClient
from backend import config, crm, database, inbox, scheduler, wazzup
from backend.main import app
database.init_db(); inbox.init_db(); crm.init_db(); wazzup.init_db(); scheduler.start = lambda *a, **k: None
A, B = "998900000001", "998900000004"  # main, №4
ACC = {"main": {"id": "main", "status": "connected", "me": {"id": A + ":1@s.whatsapp.net"}}, "4": {"id": "4", "status": "connected", "linked": True, "me": {"id": B + "@s.whatsapp.net"}}}
CALLS = []
def bridge(method, path, payload=None, timeout=20):
    CALLS.append((path, payload))
    if path == "/status": return {**ACC["main"], "accounts": list(ACC.values())}
    if path == "/check": return {"exists": True, "jid": payload["phone"] + "@s.whatsapp.net"}
    return {"id": f"M{len(CALLS)}"}
inbox._bridge = bridge
fresh = lambda: inbox._bridge_cache.update(at=0.0, st=None)
config.WAZZUP_API_KEY = "k"; wazzup.configured = lambda: True; wazzup.default_channel = lambda t="whatsapp": "ch1"
wazzup.channels = lambda force=False: [{"channelId": "ch1", "transport": "whatsapp", "plainId": B, "state": "active"}]
crm.set_setting("wa_lines", ""); crm.set_setting("wa_direct", "0")
codes = lambda: [c["code"] for c in inbox.new_chat_channels() if c["code"][:2] in ("wa", "wz")]
assert codes() == ["wa:main", "wa:4"], codes()                                    # the Wazzup number is linked by QR: shown once
c4 = inbox.start_chat("+998901110004", "Гость", "wa:4"); assert c4["channel_name"] == "WhatsApp №4"
with TestClient(app, base_url="https://testserver") as a, TestClient(app, base_url="https://testserver") as x:
    a.post("/api/crm/login", json={"email": config.CRM_ADMIN_EMAIL, "password": config.CRM_ADMIN_PASSWORD}); fresh()
    crm.create_user("Менеджер", "line@novahome.uz", "secret123"); x.post("/api/crm/login", json={"email": "line@novahome.uz", "password": "secret123"})
    u = "/api/crm/channels/whatsapp/line"
    assert x.post(u, json={"number": A, "name": "X"}).status_code == 403
    assert a.post(u, json={"number": "+" + B, "name": " Рабочий "}).json() == {"name": "Рабочий", "write": True, "acc": "4"}
    assert a.post(u, json={"number": A, "name": "рабочий"}).status_code == 400
    assert a.post(u, json={"number": A, "name": "Личный", "write": False}).json()["acc"] == "main"
    assert a.get("/api/crm/channels").json()["whatsapp"]["lines"][A]["name"] == "Личный"
assert inbox.get_chat(c4["id"])["channel_name"] == "WhatsApp · Рабочий"
chans = inbox.new_chat_channels(); assert codes() == ["wa:4"] and chans[0]["name"] == "WhatsApp · Рабочий" and chans[0]["number"] == B, chans
c = inbox.start_chat("+998901110005"); assert c["wa_account"] == "4", c              # «Написать» from a client card: never the personal number
try: inbox.start_chat("+998901110006", "", "wa:main"); raise SystemExit("the personal number wrote first")
except inbox.BridgeError as e: assert "Личный" in str(e)
with database.get_conn() as conn: conn.execute("UPDATE inbox_chats SET wa_account = NULL WHERE id = ?", (c["id"],))
CALLS.clear(); inbox.send(c["id"], "Админ", "ответ"); assert [p for k, p in CALLS if k == "/send"][0]["account"] == "main"  # an answer still goes
# «напрямую»: a guest of the Wazzup number is answered from that number, not from the main one
crm.set_setting("wa_direct", "1"); J = "998901110007@s.whatsapp.net"
with database.get_conn() as conn: conn.execute("INSERT INTO inbox_chats (channel, jid, phone) VALUES ('wz', ?, '998901110007')", (J,))
CALLS.clear(); inbox._dispatch_send("wz", {"jid": J, "text": "a"}); assert [p for k, p in CALLS if k == "/send"][0]["account"] == "4"
with database.get_conn() as conn: r = conn.execute("SELECT channel, wa_account FROM inbox_chats WHERE jid = ?", (J,)).fetchone(); assert tuple(r) == ("wa", "4")
# not connected: the name is remembered; another phone in the same place does not inherit it
ACC["4"].update(status="reconnecting", me=None); fresh(); inbox.bridge_status(); assert inbox.wa_label("4") == "WhatsApp · Рабочий" and codes() == []
try: inbox.start_chat("+998901110008"); raise SystemExit("must fail")
except inbox.BridgeError as e: assert "разрешено" in str(e)
ACC["main"]["me"] = {"id": "998900000009@s.whatsapp.net"}; fresh(); inbox.bridge_status(); assert inbox.wa_label("") == "WhatsApp" and codes() == ["wa:main"]
print("v164 OK")
