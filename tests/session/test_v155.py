"""v155: the weekly game — one mark, a fresh start on Monday, a winner, one goal, waiting before the shift is the team's."""
import os, sys, tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ.setdefault("DB_PATH", str(Path(tempfile.mkdtemp()) / "t.db"))
from backend import analytics as an, chat_review, crm, database, inbox
database.init_db(); crm.init_db(); inbox.init_db()
MON = date(2026, 3, 2); assert MON.weekday() == 0
an.NOW = datetime(2026, 3, 5, 20, 0)   # Thursday evening
REV = []; chat_review.history = lambda n=9: REV
with database.get_conn() as c:
    c.execute("DELETE FROM inbox_messages"); c.execute("DELETE FROM inbox_chats")
n = 0
def talk(day, hm, wait, who):  # a new guest asks at hm of `day` (0 = this Monday) and gets the answer after `wait` minutes
    global n; n += 1
    t = datetime.combine(MON + timedelta(days=day), datetime.strptime(hm, "%H:%M").time())
    with database.get_conn() as c:
        c.execute("INSERT INTO inbox_chats (id, channel, jid, name, unread) VALUES (?, 'wa', ?, ?, 0)", (n, f"t{n}", f"Гость {n}"))
        for d, a, at in [("in", "", t)] + ([("out", who, t + timedelta(minutes=wait))] if who else []):
            c.execute("INSERT INTO inbox_messages (chat_id, wa_id, direction, author, kind, text, at, rev) VALUES (?, ?, ?, ?, 'text', 'x', ?, 1)", (n, f"{n}{d}", d, a, at.isoformat()))
G = lambda: an.game(); row = lambda g, w: next(r for r in g["league"] if r["name"] == w)

# an empty week: no mark, no winner, the first goal is gold
g = G(); assert g["league"] == [] and g["team"]["points"] is None and g["goal"]["name"] == "Золото" and not g["last"]["winners"]
assert (g["from"], g["to"]) == ("2026-03-02", "2026-03-08")

# last week: Аня 5 of 5 fast, Боря 3 of 5 → 80 for the team
for i in range(5): talk(-5, f"1{i}:00", 5, "Аня"); talk(-4, f"1{i}:00", 5 if i < 3 else 40, "Боря")
g = G(); assert g["league"] == [] and g["last"] == {"points": 80, "winners": ["Аня"], "best": 100}, g["last"]
assert g["goal"]["name"] == "Платина" and g["goal"]["target"] == 85 and not g["goal"]["done"]   # 80 = gold → next is platinum

# this week starts from zero; four answers are too few for a mark
for i in range(4): talk(0, f"1{i}:00", 5, "Боря")
g = G(); assert row(g, "Боря")["points"] is None and g["team"]["points"] is None and row(g, "Боря")["place"] is None
talk(0, "14:00", 30, "Боря")   # was writing at 13:05 → on shift → slow, his own
g = G(); assert row(g, "Боря")["points"] == 80 and row(g, "Боря")["place"] == 1 and g["team"]["points"] == 80
talk(0, "23:30", 300, "Боря"); assert row(G(), "Боря")["points"] == 80   # night does not count

# Вера comes at 12:00 to four guests waiting since 9:30 and clears them in 10 minutes: the team's wait, not hers
for i in range(4): talk(1, f"09:3{i}", 150 - i + 3 * i, "Вера")
for i in range(5): talk(1, f"12:{20 + i}", 4, "Вера")
g = G(); v = row(g, "Вера"); assert v["points"] == 100 and v["spared"] == 4 and v["answers"] == 9, v
assert g["team"]["speed"] == round(9 * 100 / 14), g["team"]
talk(1, "11:00", 100, "Вера"); assert row(G(), "Вера")["points"] == 83   # … but a guest left for 40 minutes of her shift is hers
q = an._questions(MON, MON + timedelta(days=6)); assert all(x["own"] <= x["minutes"] for x in q if x["minutes"] is not None)

# quality = the review's marks; a review of an older month or of the coming week is not mixed in
rep = lambda to, a: {"period_to": to, "report": {"scores": dict(politeness=a, clean=a, sales=a, clarity=a), "managers": [dict(name="Боря", politeness=a, clean=a, sales=a)]}}
REV[:] = [rep("2026-01-20", 1)]; assert G()["team"]["quality"] is None
REV[:] = [rep("2026-03-05", 10), rep("2026-03-02", 6), rep("2026-01-20", 1)]
g = G(); assert row(g, "Боря")["quality"] == 100 and row(g, "Боря")["points"] == 90 and row(g, "Вера")["quality"] is None
assert g["last"]["points"] == 70, g["last"]       # last week: speed 80, its own review 60
assert g["team"]["quality"] == 100 and g["goal"]["done"] is (g["team"]["points"] >= 85)
# nobody answered: slow for the team, nobody's place moves
a = G()["team"]["speed"]; talk(2, "10:00", 0, ""); assert G()["team"]["speed"] < a and len(G()["league"]) == 2
# a tie → both are winners; the assistant and the phone are not players
for i in range(6): talk(-3, f"1{i}:00", 1, "ИИ-ассистент"); talk(-3, f"1{i}:30", 1, "Телефон"); talk(-2, f"1{i}:00", 2, "Вера")
REV.clear(); assert sorted(G()["last"]["winners"]) == ["Аня", "Вера"]
s = an.reply_stats(7); assert len(s["trend"]) == 7 and "league" not in s
print("ALL OK")
