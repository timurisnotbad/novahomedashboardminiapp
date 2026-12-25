"""v151: several Telegram accounts on one CRM; «Качество общения» — how long questions, new guests and cold leads wait."""
import asyncio, os, sys, tempfile, threading, time, types
from datetime import datetime, timedelta, timezone
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
try:
    import pyaes  # noqa: F401
except ImportError:
    sys.modules["pyaes"] = types.ModuleType("pyaes")
from telethon import errors
from backend import analytics, config, crm, database, inbox, tg_channels as tg, alerts
database.init_db(); crm.init_db(); inbox.init_db()
tg.SESSION = Path(tempfile.mkdtemp()) / "tg_user"
config.TG_API_ID, config.TG_API_HASH = 1, "0" * 32
tg._remember_keys = lambda: None
alerts.broadcast = lambda *a, **k: None
inbox._auto_incoming = lambda *a: None
UID, LONE = 770001, 770002
WHO = {"111": 1, "222": 2, "333": 3}


class Fake:
    def __init__(self, acc): self.acc, self.id, self.on, self.sent, self.read, self.knows = acc, None, False, [], [], {UID}
    def is_connected(self): return self.on
    async def connect(self): self.on = True
    async def disconnect(self): self.on = False
    async def __call__(self, req):
        if not self.id: raise errors.AuthKeyUnregisteredError(None)
    async def is_user_authorized(self): return bool(self.id)
    async def send_code_request(self, phone): self.phone = phone; return types.SimpleNamespace(phone_code_hash="h")
    async def sign_in(self, *a, password=None, **k):
        if self.phone == "+33300000" and not password: raise errors.SessionPasswordNeededError(None)
        self.id = WHO[self.phone[1:4]]; self.acc.session.with_suffix(".session").write_text("x")
    async def log_out(self): self.id = None
    async def get_me(self): return types.SimpleNamespace(id=self.id, first_name=f"Nova {self.id}", last_name="", phone=self.phone[1:], username=None)
    async def get_peer_id(self, p): return p
    async def get_input_entity(self, i):
        if i in self.knows or i == "lone": return i
        raise ValueError("Could not find the input entity")
    def add_event_handler(self, *a): pass
    def remove_event_handler(self, *a): pass
    async def iter_dialogs(self, **k):
        return
        yield
    async def send_message(self, to, text, reply_to=None): self.sent.append((to, text, reply_to)); return types.SimpleNamespace(id=100 + len(self.sent))
    async def edit_message(self, to, mid, text): self.sent.append(("edit", mid, text))
    async def send_read_acknowledge(self, to): self.read.append(to)


tg._new_client = Fake
loop = asyncio.new_event_loop(); threading.Thread(target=loop.run_forever, daemon=True).start()
do = lambda c: asyncio.run_coroutine_threadsafe(c, loop).result(20)
def fails(fn, word):
    try: fn()
    except inbox.BridgeError as e: assert word in str(e), e; return
    raise SystemExit("must fail: " + word)
fails(tg.user_add_account, "первый")          # nothing runs yet
do(tg.start())
tg.user_send_code("+111 00000"); assert tg.user_sign_in("1")["ok"]
assert tg.user_status()["authorized"] and tg.user_status()["accounts"] == []

# 1. a second account: one unfinished at a time, two-step password, its own session
r = tg.user_add_account(); assert r == {"id": "2", "existing": False}, r
assert tg.user_add_account() == {"id": "2", "existing": True}
tg.user_send_code("+111 00000", "2"); fails(lambda: tg.user_sign_in("1", account="2"), "уже подключён")
assert tg.main.me["id"] == 1 and not tg.accounts["2"].me
assert tg.user_add_account()["existing"], "the refused login must not leave a second empty account"
tg.user_send_code("+333 00000", "2"); assert tg.user_sign_in("1", account="2") == {"password_needed": True}
assert tg.user_status()["accounts"][0]["password_needed"] and not tg.user_status()["password_needed"]
assert tg.user_sign_in(password="p", account="2")["ok"]
a1, a2 = tg.main, tg.accounts["2"]
assert (a1.session.name, a2.session.name) == ("tg_user", "tg_user_2") and a2.me["id"] == 3

# 2. one guest writes to both accounts, Telegram gives both messages the same number: nothing is lost, one chat
now = datetime.now(timezone.utc)
ent = lambda i, u=None: types.SimpleNamespace(id=i, bot=False, first_name="Guest", last_name="", username=u, phone=None)
def incoming(a, n, text, e, out=False):
    msg = types.SimpleNamespace(id=n, date=now, message=text, out=out, media=None, reply_to=None, peer_id=e.id)
    ev = types.SimpleNamespace(is_private=True, out=out, message=msg)
    async def gs(): return e
    ev.get_sender = gs
    do(a.on_message(ev))
g = ent(UID)
incoming(a1, 5, "первому", g); incoming(a2, 5, "второму", g)
def rows(jid=f"tg:{UID}"):
    with database.get_conn() as c:
        return [tuple(x) for x in c.execute("SELECT m.wa_id, m.wa_account FROM inbox_messages m JOIN inbox_chats c ON c.id = m.chat_id WHERE c.jid = ? ORDER BY m.id", (jid,))]
assert rows() == [(f"tg:{UID}:5", None), (f"tg2:{UID}:5", "2")], rows()
with database.get_conn() as c:
    cid = c.execute("SELECT id FROM inbox_chats WHERE jid = ?", (f"tg:{UID}",)).fetchone()[0]
assert inbox.get_chat(cid)["channel_name"] == "Telegram №2"
incoming(a1, 6, "привет от своих", ent(3))      # our own second account is not a guest
assert not rows("tg:3")

# 3. the answer goes out from the account the guest wrote to last; a quote of the other account is not sent as a reply
m = inbox.send(cid, "Аня", "Здравствуйте", quoted_id=f"tg:{UID}:5")
assert a2.client.sent == [(UID, "Здравствуйте", None)] and not a1.client.sent and rows()[-1] == (f"tg2:{UID}:101", "2"), (a2.client.sent, rows())
inbox.send(cid, "Аня", "Ответ", quoted_id=f"tg2:{UID}:5"); assert a2.client.sent[-1] == (UID, "Ответ", 5)
time.sleep(.5); assert a2.client.read == [UID] and not a1.client.read
tg.user_edit({"jid": f"tg:{UID}", "id": m["wa_id"], "text": "Добрый день"}); assert a2.client.sent[-1] == ("edit", 101, "Добрый день")
do(asyncio.wait_for(loop.run_in_executor(None, a1.mark_read, UID, 999), 10))   # «read» on account 1 says nothing about account 2
with database.get_conn() as c: assert c.execute("SELECT status FROM inbox_messages WHERE wa_id = ?", (f"tg2:{UID}:101",)).fetchone()[0] == "sent"
a2.mark_read(UID, 101)
with database.get_conn() as c: assert c.execute("SELECT status FROM inbox_messages WHERE wa_id = ?", (f"tg2:{UID}:101",)).fetchone()[0] == "read"
codes = {x["code"]: x["name"] for x in inbox.new_chat_channels() if x["code"].startswith("tg")}
assert codes == {"tg": "Telegram", "tg:2": "Telegram №2 (+33300000)"}, codes

# 4. restart: both accounts are back from the settings
for a in list(tg.accounts.values()): do(a.close())
tg.accounts.clear(); tg.accounts[""] = tg.main = tg.Account("")
do(tg.start()); assert sorted(tg.accounts) == ["", "2"] and tg.accounts["2"].session_saved()
a1, a2 = tg.main, tg.accounts["2"]
for a, ph in ((a1, "+11100000"), (a2, "+33300000")): tg.user_send_code(ph, a.id); tg.user_sign_in("1", "p", account=a.id)

# 5. log out of №2: files gone, the chat goes on through the main account when it can find the guest; the number is not reused
incoming(a2, 9, "только второму", ent(LONE, None))
assert tg.user_logout("2") == {"ok": True, "removed": True} and tg.main.me
assert not list(tg.SESSION.parent.glob("tg_user_2*")) and crm.get_setting("tg_accounts") == ""
inbox.send(cid, "Аня", "С основного"); assert a1.client.sent[-1][1] == "С основного" and inbox.get_chat(cid)["channel_name"] == "Telegram"
fails(lambda: tg.user_send({"jid": f"tg:{LONE}", "account": "2", "text": "x"}), "не переписывался")
with database.get_conn() as c: c.execute("UPDATE inbox_chats SET username = 'lone' WHERE jid = ?", (f"tg:{LONE}",))
assert tg.user_send({"jid": f"tg:{LONE}", "account": "2", "text": "x"})["account"] == ""
fails(lambda: tg.user_edit({"jid": f"tg:{UID}", "id": f"tg2:{UID}:101", "text": "x"}), "отключён")
assert tg.user_add_account()["id"] == "3"
tg.user_logout("3"); assert list(tg.accounts) == [""]

# 6. the API
from fastapi.testclient import TestClient
from backend.main import app
real_start = tg.start
async def no(): pass
tg.start = no
with TestClient(app, base_url="https://testserver") as c:
    assert c.post("/api/crm/channels/telegram/accounts").status_code == 401
    c.post("/api/crm/login", json={"email": config.CRM_ADMIN_EMAIL, "password": config.CRM_ADMIN_PASSWORD})
    assert c.post("/api/crm/channels/telegram/accounts").json()["id"] == "4"
    t = c.get("/api/crm/channels").json()["telegram"]
    assert t["authorized"] and t["chats"] >= 2 and [(a["id"], a["label"], a["authorized"], a["chats"]) for a in t["accounts"]] == [("4", "Telegram №4", False, 0)], t
    assert c.post("/api/crm/channels/telegram/send_code", json={"phone": "+222 00000", "account": "4"}).json()["ok"]
    assert c.post("/api/crm/channels/telegram/sign_in", json={"code": "1", "account": "4"}).json()["me"]["id"] == 2
    assert c.post("/api/crm/channels/telegram/logout", json={"account": "4"}).json()["removed"]
    assert c.post("/api/crm/channels/telegram/logout", json={"account": "9"}).status_code == 424

    # 7. how long guests wait
    NOW = analytics.NOW = datetime(2026, 12, 20, 18, 0)
    with database.get_conn() as conn:
        conn.execute("DELETE FROM inbox_messages")
        ids = []
        for n in range(6):
            conn.execute("INSERT INTO inbox_chats (channel, jid, name) VALUES ('wa', ?, ?)", (f"q{n}@x", f"Q{n}")); ids.append(conn.execute("SELECT last_insert_rowid()").fetchone()[0])
        T = lambda d, h, mi=0: datetime(2026, 12, d, h, mi).isoformat()
        data = [
            (0, "in", "", T(15, 10)), (0, "out", "Автоответ", T(15, 10, 1)), (0, "in", "", T(15, 10, 5)), (0, "out", "Аня", T(15, 10, 20)),  # new: 20 min, the auto-reply does not count
            (0, "in", "", T(15, 11)), (0, "out", "Диёр", T(15, 11, 10)),                       # inside the conversation: 10
            (0, "in", "", T(15, 12)),                                                          # «спасибо», no answer
            (0, "in", "", T(18, 23)), (0, "out", "Аня", T(19, 1)),                              # cold lead at night: 120, not 3.5 days
            (1, "in", "", T(1, 9)), (1, "out", "Аня", T(1, 9, 1)),                              # long before the period
            (1, "in", "", T(16, 9)), (1, "out", "Аня", T(16, 9, 30)),                           # cold lead: 30
            (2, "in", "", T(16, 9)), (2, "out", "Аня", T(18, 9)),                               # new, answered after two days = not answered within a day
            (3, "in", "", T(20, 17)),                                                          # new, still waiting
            (4, "in", "", T(10, 12)), (4, "out", "Диёр", T(10, 12, 40)),                        # the previous week: new, 40
            (5, "in", "", T(17, 12)), (5, "out", "ИИ-ассистент", T(17, 12, 2)),                 # new, the assistant: 2
        ]
        for i, (q, d, a, at) in enumerate(data):
            conn.execute("INSERT INTO inbox_messages (chat_id, wa_id, direction, author, kind, text, status, at, rev) VALUES (?, ?, ?, ?, 'text', 'x', 'read', ?, 1)", (ids[q], f"q{i}", d, a, at))
    R = c.get("/api/crm/analytics/replies?days=7").json()
    n, r, al = R["new"], R["return"], R["all"]
    assert (n["n"], n["answered"], n["avg"], n["waiting"], n["missed"]) == (4, 2, 11.0, 1, 1), n
    assert (r["n"], r["avg"], r["day"], r["night"], r["missed"]) == (2, 75.0, 30.0, 120.0, 0), r
    assert al["answered"] == 5 and al["avg"] == round((20 + 10 + 120 + 30 + 2) / 5, 1), al
    assert R["prev"] == {"all": 40.0, "new": 40.0, "return": None}, R["prev"]
    p = {x["name"]: x for x in R["people"]}
    assert p["Аня"]["return"]["avg"] == 75.0 and p["Аня"]["new"]["avg"] == 20.0 and p["Диёр"]["all"]["avg"] == 10.0 and R["people"][-1]["system"], p
    d = c.get("/api/crm/dashboard").json(); assert d["speed"]["new"]["avg"] == 11.0
    ms = analytics.manager_stats(7, end="2026-12-20")["totals"]; assert ms["avg"] == al["avg"] and ms["n"] == 5, ms
tg.start = real_start
print("OK v151")
