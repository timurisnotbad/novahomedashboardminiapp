"""v144: site bookings → RC guest fields (name, phone, e-mail) instead of one note."""
import json
import os
import sys
from datetime import date, timedelta

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
from fastapi.testclient import TestClient  # noqa: E402

from backend import config, database, rc_push, rc_sync, site_bookings  # noqa: E402
from backend.main import app  # noqa: E402

NOTE = "Бронь с сайта novahome.uz · NHU2IWVT\nГость: Иван Петров\nТелефон: +998 90 123-45-67 (Telegram)\nEmail: ivan@example.com\nГостей: 2"

p = site_bookings.parse(NOTE)
assert p["name"] == "Иван Петров" and p["phone"] == "998901234567" and p["email"] == "ivan@example.com", p
assert p["app"] == "Telegram" and p["rest"] == ["Бронь с сайта novahome.uz · NHU2IWVT", "Гостей: 2"], p
assert site_bookings.parse("Гость: Иван\nТелефон: +998901234567") is None
p2 = site_bookings.parse("Бронь с сайта novahome.uz · X\r\nГость: A B\r\nТелефон: @ivan (Telegram)\r\nEmail: нет")
assert p2["phone"] == "" and "Телефон: @ivan (Telegram)" in p2["rest"] and "Email: нет" in p2["rest"], p2

ch = site_bookings.plan({"short_notes": NOTE, "client_name": "", "client_phone": "", "client_email": None})
assert ch["guest"] == "Иван Петров" and ch["phone"] == "998901234567" and ch["email"] == "ivan@example.com", ch
assert ch["notes"] == "Бронь с сайта novahome.uz · NHU2IWVT\nСвязь: Telegram\nГостей: 2", ch["notes"]
# name already in RC: name not overwritten, line dropped from the note anyway (RC has it)
ch = site_bookings.plan({"short_notes": NOTE, "client_name": "Ivan P", "client_phone": "+998901234567", "client_email": "ivan@example.com"})
assert ch == {}, ch
ch = site_bookings.plan({"short_notes": "Бронь с сайта novahome.uz · Q\nГость: Анна", "client_name": "+998 90", "client_phone": "", "client_email": ""})
assert ch == {"guest": "Анна", "notes": "Бронь с сайта novahome.uz · Q"}, ch

with TestClient(app):
    pass

today = date.today()
with database.get_conn() as conn:
    conn.execute("DELETE FROM site_rc_fill")
    rows = [
        (990001, today + timedelta(days=3), NOTE, "", ""),
        (990002, today + timedelta(days=5), "Позвонить. На сайте видел цену", "", ""),  # not a site booking
        (990003, today - timedelta(days=200), NOTE, "", ""),  # too old
        (990004, today + timedelta(days=8), "Бронь с сайта novahome.uz · Z\nГость: Bad Phone\nТелефон: 12 (WhatsApp)", "", ""),
    ]
    for bid, d, note, name, phone in rows:
        conn.execute("DELETE FROM bookings WHERE id = ?", (bid,))
        conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, amount, client_name, client_phone, short_notes, is_delete) "
                     "VALUES (?, 77, 'NEST A-459', ?, ?, 'booked', 210, ?, ?, ?, 0)",
                     (bid, d.isoformat(), (d + timedelta(days=2)).isoformat(), name, phone, note))

# fake RealtyCalendar: accepts the PUT and echoes the client back on the re-read
sent = []
config.DEMO_MODE = False
rc_sync.fetch_raw_event = lambda bid: {"id": bid, "apartment_id": 77, "status": "booked", "amount": 210, "short_notes": "x",
                                       "client": {"fio": "", "phone": "", "email": ""}}


class R:
    status_code = 200
    text = "{}"

    def json(self):
        return {}


def fake_put(url, json=None, headers=None, timeout=None):
    sent.append((url, json))
    ev = json["event_calendar"]
    with database.get_conn() as conn:
        conn.execute("UPDATE bookings SET client_name = ?, client_phone = ?, client_email = ?, short_notes = ? WHERE id = ?",
                     (ev["client"]["fio"], ev["client"]["phone"], ev["client"].get("email"), ev["notes"], int(url.rsplit("/", 1)[1])))
    return R()


rc_push.requests.put = fake_put
rc_sync.refresh_booking = lambda bid: None
from backend import crm  # noqa: E402
crm._settings_cache["at"] = 0  # noqa: SLF001

res = site_bookings.run()
assert res["ok"] == 2 and res["errors"] == 0, res
ids = sorted(int(u.rsplit("/", 1)[1]) for u, _ in sent)
assert ids == [990001, 990004], ids
body = dict((int(u.rsplit("/", 1)[1]), b) for u, b in sent)[990001]
c = body["event_calendar"]["client"]
assert c["fio"] == "Иван Петров" and c["phone"] == "+998901234567" and c["email"] == "ivan@example.com", c
assert body["send_confirm_email"] is False
assert body["event_calendar"]["notes"] == "Бронь с сайта novahome.uz · NHU2IWVT\nСвязь: Telegram\nГостей: 2"
b4 = dict((int(u.rsplit("/", 1)[1]), b) for u, b in sent)[990004]["event_calendar"]
assert b4["client"]["fio"] == "Bad Phone" and b4["client"]["phone"] == "" and "Телефон: 12 (WhatsApp)" in b4["notes"], b4

# second run: nothing more to do
sent.clear()
assert site_bookings.run()["ok"] == 0 and not sent
st = {r["booking_id"]: r["status"] for r in site_bookings.recent()}
assert st[990001] == "ok" and 990002 not in st and 990003 not in st, st

# switch off
crm.set_setting("site_fill_rc", "0")
crm._settings_cache["at"] = 0  # noqa: SLF001
with database.get_conn() as conn:
    conn.execute("DELETE FROM site_rc_fill")
assert site_bookings.run()["ok"] == 0 and not sent
print("OK v144 site bookings")
