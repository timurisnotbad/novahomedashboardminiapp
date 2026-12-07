"""v117: booking statistics (ADR, occupancy, RevPAR, ALOS, lead time, repeat guests) with the previous period and a year ago; Excel export."""
import io
import sys
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from datetime import date

from backend import database, crm, stats

database.init_db(); crm.init_db()
stats.TODAY = date(2026, 12, 6)
with database.get_conn() as conn:
    conn.execute("DELETE FROM bookings")
    rows = [
        # id, apt, begin, end, amount, source, phone, created_at, status
        (1, "A-066", "2026-11-28", "2026-12-03", 500, 2, "+998 90 111 22 33", "2026-11-01", "paid"),
        (2, "A-066", "2026-12-05", "2026-12-08", 360, None, "998901112233", "2026-12-01", "paid"),
        (3, "B-005", "2026-12-01", "2026-12-11", 0, 3, "", None, "booked"),
        (4, "B-005", "2025-12-10", "2025-12-15", 400, 2, "", "2025-11-20", "paid"),
        (5, "A-066", "2025-12-01", "2025-12-04", 270, 2, "998901112233", "2025-11-25", "paid"),
        (6, "A-066", "2026-12-20", "2026-12-22", 999, 2, "", "2026-12-01", "cancelled"),
        (7, "SCH-040", "2025-01-01", "2025-01-05", 300, 2, "", None, "paid"),  # a unit that is gone
    ]
    for bid, apt, b0, b1, amt, src, ph, created, st in rows:
        n = (date.fromisoformat(b1) - date.fromisoformat(b0)).days
        conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, days_count, amount, source_id, client_phone, "
                     "created_at, first_seen, is_delete) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2025-01-01', 0)", (bid, apt, b0, b1, st, n, amt, src, ph, created))

r = stats.report("month", "2026-12-06")
c = r["current"]
# v123: a running month counts only nights up to and including today (1–6 Dec), compared with the same days before
assert r["label"] == "Декабрь 2026" and r["to"] == "2026-12-06" and r["prev"]["label"] == "1–6 ноя 2026" and r["yoy"]["label"] == "1–6 дек 2025", (r["label"], r["prev"], r["yoy"])
assert c["available"] == 12 and c["occupied"] == 10 and c["paid_nights"] == 4 and c["unpriced_nights"] == 6, c
assert c["revenue"] == 440 and c["adr"] == 110 and c["occupancy"] == 83.3 and c["revpar"] == 36.67, c
assert c["bookings"] == 2 and c["apartments"] == 2, c  # SCH-040 is gone, the cancelled stay does not count
y = r["year_ago"]
assert y["available"] == 6 and y["occupied"] == 3 and y["revenue"] == 270 and y["adr"] == 90 and y["occupancy"] == 50, y
p = r["previous"]
assert p["available"] == 12 and p["occupied"] == 0 and p["revenue"] == 0, p
assert r["booked_ahead"] == {"revenue": 120, "occupied": 5, "available": 50, "occupancy": 10.0}, r["booked_ahead"]  # 7 Dec of booking 2 + B-005 7–10 Dec
cmp = r["compare"]
assert cmp["revenue"]["d_yoy"] == 63.0, cmp["revenue"]
src = {s["source"]: s for s in c["by_source"]}
assert src["Booking.com"]["occupied"] == 2 and src["Booking.com"]["revenue"] == 200 and src["Прямое"]["revenue"] == 240 and src["Airbnb"]["bookings"] == 1, src
apt = {a["apartment"]: a for a in c["by_apartment"]}
assert apt["A-066"]["occupied"] == 4 and apt["A-066"]["revenue"] == 440 and apt["A-066"]["adr"] == 110 and apt["B-005"]["adr"] is None and "SCH-040" not in apt, apt
assert len(c["by_weekday"]) == 7 and sum(w["occupied"] for w in c["by_weekday"]) == 10
assert len(r["series"]) == 13 and r["series"][-1]["current"] and r["series"][-1]["revenue"] == 440 and r["series"][-1]["yoy"]["revenue"] == 270
h = stats.home_numbers()
assert h["revenue"] == 440 and h["month_days"] == 6 and h["revenue_base"] == "к 1–6 дек 2025", h
# «Ожидаемая выручка»: December = fact 440 + booked 120 (7 Dec of booking 2) = 560; B-005's 10 nights have no price
ex3 = r["expected"]
assert [x["month"] for x in ex3] == ["2026-12", "2027-01", "2027-02"] and ex3[0]["current"] and not ex3[1]["current"], ex3
assert ex3[0]["fact"] == 440 and ex3[0]["booked"] == 120 and ex3[0]["expected"] == 560 and ex3[0]["unpriced"] == 10 and ex3[0]["last_year"] == 670 and ex3[0]["days_done"] == 6, ex3[0]
assert ex3[1]["expected"] == 0 and ex3[1]["fact"] == 0 and ex3[1]["days_done"] == 0, ex3[1]
assert h["expected"][0]["expected"] == 560
# a finished month is counted whole
n = stats.report("month", "2026-11-15")
assert not n["partial"] and n["to"] == "2026-11-30" and n["current"]["revenue"] == 300 and n["booked_ahead"] is None, n["current"]["revenue"]
# owner's example: 10 days of the month passed, the apartment was occupied 8 of them at $10 a night → $80
stats.TODAY = date(2026, 12, 10)
with database.get_conn() as conn:
    conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, days_count, amount, source_id, created_at, first_seen, is_delete) "
                 "VALUES (50, 1, 'A-207', '2026-12-03', '2026-12-25', 'paid', 22, 220, 2, '2026-11-01', '2025-01-01', 0)")
    conn.execute("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, days_count, amount, source_id, created_at, first_seen, is_delete) "
                 "VALUES (51, 1, 'A-207', '2026-10-01', '2026-10-03', 'paid', 2, 20, 2, '2026-09-01', '2025-01-01', 0)")  # the unit existed before December
ex = stats.report("month", "2026-12-10", flt="A-207")["current"]
assert ex["available"] == 10 and ex["occupied"] == 8 and ex["revenue"] == 80 and ex["occupancy"] == 80, ex
with database.get_conn() as conn:
    conn.execute("DELETE FROM bookings WHERE id IN (50, 51)")
stats.TODAY = date(2026, 12, 6)
# block filter and one apartment
assert stats.report("month", "2026-12-06", flt="B")["current"]["revenue"] == 0
assert stats.report("month", "2026-12-06", flt="A-066")["current"]["available"] == 6
# week: Monday 30 Nov – Sunday 6 Dec, year ago = the same weekdays 52 weeks back
w = stats.report("week", "2026-12-06")
assert w["from"] == "2026-11-30" and w["to"] == "2026-12-06" and w["yoy"]["from"] == "2025-12-01" and w["prev"]["from"] == "2026-11-23", w["yoy"]
assert w["current"]["occupied"] == 3 + 2 + 6, w["current"]  # A-066: 30 Nov, 1, 2 Dec + 5, 6 Dec; B-005: 1–6 Dec
# custom range and quarter
q = stats.report("custom", "", "2026-11-01", "2026-11-10")
assert q["current"]["days"] == 10 and q["prev"]["from"] == "2026-10-22"
assert stats.report("quarter", "2026-12-06")["label"] == "4 квартал 2026"
yr = stats.report("year", "2026-12-06")
assert yr["label"] == "2026" and yr["prev"]["label"] == "1 янв – 6 дек 2025", yr["prev"]  # the running year against the same days of 2025
assert stats.report("year", "2025-06-01")["prev"]["label"] == "2024"
# Excel
from openpyxl import load_workbook
wb = load_workbook(io.BytesIO(stats.export_xlsx("month", "2026-12-06")))
assert wb.sheetnames[:5] == ["Сводка", "По квартирам", "По каналам", "По дням недели", "По месяцам"], wb.sheetnames
assert "Брони периода" in wb.sheetnames and "По неделям" in wb.sheetnames
ws = wb["Сводка"]
vals = {ws.cell(row=i, column=1).value: ws.cell(row=i, column=2).value for i in range(5, 17)}
assert vals["Выручка, $"] == 440 and vals["ADR (средняя цена ночи), $"] == 110, vals
mon = wb["По месяцам"]
dec = [row for row in mon.iter_rows(values_only=True) if row[0] == "Декабрь 2026"][0]
assert dec[4] == 440 and dec[10] == 63 and dec[-1].startswith("идёт сейчас"), dec
br = [row[0] for row in wb["Брони периода"].iter_rows(min_row=2, values_only=True)]
assert sorted(br) == [1, 2, 3], br  # stays touching December, without the cancelled one
print("v117 stats tests OK")
