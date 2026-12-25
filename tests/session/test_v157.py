"""v157: the repository can be closed — the server reads it with its own key (autoupdate.sh run against local copies)."""
import json, os, subprocess, sys, tempfile, time  # noqa: E401
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
os.environ["NOVA_DOCKER"] = "1"
from backend import config, updater  # noqa: E402

T = Path(tempfile.mkdtemp())
ENV = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
sh = lambda c, cwd=T, **e: subprocess.run(["bash", "-c", c], cwd=cwd, env={**ENV, **e}, capture_output=True, text=True, timeout=60)  # noqa: E731
(T / "bin").mkdir()
(T / "bin/docker").write_text(f'''#!/bin/bash
case "$*" in
  *deploy.json*) cat > {T}/deploy.json;;
  *"up -d"*) exit 0;;
  *exec*) grep -oE '"[0-9]+"' {T}/srv/backend/config.py;;
esac''')
(T / "bin/ssh-keygen").write_text('#!/bin/bash\nf="${@: -1}"; echo private > "$f"; echo "ssh-ed25519 AAAATEST nova-server" > "$f.pub"\n')
sh("chmod +x bin/*")


def release(n):
    (T / "src/backend/config.py").write_text(f'APP_VERSION = "{n}"\n')
    r = sh(f"git add -A && git commit -qm v{n} && git push -q ../hub.git HEAD:rel", T / "src"); assert r.returncode == 0, r.stderr


def tick(ssh, web):
    (T / "deploy.json").unlink(missing_ok=True)
    r = sh("bash srv/deploy/autoupdate.sh", PATH=f"{T}/bin:{os.environ['PATH']}", NOVA_DIR=str(T / "srv"), NOVA_LOCK=str(T / "lock"), NOVA_KEY=str(T / "ssh/k"),
           NOVA_SSH_URL=str(T / ("hub.git" if ssh else "closed")), NOVA_WEB_URL=str(T / ("hub.git" if web else "closed")))
    return json.loads((T / "deploy.json").read_text()), (T / "srv/backend/config.py").read_text().split('"')[1], r


assert sh("git init -q --bare hub.git && git init -q src && mkdir -p src/backend src/deploy").returncode == 0
(T / "src/deploy/autoupdate.sh").write_text((ROOT / "deploy/autoupdate.sh").read_text()); (T / "src/deploy/.branch").write_text("rel")
release(1); assert sh("git clone -q -b rel hub.git srv").returncode == 0

release(2); st, v, _ = tick(ssh=False, web=True); assert v == "2" and st["open"] and not st["by_key"] and st["key"].startswith("ssh-ed25519"), (v, st)  # today
release(3); st, v, _ = tick(ssh=True, web=True); assert v == "3" and st["open"] and st["by_key"]       # the key is added
release(4); st, v, _ = tick(ssh=True, web=False); assert v == "4" and st["by_key"] and not st["open"]   # the code is closed: updates go on
release(5); st, v, r = tick(ssh=False, web=False); assert v == "4" and not st["by_key"] and not st["open"] and r.returncode == 0  # closed too early
k = (T / "ssh/k").read_text(); st, v, _ = tick(ssh=True, web=False); assert v == "5" and (T / "ssh/k").read_text() == k      # recovers, the key stays

# --- what the CRM reads
config.DATA_DIR = T
updater.DOCKER = True
a = updater.deploy_access(); assert a["by_key"] and not a["open"] and a["fresh"] and a["key"].startswith("ssh-"), a
(T / "deploy.json").write_text(json.dumps({"key": "ssh-ed25519 A", "by_key": True, "open": True, "at": time.time() - 7200})); assert updater.deploy_access()["fresh"] is False
(T / "deploy.json").write_text("{"); assert updater.deploy_access() is None
(T / "deploy.json").unlink(); assert updater.deploy_access() is None
updater.DOCKER = False; assert updater.deploy_access() is None
print("OK v157")
