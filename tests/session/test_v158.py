"""v158: notifications for the Android app — a held request that is answered when there is news."""
import os, sys, threading, time  # noqa: E401
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ.setdefault("CRM_ADMIN_EMAIL", "admin@novahome.uz"); os.environ.setdefault("CRM_ADMIN_PASSWORD", "secret123")
from fastapi.testclient import TestClient  # noqa: E402
from backend import app_news, crm, database, webpush  # noqa: E402
from backend.main import app  # noqa: E402

U = "/api/crm/app/news"
with TestClient(app, base_url="https://testserver") as c:
    assert c.get(U).status_code == 401
    r = c.post("/api/crm/login", json={"email": "admin@novahome.uz", "password": "secret123"}); assert r.status_code == 200, r.text
    uid = next(u["id"] for u in crm.list_users() if u["role"] == "admin")
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_app_devices")
    before = app_news.last
    assert app_news.add([uid], "a", "b") == 0 and app_news.last == before          # nobody has the app: nothing is stored
    first = c.get(U, params={"device": "p1"}).json(); assert first == {"last": before, "items": []}
    assert webpush.send_to([uid, 99999], "WhatsApp · Гость", "Здравствуйте", "/crm/#messages/5", tag="nh-5") == 1
    d = c.get(U, params={"device": "p1", "after": first["last"]}).json()
    assert [(i["title"], i["url"], i["tag"]) for i in d["items"]] == [("WhatsApp · Гость", "/crm/#messages/5", "nh-5")], d
    t = time.monotonic(); e = c.get(U, params={"device": "p1", "after": d["last"], "wait": 2}).json()
    assert e["items"] == [] and 1.5 < time.monotonic() - t < 5                     # held, then an empty answer
    threading.Timer(1.0, lambda: app_news.add(None, "x", "y")).start()              # None = everybody with the app
    t = time.monotonic(); e = c.get(U, params={"device": "p1", "after": d["last"], "wait": 20}).json()
    assert [i["title"] for i in e["items"]] == ["x"] and time.monotonic() - t < 5
    assert c.get(U, params={"device": "p1", "after": 10 ** 9, "wait": 20}).json() == {"last": app_news.last, "items": []}  # another database: begin again
    # somebody else's news are not told; a second phone of the same person hears it too
    app_news.touch(777, "other"); app_news.add([777], "чужое", "")
    assert c.get(U, params={"device": "p2", "after": e["last"]}).json()["items"] == []
    assert [i["title"] for i in c.get(U, params={"device": "p2", "after": d["last"]}).json()["items"]] == ["x"]
    with database.get_conn() as conn:
        conn.execute("UPDATE crm_app_news SET at = '2020-01-01T00:00:00'"); conn.execute("UPDATE crm_app_devices SET seen = '2020-01-01T00:00:00' WHERE uid = 777")
    assert c.get(U, params={"device": "p1", "after": 0}).json()["items"] == []     # old news stay silent
    n = app_news.last; app_news.clean_up(); app_news.init_db()
    assert app_news.last == n, "the count goes on after the clean-up and a restart"
    with database.get_conn() as conn:
        assert conn.execute("SELECT COUNT(*) FROM crm_app_devices WHERE uid = 777").fetchone()[0] == 0
    c.post("/api/crm/logout"); c.cookies.clear(); assert c.get(U, params={"after": 0}).status_code == 401
    # v168: a phone whose session is over hears «войдите» once, then only slow refusals; after a new login all starts again
    def login():
        c.post("/api/crm/login", json={"email": "admin@novahome.uz", "password": "secret123"})
    login(); dead = c.cookies.get(crm.COOKIE); crm.bump_tver(uid)
    q = {"device": "p9", "after": 0, "wait": 1}
    assert [c.get(U, params=q).status_code for _ in range(3)] == [401, 503, 503]
    assert c.get(U, params={**q, "device": "p10"}).status_code == 401              # another phone is told too
    c.cookies.clear(); login(); assert c.cookies.get(crm.COOKIE) != dead and c.get(U, params=q).status_code == 200
    crm.bump_tver(uid); assert c.get(U, params=q).status_code == 401
print("OK v158")
