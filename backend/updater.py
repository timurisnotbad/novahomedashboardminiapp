"""Self-update from GitHub: the server fetches the newest version of the code
from the work branch and installs it over itself, then restarts.

Needs one key in .env: GITHUB_TOKEN — a fine-grained token with read-only
«Contents» access to the repository. Everything else has defaults:
UPDATE_REPO, UPDATE_BRANCH, UPDATE_AUTO (1 = check every night), UPDATE_TIME.

Never touched by an update: .env, data/, logs/, the databases, the WhatsApp
session (wa-bridge/auth) and installed libraries (node_modules). Before files
are replaced, the current code is saved to data/update/backup-vNNN.zip, so a
rollback is one click (CRM) or `update.bat --rollback` when the server does
not start at all. Only stdlib + requests: works without the server
(update.py at the project root uses the same functions)."""
import base64
import hashlib
import io
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from datetime import datetime
from pathlib import Path

import requests

from . import config

logger = logging.getLogger("nova.updater")

BASE = config.BASE_DIR
UPD_DIR = config.DATA_DIR / "update"
STATE = UPD_DIR / "state.json"
REPO = os.environ.get("UPDATE_REPO", "timurisnotbad/novahomedashboardminiapp").strip()
BRANCH = os.environ.get("UPDATE_BRANCH", "claude/fervent-planck-gno50t").strip()
TOKEN = os.environ.get("GITHUB_TOKEN", "").strip()
AUTO = os.environ.get("UPDATE_AUTO", "1").strip() not in ("0", "false", "no", "")
UPDATE_TIME = os.environ.get("UPDATE_TIME", "04:40").strip()
# «now» (default): a new version is installed within ~10 minutes of its release; «night»: only in the night window
UPDATE_WHEN = os.environ.get("UPDATE_WHEN", "now").strip().lower()
# the cloud server (Docker): the host's deploy/autoupdate.sh installs releases, never the app itself
DOCKER = os.environ.get("NOVA_DOCKER", "").strip() == "1"
HEALTH_URL = os.environ.get("UPDATE_HEALTH_URL", "http://127.0.0.1:8000/api/health").strip()
GUARD_SECONDS = 240     # the new version must answer /api/health within this time, else it is rolled back
API = "https://api.github.com"
# paths (relative, with forward slashes) an update never writes into
KEEP = (".env", "env.add", "data/", "logs/", ".git/", "wa-bridge/auth/", "wa-bridge/node_modules/", "node_modules/", "__pycache__/")
KEEP_EXT = (".db", ".db-wal", ".db-shm", ".db-journal", ".pyc", ".log")
BACKUPS_KEPT = 3
_lock = threading.Lock()
_remote_cache = {"at": 0.0, "data": None}


# ---------------------------------------------------------------------------
# State (a JSON file, not the database: works even when the server cannot start)
# ---------------------------------------------------------------------------
def _state() -> dict:
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _save_state(**kw) -> dict:
    st = _state()
    st.update(kw)
    UPD_DIR.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(st, ensure_ascii=False, indent=1), encoding="utf-8")
    return st


def _log(line: str) -> None:
    st = _state()
    hist = (st.get("log") or [])[-40:]
    hist.append(f"{datetime.now().isoformat(timespec='seconds')} {line}")
    _save_state(log=hist)
    logger.info("update: %s", line)


def _redact(text: str) -> str:
    out = config.redact(str(text or ""))
    return out.replace(TOKEN, "***") if TOKEN and len(TOKEN) >= 8 else out


# ---------------------------------------------------------------------------
# GitHub
# ---------------------------------------------------------------------------
def configured() -> bool:
    return bool(TOKEN and REPO and BRANCH)


def _headers() -> dict:
    h = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "nova-home-updater"}
    if TOKEN:
        h["Authorization"] = f"Bearer {TOKEN}"
    return h


def _get(path: str, timeout: int = 30, **kw) -> requests.Response:
    try:
        r = requests.get(f"{API}/{path}", headers=_headers(), timeout=timeout, **kw)
    except requests.RequestException as exc:
        raise RuntimeError(f"GitHub недоступен: {_redact(exc)}") from exc
    if r.status_code in (401, 403):
        raise RuntimeError("GitHub отказал в доступе: проверьте GITHUB_TOKEN (право «Contents: Read-only» на репозиторий, срок действия)")
    if r.status_code == 404:
        raise RuntimeError(f"Не найден репозиторий или ветка {REPO} / {BRANCH}: проверьте UPDATE_REPO, UPDATE_BRANCH и доступ токена к репозиторию")
    if r.status_code >= 400:
        raise RuntimeError(f"GitHub: HTTP {r.status_code}")
    return r


def parse_version(config_py: str) -> int | None:
    m = re.search(r'^APP_VERSION\s*=\s*"(\d+)"', config_py or "", re.M)
    return int(m.group(1)) if m else None


def remote(force: bool = False) -> dict:
    """{version, sha, message, date} of the branch head; cached 10 minutes."""
    if not force and _remote_cache["data"] and time.time() - _remote_cache["at"] < 600:
        return _remote_cache["data"]
    if not configured():
        raise RuntimeError("Самообновление не настроено: впишите GITHUB_TOKEN в .env")
    c = _get(f"repos/{REPO}/commits/{BRANCH}", timeout=20).json()
    f = _get(f"repos/{REPO}/contents/backend/config.py", timeout=20, params={"ref": c["sha"]}).json()
    text = base64.b64decode(f.get("content") or "").decode("utf-8", "replace")
    data = {"version": parse_version(text), "sha": c["sha"], "message": ((c.get("commit") or {}).get("message") or "").splitlines()[0][:200],
            "date": ((c.get("commit") or {}).get("committer") or {}).get("date")}
    _remote_cache.update(at=time.time(), data=data)
    return data


def current_version() -> int:
    try:
        return parse_version((BASE / "backend" / "config.py").read_text(encoding="utf-8")) or int(config.APP_VERSION)
    except (OSError, ValueError):
        return int(config.APP_VERSION)


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------
def _kept(rel: str) -> bool:
    rel = rel.replace("\\", "/")
    return any(rel == k.rstrip("/") or rel.startswith(k) or f"/{k}" in f"/{rel}" for k in KEEP) or rel.endswith(KEEP_EXT)


def _code_files(root: Path) -> list[str]:
    out = []
    for p in root.rglob("*"):
        if p.is_file():
            rel = p.relative_to(root).as_posix()
            if not _kept(rel):
                out.append(rel)
    return sorted(out)


def _digest(path: Path) -> str:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return ""


def backup(version: int | None = None) -> Path:
    """Zip the current code (never data/.env) to data/update/backup-vNNN.zip; keeps the last few."""
    UPD_DIR.mkdir(parents=True, exist_ok=True)
    v = version or current_version()
    path = UPD_DIR / f"backup-v{v}.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in _code_files(BASE):
            z.write(BASE / rel, rel)
    olds = sorted(UPD_DIR.glob("backup-v*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
    for p in olds[BACKUPS_KEPT:]:
        p.unlink(missing_ok=True)
    return path


def _extract(zip_bytes: bytes, dest: Path) -> Path:
    """GitHub zipballs have one top folder «owner-repo-sha/»: return the folder with the code."""
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
        for info in z.infolist():
            name = info.filename
            target = (dest / name).resolve()
            if not str(target).startswith(str(dest.resolve()) + os.sep) and target != dest.resolve():
                raise RuntimeError(f"Подозрительный путь в архиве: {name}")  # zip slip
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(info) as src, open(target, "wb") as out:
                    shutil.copyfileobj(src, out)
    tops = [p for p in dest.iterdir() if p.is_dir()]
    root = tops[0] if len(tops) == 1 and not (dest / "backend").exists() else dest
    if not (root / "backend" / "config.py").exists():
        raise RuntimeError("В архиве нет backend/config.py — это не проект Nova Home")
    return root


def install_tree(src: Path) -> dict:
    """Copy the new code over the project: changed and new files only; kept paths untouched; nothing deleted."""
    changed, added = [], []
    for rel in _code_files(src):
        dst = BASE / rel
        if dst.exists():
            if _digest(dst) == _digest(src / rel):
                continue
            changed.append(rel)
        else:
            added.append(rel)
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_name(dst.name + ".new")
        shutil.copyfile(src / rel, tmp)
        os.replace(tmp, dst)
    return {"changed": changed, "added": added}


def _deps(changed: list[str]) -> list[str]:
    """New libraries when the lists changed: pip for Python, npm for the WhatsApp bridge."""
    notes = []
    if "backend/requirements.txt" in changed:
        r = subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", str(BASE / "backend" / "requirements.txt")],
                           capture_output=True, text=True, timeout=900)
        notes.append("pip: ок" if r.returncode == 0 else f"pip: ошибка {r.returncode}: {(r.stderr or '')[-300:]}")
    if any(x in changed for x in ("wa-bridge/package.json", "wa-bridge/package-lock.json")) and shutil.which("npm"):
        r = subprocess.run("npm install --omit=dev", cwd=str(BASE / "wa-bridge"), shell=True, capture_output=True, text=True, timeout=900)
        notes.append("npm: ок" if r.returncode == 0 else f"npm: ошибка {r.returncode}")
    return notes


def restart() -> bool:
    """Windows: start restart_all.bat in its own window (it stops the old server and bot and starts the new ones)."""
    bat = BASE / "restart_all.bat"
    if os.name != "nt" or not bat.exists():
        return False
    flags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0x10) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200)
    subprocess.Popen(["cmd", "/c", str(bat)], cwd=str(BASE), creationflags=flags, close_fds=True)
    return True


# ---------------------------------------------------------------------------
# The whole update
# ---------------------------------------------------------------------------
def deploy_access() -> dict | None:
    """What the server's autoupdate.sh found out ten minutes ago: its public key, whether GitHub lets it in with that
    key and whether strangers can still read the repository. None = not reported (yet)."""
    if not DOCKER:
        return None
    try:
        d = json.loads((config.DATA_DIR / "deploy.json").read_text(encoding="utf-8"))
        key = str(d.get("key") or "")
        return {"key": key if key.startswith("ssh-") else "", "by_key": d.get("by_key") is True, "open": d.get("open") is True,
                "fresh": time.time() - float(d.get("at") or 0) < 45 * 60, "repo": REPO}
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def status(check: bool = False) -> dict:
    st = _state()
    out = {"configured": configured(), "repo": REPO, "branch": BRANCH, "auto": AUTO, "time": UPDATE_TIME, "when": UPDATE_WHEN, "current": current_version(),
           "skip_version": st.get("skip_version"),
           "windows": os.name == "nt", "docker": DOCKER, "access": deploy_access(), "last": st.get("last"), "log": (st.get("log") or [])[-12:],
           "backups": [p.name for p in sorted(UPD_DIR.glob("backup-v*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)] if UPD_DIR.exists() else []}
    if check and configured():
        try:
            r = remote(force=True)
            out["remote"] = r
            out["available"] = bool(r.get("version") and r["version"] > out["current"])
        except RuntimeError as exc:
            out["error"] = str(exc)
    return out


def apply(force: bool = False, do_restart: bool = True, who: str = "") -> dict:
    """Download the branch, back up the current code, install, update libraries, restart. One at a time."""
    if DOCKER:
        raise RuntimeError("На облачном сервере новая версия ставится сама в течение 10 минут после выпуска")
    if not _lock.acquire(blocking=False):
        raise RuntimeError("Обновление уже идёт")
    try:
        r = remote(force=True)
        cur = current_version()
        if not force and r.get("version") and r["version"] <= cur:
            return {"updated": False, "current": cur, "remote": r, "reason": "уже последняя версия"}
        skip = int(_state().get("skip_version") or 0)
        if not force and r.get("version") and r["version"] <= skip:
            return {"updated": False, "current": cur, "remote": r, "reason": f"v{skip} не запустилась и была откатана — ждём следующую версию"}
        _log(f"начато обновление v{cur} → v{r.get('version')} ({r['sha'][:7]}){' · ' + who if who else ''}")
        z = _get(f"repos/{REPO}/zipball/{r['sha']}", timeout=180, allow_redirects=True)
        root = _extract(z.content, UPD_DIR / "staging")
        new_v = parse_version((root / "backend" / "config.py").read_text(encoding="utf-8"))
        bk = backup(cur)
        res = install_tree(root)
        notes = _deps(res["changed"] + res["added"])
        shutil.rmtree(UPD_DIR / "staging", ignore_errors=True)
        _save_state(last={"at": datetime.now().isoformat(timespec="seconds"), "from": cur, "to": new_v, "sha": r["sha"],
                          "files": len(res["changed"]) + len(res["added"]), "backup": bk.name, "notes": notes, "by": who, "pending_notice": True})
        _log(f"установлено v{new_v}: файлов {len(res['changed']) + len(res['added'])}, резервная копия {bk.name}" + (f" · {'; '.join(notes)}" if notes else ""))
        restarted = start_guard(cur, new_v) if do_restart else False
        if do_restart and not restarted:
            _log("перезапустите сервер вручную: restart_all.bat")
        return {"updated": True, "from": cur, "to": new_v, "files": len(res["changed"]) + len(res["added"]), "backup": bk.name,
                "notes": notes, "restarting": restarted}
    except Exception as exc:  # noqa: BLE001
        _log(f"ошибка: {_redact(exc)}")
        raise RuntimeError(_redact(exc)) from exc
    finally:
        _lock.release()


def rollback(name: str | None = None, do_restart: bool = True) -> dict:
    """Put back a saved copy of the code (the newest one by default) and restart."""
    if not UPD_DIR.exists():
        raise RuntimeError("Резервных копий нет")
    backups = sorted(UPD_DIR.glob("backup-v*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
    if name:
        backups = [p for p in backups if p.name == Path(name).name]
    if not backups:
        raise RuntimeError("Резервных копий нет")
    path = backups[0]
    root = _extract(path.read_bytes(), UPD_DIR / "staging")
    res = install_tree(root)
    shutil.rmtree(UPD_DIR / "staging", ignore_errors=True)
    _log(f"откат на {path.name}: файлов {len(res['changed']) + len(res['added'])}")
    _save_state(last={"at": datetime.now().isoformat(timespec="seconds"), "rollback": path.name, "to": current_version(), "pending_notice": True})
    return {"rolled_back": path.name, "files": len(res["changed"]) + len(res["added"]), "restarting": restart() if do_restart else False}


def start_guard(old: int, new: int) -> bool:
    """Windows: a separate process restarts the server and makes sure the new version comes up (see guard())."""
    script = BASE / "update.py"
    if os.name != "nt" or not script.exists():
        return restart()
    flags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0x10) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200)
    subprocess.Popen([sys.executable, str(script), "--guard", str(new), str(old)], cwd=str(BASE), creationflags=flags, close_fds=True)
    return True


def health_version(timeout: int = 4) -> int | None:
    try:
        return int(requests.get(HEALTH_URL, timeout=timeout).json().get("version"))
    except Exception:  # noqa: BLE001
        return None


def guard(new: int, old: int, wait: int = GUARD_SECONDS, step: int = 5, sleep=time.sleep) -> bool:
    """Runs outside the server: restart, then wait for /api/health to report the new version. If it does not,
    put the previous version back, restart again and never auto-install this version a second time."""
    restart()
    sleep(20)  # restart_all.bat stops the old server first
    waited = 20
    while waited < wait:
        if health_version() == new:
            _log(f"v{new} запущена и отвечает")
            return True
        sleep(step)
        waited += step
    _log(f"v{new} не запустилась за {wait // 60} мин — автоматический откат на v{old}")
    _save_state(skip_version=new)
    try:
        rollback(f"backup-v{old}.zip", do_restart=True)
    except RuntimeError as exc:
        _log(f"откат не удался: {exc} — запустите update.bat --rollback")
    return False


def on_start() -> None:
    """Called at server start: tell the owners once that an update (or rollback) is now running."""
    st = _state()
    last = st.get("last") or {}
    if not last.get("pending_notice"):
        return
    last["pending_notice"] = False
    _save_state(last=last)
    try:
        from . import alerts
        if last.get("rollback"):
            alerts.broadcast("system", f"↩️ Nova Home: откат выполнен ({last['rollback']}), сервер работает на v{current_version()}.")
        else:
            alerts.broadcast("system", f"✅ Nova Home обновлён: v{last.get('from')} → v{current_version()} (файлов: {last.get('files')}).")
    except Exception:  # noqa: BLE001
        logger.exception("update notice failed")


def nightly() -> None:
    """Scheduler (every 10 min). UPDATE_WHEN=now: install a newer version as soon as it is released.
    UPDATE_WHEN=night: only once a day, in the 3-hour window from UPDATE_TIME."""
    if DOCKER or not (AUTO and configured()):
        return
    now = datetime.now()
    if UPDATE_WHEN != "night":
        try:
            r = remote()
            if r.get("version") and r["version"] > current_version() and r["version"] > int(_state().get("skip_version") or 0):
                apply(who="авто")
        except RuntimeError as exc:
            logger.warning("auto update failed: %s", exc)
        return
    try:
        h, m = (int(x) for x in UPDATE_TIME.split(":"))
    except ValueError:
        h, m = 4, 40
    start = now.replace(hour=h, minute=m, second=0, microsecond=0)
    # only inside a 3-hour night window: a computer switched on at noon must not update in the middle of the workday
    if not (start <= now < start.replace(hour=min(23, h + 3))) or _state().get("auto_day") == now.date().isoformat():
        return
    _save_state(auto_day=now.date().isoformat())
    try:
        res = apply(who="авто")
        if not res.get("updated"):
            logger.info("nightly update: %s", res.get("reason"))
    except RuntimeError as exc:
        logger.warning("nightly update failed: %s", exc)
