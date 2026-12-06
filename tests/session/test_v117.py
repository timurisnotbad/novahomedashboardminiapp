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
assert r["label"] == "Декабрь 2026" and r["prev"]["label"] == "Ноябрь 2026" and r["yoy"]["label"] == "Декабрь 2025", (r["label"], r["prev"], r["yoy"])
assert c["available"] == 62 and c["occupied"] == 15 and c["paid_nights"] == 5 and c["unpriced_nights"] == 10, c
assert c["revenue"] == 560 and c["adr"] == 112 and c["occupancy"] == 24.2 and c["revpar"] == 9.03, c
assert c["bookings"] == 2 and c["alos"] == 6.5 and c["lead"] == 4 and c["avg_booking"] == 360 and c["repeat_pct"] == 100, c
assert c["apartments"] == 2, c  # SCH-040 is gone, the cancelled stay does not count
y = r["year_ago"]
assert y["available"] == 53 and y["occupied"] == 8 and y["revenue"] == 670 and y["adr"] == 83.75 and y["occupancy"] == 15.1, y
p = r["previous"]
assert p["available"] == 60 and p["occupied"] == 3 and p["revenue"] == 300 and p["adr"] == 100, p
cmp = r["compare"]
assert cmp["revenue"]["d_yoy"] == -16.4 and cmp["revenue"]["d_prev"] == 86.7 and cmp["occupancy"]["d_yoy"] == 9.1 and cmp["occupancy"]["points"], cmp["revenue"]
src = {s["source"]: s for s in c["by_source"]}
assert src["Booking.com"]["occupied"] == 2 and src["Booking.com"]["revenue"] == 200 and src["Прямое"]["revenue"] == 360 and src["Airbnb"]["bookings"] == 1, src
apt = {a["apartment"]: a for a in c["by_apartment"]}
assert apt["A-066"]["occupied"] == 5 and apt["A-066"]["revenue"] == 560 and apt["A-066"]["adr"] == 112 and apt["B-005"]["adr"] is None and "SCH-040" not in apt, apt
assert apt["A-066"]["d_yoy_revenue"] == round(100 * (560 - 270) / 270, 1), apt["A-066"]
assert len(c["by_weekday"]) == 7 and sum(w["occupied"] for w in c["by_weekday"]) == 15
assert [x["bookings"] for x in c["los"]] == [0, 0, 1, 0, 1, 0], c["los"]
assert len(r["series"]) == 13 and r["series"][-1]["current"] and r["series"][-1]["revenue"] == 560 and r["series"][-1]["yoy"]["revenue"] == 670
# block filter and one apartment
assert stats.report("month", "2026-12-06", flt="B")["current"]["revenue"] == 0
assert stats.report("month", "2026-12-06", flt="A-066")["current"]["available"] == 31
# week: Monday 30 Nov – Sunday 6 Dec, year ago = the same weekdays 52 weeks back
w = stats.report("week", "2026-12-06")
assert w["from"] == "2026-11-30" and w["to"] == "2026-12-06" and w["yoy"]["from"] == "2025-12-01" and w["prev"]["from"] == "2026-11-23", w["yoy"]
assert w["current"]["occupied"] == 3 + 2 + 6, w["current"]  # A-066: 30 Nov, 1, 2 Dec + 5, 6 Dec; B-005: 1–6 Dec
# custom range and quarter
q = stats.report("custom", "", "2026-12-01", "2026-12-10")
assert q["current"]["days"] == 10 and q["prev"]["from"] == "2026-11-21"
assert stats.report("quarter", "2026-12-06")["label"] == "4 квартал 2026"
assert stats.report("year", "2026-12-06")["prev"]["label"] == "2025"
# Excel
from openpyxl import load_workbook
wb = load_workbook(io.BytesIO(stats.export_xlsx("month", "2026-12-06")))
assert wb.sheetnames[:5] == ["Сводка", "По квартирам", "По каналам", "По дням недели", "По месяцам"], wb.sheetnames
assert "Брони периода" in wb.sheetnames and "По неделям" in wb.sheetnames
ws = wb["Сводка"]
vals = {ws.cell(row=i, column=1).value: ws.cell(row=i, column=2).value for i in range(5, 17)}
assert vals["Выручка, $"] == 560 and vals["ADR (средняя цена ночи), $"] == 112, vals
mon = wb["По месяцам"]
dec = [row for row in mon.iter_rows(values_only=True) if row[0] == "Декабрь 2026"][0]
assert dec[4] == 560 and dec[10] == -16.4, dec
br = [row[0] for row in wb["Брони периода"].iter_rows(min_row=2, values_only=True)]
assert sorted(br) == [1, 2, 3], br  # stays touching December, without the cancelled one
print("v117 stats tests OK")
