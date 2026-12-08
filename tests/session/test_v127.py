"""v127: Instagram + Facebook connected from the CRM (token + App secret stored in secrets.json), fake Graph API."""
import json
import os
os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
sys.path.insert(0, "/home/user/novahomedashboardminiapp")

USER_TOKEN, PAGE_TOKEN = "EAAUSER" + "u" * 40, "EAAPAGE" + "p" * 40
calls = []


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, data):
        b = json.dumps(data).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def _route(self, method):
        tok = self.headers.get("Authorization", "")[7:]
        path = self.path.split("?")[0]
        calls.append((method, path, tok[:7]))
        if tok not in (USER_TOKEN, PAGE_TOKEN):
            return self._send(400, {"error": {"message": "Invalid OAuth access token.", "code": 190}})
        if path.endswith("/me/accounts"):
            if tok == PAGE_TOKEN:
                return self._send(400, {"error": {"message": "(#100) Tried accessing nonexisting field (accounts)", "code": 100}})
            return self._send(200, {"data": [{"name": "Other page", "id": "1", "access_token": "EAAOTHER" + "o" * 30},
                                             {"name": "Nova Home", "id": "77", "access_token": PAGE_TOKEN, "instagram_business_account": {"username": "novahome.uz"}}]})
        if path.endswith("/me/subscribed_apps"):
            return self._send(200, {"success": True} if method == "POST" else {"data": [{"subscribed_fields": ["messages", "message_echoes"]}]})
        if path.endswith("/me") and tok == PAGE_TOKEN:
            return self._send(200, {"name": "Nova Home", "id": "77", "instagram_business_account": {"username": "novahome.uz"}})
        return self._send(400, {"error": {"message": "unexpected", "code": 1}})

    def do_GET(self):
        self._route("GET")

    def do_POST(self):
        self._route("POST")


srv = HTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=srv.serve_forever, daemon=True).start()

from backend import config, crm, database, meta_api, secrets_store
config.META_GRAPH = f"http://127.0.0.1:{srv.server_port}/v21.0"
config.WEBAPP_URL = "https://app.example.uz"
database.init_db(); crm.init_db()
data_dir = config.BASE_DIR / "data"
secrets_store.save_extra(data_dir, meta_page_token="", meta_app_secret="", meta_verify_token="")
config.IG_PAGE_TOKEN = config.FB_PAGE_TOKEN = config.META_APP_SECRET = config.META_VERIFY_TOKEN = ""

for em in ("t127a@novahome.uz", "t127m@novahome.uz"):
    with database.get_conn() as conn:
        conn.execute("DELETE FROM crm_users WHERE email = ?", (em,))
crm.create_user("Тест Админ", "t127a@novahome.uz", "pass-12345", "admin")
crm.create_user("Тест Менеджер", "t127m@novahome.uz", "pass-12345", "manager")

from fastapi.testclient import TestClient
from backend.main import app
with TestClient(app, base_url="https://testserver") as cl:
    assert cl.get("/api/crm/meta/setup").status_code == 401
    cl.post("/api/crm/login", json={"email": "t127m@novahome.uz", "password": "pass-12345"})
    r = cl.get("/api/crm/meta/setup"); assert r.status_code == 403, (r.status_code, r.text[:200])
    cl.cookies.clear(); cl.post("/api/crm/login", json={"email": "t127a@novahome.uz", "password": "pass-12345"})
    st = cl.get("/api/crm/meta/setup").json()
    vt = st["verify_token"]
    assert vt.startswith("nova-") and st["webhook_url"] == "https://app.example.uz/api/inbox/meta/webhook" and st["webhook_https"], st
    assert not st["token_set"] and not st["app_secret_set"] and st["instagram"] == {"configured": False}, st
    assert cl.get("/api/crm/meta/setup").json()["verify_token"] == vt, "the verify token is generated once"
    # Meta's subscription check answers with the generated word
    r = cl.get("/api/inbox/meta/webhook", params={"hub.mode": "subscribe", "hub.verify_token": vt, "hub.challenge": "42"})
    assert r.status_code == 200 and r.text == "42", r.text
    # bad inputs
    r = cl.post("/api/crm/meta/setup", json={"app_secret": "not-a-secret"}); assert r.status_code == 400 and "32 символа" in r.json()["detail"], r.text
    r = cl.post("/api/crm/meta/setup", json={"page_token": "EAAWRONG" + "x" * 30}); assert r.status_code == 400 and "Meta не принял токен" in r.json()["detail"], r.text
    assert "EAAWRONG" not in r.text
    # a user token from Graph API Explorer → swapped for the token of the page with Instagram
    r = cl.post("/api/crm/meta/setup", json={"page_token": USER_TOKEN, "app_secret": "ab" * 16}).json()
    assert r["page"] == "Nova Home" and r["username"] == "novahome.uz" and r["from_user_token"] and r["subscribed"], r
    assert config.IG_PAGE_TOKEN == PAGE_TOKEN == config.FB_PAGE_TOKEN and config.META_APP_SECRET == "ab" * 16
    s = r["state"]
    assert s["token_set"] and s["app_secret_set"] and s["facebook"]["ok"] and s["facebook"]["subscribed"] and s["instagram"]["username"] == "novahome.uz", s
    assert ("POST", "/v21.0/me/subscribed_apps", "EAAPAGE") in calls
    stored = json.loads((data_dir / "secrets.json").read_text())
    assert stored["meta_page_token"] == PAGE_TOKEN and stored["meta_app_secret"] == "ab" * 16 and stored["meta_verify_token"] == vt
    assert USER_TOKEN not in json.dumps(stored), "the user token is not kept"
    # the webhook now accepts signed events only
    import hashlib, hmac as _h
    body = json.dumps({"object": "page", "entry": []}).encode()
    assert cl.post("/api/inbox/meta/webhook", content=body, headers={"x-hub-signature-256": "sha256=00"}).status_code == 403
    sig = "sha256=" + _h.new(("ab" * 16).encode(), body, hashlib.sha256).hexdigest()
    assert cl.post("/api/inbox/meta/webhook", content=body, headers={"x-hub-signature-256": sig}).status_code == 200
    # a Page token is used as is; empty request refused
    assert cl.post("/api/crm/meta/setup", json={}).status_code == 400
    r = cl.post("/api/crm/meta/setup", json={"page_token": PAGE_TOKEN}).json(); assert r["page"] == "Nova Home" and not r.get("from_user_token"), r
    # disconnect forgets the CRM-saved values
    s = cl.delete("/api/crm/meta/setup").json()
    assert not s["token_set"] and not s["app_secret_set"] and s["facebook"] == {"configured": False} and s["verify_token"] == vt, s
    assert cl.post("/api/inbox/meta/webhook", content=body, headers={"x-hub-signature-256": sig}).status_code == 404
srv.shutdown()
print("v127 tests OK")
