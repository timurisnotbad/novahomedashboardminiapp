"""v156: security round before the Android app — request size, headers, login limit, keys, what the assistant may know."""
import asyncio, json, logging, os, sys  # noqa: E401
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace as NS
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ["NOVA_DOCKER"] = "1"; os.environ["UPDATE_AUTO"] = "0"
from fastapi.testclient import TestClient  # noqa: E402
from backend import ai, config, crm, database, inbox, logsetup, mehmon, bodylimit  # noqa: E402
from backend.main import app  # noqa: E402

config.WEBAPP_URL = "https://crm.example.com"
with TestClient(app, base_url="https://crm.example.com") as c:
    for u in crm.list_users():
        if u["email"] in ("a156@x.uz", "m156@x.uz"):
            with database.get_conn() as conn:
                conn.execute("DELETE FROM crm_users WHERE id = ?", (u["id"],))
    adm = crm.create_user("Админ", "a156@x.uz", "pass-12345", "admin"); man = crm.create_user("Менеджер", "m156@x.uz", "pass-12345")
    try:
        crm.create_user("К", "k156@x.uz", "1234567"); raise SystemExit("short password accepted")
    except ValueError as e:
        assert "8" in str(e)

    # --- headers
    h = c.get("/crm/").headers
    assert h["x-content-type-options"] == "nosniff" and h["content-security-policy"].startswith("frame-ancestors 'self';") and "max-age" in h["strict-transport-security"]
    assert "web.telegram.org" in c.get("/inbox/").headers["content-security-policy"] and "web.telegram.org" in c.get("/").headers["content-security-policy"]
    assert "object-src" not in c.get("/api/health").headers["content-security-policy"]  # a PDF still opens

    # --- the link between the site and the Android app
    r = c.get("/.well-known/assetlinks.json"); t = r.json()[0]["target"]
    assert r.headers["content-type"].startswith("application/json") and t["package_name"] == "uz.novahome.crm" and len(t["sha256_cert_fingerprints"][0].split(":")) == 32
    m = c.get("/crm/manifest.json").json()
    for i in m["icons"]:
        assert c.get("/crm/" + i["src"]).content[:4] == b"\x89PNG"
    assert "Нет связи" in c.get("/crm/offline.html").text and "/crm/offline.html" in c.get("/crm/sw.js").text

    # --- request size
    big = b'{"email":"' + b"a" * (bodylimit.JSON_MAX + 10) + b'"}'
    assert c.post("/api/crm/login", content=big, headers={"Content-Type": "application/json"}).status_code == 413
    def parts():
        for _ in range(40):
            yield b"a" * 300_000
    r = c.post("/api/crm/login", content=parts(), headers={"Content-Type": "application/json"}); assert r.status_code == 413, r.status_code  # no Content-Length
    r = c.post("/api/crm/login", content=b"{}", headers={"Content-Type": "application/json"}); assert r.status_code == 422

    # --- login: headers written by the visitor do not help, a stranger does not lock the owner out
    def login(email, pw, ip, **kw):
        return c.post("/api/crm/login", json={"email": email, "password": pw}, headers={"X-Forwarded-For": f"{kw.get('fake', '9.9.9.9')}, {ip}", "CF-Connecting-IP": kw.get("fake", "9.9.9.9")}).status_code
    codes = [login("a156@x.uz", "wrong", "5.5.5.5", fake=f"1.1.1.{i}") for i in range(12)]
    assert codes == [401] * 10 + [429] * 2, codes
    assert login("a156@x.uz", "pass-12345", "6.6.6.6") == 200
    assert login("nobody@x.uz", "x", "7.7.7.7") == 401

    # --- staff: no whole client base, no revenue; the key of the extension is personal
    c.cookies.clear(); assert login("m156@x.uz", "pass-12345", "6.6.6.7") == 200
    assert c.get("/api/crm/clients/export.xlsx").status_code == 403 and c.get("/api/crm/revenue").status_code == 403
    assert c.get("/api/crm/clients").status_code == 200
    key = mehmon.token(man["id"]); assert key and key != mehmon.token(adm["id"])
    q = lambda k: c.get("/api/mehmon-ext/queue", headers={"X-Mehmon-Token": k}).status_code  # noqa: E731
    assert q(key) == 200 and q("") == 403 and q(key[:-1] + "x") == 403 and q("1.") == 403
    crm.update_user(man["id"], active=False); assert q(key) == 403 and mehmon.token(man["id"]) == ""
    crm.update_user(man["id"], active=True); assert q(key) == 200
    crm.update_user(man["id"], password="another-123"); assert q(key) == 403

    # --- the assistant knows the door code only when talking to the guest of that apartment
    apt = next(iter(config.APARTMENTS.values()))
    crm.save_apartment_info([{"apartment": apt, "door_code": "CODE-77", "wifi": "WIFI-88", "descr": "Светлая студия"}])
    day = lambda n: (date.today() + timedelta(days=n)).isoformat()  # noqa: E731
    def told(b):
        return "\n".join(x["text"] for x in ai._system({"chat": {"channel_name": "WhatsApp", "title": "Гость", "booking": b}, "client": None, "stays": [], "examples": []}))
    B = {"apartment": apt, "begin": day(0), "end": day(3), "when": "now", "by": "phone", "pinned": False}
    s = told(None); assert "CODE-77" not in s and "WIFI-88" not in s and "Светлая студия" in s
    s = told(B); assert "CODE-77" in s and "WIFI-88" in s
    s = told({**B, "by": "name"}); assert "CODE-77" not in s and "Текущая бронь" not in s and "не подтверждена" in s
    assert "CODE-77" in told({**B, "by": "pinned", "pinned": True})
    s = told({**B, "begin": day(20), "end": day(25), "when": "next"}); assert "CODE-77" not in s and "ближе к заезду" in s
    assert "CODE-77" not in told({**B, "begin": day(-9), "end": day(-5), "when": "past"})

# --- keys do not reach the request log
rec = logging.LogRecord("uvicorn.access", 20, "", 0, '%s - "%s %s HTTP/%s" %d', ("1.1.1.1", "GET", "/inbox/?v=156&k=77.abcdef&x=1", "1.1", 200), None)
logsetup._NoKeysFilter().filter(rec); assert "abcdef" not in rec.getMessage() and "v=156" in rec.getMessage() and "x=1" in rec.getMessage()
rec.args = ("1.1.1.1", "GET", "/g/sEcReT", "1.1", 200); logsetup._NoKeysFilter().filter(rec); assert "sEcReT" not in rec.getMessage()

# --- the extranet link
from backend import booking_ext  # noqa: E402
assert booking_ext._extranet("javascript:alert(1)") == "" and booking_ext._extranet("https://admin.booking.com/x") == "https://admin.booking.com/x"

# --- payments: only the owner's channel
try:
    import bot
except ImportError:
    print("OK v156 (bot skipped: no python-telegram-bot)")
else:
    config.OWNER_TELEGRAM_IDS = {1}
    class Tg:
        async def get_chat_administrators(self, cid):
            if cid == -3:
                raise RuntimeError("down")
            return [NS(user=NS(id=1 if cid == -1 else 2))]
    ok = lambda cid: asyncio.run(bot._owners_channel(Tg(), cid))  # noqa: E731
    assert ok(-1) and not ok(-2) and not ok(-3)
    print("OK v156")
