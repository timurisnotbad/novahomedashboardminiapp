"""Nova Home Dashboard — FastAPI application entry point."""
import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

from . import ai, auth, bodylimit, cash, config, crm, crm_bot, crm_amo, crm_ext, database, deal_sort, inbox, logsetup, rc_push, rc_sync, reminders, scheduler, standby, tg_channels, wazzup, docs, webpush, booking_ext, mehmon
from .routers import (bookings, cleaning, control, dashboard, finance, occupancy, payments,
                      payrecon, payroll, penalties, prices, sync, tasks)
from .routers import crm as crm_router
from .routers import inbox as inbox_router
from .routers import cash as cash_router
from .routers import site as site_router
from .routers import review_agent as review_agent_router
from .routers import mehmon as mehmon_router

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logsetup.setup("server")  # everything also goes to logs/server.log
logger = logging.getLogger("nova")

FRONTEND_DIR = config.BASE_DIR / "frontend"


async def _initial_sync() -> None:
    """Sync in the background so the server starts instantly. The DB keeps the
    previous data between restarts, so the app is populated immediately while
    fresh data loads in the background."""
    loop = asyncio.get_event_loop()
    await loop.run_in_executor(None, rc_sync.clean_up)  # stale booking copies go even if RC is unreachable
    try:
        count = await loop.run_in_executor(None, rc_sync.sync_to_db)
        logger.info("Initial sync: %s bookings (demo=%s)", count, config.DEMO_MODE)
        # seed the booking baseline so we don't announce the whole calendar
        await loop.run_in_executor(None, reminders.check_booking_changes)
        await loop.run_in_executor(None, crm.auto_tasks)  # today's check-in/out tasks in the CRM
    except Exception as exc:  # noqa: BLE001
        logger.warning("Initial sync failed: %s", exc)
    try:
        if not crm.get_setting("leads_backfilled", ""):  # v92: once, every existing chat gets its contact card filled
            def _leads():
                from . import tg_channels
                out = crm.backfill_leads()
                try:
                    out["telegram"] = tg_channels.backfill_profiles()
                except Exception as exc:  # noqa: BLE001
                    out["telegram"] = str(exc)[:100]
                crm.set_setting("leads_backfilled", crm._now())  # noqa: SLF001
                logger.info("leads backfill: %s", out)
            await asyncio.sleep(90)  # after the channels have connected
            await loop.run_in_executor(None, _leads)
    except Exception as exc:  # noqa: BLE001
        logger.warning("leads backfill failed: %s", exc)
    try:
        from . import rc_rates
        await loop.run_in_executor(None, rc_rates.sync)  # nightly prices for the assistant
    except Exception as exc:  # noqa: BLE001
        logger.warning("Initial rates sync failed: %s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.standby = await asyncio.to_thread(standby.check)
    standby.watch(app.state.standby)
    if app.state.standby:  # the cloud server does the work: no bots, no scheduler, no messages from here
        logger.warning("standby: Nova works on %s, this copy does nothing", standby.address())
        yield
        return
    database.init_db()
    inbox.init_db()
    crm.init_db()
    try:
        crm.fix_generic_names()  # cards named «Booking.com» / «WhatsApp» get the guest's name
    except Exception as exc:  # noqa: BLE001
        logger.warning("client name repair failed: %s", exc)
    crm_ext.init_db()
    crm_amo.init_db()
    deal_sort.init_db()
    rc_push.init_db()
    from . import site_bookings
    site_bookings.init_db()
    mehmon.init_db()
    docs.init_db()
    webpush.init_db()
    booking_ext.init_db()
    ai.init_db()
    cash.init_db()
    scheduler.start()
    if (config.WA_CLOUD_TOKEN or config.IG_PAGE_TOKEN) and not config.META_APP_SECRET:
        logger.error("META_APP_SECRET is empty: the Meta webhook stays CLOSED (404) until it is set in .env")
    if not config.BOT_TOKEN and not config.DEV_MODE:
        logger.warning("BOT_TOKEN is empty and DEV_MODE is off: the Telegram dashboard API answers 403 (the CRM login works as usual)")
    wazzup.start()              # Wazzup: check the key, register the webhook (background)
    await tg_channels.start()   # own Telegram account as a guest channel (if TG_API_ID is set)
    tg_channels.bot_start()     # guest bot long-polling thread (if TG_GUEST_BOT_TOKEN is set)
    crm_bot.start()             # CRM notification bot (if CRM_BOT_TOKEN is set)
    try:
        from . import bg, uptime
        uptime.init_db()
        bg.run(uptime.on_start)  # was the server down? why (Windows event log) — owners are told once
        from . import updater
        bg.run(updater.on_start)  # «обновлено до vNNN» once after a self-update
    except Exception as exc:  # noqa: BLE001
        logger.warning("uptime check failed: %s", exc)
    asyncio.create_task(_initial_sync())  # don't block startup on the network
    yield
    scheduler.shutdown()


app = FastAPI(title="Nova Home Dashboard", version="1.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

# Telegram WebApp is served from t.me / opens with an opaque origin ("null").
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_origin_regex=r"https://.*\.telegram\.org|https://t\.me|null",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(bodylimit.BodyLimit)
app.add_middleware(GZipMiddleware, minimum_size=1500)  # chat lists / bookings grids shrink 5-10x over the tunnel

# API routers — every data endpoint requires a legitimate dashboard user
# (see auth.access_guard); owner-only routers add their own stricter guard.
for r in (dashboard.router, bookings.router, cleaning.router,
          occupancy.router, payments.router, sync.router, finance.router,
          tasks.router, prices.router, penalties.router, payroll.router,
          payrecon.router, control.router):
    app.include_router(r, prefix=config.API_PREFIX, dependencies=[Depends(auth.access_guard)])


# «Чаты» (shared WhatsApp inbox): its own guard — personal links from /chats
# work in any browser and sign replies with the operator's name; the bridge
# hook and signed media links carry no user headers.
app.include_router(inbox_router.router, prefix=config.API_PREFIX)
app.include_router(inbox_router.public, prefix=config.API_PREFIX)
# Nova Home CRM (/crm/): cookie session, its own guards inside the router
app.include_router(crm_router.router, prefix=config.API_PREFIX)
for _r in (mehmon_router.public, mehmon_router.crm, mehmon_router.ext):  # E-mehmon: guest's link, CRM page, Chrome extension
    app.include_router(_r, prefix=config.API_PREFIX)
app.include_router(review_agent_router.router, prefix=config.API_PREFIX)  # the owner's Claude chat: chats out, review in
app.include_router(site_router.router, prefix=config.API_PREFIX)  # public price feed for the website widget
# «Оплаты»: same access as the chats page (cookie / personal key / Telegram signature)
app.include_router(cash_router.router, prefix=config.API_PREFIX)


@app.middleware("http")
async def standby_gate(request, call_next):
    """A copy that stepped aside for the cloud server answers with the link only (its data is old)."""
    if getattr(app.state, "standby", False) and request.url.path != f"{config.API_PREFIX}/health":
        return HTMLResponse(standby.page(), status_code=503)
    return await call_next(request)


# who may show our pages in a frame: the CRM itself (chats and payments are frames inside it); the Telegram Mini App
# pages are also opened inside web.telegram.org. No other site can lay an invisible CRM under its own buttons.
_FRAMES = "'self' https://web.telegram.org https://*.telegram.org https://t.me"


@app.middleware("http")
async def security_headers(request, call_next):
    response = await call_next(request)
    h, path = response.headers, request.url.path
    h.setdefault("X-Content-Type-Options", "nosniff")  # a file is never guessed to be a page or a script
    h.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    frames = "'self'" if path.startswith(("/crm", "/g/")) else _FRAMES
    pages = "" if path.startswith(config.API_PREFIX) else "; object-src 'none'; base-uri 'self'"  # a PDF needs the browser's viewer
    h.setdefault("Content-Security-Policy", f"frame-ancestors {frames}{pages}")
    if config.WEBAPP_URL.startswith("https"):
        h.setdefault("Strict-Transport-Security", "max-age=31536000")
    return response


@app.middleware("http")
async def cache_frontend(request, call_next):
    """The app shell (HTML) is always revalidated so updates load without a hard
    refresh; scripts and styles carry ?v=<version> in the shell, so a versioned
    file never changes and is cached for a year (over the tunnel every 304
    round-trip used to cost as much as a page); icons and fonts for a day."""
    response = await call_next(request)
    path = request.url.path
    if path.endswith(("/", ".html")):  # directory indexes (/crm/, /inbox/) too
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    elif path.endswith((".js", ".css")):
        versioned = request.query_params.get("v") == config.APP_VERSION
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable" if versioned else "no-cache, must-revalidate"
    elif path.endswith((".svg", ".png", ".ico", ".woff", ".woff2", ".webmanifest")):
        response.headers["Cache-Control"] = "public, max-age=86400"
    return response


@app.get(f"{config.API_PREFIX}/health")
def health():
    if getattr(app.state, "standby", False):
        return {"status": "standby", "version": config.APP_VERSION}
    return {"status": "ok", "version": config.APP_VERSION, "demo_mode": config.DEMO_MODE, "cloud": standby.CLOUD,
            "last_sync": database.last_sync()}


@app.get(f"{config.API_PREFIX}/me")
def me(request: Request):
    """Return the caller's role, derived from the Telegram Mini App signature."""
    init = request.headers.get("X-Telegram-Init-Data", "")
    okey = request.headers.get("X-Owner-Key", "")
    role = auth.role_from_init(init, okey)
    return {
        "role": role,
        "is_owner": role == "owner",
        "can_payments": role == "owner" or auth.can_payments(init, okey),
        # False → the app was opened from a bare link, not through the bot
        "has_access": auth.has_access(init, okey),
    }


# The app shells carry «?v=NN» on every script/style tag so browsers pick up a
# new build; the number used to be edited by hand in 25 places. The HTML is
# served through this route, which stamps the current APP_VERSION into the
# tags and exposes it as window.NH_VERSION (api.js and the chats iframe use it).
_HTML_PAGES = {"/": "index.html", "/index.html": "index.html", "/crm/": "crm/index.html", "/crm/index.html": "crm/index.html",
               "/inbox/": "inbox/index.html", "/inbox/index.html": "inbox/index.html",
               "/cash/": "cash/index.html", "/cash/index.html": "cash/index.html"}


def _stamped_html(rel: str) -> str:
    import re as _re
    text = (FRONTEND_DIR / rel).read_text(encoding="utf-8")
    text = _re.sub(r"\?v=\d+", f"?v={config.APP_VERSION}", text)
    tag = f'<script>window.NH_VERSION="{config.APP_VERSION}";</script>'
    return text.replace("<head>", "<head>" + tag, 1) if "<head>" in text else tag + text


if FRONTEND_DIR.exists():

    for _path, _rel in _HTML_PAGES.items():
        if (FRONTEND_DIR / _rel).exists():
            app.add_api_route(_path, (lambda rel: (lambda: HTMLResponse(_stamped_html(rel))))(_rel), methods=["GET"], include_in_schema=False)

    @app.get("/g/{token}", include_in_schema=False)
    def guest_checkin_page(token: str):  # the guest's personal link; the page asks the API by the token in its own address
        return HTMLResponse(_stamped_html("checkin/index.html"), headers={
            "Cache-Control": "no-cache, must-revalidate", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow", "X-Frame-Options": "DENY"})

    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
