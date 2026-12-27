"""v160: deals sort themselves by bookings and conversations; tasks only by people."""
import os, sys
from datetime import date, datetime, timedelta
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))
from fastapi.testclient import TestClient  # noqa: E402
from backend import main  # noqa: E402
from backend import crm, crm_ext, crm_amo, database, deal_sort, inbox, scheduler  # noqa: E402


async def _nothing():
    pass

main._initial_sync, app = _nothing, main.app
scheduler.start = lambda *a, **k: None  # the demo calendar must not replace the bookings of this test

T = date.today()
iso = lambda n: (T + timedelta(days=n)).isoformat()  # noqa: E731
dm = lambda n: (T + timedelta(days=n)).strftime("%d.%m")  # noqa: E731
sent = []

with TestClient(app):
    crm_ext.ensure_flow_stages()
    inbox.send = lambda *a, **k: sent.append(a)
    with database.get_conn() as c:
        for t in ("crm_deals", "crm_deal_chats", "crm_deal_auto", "inbox_chats", "inbox_messages", "bookings", "crm_booking_chats"):
            c.execute(f"DELETE FROM {t}")
        S = {r["name"]: r["id"] for r in c.execute("SELECT id, name FROM crm_stages")}
        pid = c.execute("SELECT pipeline_id FROM crm_stages WHERE id = ?", (S["Новый запрос"],)).fetchone()[0]
        for sid in S.values():  # a message on every stage: sorting must not send a single one
            c.execute("INSERT INTO crm_stage_actions (stage_id, kind, text, days, at_time, sort) VALUES (?, 'message', 'привет', 0, '', 0)", (sid,))

    def book(i, apt, b, e, name="", phone="", amount=100, status="booked", pre=0):
        with database.get_conn() as c:
            cols = {r[1] for r in c.execute("PRAGMA table_info(bookings)")}
            v = dict(id=i, apartment_id=i, apartment_name=apt, begin_date=iso(b), end_date=iso(e), client_name=name, client_phone=phone, amount=amount, status=status, prepayment=pre)
            v = {k: x for k, x in v.items() if k in cols}
            c.execute(f"INSERT INTO bookings ({','.join(v)}) VALUES ({','.join('?' * len(v))})", tuple(v.values()))

    def chat(name, msgs, phone="", ago=0, stage="Новый запрос"):
        """msgs: [(direction, text)] one minute apart, the last one `ago` days back"""
        end = datetime.now() - timedelta(days=ago, minutes=1)
        with database.get_conn() as c:
            cid = c.execute("INSERT INTO inbox_chats (channel, jid, phone, name, last_at, last_dir) VALUES ('wa', ?, ?, ?, ?, 'in')", (f"j{name}{phone}", phone, name, end.isoformat(timespec="seconds"))).lastrowid
            for i, (d, t) in enumerate(msgs):
                c.execute("INSERT INTO inbox_messages (chat_id, wa_id, direction, author, kind, text, at) VALUES (?, ?, ?, ?, 'text', ?, ?)",
                          (cid, f"m{cid}-{i}", d, "Алина" if d == "out" else "", t, (end - timedelta(minutes=len(msgs) - 1 - i)).isoformat(timespec="seconds")))
            did = c.execute("INSERT INTO crm_deals (title, pipeline_id, stage_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", (name, pid, S[stage], crm._now(), crm._now())).lastrowid
            c.execute("INSERT INTO crm_deal_chats (deal_id, chat_id) VALUES (?, ?)", (did, cid))
        return did, cid

    def flush():
        inbox._pin_cache["at"] = 0
        for n in dir(inbox):
            v = getattr(inbox, n)
            if n.endswith("_cache") and isinstance(v, dict) and "at" in v:
                v["at"] = 0

    def st(did):
        with database.get_conn() as c:
            return c.execute("SELECT s.name FROM crm_deals d JOIN crm_stages s ON s.id = d.stage_id WHERE d.id = ?", (did,)).fetchone()[0]

    book(1, "A-066", -1, 3, "Иванов Пётр", "998900000001")
    book(2, "A-067", -9, -5, "Анна Белова", "998900000002")
    book(3, "B-031", 3, 6, "Ким Чен", "998900000003")
    book(4, "B-051", -4, -2, "Без телефона")
    book(5, "A-120", 5, 9, "Марк Полло", "998900000005", pre=100)
    book(6, "A-210", 4, 6, "Отмена О", "998900000006", status="cancelled")
    flush()
    live, _ = chat("Гость один", [("in", "привет")], "998900000001")
    out, outc = chat("Гость два", [("in", "спасибо")], "998900000002", ago=5)
    unpaid, _ = chat("Гость три", [("in", "ждём")], "998900000003")
    titled, _ = chat(f"051кв {dm(-4)}-{dm(-2)}", [("in", "ок")])
    paid, _ = chat("Гость пять", [("in", "ок")], "998900000005")
    canc, _ = chat("Гость шесть", [("in", "сколько стоит?")], "998900000006")
    pay, _ = chat("Счёт", [("in", "цена?"), ("out", "60$ за ночь"), ("in", "давайте"), ("out", "Карта 8600 1234 1234 1234")])
    pick, pickc = chat("Подбор", [("in", "есть на 5.01?"), ("out", "Да, студия 60$ за ночь")])
    new, _ = chat("Новый", [("in", "Здравствуйте, сколько стоит?")])
    quiet, quietc = chat("Тишина", [("in", "цена?"), ("out", "60$ за ночь")], ago=20)
    no, _ = chat("Отказался", [("out", "60$ за ночь"), ("in", "спасибо, уже нашли другой вариант")])
    hand, handc = chat("Рукой", [("in", "привет")], stage="Подбор")
    n = deal_sort.run()
    got = {k: st(v) for k, v in dict(live=live, out=out, unpaid=unpaid, titled=titled, paid=paid, canc=canc, pay=pay, pick=pick, new=new, quiet=quiet, no=no, hand=hand).items()}
    print(n, got)
    assert got == dict(live="Заселён", out="Выехал", unpaid="Ожидает оплаты", titled="Выехал", paid="Забронировано", canc="Новый запрос", pay="Ожидает оплаты",
                       pick="Подбор", new="Новый запрос", quiet="Отказ", no="Отказ", hand="Подбор"), got
    assert "A-066" in deal_sort.why(live) and crm.get_deal(live)["booking_id"] == 1 and crm_amo.deal_full(live)["auto_why"]
    with database.get_conn() as c:  # hundreds of old deals close on their own dates, not all of them today
        closed = {r["id"]: (r["closed_at"] or "")[:10] for r in c.execute("SELECT id, closed_at FROM crm_deals")}
    assert closed[out] == iso(-5) and closed[quiet] == iso(-20) and closed[pick] == "", closed
    assert deal_sort.why(hand) == ""
    assert deal_sort.run() == 0 and crm_ext.booking_flow() == 0, "a second run changes nothing"

    # a person moves a deal: the conversation does not pull it back, a booking does
    with database.get_conn() as c:
        c.execute("UPDATE crm_deals SET stage_id = ? WHERE id = ?", (S["Ожидает оплаты"], new))
    assert deal_sort.run() == 0 and st(new) == "Ожидает оплаты"

    def say(cid, d, t):
        with database.get_conn() as c:
            now = datetime.now().isoformat(timespec="seconds")
            c.execute("INSERT INTO inbox_messages (chat_id, wa_id, direction, author, kind, text, at) VALUES (?, ?, ?, ?, 'text', ?, ?)", (cid, f"x{cid}{d}{t[:9]}", d, "Алина" if d == "out" else "", t, now))
            c.execute("UPDATE inbox_chats SET last_at = ? WHERE id = ?", (now, cid))
    say(quietc, "in", "Добрый день, а на 10.01 свободно?")
    say(outc, "in", "Здравствуйте! Хотим снова, на 10.01 свободно?")
    say(pickc, "out", "Отправляю реквизиты для предоплаты")
    deal_sort.run()
    assert st(quiet) in ("Новый запрос", "Подбор") and st(out) == "Новый запрос" and st(pick) == "Ожидает оплаты", (st(quiet), st(out), st(pick))
    assert crm.get_deal(out)["booking_id"] is None, "the finished stay no longer leads a new request"

    # the guest of the quiet chat books, the stay of the first one ends
    with database.get_conn() as c:
        c.execute("UPDATE inbox_chats SET phone = '998900000009' WHERE id = ?", (quietc,))
        c.execute("UPDATE bookings SET end_date = ? WHERE id = 1", (iso(0),))
    book(9, "A-207", 2, 4, "Новый Гость", "998900000009", pre=100)
    flush()
    deal_sort.run()
    assert st(quiet) == "Забронировано" and st(live) == "Выехал", (st(quiet), st(live))
    assert not sent, "sorting never writes to a guest"

    import time
    for i in range(700):
        chat(f"Много {i}", [("in", "цена?"), ("out", "60$ за ночь")] * 5, ago=i % 40)
    t0 = time.time(); n = deal_sort.run(); t1 = time.time(); deal_sort.run(); print("700 deals:", n, round(t1 - t0, 2), "s, again", round(time.time() - t1, 2), "s")

    crm.set_setting("booking_flow", "0")
    assert deal_sort.run() == 0

    # tasks: nothing but people creates them
    assert crm_ext.FLOW_DEFAULT_ACTIONS == {}
    with database.get_conn() as c:
        assert not c.execute("SELECT 1 FROM crm_stage_actions WHERE kind = 'task'").fetchone()
    assert crm.get_setting("tasks_cleared_v160", "")
print("OK")
