"""v140: a кружок without a number is never lost — kept in cleaning_reports, reminded once, attached by a late
«103» (also after a restart, dated by the кружок), «103» written just before the кружок counts; the CRM shows
кружки without a number and fixes cleanings by hand (assign, «Убрано», another apartment, delete)."""
import asyncio, datetime, sys, types
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from backend import config, crm, database, inbox, staff_report
import bot
database.init_db(); crm.init_db(); inbox.init_db()
config.NOTIFY_CHAT_IDS = []
bot._register = lambda u: True
async def yes(*a, **k): return True
async def nothing(*a, **k): return None
bot._in_cleaning_topic = yes; bot._observe_topic = nothing
bot._apartment_names = lambda: ["A-207", "B-103", "B-110"]
with database.get_conn() as c:
    for t in ("cleaning_sessions", "cleaning_reports", "cleaning_status"):
        c.execute(f"DELETE FROM {t}")

class Obj(types.SimpleNamespace): pass
sent, reacts, jobs = [], [], []
class Msg(Obj):
    async def reply_text(self, text, **kw): sent.append(text)
class Bot(Obj):
    async def set_message_reaction(self, chat_id, message_id, reaction): reacts.append(reaction)
    async def send_message(self, **kw): sent.append(kw)
class JQ:
    def run_once(self, cb, when, data=None): jobs.append((cb, when, data))
ctx = Obj(bot=Bot(), user_data={}, job_queue=JQ())
user = Obj(id=902, full_name="Дурдона", first_name="Дурдона", username=None)
def kr(mid, caption=None): return Msg(message_id=mid, chat_id=-1001, chat=Obj(type="supergroup"), caption=caption, media_group_id=None,
                                      video_note=Obj(file_id=f"f{mid}"), photo=None, video=None, document=None,
                                      message_thread_id=None, is_topic_message=False)
def tx(mid, text): return Msg(message_id=mid, chat_id=-1001, chat=Obj(type="supergroup"), text=text, message_thread_id=None, is_topic_message=False)
def sessions():
    with database.get_conn() as c:
        return [dict(r) for r in c.execute("SELECT * FROM cleaning_sessions ORDER BY id").fetchall()]

# 1) кружок without a number: kept in the database, one reminder scheduled in 10 minutes
asyncio.run(bot.on_media(Obj(effective_message=kr(1), effective_user=user), ctx))
orph = database.unnumbered_reports("2000-01-01")
assert len(orph) == 1 and orph[0]["file_id"] == "f1" and orph[0]["staff_id"] == 902 and orph[0]["msg_id"] == 1, orph
assert len(jobs) == 1 and jobs[0][1] == 600 and reacts == ["✅"], (jobs, reacts)
# the reminder answers the кружок once while it still waits
cb, _, data = jobs[0]
asyncio.run(cb(Obj(job=Obj(data=data), bot=ctx.bot)))
assert sent and sent[-1]["reply_to_message_id"] == 1 and "Какая это квартира" in sent[-1]["text"], sent
# 2) the bot restarted: memory is gone, «103» 40 minutes later still attaches the кружок, dated by the кружок
bot._pending_media.clear()
with database.get_conn() as c:
    old = (datetime.datetime.now() - datetime.timedelta(minutes=40)).isoformat(timespec="seconds")
    c.execute("UPDATE cleaning_reports SET at = ?", (old,))
asyncio.run(bot.on_text_report(Obj(effective_message=tx(2, "103"), effective_user=user), ctx))
ss = sessions()
assert len(ss) == 1 and ss[0]["apartment"] == "B-103" and ss[0]["finished_at"] == old, ss
assert not database.unnumbered_reports("2000-01-01"), "the кружок got its number"
# a long sentence about an apartment is conversation, not a number for old кружки
asyncio.run(bot.on_media(Obj(effective_message=kr(3), effective_user=user), ctx))
bot._pending_media.clear()
asyncio.run(bot.on_text_report(Obj(effective_message=tx(4, "в 110 гости просят ещё два полотенца"), effective_user=user), ctx))
assert len(sessions()) == 1 and len(database.unnumbered_reports("2000-01-01")) == 1
# 3) «110» written just before the кружок (group): the кружок is that apartment's report
asyncio.run(bot.on_text_report(Obj(effective_message=tx(5, "110"), effective_user=user), ctx))
# (the waiting кружок 3 takes this number first)
assert [s["apartment"] for s in sessions()] == ["B-103", "B-110"] and not database.unnumbered_reports("2000-01-01")
bot._pending_media.clear(); bot._pending_apt.clear()
asyncio.run(bot.on_text_report(Obj(effective_message=tx(6, "A-207"), effective_user=user), ctx))
assert bot._pending_apt[902][:2] == ("A-207", "finish"), bot._pending_apt
asyncio.run(bot.on_media(Obj(effective_message=kr(7), effective_user=user), ctx))
assert [s["apartment"] for s in sessions()] == ["B-103", "B-110", "A-207"], sessions()
assert not database.unnumbered_reports("2000-01-01")

# 4) CRM: unnumbered кружки per day, assign / dismiss, «Убрано», another apartment, delete
today = datetime.date.today()
staff_report.TODAY = today
rid = database.log_cleaning_report(f"{today}T13:40:00", None, 902, "Дурдона", None, 1, "ждёт номер", "video_note", "f9", -1001, 9, 0)
rid2 = database.log_cleaning_report(f"{today}T14:10:00", None, 902, "Дурдона", None, 1, "ждёт номер", "video_note", "f10", -1001, 10, 0)
r = staff_report.cleaning_days(f"{today:%Y-%m}-01", f"{today}")
day = next(x for x in r["days"] if x["date"] == str(today))
assert [u["id"] for u in day["unnumbered"]] == [rid, rid2] and r["totals"]["unnumbered"] == 2, day
for em in ("t140a@novahome.uz",):
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_users WHERE email = ?", (em,))
crm.create_user("Тест Админ", "t140a@novahome.uz", "pass-12345", "admin")
from fastapi.testclient import TestClient
from backend.main import app
with TestClient(app) as cl:
    assert cl.post(f"/api/crm/staff/reports/{rid}", json={"apartment": "A-207"}).status_code == 401
    cl.post("/api/crm/login", json={"email": "t140a@novahome.uz", "password": "pass-12345"})
    d = cl.get("/api/crm/staff/days").json()
    assert d["totals"]["unnumbered"] == 2 and "apartments" in d
    # A-207 already counted today → the кружок just joins it, no second cleaning
    n0 = len(sessions())
    assert cl.post(f"/api/crm/staff/reports/{rid}", json={"apartment": "A-207"}).json()["success"]
    assert len(sessions()) == n0
    assert cl.post(f"/api/crm/staff/reports/{rid}", json={"apartment": "A-207"}).status_code == 409
    assert cl.post(f"/api/crm/staff/reports/{rid2}", json={"dismiss": True}).json()["success"]
    assert cl.get("/api/crm/staff/days").json()["totals"]["unnumbered"] == 0
    sid = cl.post("/api/crm/staff/cleanings", json={"apartment": "B-103", "date": str(today - datetime.timedelta(days=1)), "staff": "Дурдона"}).json()["id"]
    s = database.get_session(sid)
    assert s["apartment"] == "B-103" and s["no_before"] == 1 and s["finished_at"].endswith("T12:00:00") and s["staff_name"] == "Дурдона", s
    assert cl.post("/api/crm/staff/cleanings", json={"apartment": "B-103", "date": "вчера"}).status_code == 400
    assert cl.patch(f"/api/crm/staff/cleanings/{sid}", json={"apartment": "B-110"}).json()["success"]
    assert database.get_session(sid)["apartment"] == "B-110"
    assert cl.delete(f"/api/crm/staff/cleanings/{sid}").json()["success"] and database.get_session(sid) is None
    assert cl.delete(f"/api/crm/staff/cleanings/{sid}").status_code == 404
    assert cl.get(f"/api/crm/staff/reports/{rid}/media").status_code == 404  # no bot token here
print("v140 tests OK")
