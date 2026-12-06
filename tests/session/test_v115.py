import sys, io, json, base64, zipfile, shutil, tempfile, subprocess
from pathlib import Path
from datetime import datetime
sys.path.insert(0, "/home/user/novahomedashboardminiapp")
from backend import updater, config
SRC = Path("/home/user/novahomedashboardminiapp")
# a copy of the project acting as the installed server
base = Path(tempfile.mkdtemp()) / "novahomedashboard"
subprocess.run(f"git -C {SRC} archive HEAD | tar -x -C {base.parent} && mv {base.parent}/backend {base.parent}/x 2>/dev/null; true", shell=True)
shutil.rmtree(base.parent); base.mkdir(parents=True)
subprocess.run(f"git -C {SRC} archive HEAD | tar -x -C {base}", shell=True, check=True)
(base / ".env").write_text("BOT_TOKEN=mine\n", encoding="utf-8")
(base / "data").mkdir(); (base / "data" / "keep.txt").write_text("data", encoding="utf-8")
(base / "nova_dashboard.db").write_bytes(b"db")
updater.BASE = base; updater.UPD_DIR = base / "data" / "update"; updater.STATE = updater.UPD_DIR / "state.json"
updater.TOKEN = "ghp_test_token_123456"; updater._remote_cache.update(at=0, data=None)
cur = updater.current_version(); assert cur >= 114, cur
assert updater.parse_version('x\nAPP_VERSION = "120"\n') == 120
assert updater._kept(".env") and updater._kept("data/a.db") and updater._kept("wa-bridge/auth/creds.json") and updater._kept("x/__pycache__/a.pyc") and not updater._kept("backend/main.py") and not updater._kept("frontend/crm/crm.js")
# the «remote» branch: version 999, one changed file, one new file, plus files an update must never write
NEW = cur + 1
cfg = (base / "backend" / "config.py").read_text(encoding="utf-8").replace(f'APP_VERSION = "{cur}"', f'APP_VERSION = "{NEW}"')
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as z:
    top = "timurisnotbad-novahomedashboardminiapp-abc1234/"
    for p in base.rglob("*"):
        rel = p.relative_to(base).as_posix()
        if p.is_file() and not updater._kept(rel):
            z.writestr(top + rel, cfg if rel == "backend/config.py" else p.read_bytes())
    z.writestr(top + "backend/brand_new.py", "X = 1\n")
    z.writestr(top + ".env", "BOT_TOKEN=evil\n")
    z.writestr(top + "data/keep.txt", "overwritten")
ZIP = buf.getvalue()
class R:
    def __init__(self, code, data=None, content=b""): self.status_code, self._d, self.content = code, data, content
    def json(self): return self._d
CALLS = []
def fake_get(url, headers=None, timeout=30, params=None, allow_redirects=True):
    CALLS.append((url, headers.get("Authorization")))
    if url.endswith("/commits/claude/fervent-planck-gno50t"): return R(200, {"sha": "abc1234def", "commit": {"message": "v next\n\nbody", "committer": {"date": "2026-12-06T00:00:00Z"}}})
    if "/contents/backend/config.py" in url: return R(200, {"content": base64.b64encode(cfg.encode()).decode()})
    if "/zipball/abc1234def" in url: return R(200, content=ZIP)
    return R(404)
updater.requests.get = fake_get
st = updater.status(check=True); assert st["available"] and st["remote"]["version"] == NEW and st["current"] == cur, st
assert all(c[1] == "Bearer ghp_test_token_123456" for c in CALLS)
r = updater.apply(do_restart=False, who="test")
assert r["updated"] and r["from"] == cur and r["to"] == NEW and r["files"] == 2 and r["backup"] == f"backup-v{cur}.zip", r
assert updater.current_version() == NEW and (base / "backend" / "brand_new.py").exists()
assert (base / ".env").read_text(encoding="utf-8") == "BOT_TOKEN=mine\n" and (base / "data" / "keep.txt").read_text(encoding="utf-8") == "data" and (base / "nova_dashboard.db").read_bytes() == b"db"
assert (updater.UPD_DIR / f"backup-v{cur}.zip").exists() and not (updater.UPD_DIR / "staging").exists()
with zipfile.ZipFile(updater.UPD_DIR / f"backup-v{cur}.zip") as z:
    names = z.namelist(); assert "backend/config.py" in names and ".env" not in names and not any(n.startswith("data/") for n in names)
state = json.loads(updater.STATE.read_text(encoding="utf-8")); assert state["last"]["to"] == NEW and state["last"]["pending_notice"]
# the same version again: nothing to do
assert updater.apply(do_restart=False)["updated"] is False
# rollback restores the old version; .env still untouched
rb = updater.rollback(do_restart=False); assert rb["rolled_back"] == f"backup-v{cur}.zip" and updater.current_version() == cur, rb
assert (base / ".env").read_text(encoding="utf-8") == "BOT_TOKEN=mine\n"
# the startup notice goes once
SENT = []
import backend.alerts as alerts; alerts.broadcast = lambda kind, text, **k: SENT.append((kind, text))
updater.on_start(); updater.on_start(); assert len(SENT) == 1 and SENT[0][0] == "system" and "откат" in SENT[0][1], SENT
# a bad token gives a clear message, the token never shows up
updater.requests.get = lambda *a, **k: R(401); updater._remote_cache.update(at=0, data=None)
try: updater.apply(do_restart=False); raise AssertionError("no error")
except RuntimeError as exc: assert "GITHUB_TOKEN" in str(exc) and "ghp_test" not in str(exc), exc
# zip slip is refused
bad = io.BytesIO()
with zipfile.ZipFile(bad, "w") as z: z.writestr("top/../../evil.txt", "x")
try: updater._extract(bad.getvalue(), updater.UPD_DIR / "staging"); raise AssertionError("zip slip")
except RuntimeError: pass
APPLY = updater.apply
# nightly runs only inside the window, once a day
updater.UPDATE_WHEN = "night"
ran = []
updater.apply = lambda **k: ran.append(k) or {"updated": False, "reason": "x"}
class FakeDT(datetime):
    T = None
    @classmethod
    def now(cls, tz=None): return cls.T
updater.datetime = FakeDT
FakeDT.T = FakeDT(2026, 12, 7, 13, 0); updater.nightly(); assert ran == []          # midday: no
FakeDT.T = FakeDT(2026, 12, 7, 4, 50); updater.nightly(); updater.nightly(); assert len(ran) == 1  # in the window, once
FakeDT.T = FakeDT(2026, 12, 8, 4, 41); updater.nightly(); assert len(ran) == 2
print("v115 tests OK")

# ---- v116: install right after release, guard with automatic rollback
import importlib
updater.datetime = datetime
updater.apply = APPLY
updater.UPDATE_WHEN = "now"
# a newer version on GitHub is installed at once (no window), unless it was rolled back before
calls = []
updater.remote = lambda force=False: {"version": cur + 5, "sha": "x"}
updater.apply = lambda **k: calls.append(k) or {"updated": True}
updater.nightly(); assert len(calls) == 1
updater._save_state(skip_version=cur + 5); updater.nightly(); assert len(calls) == 1
updater._save_state(skip_version=0)
updater.apply = APPLY
# the guard: the new version answers → fine; it never answers → rollback to the old one and skip it
restarts, rolled = [], []
updater.restart = lambda: restarts.append(1) or True
updater.rollback = lambda name=None, do_restart=True: rolled.append(name) or {"rolled_back": name}
seq = iter([None, None, cur + 5])
updater.health_version = lambda timeout=4: next(seq, cur + 5)
assert updater.guard(cur + 5, cur, sleep=lambda s: None) is True and not rolled
updater.health_version = lambda timeout=4: cur
assert updater.guard(cur + 6, cur, sleep=lambda s: None) is False and rolled == [f"backup-v{cur}.zip"]
assert json.loads(updater.STATE.read_text(encoding="utf-8"))["skip_version"] == cur + 6
print("v116 tests OK")
