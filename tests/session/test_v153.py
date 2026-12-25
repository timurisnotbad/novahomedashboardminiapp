"""v153: one Nova at a time, the bot is started again on the cloud server, no false «Бот не отвечает», no double «Новая бронь»."""
import asyncio, http.server, json, os, subprocess, sys, tempfile, threading, time
from datetime import datetime, timedelta
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
TMP = Path(tempfile.mkdtemp())
os.environ.setdefault("DB_PATH", str(TMP / "t.db"))
os.environ.update(BOT_TOKEN="", RC_TOKEN="")
from backend import alerts, config, database, reminders, standby, updater, watchdog

# ---- standby
ans = {"body": {"status": "ok", "version": "153", "cloud": True}}
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        b = ans["body"] if isinstance(ans["body"], str) else json.dumps(ans["body"])
        self.send_response(200); self.end_headers(); self.wfile.write(b.encode())
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
standby.MARK = TMP / "standby.json"
assert standby.address() == "" or standby.address().startswith("https://")
real_address = standby.address
config.WEBAPP_URL = "http://localhost:8000"; assert standby.address() == "" and not standby.check()  # no public address: never asks
standby.address = lambda: f"http://127.0.0.1:{srv.server_port}"
assert standby.check() and standby.is_on()                       # the cloud answers → step aside
ans["body"] = "<html>tunnel error"; assert standby.probe() is None and standby.check()  # nobody understandable: stays aside
standby.CLOUD = True; assert not standby.is_on() and not standby.check(); standby.CLOUD = False  # the cloud server itself never does
os.environ["NOVA_STANDBY"] = "0"; assert not standby.is_on() and not standby.check(); del os.environ["NOVA_STANDBY"]
ans["body"] = {"status": "ok", "version": "153", "cloud": False}; assert not standby.check() and not standby.MARK.exists()  # the address leads to an ordinary copy
ans["body"] = {"status": "standby", "version": "153"}; assert standby.probe() is None

# the server in standby: only health and the link, no scheduler
from fastapi.testclient import TestClient
from backend import main, scheduler
started = []; keep = scheduler.start; scheduler.start = lambda: started.append(1)
ans["body"] = {"status": "ok", "version": "153", "cloud": True}
standby.watch = lambda active: None
with TestClient(main.app) as c:
    assert c.get("/api/health").json() == {"status": "standby", "version": config.APP_VERSION}
    r = c.get("/crm/"); assert r.status_code == 503 and "облачном" in r.text
    assert c.post("/api/inbox/hook", json={}).status_code == 503 and not started
standby.MARK.unlink(); ans["body"] = {"status": "ok", "cloud": False}; main.app.state.standby = False
assert main.health()["cloud"] is False
scheduler.start = keep
print("standby OK")

# ---- watchdog
sent = []; alerts.broadcast = lambda kind, text, **k: sent.append(text)
watchdog.HEARTBEAT_PATH = TMP / "hb.txt"
T = datetime(2026, 12, 20, 22, 0)
beat = lambda t: watchdog.HEARTBEAT_PATH.write_text(f"{t.isoformat(timespec='seconds')} polling=ok\n")
def fresh(): watchdog._state.update(alerted=False, bot_down_since=None, last_check=None, grace_until=None, revived=None); sent.clear()
run = lambda a, b: [watchdog.check_bot(T + timedelta(minutes=m)) for m in range(a, b)]
fresh(); beat(T); run(0, 2); beat(T + timedelta(minutes=2))
run(125, 127); beat(T + timedelta(minutes=127)); run(127, 130); assert not sent, sent   # both slept for 2 hours: silence
fresh(); beat(T); run(0, 10); assert len(sent) == 1 and "restart_all.bat" in sent[0]    # the bot alone is dead: one alert
beat(T + timedelta(minutes=10)); run(10, 12); assert len(sent) == 2 and sent[1].startswith("🟢")
kills = []; standby.CLOUD = True; watchdog.revive = lambda: kills.append(1)
fresh(); beat(T); run(0, 6); beat(T + timedelta(minutes=6)); run(6, 9); assert kills == [1] and not sent  # cloud: restarted, came back, nobody is bothered
fresh(); kills.clear(); beat(T); run(0, 20); assert kills == [1] and len(sent) == 1 and "restart_all" not in sent[0] and "ничего запускать не нужно" in sent[0]
standby.CLOUD = False
print("watchdog OK")

# ---- one booking, one message
database.init_db()
with database.get_conn() as c: c.execute("DELETE FROM booking_snapshots")
B = lambda i, **k: {"id": i, "apartment_name": "B-004", "begin_date": "2027-03-11", "end_date": "2027-03-12", "amount": 105, "status": "x", "client_name": "Тест Гость", "client_phone": "", **k}
rows = [B(1, client_name="Первый")]; database.all_active_bookings = lambda: rows
sent.clear(); reminders.check_booking_changes(); assert not sent          # baseline
rows = rows + [B(2)]; reminders.check_booking_changes(); assert len(sent) == 1
reminders.check_booking_changes(); assert len(sent) == 1
rows = [rows[0], B(3)]; reminders.check_booking_changes(); assert len(sent) == 1, sent     # re-created under a new number
rows = rows + [B(4, begin_date="2027-04-01", end_date="2027-04-02")]; reminders.check_booking_changes(); assert len(sent) == 2  # the same guest, other dates
def boom(*a, **k): raise RuntimeError("telegram down")
rows = rows + [B(5, client_name="Второй")]; ok = alerts.broadcast; alerts.broadcast = boom
try: reminders.check_booking_changes()
except RuntimeError: pass
alerts.broadcast = ok; n = len(sent); reminders.check_booking_changes(); assert len(sent) == n  # a crash after the claim does not announce twice
print("bookings OK")

# ---- entrypoint: a dead process is started again
src = (Path(__file__).resolve().parents[2] / "deploy/entrypoint.sh").read_text()
fn = src[src.index("keep() {"):src.index("\n}\n", src.index("keep() {")) + 3]
log = TMP / "runs"
p = subprocess.Popen(["sh", "-c", f"set -e\n{fn}\nkeep t{os.getpid()} sh -c 'echo x >> {log}; exit 3' &\nwait"], env={**os.environ, "KEEP_PAUSE": "0.2"}, stdout=subprocess.DEVNULL, start_new_session=True)
time.sleep(1.5); os.killpg(p.pid, 15); p.wait(); assert len(log.read_text().split()) >= 3
assert "keep bot python bot.py" in src and "keep bridge node bridge.mjs" in src and "/data/logs" in src
print("entrypoint OK")

# ---- two copies on one token
import bot
class Conflict(Exception): pass
class Ctx:
    error = Conflict("terminated by other getUpdates")
    class bot:
        async def send_message(self=None, **k): told.append(k["text"])
told = []; Ctx.bot.send_message = staticmethod(lambda **k: _say(k)); config.OWNER_TELEGRAM_IDS = [1]
async def _say(k): told.append(k["text"])
asyncio.run(bot.on_error(None, Ctx)); assert not told
bot._conflict["since"] -= timedelta(minutes=6); asyncio.run(bot.on_error(None, Ctx)); asyncio.run(bot.on_error(None, Ctx))
assert len(told) == 1 and "в двух местах" in told[0]
print("conflict OK\nALL OK")
