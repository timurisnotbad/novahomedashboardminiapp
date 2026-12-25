"""File logging for both processes.

A console window that closes takes its traceback with it, so everything the
bot and the server print is also written to logs/<name>.log. Send those files
when something breaks.
"""
import logging
import re
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

LOG_DIR = Path(__file__).resolve().parent.parent / "logs"


def setup(name: str) -> Path:
    """Attach a rotating UTF-8 file handler to the root logger. Returns the path."""
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, _NoKeysFilter) for f in access.filters):
        access.addFilter(_NoKeysFilter())
    try:
        LOG_DIR.mkdir(exist_ok=True)
    except Exception:  # noqa: BLE001 — read-only folder: keep the console only
        return LOG_DIR / f"{name}.log"
    path = LOG_DIR / f"{name}.log"
    root = logging.getLogger()
    if any(getattr(h, "_nova_tag", None) == name for h in root.handlers):
        return path
    try:
        h = RotatingFileHandler(path, maxBytes=2_000_000, backupCount=3, encoding="utf-8")
    except Exception:  # noqa: BLE001
        return path
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    h._nova_tag = name  # noqa: SLF001
    h.addFilter(_RedactFilter())
    root.addHandler(h)
    for other in root.handlers:  # the console handler too
        if not any(isinstance(f, _RedactFilter) for f in other.filters):
            other.addFilter(_RedactFilter())
    if root.level > logging.INFO or root.level == logging.NOTSET:
        root.setLevel(logging.INFO)
    return path


class _NoKeysFilter(logging.Filter):
    """The request log without the personal keys and guest tokens that travel in addresses."""
    KEYS = re.compile(r"((?:[?&](?:k|okey|token|key|sig|s)=)|/g/|/checkin/)[^&\s/?]+")

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(self.KEYS.sub(r"\1…", a) if isinstance(a, str) else a for a in record.args)
        return True


class _RedactFilter(logging.Filter):
    """Bot tokens appear inside Bot API URLs in exception text; keep them out of the files."""
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            from . import config
            msg = record.getMessage()
            red = config.redact(msg)
            if red != msg:
                record.msg, record.args = red, ()
        except Exception:  # noqa: BLE001
            pass
        return True


def log_crash(name: str, exc: BaseException) -> Path:
    """Write a crash with its traceback to logs/<name>-error.log and return it."""
    import traceback
    try:
        LOG_DIR.mkdir(exist_ok=True)
        path = LOG_DIR / f"{name}-error.log"
        with path.open("a", encoding="utf-8") as fh:
            from datetime import datetime
            fh.write(f"\n===== {datetime.now().isoformat(timespec='seconds')} =====\n")
            traceback.print_exception(type(exc), exc, exc.__traceback__, file=fh)
        return path
    except Exception:  # noqa: BLE001
        traceback.print_exc(file=sys.stderr)
        return LOG_DIR / f"{name}-error.log"
