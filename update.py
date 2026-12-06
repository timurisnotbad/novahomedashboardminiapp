"""Update or roll back Nova Home without the server (when the CRM does not open).

    python update.py              install the newest version from GitHub and restart
    python update.py --check      only show versions
    python update.py --rollback   put back the previous version and restart
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from backend import updater  # noqa: E402


def main() -> int:
    args = sys.argv[1:]
    if "--guard" in args:  # started by the server after an update: restart and watch the new version come up
        i = args.index("--guard")
        ok = updater.guard(int(args[i + 1]), int(args[i + 2]))
        print("Новая версия работает." if ok else "Новая версия не запустилась — возвращена предыдущая.")
        return 0 if ok else 1
    try:
        if "--rollback" in args:
            r = updater.rollback()
            print(f"Откат на {r['rolled_back']}: файлов {r['files']}. " + ("Перезапуск…" if r["restarting"] else "Запустите restart_all.bat"))
            return 0
        st = updater.status(check=True)
        print(f"Сейчас: v{st['current']}" + (f" · на GitHub: v{st['remote']['version']}" if st.get("remote") else ""))
        if st.get("error"):
            print("Ошибка:", st["error"])
            return 1
        if "--check" in args:
            return 0
        r = updater.apply(force="--force" in args, who="update.py")
        if not r.get("updated"):
            print("Обновлять нечего:", r.get("reason"))
            return 0
        print(f"Установлена v{r['to']} (файлов {r['files']}), копия старой версии: {r['backup']}. " + ("Перезапуск…" if r["restarting"] else "Запустите restart_all.bat"))
        return 0
    except RuntimeError as exc:
        print("Ошибка:", exc)
        return 1


if __name__ == "__main__":
    sys.exit(main())
