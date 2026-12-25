"""v145: E-mehmon registration — zone parser, guest link, one-day rule, seats, owners, extension. Fictional people only."""
import io
import os
import sys
from datetime import date, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402
from backend import alerts, config, database, mehmon, services  # noqa: E402
from backend.main import app  # noqa: E402

D = date.today()
day = lambda n: (D + timedelta(days=n)).isoformat()  # noqa: E731


def zone(sur, giv, cc, num, birth, sex, exp):
    c = mehmon._digit
    n, b, e = num.ljust(9, "<"), birth.replace("-", "")[2:], exp.replace("-", "")[2:]
    return [f"P<{cc}{sur}<<{giv}".ljust(44, "<"), f"{n}{c(n)}{cc}{b}{c(b)}{sex}{e}{c(e)}".ljust(44, "<")]


# --- the zone: ICAO specimen, an ID card, a misread digit
m = mehmon.parse_mrz(["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L898902C36UTO7408122F1204159ZE184226B<<<<<10"])
assert (m["surname"], m["given"], m["number"], m["birth"], all(m["ok"].values())) == ("ERIKSSON", "ANNA MARIA", "L898902C3", "1974-08-12", True), m
m = mehmon.parse_mrz(["I<UTOD231458907<<<<<<<<<<<<<<<", "7408122F1204159UTO<<<<<<<<<<<6", "ERIKSSON<<ANNA<MARIA<<<<<<<<<<"])
assert m["number"] == "D23145890" and all(m["ok"].values()), m
assert not mehmon.parse_mrz(["P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", "L898902C46UTO7408122F1204159ZE184226B<<<<<10"])["ok"]["number"]
assert mehmon.parse_mrz(["hello"]) is None and mehmon.parse_mrz(None) is None

raw = dict(is_document=True, surname="Weber", given="Lena", sex="F", birth="1994-03-07", citizenship="D", number="C01X00T47", issued="11.02.2023", issuer="Stadt Bonn",
           expiry="2033-02-10", mrz=zone("WEBER", "LENA", "D<<", "C01X00T47", "1994-03-07", "F", "2033-02-10"))
f, w, ok = mehmon._merge(raw)
assert ok and not w and f["citizenship"] == "DEU" and f["issued"] == "2023-02-11" and f["issuer"] == "DEU", (f, w)
f, w, ok = mehmon._merge({**raw, "number": "C01X00T41"})  # printed number misread: the zone wins
assert f["number"] == "C01X00T47" and not w
f, w, ok = mehmon._merge({**raw, "issued": "", "mrz": []})
assert not ok and set(w) == {"number", "birth", "issued"}, w

calls, sent = [], []
mehmon._ask = lambda jpeg, model: calls.append(model) or dict(raw)
from backend import ai  # noqa: E402
ai.api_key = lambda: "k"
ai.budget_left = lambda: 5
buf = io.BytesIO(); Image.new("RGB", (900, 600), "white").save(buf, "PNG"); PNG = buf.getvalue()
A, B = "T-101", "T-102"
services.current_apartments = lambda: [A, B]


def booking(bid, apt, ci, co, name="Гость"):
    with database.get_conn() as c:
        c.execute("INSERT OR REPLACE INTO bookings (id, apartment_id, apartment_name, begin_date, end_date, client_name, is_delete) VALUES (?,?,?,?,?,?,0)", (bid, int(apt[2:]), apt, ci, co, name))


def person(n, **k):
    return {"surname": "TEST" + "ABCDEFGH"[n], "given": "ANNA", "birth": "1990-01-02", "sex": "F", "citizenship": "KAZ", "number": f"N1000000{n}", "issued": "2020-01-02", **k}


with TestClient(app) as c:
    assert c.get("/api/crm/mehmon").status_code == 401
    assert c.post("/api/crm/login", json={"email": "admin@novahome.uz", "password": "secret123"}).status_code == 200
    booking(90001, A, day(0), day(4)); booking(90002, B, day(-1), day(3)); booking(90003, A, day(2), day(6)); booking(90004, B, day(-9), day(-2))
    item = lambda bid: next(x for x in c.get("/api/crm/mehmon").json()["items"] if x["id"] == bid)  # noqa: E731

    # owners, keys, limits
    r = c.post("/api/crm/mehmon/setup", json={"owners": [{"name": "OWNER ONE", "key_until": day(7)}, {"name": "OWNER TWO"}, {"name": " "}], "apts": {}}).json()
    o1, o2 = [o["id"] for o in r["owners"]]
    r = c.post("/api/crm/mehmon/setup", json={"owners": r["owners"], "apts": {A: {"owner": o1, "limit": 2}, B: {"owner": o2, "limit": 3, "cadastre": "10:09:B"}, "X": {"owner": "zzz", "limit": 99}}}).json()
    assert r["apts"][A]["owner"] == o1 and r["apts"]["X"] == {"owner": "", "cadastre": "", "limit": 0}, r

    # the guest's link: a test mode, off until the owner ticks it
    tok = mehmon.link(90001)["token"]
    assert c.get(f"/api/public/checkin/{tok}").status_code == 404 and c.post("/api/crm/mehmon/90001/invite").status_code == 400
    c.post("/api/crm/mehmon/setup", json={**mehmon.setup(), "guest_link": True})
    assert mehmon.link(90001)["token"] == tok
    u = f"/api/public/checkin/{tok}"
    assert c.get("/api/public/checkin/" + "x" * 22).status_code == 404 and c.get("/g/" + tok).headers["referrer-policy"] == "no-referrer"
    assert c.get("/api/public/checkin/" + mehmon.link(90004)["token"]).status_code == 404, "the link dies with the stay"
    p = c.post(u + "/photo", content=PNG).json()
    assert p["ok"] and p["fields"]["surname"] == "WEBER" and len(calls) == 1, p
    assert c.get(u).json()["guests"] == [], "a draft is not a guest yet"
    v = c.post(u + "/guests", json={**p["fields"], "id": p["id"]}).json()
    assert v["guests"][0]["name"] == "Lena W." and "number" not in v["guests"][0], v
    assert "C01X00T47" not in c.get(u).text, "the link never shows a passport back"
    assert c.post(u + "/guests", json={**p["fields"], "id": p["id"]}).status_code == 404, "a confirmed guest cannot be rewritten through the link"
    assert c.post(u + "/guests", json=dict(p["fields"])).status_code == 400, "same passport twice"
    assert c.post(u + "/photo", content=b"not a photo").status_code == 400
    raw_file = (mehmon._dir() / mehmon.guest(p["id"])["photo"]).read_bytes()
    assert raw_file[:2] != b"\xff\xd8" and c.get(f"/api/crm/mehmon/guests/{p['id']}/photo").content[:2] == b"\xff\xd8", "photo is encrypted on disk"

    # what a guest sends waits for an employee: not in the extension, cannot be closed; after the check the link cannot touch it
    H = {"X-Mehmon-Token": mehmon.token(1)}
    assert item(90001)["stage"] == "check" and not c.get("/api/mehmon-ext/queue", headers=H).json()["guests"]
    assert c.post(f"/api/crm/mehmon/guests/{p['id']}/done", json={}).status_code == 400
    assert c.put(f"/api/crm/mehmon/guests/{p['id']}", json=p["fields"]).json()["status"] == "ready"
    assert c.delete(f"{u}/guests/{p['id']}").status_code == 404 and mehmon.guest(p["id"])
    # an employee's photo needs no second check
    s = c.post("/api/crm/mehmon/90001/photo", content=PNG).json()
    s = c.put(f"/api/crm/mehmon/guests/{s['id']}", json={**s["fields"], "number": "N10000001"}).json()
    assert s["status"] == "ready" and s["has_photo"], s

    # an old picture from the computer: iPhone HEIC and a scanned PDF are read like a photo; rubbish is refused in words
    import pillow_heif
    pillow_heif.register_heif_opener()
    for kind in ("HEIF", "PDF"):
        b = io.BytesIO(); Image.new("RGB", (900, 600), "white").save(b, kind)
        d = c.post("/api/crm/mehmon/90001/photo", content=b.getvalue())
        assert d.status_code == 200 and d.json()["id"], (kind, d.text)
        im = Image.open(io.BytesIO(mehmon.photo(d.json()["id"]))); assert im.format == "JPEG" and im.width > im.height, (kind, im)
        assert c.delete(f"/api/crm/mehmon/guests/{d.json()['id']}").status_code == 200
    for bad in (b"%PDF-1.4 broken", b"hello"):
        d = c.post("/api/crm/mehmon/90001/photo", content=bad); assert d.status_code == 400 and "PDF" in d.text, d.text

    # two readers: the zone found on the server (no AI, look-alike letters repaired) fills the form alone and says why the AI is silent
    from backend import passport_ocr
    d9 = mehmon._digit; z2 = f"L898902C3{d9('L898902C3')}UT0740812{d9('740812')}F300415{d9('300415')}".replace("740812", "74O812").ljust(44, "<")
    z2 = z2.replace("UT0", "DEU")
    rows = ["Date of birth 12 AUG 1974", "16 APR/AVR 2020", "15.04.2030", "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<K<<<<<", z2, "Google Play"]
    assert mehmon.find_mrz(rows) == [rows[3], z2] and mehmon.find_mrz(rows[:4]) == []
    keep = passport_ocr.read, mehmon._ask, ai.api_key
    passport_ocr.read = lambda jpeg: rows
    ai.api_key = lambda: ""
    r = mehmon.read_passport(b"x")
    assert r["ok"] and r["fields"]["surname"] == "ERIKSSON" and r["fields"]["given"] == "ANNA MARIA" and r["fields"]["birth"] == "1974-08-12", r
    assert r["fields"]["issued"] == "2020-04-16" and r["fields"]["issuer"] == "DEU", r
    assert set(r["warn"]) == {"surname", "given"} and "ключ" in r["note"], r  # the names stand only in the zone, nothing confirms them
    ai.api_key = lambda: "k"
    def cut(*_a): raise mehmon._Stopped("cut")
    mehmon._ask = cut
    assert mehmon.read_passport(b"x")["ok"] and "оборвался" in mehmon.read_passport(b"x")["note"]
    rows[:0] = ["Surname ERIKSSON", "Given names ANNA MARIA"]  # printed as well: everything is proved, the AI is not asked
    def never(*_a): raise AssertionError("AI asked")
    mehmon._ask = never; r = mehmon.read_passport(b"x"); assert r["ok"] and not r["warn"] and not r["note"], r
    mehmon._ask = cut
    passport_ocr.read = lambda jpeg: None
    r = mehmon.read_passport(b"x"); assert not r["ok"] and r["error"] == "cut" and r["note"], r
    passport_ocr.read, mehmon._ask, ai.api_key = keep

    # seats: limit 2 on T-101
    assert c.post("/api/crm/mehmon/90001/guests", json=person(2)).status_code == 200
    x = item(90001)
    assert x["stage"] == "ready" and x["people"] == 3 and x["over"] == 1 and [g["over"] for g in x["guests"]] == [False, False, True], x
    # someone registered in an overlapping stay of the same apartment takes a seat too
    g3 = c.post("/api/crm/mehmon/90003/guests", json=person(3)).json()
    c.post(f"/api/crm/mehmon/guests/{g3['id']}/done", json={})
    assert item(90001)["over"] == 2 and item(90001)["taken"] == 1
    c.post(f"/api/crm/mehmon/guests/{g3['id']}/done", json={"undo": True})
    assert item(90001)["over"] == 1

    # no past dates: arrived yesterday → a night is lost, days are counted from today
    g = c.post("/api/crm/mehmon/90002/guests", json=person(4)).json()
    x = item(90002)
    assert x["gap"] == 1 and x["days"] == 3 and item(90001)["days"] == 4 and item(90001)["gap"] == 0 and item(90003)["gap"] == 0, x

    # extension
    assert c.get("/api/mehmon-ext/queue").status_code == 403
    H = {"X-Mehmon-Token": mehmon.token(1)}
    q = c.get("/api/mehmon-ext/queue", headers=H).json()
    rows = {r["id"]: r for r in q["guests"]}
    assert rows[g["id"]]["owner"] == o2 and rows[g["id"]]["cadastre"] == "10:09:B" and rows[g["id"]]["days"] == 3 and rows[g["id"]]["iso2"] == "KZ"
    assert g3["id"] not in rows, "not arrived yet"
    assert c.post("/api/mehmon-ext/cadastre", headers=H, json={"apartment": A, "text": "10:09:A  flat"}).status_code == 200
    assert c.post("/api/mehmon-ext/cadastre", headers=H, json={"apartment": "nope", "text": "x"}).status_code == 400
    c.post("/api/mehmon-ext/login", headers=H, json={"owner": o1, "login": "OWNER ONE X"})
    q = c.get("/api/mehmon-ext/queue", headers=H).json()
    assert next(r for r in q["guests"] if r["apartment"] == A)["cadastre"] == "10:09:A flat" and q["owners"][0]["login"] == "OWNER ONE X"

    # paid: E-mehmon's own dates decide what is covered; an extended booking is reported
    c.post("/api/mehmon-ext/done", headers=H, json={"id": g["id"], "listok": "561", "start": day(0), "days": 3})
    x = item(90002)
    assert x["stage"] == "done" and x["gap"] == 1 and x["reg_until"] == day(3) and not x["short"] and x["guests"][0]["listok"] == "561", x
    booking(90002, B, day(-1), day(5))
    assert item(90002)["short"] is True
    mine = lambda: [r for r in c.get("/api/mehmon-ext/queue", headers=H).json()["guests"] if r["id"] == g["id"]]  # noqa: E731
    assert not mine(), "the old form still runs"
    with database.get_conn() as con:
        con.execute("UPDATE mehmon_guests SET reg_until = ? WHERE id = ?", (day(0), g["id"]))
    assert mine()[0]["renew"] and mine()[0]["since"] == day(0) and mine()[0]["days"] == 5
    c.post("/api/mehmon-ext/done", headers=H, json={"id": g["id"], "listok": "562", "start": day(0), "days": 5})
    x = item(90002)
    assert not x["short"] and x["reg_until"] == day(5) and not mine(), x
    booking(90002, B, day(-1), day(3))

    # children follow the first adult; uzbek citizens need nothing
    booking(90005, B, day(0), day(2))
    a = c.post("/api/crm/mehmon/90005/guests", json=person(5)).json()
    kid = c.post("/api/crm/mehmon/90005/guests", json={"kind": "child", "given": "MAX", "birth": "2020-05-05", "sex": "M"}).json()
    r = next(r for r in c.get("/api/mehmon-ext/queue", headers=H).json()["guests"] if r["id"] == a["id"])
    assert r["children"][0]["name"] == "MAX"
    c.post(f"/api/crm/mehmon/guests/{a['id']}/done", json={})
    assert mehmon.guest(kid["id"])["status"] == "done"
    booking(90006, A, day(0), day(1)); c.post("/api/crm/mehmon/90006/guests", json=person(6, citizenship="UZB"))
    assert item(90006)["stage"] == "none"

    # reminders: the evening one is about tonight, the morning one also about tomorrow's arrivals and the key
    alerts.broadcast = lambda kind, text, *a, **k: sent.append(text)
    booking(90007, B, day(1), day(3))
    mehmon.remind(); morning = "\n".join(sent); sent.clear()
    mehmon.remind(True); evening = "\n".join(sent)
    assert "ЭЦП владельца OWNER ONE" in morning and "Завтра заезд" in morning and "паспорт есть (ЭЦП: OWNER ONE)" in morning, morning
    assert "До полуночи" in evening and "Завтра заезд" not in evening and "ЭЦП владельца" not in evening, evening
    assert "WEBER" not in morning + evening, "no personal data in Telegram"

    # clean-up: photos leave with the guest
    booking(90001, A, day(-40), day(-31))
    path = mehmon._dir() / mehmon.guest(p["id"])["photo"]
    mehmon.clean_up()
    assert not path.exists() and mehmon.guest(p["id"])["photo"] is None

    import json as _j, zipfile  # noqa: E401
    config.WEBAPP_URL = "https://crm.example.com"
    z = zipfile.ZipFile(io.BytesIO(c.get("/api/crm/mehmon/extension.zip").content))
    man = _j.loads(z.read("nova-emehmon/manifest.json"))
    assert man["host_permissions"] == ["https://reg.emehmon.uz/*", "https://crm.example.com/*"] and _j.loads(z.read("nova-emehmon/config.json"))["token"] == mehmon.token(1)
print("OK v145 mehmon")
