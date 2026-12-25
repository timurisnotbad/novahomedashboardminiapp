import os, sys, asyncio, tempfile
from pathlib import Path
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from backend import config

# .env: an empty template line must not hide a value written further down; real env still wins
d = Path(tempfile.mkdtemp())
(d / ".env").write_text("﻿X_A=\nX_B=1\nX_A=123   # comment\nX_B=2\nX_C=\nX_D=from_env_file\n", encoding="utf-8")
for k in ("X_A", "X_B", "X_C", "X_D"):
    os.environ.pop(k, None)
os.environ["X_D"] = ""  # inherited empty
config._load_dotenv(d / ".env")
assert os.environ["X_A"] == "123" and os.environ["X_B"] == "1" and os.environ["X_C"] == "" and os.environ["X_D"] == "from_env_file", {k: os.environ[k] for k in ("X_A", "X_B", "X_C", "X_D")}
os.environ["X_E"] = "shell"; (d / ".env").write_text("X_E=file\n"); config._load_dotenv(d / ".env"); assert os.environ["X_E"] == "shell"

from backend import tg_channels, inbox, secrets_store
config.TG_API_ID, config.TG_API_HASH = 0, ""
assert tg_channels.user_status()["configured"] is False

# bad keys are refused with a readable reason
for a, h in (("", "0" * 32), ("123", "short"), ("123", "Z" * 32)):
    try:
        asyncio.run(tg_channels.configure(a, h)); raise SystemExit("must fail")
    except inbox.BridgeError as e:
        assert "my.telegram.org" in str(e), e

# good keys: stored in secrets.json, applied live, client started (telethon itself is faked)
started = []
async def fake_start():
    started.append((config.TG_API_ID, config.TG_API_HASH))
tg_channels.start = fake_start
tg_channels.main.error = "Telegram не отвечает"
class C:
    def is_connected(self): return True
    async def disconnect(self): pass
tg_channels.main.client = None
async def go():
    tg_channels.main.client = None
    r = await tg_channels.configure(" 1234 5678 ", "ABCDEF0123456789abcdef0123456789")
    return r
orig_start = tg_channels.start
async def fake_start2():
    started.append((config.TG_API_ID, config.TG_API_HASH)); tg_channels.main.client = C(); tg_channels.main.error = "x"
tg_channels.start = fake_start2
r = asyncio.run(go())
assert started[-1] == (12345678, "abcdef0123456789abcdef0123456789"), started
assert r["configured"] is True, r
sec = secrets_store.load(config.DATA_DIR)
assert sec.get("tg_api_id") == "12345678" and sec.get("tg_api_hash") == "abcdef0123456789abcdef0123456789", sec
secrets_store.save_extra(config.DATA_DIR, tg_api_id="", tg_api_hash="")

# the API route (admin only) answers 424 with the reason
from fastapi.testclient import TestClient
from backend.main import app
config.TG_API_ID, config.TG_API_HASH = 0, ""
with TestClient(app, base_url="https://testserver") as c:
    c.post("/api/crm/login", json={"email": config.CRM_ADMIN_EMAIL, "password": config.CRM_ADMIN_PASSWORD})
    r = c.post("/api/crm/channels/telegram/keys", json={"api_id": "1", "api_hash": "bad"})
    assert r.status_code == 424 and "API hash" in r.json()["detail"], r.text
    t = c.get("/api/crm/channels").json()["telegram"]
    assert t["configured"] is False and "session_saved" in t, t
print("v131 tests OK")
