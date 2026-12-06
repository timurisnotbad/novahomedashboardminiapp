"""v117: a кружок without a number gets a ✅ reaction (👌 if ✅ is refused), no «Принял!» text;
Booking extranet state no longer messages Telegram."""
import asyncio, sys, types
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from backend import config, database, crm, inbox, booking_ext
import bot
database.init_db(); crm.init_db(); inbox.init_db()
bot._register = lambda u: True
async def yes(*a, **k): return True
async def nothing(*a, **k): return None
bot._in_cleaning_topic = yes; bot._observe_topic = nothing

class Obj(types.SimpleNamespace): pass
sent, reacts = [], []
class Msg(Obj):
    async def reply_text(self, text, **kw): sent.append(text)
class Bot(Obj):
    async def set_message_reaction(self, chat_id, message_id, reaction):
        if reaction in self.refuse: raise Exception("Bad Request: REACTION_INVALID")
        reacts.append(reaction)
user = Obj(id=901, full_name="Мафтуна", first_name="Мафтуна", username=None)
def kr(mid): return Msg(message_id=mid, chat_id=-1001, chat=Obj(type="supergroup"), caption=None, media_group_id=None,
                        video_note=Obj(file_id=f"f{mid}"), photo=None, video=None, document=None, message_thread_id=None, is_topic_message=False)

ctx = Obj(bot=Bot(refuse=set()), user_data={})
asyncio.run(bot.on_media(Obj(effective_message=kr(1), effective_user=user), ctx))
assert reacts == ["✅"] and not sent, (reacts, sent)
assert len(bot._pending_media[901]) == 1
# ✅ refused by Telegram: falls back to 👌 and stops trying ✅
ctx = Obj(bot=Bot(refuse={"✅"}), user_data={})
asyncio.run(bot.on_media(Obj(effective_message=kr(2), effective_user=user), ctx))
assert reacts[-1] == "👌" and not sent and bot._WAIT_REACTIONS == ["👌"]
# reactions switched off in the chat: one short instruction instead
bot._WAIT_REACTIONS[:] = ["✅", "👌"]
class NoReact(Bot):
    async def set_message_reaction(self, **k): raise Exception("Bad Request: reactions are disabled")
asyncio.run(bot.on_media(Obj(effective_message=kr(3), effective_user=user), Obj(bot=NoReact(refuse=set()), user_data={})))
assert len(sent) == 1 and "номер квартиры" in sent[0] and "Принял" not in sent[0]

# Booking: «вкладка закрыта» pings never broadcast
calls = []
from backend import alerts
alerts.broadcast = lambda *a, **k: calls.append(a)
config.BOT_TOKEN = "x"
for _ in range(3):
    booking_ext.ping({"session": "notab"})
    booking_ext.ping({"session": "login"})
assert not calls and booking_ext.status()["session"] == "login"
print("v117 bot tests OK")
