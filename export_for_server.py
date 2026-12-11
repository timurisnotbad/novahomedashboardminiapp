"""Pack everything the cloud server needs from this (office) computer into one file.

    python export_for_server.py            (or double-click export_for_server.bat)

Creates nova-transfer.zip next to this file:
  nova_dashboard.db   a consistent copy of the database (SQLite backup, safe while the server runs)
  data/               secrets.json (keys entered in the CRM), Telegram login, push keys …
  inbox_media/        photos and files from the chats
  wa-auth/            the WhatsApp QR login (wa-bridge/auth)
  .env                all keys and settings

deploy/install_server.sh on the server picks the archive up from /root/nova-transfer.zip.
With --stop the Nova windows on this computer are closed afterwards and removed from
autostart: the same WhatsApp / Telegram login must never run in two places at once.
"""
from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
OUT = BASE / "nova-transfer.zip"
SKIP_DATA = {"update", "inbox_media"}  # code backups are not needed; media goes separately


def _db_path() -> Path:
    try:
        from backend import config
        if config.DB_PATH and Path(config.DB_PATH).is_file():
            return Path(config.DB_PATH)
    except Exception:  # noqa: BLE001
        pass
    return BASE / "nova_dashboard.db"


def _media_dir() -> Path:
    try:
        from backend import config
        return Path(config.INBOX_MEDIA_DIR)
    except Exception:  # noqa: BLE001
        return BASE / "data" / "inbox_media"


def _add_tree(z: zipfile.ZipFile, src: Path, arc: str, skip: set[str] = frozenset()) -> int:
    n = 0
    if not src.exists():
        return 0
    for p in src.rglob("*"):
        rel = p.relative_to(src)
        if rel.parts and rel.parts[0] in skip:
            continue
        if p.is_file() and not p.name.endswith((".session-journal", ".tmp")):
            z.write(p, f"{arc}/{rel.as_posix()}")
            n += 1
    return n


def stop_local() -> None:
    """Close the Nova windows/processes here and take Nova out of autostart."""
    if os.name != "nt":
        return
    ps = ("Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.Name -ne 'powershell.exe' -and "
          "($_.CommandLine -like '*start_bot.bat*' -or $_.CommandLine -like '*start_server.bat*' -or $_.CommandLine -like '*start_wa.bat*' "
          "-or $_.CommandLine -like '*restart_all.bat*' -or $_.CommandLine -like '*backend.main:app*' -or $_.CommandLine -like '*bot.py*' "
          "-or $_.CommandLine -like '*bridge.mjs*' -or $_.CommandLine -like '*update.py*') } | "
          "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }")
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=False)
    startup = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / "NovaHome.bat"
    if startup.exists():
        startup.rename(startup.with_suffix(".bat.off"))
        print(f"  автозапуск выключен: {startup.name} → {startup.name}.off")
    print("  Nova на этом компьютере остановлена.")
    print("  Если сервер в облаке не заработает — запустите restart_all.bat, и всё вернётся как было.")


def main() -> int:
    if "--stop" in sys.argv:
        stop_local()  # first: nothing may change the logins while they are being copied
    db = _db_path()
    if not db.is_file():
        print(f"Не найдена база {db}")
        return 1
    tmp = Path(tempfile.mkdtemp()) / "nova_dashboard.db"
    src = sqlite3.connect(str(db))
    dst = sqlite3.connect(str(tmp))
    src.backup(dst)  # consistent even while the server writes
    dst.close()
    src.close()

    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(tmp, "nova_dashboard.db")
        n_data = _add_tree(z, BASE / "data", "data", SKIP_DATA)
        n_media = _add_tree(z, _media_dir(), "inbox_media")
        n_wa = _add_tree(z, BASE / "wa-bridge" / "auth", "wa-auth")
        if (BASE / ".env").exists():
            z.write(BASE / ".env", ".env")
    tmp.unlink(missing_ok=True)
    mb = OUT.stat().st_size / 1024 / 1024
    print(f"Готово: {OUT}  ({mb:.1f} МБ)")
    print(f"  база, файлов настроек {n_data}, файлов из чатов {n_media}, WhatsApp-вход: {'есть' if n_wa else 'нет'}, .env: {'есть' if (BASE / '.env').exists() else 'НЕТ'}")
    print("  В архиве все ключи и пароли — не пересылайте его в мессенджерах, только на свой сервер.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
