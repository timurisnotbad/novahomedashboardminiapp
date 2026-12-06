"""v118: stale copies of moved bookings no longer inflate revenue / ADR / debts / arrivals; cancelled-in-RC rows go;
units removed from RC stop counting; last sync shown in local time; client cards never named after the channel."""
import sys
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from datetime import date, datetime, timedelta, timezone

from backend import config, database, crm, crm_ext, stats, rc_sync, inbox

database.init_db(); crm.init_db(); crm_ext.init_db(); inbox.init_db()
T = date.today()
stats.TODAY = T
now = datetime.now()
fresh, old = now.isoformat(timespec="seconds"), (now - timedelta(days=2)).isoformat(timespec="seconds")
D = lambda n: (T + timedelta(days=n)).isoformat()  # noqa: E731
with database.get_conn() as conn:
    conn.execute("DELETE FROM bookings"); conn.execute("DELETE FROM bookings_cancelled")
    rows = [
        # id, apt, begin, end, amount, debt, prepayment, status, synced
        (1, "A-066", D(-2), D(3), 500, 0, 500, "paid", fresh),          # the real current stay
        (2, "A-066", D(5), D(8), 300, 300, 0, "booked", fresh),          # the real next one, unpaid
        (3, "B-005", D(-1), D(4), 400, 0, 400, "paid", fresh),
    ]
    # seven stale copies of a long stay that was moved / re-created in RC: begin shifted day by day
    for i in range(7):
        rows.append((100 + i, "A-066", D(-50 + i), D(90), 16575 - 145 * i, 116, 16459 - 145 * i, "booked", old))
    rows.append((200, "Z-999", D(-3), D(30), 9000, 9000, 0, "booked", fresh))  # a unit no longer in RC
    for bid, apt, b0, b1, amt, debt, prep, st, syn in rows:
        n = (date.fromisoformat(b1) - date.fromisoformat(b0)).days
        conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, days_count, amount, debt, prepayment, "
                     "created_at, first_seen, synced_at, is_delete) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
                     (bid, apt, b0, b1, st, n, amt, debt, prep, D(-60), D(-60), syn))
    conn.execute("DELETE FROM sync_log")
    conn.execute("INSERT INTO sync_log (synced_at, bookings_count, success) VALUES (?, 10, 1)", (datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),))

config.DEMO_MODE = False
config.APARTMENTS.clear(); config.APARTMENTS.update({11: "A-066", 12: "B-005"})
crm.set_setting("rc_apartments", '["A-066", "B-005"]')

# 1. stats ignore the copies even before the clean-up runs: one booking per night
d = stats.Data()
assert d.copies == 7, d.copies
m = stats.metrics(d, T, T + timedelta(days=1))
assert m["occupied"] == 2 and m["available"] == 2, m  # Z-999 is not in RC any more: not counted
assert abs(m["revenue"] - (500 / 5 + 400 / 5)) < 0.01, m["revenue"]
assert abs(m["adr"] - 90) < 0.01, m["adr"]
home = stats.home_numbers(d)
assert home["available"] == 2, home

# 2. the clean-up archives the copies (not the real stays) and the restore never brings them back
n = database.drop_shadowed()
assert n == 7, n
with database.get_conn() as conn:
    ids = sorted(r[0] for r in conn.execute("SELECT id FROM bookings"))
    reasons = {r[0] for r in conn.execute("SELECT json_extract(data, '$._reason') FROM bookings_cancelled")}
assert ids == [1, 2, 3, 200], ids
assert reasons == {"old copy (newer booking on the same nights)"}, reasons
with database.get_conn() as conn:
    conn.execute("DELETE FROM crm_settings WHERE key = 'cancelled_restored'")
assert database.restore_started_cancelled() == 0
assert database.drop_shadowed() == 0  # nothing more to do; a real overbooking synced together stays

# 3. RC reporting a booking as cancelled / deleted removes it even after check-in
rc_sync.cancelled_seen.add(3)
rc_sync.clean_up()
with database.get_conn() as conn:
    assert conn.execute("SELECT COUNT(*) FROM bookings WHERE id = 3").fetchone()[0] == 0

# 4. debts: only real ones, status «paid» owes nothing, under $1 ignored
with database.get_conn() as conn:
    conn.execute("UPDATE bookings SET prepayment = 499.5, status = 'booked' WHERE id = 1")
deb = crm_ext.debts()
assert [x["id"] for x in deb["items"]] == [2], deb["items"]  # Z-999 is not in RC: no debt shown
with database.get_conn() as conn:
    conn.execute("UPDATE bookings SET status = 'paid' WHERE id = 2")
assert crm_ext.debts()["items"] == []
# chessboard: only units RC lists now, no stale copies
g = crm.bookings_grid(D(-3), 14)
assert g["apartments"] == ["A-066", "B-005"] and all(b["apartment"] != "Z-999" for b in g["bookings"]), g["apartments"]

# 5. last sync is local time (sync_log stores UTC)
ls = datetime.fromisoformat(database.last_sync())
assert abs((ls - datetime.now()).total_seconds()) < 120, (ls, datetime.now())

# 6. a card named after the channel gets the guest's name from the chat
with database.get_conn() as conn:
    cid_chat = conn.execute("INSERT INTO inbox_chats (channel, jid, name, last_at, created_at, rev) VALUES ('bk', 'bk:1', 'Mohammed eisa sakhizada', ?, ?, 1)", (fresh, fresh)).lastrowid
    cid = conn.execute("INSERT INTO crm_clients (name, phone, source, fields, chat_id, created_at, updated_at) VALUES ('Booking.com', '', 'Booking.com', '{}', ?, ?, ?)",
                       (cid_chat, fresh, fresh)).lastrowid
assert crm.get_client(cid)["name"] == "Mohammed eisa sakhizada"
new = crm.ensure_client_for_chat(cid_chat + 1000, "", "Booking.com")
assert crm.get_client(new)["name"] == "Гость"
print("v118 tests OK")
