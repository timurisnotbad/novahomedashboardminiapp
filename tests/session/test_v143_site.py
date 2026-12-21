"""v143: website prices — public feed from rc_rates + bookings (off by default, ticks, titles, markup, taken nights,
stale copies ignored, min stay), quote rule, CRM settings (admin only), public endpoint without login, widget served."""
import json, sys
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from datetime import date, timedelta
from backend import crm, database, site_prices

database.init_db(); crm.init_db()
T0 = date(2027, 3, 1)
site_prices.TODAY = T0
D = lambda n: (T0 + timedelta(days=n)).isoformat()
with database.get_conn() as c:
    c.execute("DELETE FROM rc_rates")
    c.execute("DELETE FROM bookings WHERE apartment_name IN ('T-1', 'T-2')")
    for k in ("site_prices_on", "site_markup", "site_book_url", "site_units"):
        c.execute("DELETE FROM crm_settings WHERE key = ?", (k,))
    rows = []
    for i in range(20):
        rows.append((9001, "T-1", D(i), 100 + (10 if i % 7 in (5, 6) else 0), 2 if i == 3 else 1, "2027-03-01 08:00:00"))
        if i != 9:  # T-2 has no price on day 9
            rows.append((9002, "T-2", D(i), 70, 1, "2027-03-01 08:00:00"))
    c.executemany("INSERT INTO rc_rates (apartment_id, apartment_name, day, price, min_nights, updated_at) VALUES (?, ?, ?, ?, ?, ?)", rows)
    c.executemany("INSERT INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, status, is_delete, synced_at, client_name) VALUES (?, ?, ?, ?, ?, 'ok', 0, ?, 'Гость')", [
        (990001, 9001, "T-1", D(5), D(8), "2027-03-01 08:00:00"),      # nights 5, 6, 7 taken
        (990002, 9001, "T-1", D(10), D(12), "2027-02-01 08:00:00"),    # stale copy of a moved stay …
        (990003, 9001, "T-1", D(11), D(13), "2027-03-01 08:00:00"),    # … its fresh version: nights 11, 12
        (990004, 9002, "T-2", D(-2), D(2), "2027-03-01 08:00:00"),     # started earlier: nights 0, 1
    ])
crm.set_setting("rc_apartments", json.dumps(["T-1", "T-2"]))
crm._settings_cache["at"] = 0
site_prices._cache.clear()

assert site_prices.feed() == {"enabled": False}, "off until the owner switches it on"
pv = site_prices.feed(days=20, preview=True)
assert pv["enabled"] and [a["name"] for a in pv["apartments"]] == ["T-1", "T-2"]
t1 = pv["apartments"][0]["days"]
assert t1[0] == [100, 1, 1] and t1[3] == [100, 1, 2] and t1[5] == [110, 0, 1] and t1[8][1] == 1
assert [i for i, x in enumerate(t1) if not x[1]] == [5, 6, 7, 11, 12], "stale copy 10..11 ignored"
t2 = pv["apartments"][1]["days"]
assert t2[0][1] == 0 and t2[1][1] == 0 and t2[2] == [70, 1, 1] and t2[9][0] is None
assert pv["apartments"][0]["from_price"] == 100 and pv["updated"] == "2027-03-01 08:00:00"

# quote: the widget's rule
assert site_prices.quote(pv, "T-1", D(0), D(2)) == {"ok": True, "nights": 2, "total": 200}
assert site_prices.quote(pv, "T-1", D(3), D(4)) == {"ok": False, "why": "min", "min": 2}
assert site_prices.quote(pv, "T-1", D(3), D(5)) == {"ok": True, "nights": 2, "total": 200}, "check-out on a taken day is fine"
assert site_prices.quote(pv, "T-1", D(4), D(6))["why"] == "busy"
assert site_prices.quote(pv, "T-2", D(8), D(10))["why"] == "price"

st = site_prices.save(True, 10, "+998 90 123 45 67", {"T-1": {"show": True, "title": "Студия с видом"}, "T-2": {"show": False, "title": ""}})
assert st["book_url"] == "https://wa.me/998901234567" and st["markup"] == 10
f = site_prices.feed(days=20)
assert [a["name"] for a in f["apartments"]] == ["T-1"] and f["apartments"][0]["title"] == "Студия с видом"
assert f["apartments"][0]["days"][0][0] == 110 and f["apartments"][0]["days"][5][0] == 121 and f["book_url"].startswith("https://wa.me/")
assert site_prices.feed(days=20, apartment="t-1")["apartments"][0]["name"] == "T-1"
assert site_prices.feed(days=20, apartment="T-2")["apartments"] == [], "hidden unit stays hidden"
assert site_prices.feed(start="2020-01-01", days=999)["from"] == D(0) and site_prices.feed(days=999)["days"] == site_prices.MAX_DAYS
assert site_prices.save(True, 500, "novahome.uz/book", {})["markup"] == 100 and site_prices.settings()["book_url"] == "https://novahome.uz/book"
site_prices.save(True, 0, "", {"T-2": {"show": False}})

for em in ("t143a@novahome.uz", "t143m@novahome.uz"):
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_users WHERE email = ?", (em,))
crm.create_user("Тест Админ", "t143a@novahome.uz", "pass-12345", "admin")
crm.create_user("Тест Менеджер", "t143m@novahome.uz", "pass-12345", "manager")
from fastapi.testclient import TestClient
from backend.main import app
with TestClient(app) as cl:
    r = cl.get("/api/public/prices?days=20", headers={"Origin": "https://novahome.uz"})
    assert r.status_code == 200 and r.headers.get("access-control-allow-origin") == "*" and "max-age=300" in r.headers["cache-control"]
    j = r.json(); assert j["enabled"] and [a["name"] for a in j["apartments"]] == ["T-1"] and "client_name" not in r.text and "Гость" not in r.text
    w = cl.get("/widget/prices.js")
    assert w.status_code == 200 and "NovaPrices" in w.text and "javascript" in w.headers["content-type"]
    cl.post("/api/crm/login", json={"email": "t143m@novahome.uz", "password": "pass-12345"})
    assert cl.get("/api/crm/site").status_code == 403 and cl.post("/api/crm/site", json={"on": False}).status_code == 403
    cl.cookies.clear()
    cl.post("/api/crm/login", json={"email": "t143a@novahome.uz", "password": "pass-12345"})
    g = cl.get("/api/crm/site").json()
    assert g["on"] is True and [a["name"] for a in g["apartments"]] == ["T-1", "T-2"] and g["apartments"][1]["show"] is False and "rates" in g
    s2 = cl.post("/api/crm/site", json={"on": False, "markup": -10, "book_url": "", "units": {}}).json()
    assert s2["on"] is False and s2["markup"] == -10
    assert cl.get("/api/public/prices").json() == {"enabled": False}
    pv = cl.get("/api/crm/site/feed?days=20").json()
    assert pv["enabled"] and pv["apartments"][0]["days"][0][0] == 90, "preview works while off, markup applied"
print("OK v143 site prices")
