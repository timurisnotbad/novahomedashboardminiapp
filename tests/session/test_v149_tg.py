"""v149: a Telegram login closed by Telegram is dropped, a new code can be requested, missed messages are loaded."""
import asyncio, os, sys, tempfile, threading, types
from datetime import datetime, timedelta, timezone
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
try:
    import pyaes  # noqa: F401
except ImportError:
    sys.modules["pyaes"] = types.ModuleType("pyaes")  # only the error classes of the library are needed here
from telethon import errors
from backend import config, crm, database, inbox, tg_channels as tg, alerts, secrets_store
database.init_db(); crm.init_db(); inbox.init_db()
tg.SESSION = Path(tempfile.mkdtemp()) / "tg_user"
config.TG_API_ID, config.TG_API_HASH = 1, "0" * 32
tg._remember_keys = lambda: None
told, stored_ai = [], []
alerts.broadcast = lambda kind, text, **k: told.append((kind, text))
inbox._auto_incoming = lambda *a: stored_ai.append(a)
now = datetime.now(timezone.utc)
UID = 990001


class Ent:
    def __init__(self, i, bot=False): self.id, self.bot, self.is_self, self.first_name, self.last_name, self.username, self.phone = i, bot, False, "Guest", str(i), None, None


class Msg:
    def __init__(self, i, h, text, out=False): self.id, self.date, self.message, self.out, self.media, self.reply_to, self.action, self.peer_id = i, now - timedelta(hours=h), text, out, None, None, None, UID


class Fake:
    made = []
    def __init__(self, dead=None, logged=False): self.dead, self.logged, self.on, self.codes = dead, logged, False, 0; Fake.made.append(self)
    def is_connected(self): return self.on
    async def connect(self): self.on = True
    async def disconnect(self): self.on = False
    async def __call__(self, req):
        if self.dead: raise self.dead(None)
        if not self.logged: raise errors.AuthKeyUnregisteredError(None)
    async def is_user_authorized(self): return self.logged
    async def send_code_request(self, phone):
        if self.dead: raise self.dead(None)
        self.codes += 1; return types.SimpleNamespace(phone_code_hash="h")
    async def sign_in(self, *a, **k): self.logged = True
    async def log_out(self): self.logged = False
    async def get_me(self): return types.SimpleNamespace(id=7, first_name="Nova", last_name="", phone="998", username="nova")
    async def get_peer_id(self, p): return p
    async def get_entity(self, i): return Ent(i)
    async def get_input_entity(self, i): return i
    def add_event_handler(self, *a): pass
    def remove_event_handler(self, *a): pass
    async def iter_dialogs(self, **k):
        for e, h in ((Ent(UID), 2), (Ent(990002, bot=True), 3), (Ent(777000), 4), (Ent(990003), 400)):
            yield types.SimpleNamespace(date=now - timedelta(hours=h), is_user=True, entity=e, id=e.id)
    async def iter_messages(self, e, limit=0):
        assert e.id == UID, e.id
        for m in (Msg(14, 2, "Вы тут?"), Msg(13, 3, "Ответил с телефона", out=True), Msg(12, 5, "Есть квартира?"), Msg(11, 49, "старое"), Msg(10, 50, "Привет")): yield m


nxt = {}
tg._new_client = lambda acc: Fake(**nxt)
loop = asyncio.new_event_loop(); threading.Thread(target=loop.run_forever, daemon=True).start()
tg._loop = loop
do = lambda c: asyncio.run_coroutine_threadsafe(c, loop).result(20)
def touch(): tg.SESSION.with_suffix(".session").write_text("x")

# the last message before the break
inbox.store_message({"channel": "tg", "id": f"tg:{UID}:11", "jid": f"tg:{UID}", "at": (now - timedelta(hours=49)).isoformat(), "kind": "text", "text": "старое", "push_name": "Guest"})

# 1. the code is asked for through a closed login: clean session, the code goes out in the same click
touch(); tg.main.client = old = Fake(dead=errors.AuthKeyDuplicatedError)
r = tg.user_send_code("+998 90 000-00-00")
assert r["ok"] and tg.main.client is not old and tg.main.client.codes == 1 and tg.main.error is None and not told, (r, told)
assert not tg.SESSION.with_suffix(".session").exists() and tg.SESSION.with_suffix(".session.old").exists()

# 2. sign in: missed messages arrive once, in order, unread, without auto-replies; bots, service and old chats are left alone
assert tg.user_sign_in("12345")["ok"] and tg.user_status()["authorized"]
import time
def rows():
    with database.get_conn() as c:
        return [tuple(x) for x in c.execute("SELECT m.wa_id, m.direction FROM inbox_messages m JOIN inbox_chats c ON c.id = m.chat_id WHERE c.jid = ? ORDER BY m.id", (f"tg:{UID}",))]
for _ in range(50):
    if len(rows()) == 4: break
    time.sleep(.1)
assert rows() == [(f"tg:{UID}:11", "in"), (f"tg:{UID}:12", "in"), (f"tg:{UID}:13", "out"), (f"tg:{UID}:14", "in")], rows()
with database.get_conn() as c:
    x = c.execute("SELECT unread, notify_stage, last_text FROM inbox_chats WHERE jid = ?", (f"tg:{UID}",)).fetchone()
    assert (x["unread"], x["last_text"]) == (1, "Вы тут?"), tuple(x)
    assert not c.execute("SELECT 1 FROM inbox_chats WHERE jid IN ('tg:990002', 'tg:777000', 'tg:990003')").fetchone()
assert not stored_ai, stored_ai
assert do(tg.main.catch_up(tg.main.client, now - timedelta(hours=48))) == 0 and len(rows()) == 4
assert do(tg.main.catch_up(tg.main.client, None)) == 0
with database.get_conn() as c:
    c.execute("DELETE FROM inbox_messages WHERE wa_id LIKE 'tg:%'")
assert tg.main.last_seen() is None  # a first ever login imports nothing

# 3. the login is closed while the CRM works: noticed by the watcher, the owner is told once, a clean session waits
def watch(sec=1.5):
    t = asyncio.run_coroutine_threadsafe(tg.main.connect_loop(), loop); time.sleep(sec); t.cancel()
touch(); told.clear(); tg.main.client.dead = errors.SessionRevokedError; dead = tg.main.client
watch()
s = tg.user_status()
assert not s["authorized"] and "Устройствах" in s["error"] and tg.main.client is not dead and len(told) == 1 and told[0][0] == "system", (s, told)
watch(); assert len(told) == 1 and "Устройствах" in tg.user_status()["error"], told  # a clean session without a login is not an alarm

# 4. after a restart with a doubled login; an account that was never logged in stays quiet
told.clear(); tg.main.client = Fake(dead=errors.AuthKeyDuplicatedError); tg.main.error = None; watch()
assert len(told) == 1 and "два компьютера" in told[0][1], told
told.clear(); tg.main.client = Fake(); tg.main.error = None; watch(); assert not told and tg.main.error is None

# 5. a guest is answered through a closed login: the reason in words
tg.main.client = Fake(logged=True); tg.main.me = {"id": 7}
async def boom(*a, **k): raise errors.AuthKeyDuplicatedError(None)
tg.main.client.send_message = boom
try:
    tg.user_send({"jid": f"tg:{UID}", "text": "hi"}); raise SystemExit("must fail")
except inbox.BridgeError as e:
    assert "два компьютера" in str(e), e
time.sleep(.5); assert not tg.user_status()["authorized"]

# 6. a short network break is not a closed login
assert tg._dead(asyncio.TimeoutError()) is None and tg._dead(errors.SessionPasswordNeededError(None)) is None and tg._dead(ConnectionError("x")) is None

# 7. log out leaves a clean client
touch(); tg.main.me = {"id": 7}; c0 = tg.main.client; tg.user_logout()
assert tg.main.client is not c0 and tg.user_status()["error"] is None and not list(tg.SESSION.parent.iterdir())
print("OK v149 telegram")
