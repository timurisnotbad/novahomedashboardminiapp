"""Configuration for the Nova Home Dashboard backend.

Secrets are read from environment variables (see `.env.example`). When the
Realty Calendar token is not configured the backend automatically switches to
DEMO_MODE and serves generated data so the whole app is runnable out of the box.
"""
import json
import os
import re
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------------------
# Load .env (optional, no hard dependency on python-dotenv)
# ---------------------------------------------------------------------------
def _clean_value(raw: str) -> str:
    """'15   # comment' -> '15'; '"abc"' -> 'abc'. A .env copied from
    .env.example keeps the inline comments — they must not become values."""
    v = raw.strip()
    if len(v) >= 2 and v[0] in "\"'" and v.endswith(v[0]):
        return v[1:-1]
    v = re.split(r"\s+#", v, maxsplit=1)[0].strip()
    return "" if v.startswith("#") else v


def _load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    # utf-8-sig: Notepad on Windows writes a BOM, which would glue itself to
    # the first key ("﻿RC_TOKEN") and silently disable the token
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip().lstrip("﻿")
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), _clean_value(value)
        # the first filled value wins; an empty template line («TG_API_ID=» from
        # .env.example) must not hide a value typed further down the file
        if not values.get(key):
            values[key] = value
    for key, value in values.items():
        if not os.environ.get(key, "").strip():  # an inherited empty variable must not hide .env either
            os.environ[key] = value


_load_dotenv(BASE_DIR / ".env")


def _int_env(name: str, default: int) -> int:
    """Numeric setting that never crashes startup on a typo ('300 м')."""
    raw = os.environ.get(name, "").strip()
    m = re.match(r"-?\d+", raw)
    return int(m.group()) if m else default

# ---------------------------------------------------------------------------
# Realty Calendar
# ---------------------------------------------------------------------------
RC_BASE_URL = os.environ.get("RC_BASE_URL", "https://realtycalendar.ru")
RC_TOKEN = os.environ.get("RC_TOKEN", "").strip()

# Cookies are read from a JSON file (RC_COOKIES_FILE) with a `cookies` field,
# or directly from the RC_COOKIES env var as "key=value; key2=value2".
RC_COOKIES_FILE = os.environ.get("RC_COOKIES_FILE", "").strip()


def _load_cookies() -> dict:
    raw = os.environ.get("RC_COOKIES", "").strip()
    if raw:
        cookies = {}
        for part in raw.split(";"):
            part = part.strip()
            if "=" in part:
                k, _, v = part.partition("=")
                cookies[k.strip()] = v.strip()
        return cookies
    if RC_COOKIES_FILE and Path(RC_COOKIES_FILE).exists():
        try:
            data = json.loads(Path(RC_COOKIES_FILE).read_text(encoding="utf-8"))
            cookies = data.get("cookies", {})
            if isinstance(cookies, str):
                parsed = {}
                for part in cookies.split(";"):
                    part = part.strip()
                    if "=" in part:
                        k, _, v = part.partition("=")
                        parsed[k.strip()] = v.strip()
                return parsed
            return cookies or {}
        except (json.JSONDecodeError, OSError):
            return {}
    return {}


RC_COOKIES = _load_cookies()

# DEMO_MODE serves generated data when no real credentials are available.
DEMO_MODE = os.environ.get("DEMO_MODE", "").lower() in ("1", "true", "yes") or not RC_TOKEN

# ---------------------------------------------------------------------------
# Apartments (17 units of Nova Home, Tashkent)
# ---------------------------------------------------------------------------
APARTMENTS = {
    359690: "A-066",
    359691: "A-067",
    359692: "A-120",
    359694: "A-207",
    359696: "A-210",
    364084: "A-278",
    359697: "B-005",
    359700: "B-007",
    359698: "B-008",
    359701: "B-031",
    359703: "B-051",
    359702: "B-071",
    365510: "B-073",
    359704: "B-078",
    359706: "B-103",
    359707: "B-110",
    359710: "B-135",
}
TOTAL_APARTMENTS = len(APARTMENTS)

# Booking source labels
SOURCE_NAMES = {None: "Прямое", 0: "Прямое", 2: "Booking.com", 3: "Airbnb"}

# ---------------------------------------------------------------------------
# Telegram
# ---------------------------------------------------------------------------
BOT_TOKEN = os.environ.get("BOT_TOKEN", "").strip()
# a second bot for CRM notifications (chats waiting for a reply, tasks, bookings, payments) so they do not
# mix with the dashboard bot; empty = the dashboard bot sends them (as before)
CRM_BOT_TOKEN = os.environ.get("CRM_BOT_TOKEN", "").strip()


def crm_bot_token() -> str:
    return CRM_BOT_TOKEN or BOT_TOKEN
WEBAPP_URL = os.environ.get("WEBAPP_URL", "").strip()


def _parse_ids(raw: str) -> list[int]:
    ids = []
    for part in raw.replace(",", " ").split():
        part = part.strip()
        if part.isdigit():
            ids.append(int(part))
    return ids


OWNER_TELEGRAM_IDS = _parse_ids(os.environ.get("OWNER_IDS", ""))

# Personal owner access key (see auth.py): unlocks owner mode on Telegram
# clients that pass no initData to Mini Apps (e.g. native macOS Telegram).
OWNER_KEY = os.environ.get("OWNER_KEY", "").strip()


def _parse_chat_ids(raw: str) -> list[int]:
    """Chat ids may be negative (groups), so accept a leading minus."""
    ids = []
    for part in raw.replace(",", " ").split():
        part = part.strip()
        try:
            ids.append(int(part))
        except ValueError:
            pass
    return ids


# Where notifications go: owner private chats + any extra chats (e.g. a team group).
NOTIFY_CHAT_IDS = _parse_chat_ids(os.environ.get("NOTIFY_CHAT_IDS", ""))

# Payments channel(s) the bot reads as admin. Empty = accept posts from any
# channel the bot was added to (their chat ids are logged on arrival).
PAY_CHANNEL_IDS = _parse_chat_ids(os.environ.get("PAY_CHANNEL_IDS", ""))

# Extra people who may see ONLY the "Оплаты" reconciliation block (not the
# rest of Касса). Entries are Telegram ids or @usernames (resolved through the
# bot's staff registry, so the person must have talked to the bot once).
PAY_VIEWERS = [t for t in os.environ.get("PAY_VIEWERS", "").replace(",", " ").split() if t]

# Access key the bot appends to the dashboard URL for PAY_VIEWERS — unlocks
# the Оплаты block on clients that pass no initData (macOS Telegram).
PAY_KEY = os.environ.get("PAY_KEY", "").strip()

# Staff access: every employee gets a PERSONAL key from the bot (stored hashed in
# the database, revocable with /staff_del). The old shared STAFF_KEY is gone:
# one key for everyone could not be revoked and sat in every chat history.
# DEV_MODE=1 (plus a loopback client) is the only way to use the dashboard API
# without a configured bot — a half-configured .env must never open the data
# to the internet.
DEV_MODE = os.environ.get("DEV_MODE", "").lower() in ("1", "true", "yes")

# Independent random secrets, generated once into data/secrets.json (see secrets_store.py).
from . import secrets_store as _secrets_store  # noqa: E402
_SECRETS = _secrets_store.load(BASE_DIR / "data")
APP_SECRET = os.environ.get("APP_SECRET", "").strip() or _SECRETS["app_secret"]


# ---------------------------------------------------------------------------
# «Чаты» — shared WhatsApp inbox (our own Wazzup). The WhatsApp connection
# lives in wa-bridge/ (Node.js, QR login); the server stores the chats and
# serves the inbox page at /inbox/.
# ---------------------------------------------------------------------------
WA_BRIDGE_URL = (os.environ.get("WA_BRIDGE_URL", "").strip()
                 or f"http://127.0.0.1:{_int_env('WA_BRIDGE_PORT', 8100)}").rstrip("/")
# Shared secret between the bridge and the server: INBOX_SECRET from .env, else
# the random one in data/secrets.json (wa-bridge/bridge.mjs reads the same file).
INBOX_SECRET = os.environ.get("INBOX_SECRET", "").strip() or _SECRETS["inbox_secret"]
# AI assistant for guest chats (Claude): the key is set on the CRM page «ИИ-ассистент» (stored in secrets.json) or in .env
ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY", "").strip() or str(_SECRETS.get("ai_api_key") or "")
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "").strip() or str(_SECRETS.get("openai_api_key") or "")  # voice transcription
INBOX_MEDIA_DIR = Path(os.environ.get("INBOX_MEDIA_DIR", "").strip() or BASE_DIR / "data" / "inbox_media")
# Who may work in the inbox besides the owners: Telegram ids / @usernames.
# Empty = every active employee registered in the bot (/staff).
INBOX_USERS = [t for t in os.environ.get("INBOX_USERS", "").replace(",", " ").split() if t]
# Where "new WhatsApp message" alerts go (a reply to the alert in Telegram is
# sent back to the guest). Empty = the owners' private chats; "0" = off.
INBOX_NOTIFY_CHAT_IDS = _parse_chat_ids(os.environ.get("INBOX_NOTIFY_CHAT_IDS", ""))
INBOX_NOTIFY_OFF = os.environ.get("INBOX_NOTIFY_CHAT_IDS", "").strip() == "0"


# ---- Wazzup (wazzup24.ru) — the paid WhatsApp connection: Интеграция с CRM → Ключ API
WAZZUP_API_KEY = os.environ.get("WAZZUP_API_KEY", "").strip()
WAZZUP_CHANNEL_ID = os.environ.get("WAZZUP_CHANNEL_ID", "").strip()  # optional: which Wazzup channel sends WhatsApp (default: first active)

# ---- Official channels through Meta (WhatsApp Cloud API + Instagram Direct)
# One webhook for both: {WEBAPP_URL}/api/inbox/meta/webhook, verify token below.
# v127: Instagram + Facebook can be connected from the CRM (Подключения → мастер); those values live in
# data/secrets.json (meta_*), .env still wins when set.
META_VERIFY_TOKEN = os.environ.get("META_VERIFY_TOKEN", "").strip() or str(_SECRETS.get("meta_verify_token") or "")
META_APP_SECRET = os.environ.get("META_APP_SECRET", "").strip() or str(_SECRETS.get("meta_app_secret") or "")  # signature check of webhooks
META_GRAPH = os.environ.get("META_GRAPH_URL", "https://graph.facebook.com/v21.0").rstrip("/")  # overridable for tests
WA_CLOUD_TOKEN = os.environ.get("WA_CLOUD_TOKEN", "").strip()        # system user / permanent token
WA_CLOUD_PHONE_ID = os.environ.get("WA_CLOUD_PHONE_ID", "").strip()  # Phone number ID
IG_PAGE_TOKEN = os.environ.get("IG_PAGE_TOKEN", "").strip() or str(_SECRETS.get("meta_page_token") or "")  # Page access token (pages_messaging + instagram_manage_messages)
# Facebook Page (Messenger): a Page access token with pages_messaging. The same Page usually carries the
# Instagram account, so when FB_PAGE_TOKEN is empty the Instagram token is used for Messenger too.
FB_PAGE_TOKEN = os.environ.get("FB_PAGE_TOKEN", "").strip() or IG_PAGE_TOKEN
IG_ACCOUNT_ID = os.environ.get("IG_ACCOUNT_ID", "").strip()          # Instagram professional account id (optional, for the status page)

# ---- Telegram as a guest channel
TG_API_ID = _int_env("TG_API_ID", 0)                                  # my.telegram.org → API development tools
TG_API_HASH = os.environ.get("TG_API_HASH", "").strip()
if not (TG_API_ID and TG_API_HASH):  # entered in CRM → Каналы (or remembered after a working start)
    try:
        TG_API_ID, TG_API_HASH = int(_SECRETS.get("tg_api_id") or 0), str(_SECRETS.get("tg_api_hash") or "")
    except (TypeError, ValueError):
        TG_API_ID, TG_API_HASH = 0, ""
TG_GUEST_BOT_TOKEN = os.environ.get("TG_GUEST_BOT_TOKEN", "").strip() # a second bot guests write to (optional)
DATA_DIR = BASE_DIR / "data"

# CRM (/crm/): the first administrator can be set here; otherwise the setup
# page in the browser asks for one on first open.
CRM_ADMIN_EMAIL = os.environ.get("CRM_ADMIN_EMAIL", "").strip().lower()
# ---- email from the CRM (invoices, confirmations): any SMTP, Gmail app password works
SMTP_HOST = os.environ.get("SMTP_HOST", "").strip()
SMTP_PORT = _int_env("SMTP_PORT", 587)
SMTP_USER = os.environ.get("SMTP_USER", "").strip()
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "").strip()
SMTP_FROM = os.environ.get("SMTP_FROM", "").strip()
SMTP_FROM_NAME = os.environ.get("SMTP_FROM_NAME", "Nova Home").strip()
CRM_ADMIN_PASSWORD = os.environ.get("CRM_ADMIN_PASSWORD", "").strip()


def inbox_notify_targets() -> list[int]:
    if INBOX_NOTIFY_OFF:
        return []
    return [i for i in INBOX_NOTIFY_CHAT_IDS if i] or list(OWNER_TELEGRAM_IDS)


def notify_targets() -> list[int]:
    seen: list[int] = []
    for i in list(OWNER_TELEGRAM_IDS) + NOTIFY_CHAT_IDS:
        if i not in seen:
            seen.append(i)
    return seen

# ---------------------------------------------------------------------------
# Google Sheet bridge (cash balances via an Apps Script web app)
# ---------------------------------------------------------------------------
SHEET_API_URL = os.environ.get("SHEET_API_URL", "").strip()
SHEET_API_TOKEN = os.environ.get("SHEET_API_TOKEN", "").strip()
FINANCE_ENABLED = bool(SHEET_API_URL and SHEET_API_TOKEN)
# how long to cache balances in memory before re-querying the sheet (seconds)
FINANCE_CACHE_TTL = _int_env("FINANCE_CACHE_TTL", 60)

# ---------------------------------------------------------------------------
# Misc
# ---------------------------------------------------------------------------
SYNC_INTERVAL_MINUTES = max(1, min(5, _int_env("SYNC_INTERVAL_MINUTES", 5)))  # never slower than 5 min: the chessboard must be current
# how far ahead bookings are mirrored from RC (prepayments in the payments
# channel often arrive 1–2 months before check-in and must find their booking)
SYNC_DAYS_AHEAD = max(30, _int_env("SYNC_DAYS_AHEAD", 120))   # the calendar mirror: this far ahead…
SYNC_DAYS_BACK = max(1, _int_env("SYNC_DAYS_BACK", 62))        # …and this far back (the chess board shows both)


# ---------------------------------------------------------------------------
# Staff attendance geofence (Tashkent City by default; adjust in .env)
# ---------------------------------------------------------------------------
def _float_env(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    try:
        return float(raw) if raw else default
    except ValueError:
        return default


WORK_LAT = _float_env("WORK_LAT", 41.31255)      # Tashkent City
WORK_LNG = _float_env("WORK_LNG", 69.27920)
WORK_RADIUS_M = _int_env("WORK_RADIUS_M", 700)
SHIFT_START = os.environ.get("SHIFT_START", "09:00").strip() or "09:00"
SHIFT_GRACE_MIN = _int_env("SHIFT_GRACE_MIN", 0)


def _parse_hhmm(raw: str, default: tuple[int, int]) -> tuple[int, int]:
    try:
        h, m = (int(x) for x in raw.strip().split(":")[:2])
        return h, m
    except (ValueError, AttributeError):
        return default


# Attendance workflow: remind staff at ATTEND_REMIND, accept live-location
# check-ins from ATTEND_EARLIEST until ATTEND_DEADLINE, then post the roll call.
ATTEND_REMIND_T = _parse_hhmm(os.environ.get("ATTEND_REMIND", "10:00"), (10, 0))
ATTEND_EARLIEST_T = _parse_hhmm(os.environ.get("ATTEND_EARLIEST", "09:00"), (9, 0))
ATTEND_DEADLINE_T = _parse_hhmm(os.environ.get("ATTEND_DEADLINE", "14:00"), (14, 0))

# A cleaning session with no «после» report for this many hours is closed
# automatically (marked as "not finished by the cleaner") so the statistics
# stay clean and the cleaner is not blocked from starting the next apartment.
try:
    SESSION_MAX_HOURS = float(os.environ.get("SESSION_MAX_HOURS", "8") or 8)
except ValueError:
    SESSION_MAX_HOURS = 8.0

# Outage alerts. The server and the bot watch each other on the PC and DM the
# owners when one of them is down. For the PC itself (power, internet) an
# outside watcher is needed: healthchecks.io ping URLs — the bot and the
# server call theirs every minute; when the pings stop, healthchecks.io
# messages you in Telegram.
HEARTBEAT_URL_BOT = os.environ.get("HEARTBEAT_URL_BOT", "").strip()
HEARTBEAT_URL_SERVER = os.environ.get("HEARTBEAT_URL_SERVER", "").strip()
# minutes without a bot heartbeat before the server raises the alarm
BOT_DOWN_AFTER_MIN = max(2, _int_env("BOT_DOWN_AFTER_MIN", 3))

# End-of-day cleaning control: post to the group which checkouts still have
# no cleaning report.
CLEANING_CHECK_T = _parse_hhmm(os.environ.get("CLEANING_CHECK", "18:00"), (18, 0))

# Quiet hours: bot messages (group + DMs) are delivered silently in this window.
QUIET_FROM_T = _parse_hhmm(os.environ.get("QUIET_FROM", "01:00"), (1, 0))
QUIET_TO_T = _parse_hhmm(os.environ.get("QUIET_TO", "08:00"), (8, 0))


def quiet_now() -> bool:
    from datetime import datetime
    now = datetime.now()
    hm = (now.hour, now.minute)
    f, t = QUIET_FROM_T, QUIET_TO_T
    if f == t:
        return False
    if f < t:
        return f <= hm < t
    return hm >= f or hm < t  # window wraps over midnight


def _parse_staff(raw: str) -> dict[int, str]:
    """STAFF_IDS="123456:Аня, 789012:Бек" -> {123456: "Аня", 789012: "Бек"}."""
    staff: dict[int, str] = {}
    for part in raw.split(","):
        part = part.strip()
        if not part:
            continue
        sid, _, name = part.partition(":")
        sid = sid.strip()
        if sid.isdigit():
            staff[int(sid)] = name.strip() or sid
    return staff


STAFF = _parse_staff(os.environ.get("STAFF_IDS", ""))

# Auto-fine for a no-show at the roll call (in сум). 0 = disabled.
try:
    AUTO_FINE_NOSHOW = float(os.environ.get("AUTO_FINE_NOSHOW", "0") or 0)
except ValueError:
    AUTO_FINE_NOSHOW = 0.0
DB_PATH = os.environ.get("DB_PATH", str(BASE_DIR / "nova_dashboard.db"))
API_PREFIX = "/api"

# Release number. The frontend carries the same number (frontend/js/api.js) and
# warns when the running server is older — i.e. restart_all.bat did not replace
# the old process and the new files on disk are served by old code.
APP_VERSION = "131"


def features() -> dict:
    """What the UI may offer: buttons for unconfigured services are hidden."""
    return {
        "smtp": bool(SMTP_HOST and SMTP_USER),
        "bot": bool(BOT_TOKEN and notify_targets()),
        "wa_cloud": bool(WA_CLOUD_TOKEN),
    }


def redact(text: str) -> str:
    """Strip every secret we know from a string before it reaches a log line or
    an error shown in the UI (bot tokens travel inside Bot API URLs)."""
    out = str(text or "")
    for sec in (BOT_TOKEN, TG_GUEST_BOT_TOKEN, WAZZUP_API_KEY, INBOX_SECRET, APP_SECRET, RC_TOKEN, OWNER_KEY, PAY_KEY,
                WA_CLOUD_TOKEN, IG_PAGE_TOKEN, FB_PAGE_TOKEN, META_APP_SECRET, SMTP_PASSWORD, TG_API_HASH, ANTHROPIC_API_KEY, OPENAI_API_KEY,
                os.environ.get("GITHUB_TOKEN", "")):
        if sec and len(sec) >= 8:
            out = out.replace(sec, "***")
    return out
