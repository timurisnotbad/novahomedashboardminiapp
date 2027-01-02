"""Nova Home CRM API (see backend/crm.py). Cookie session; admin-only routes
for users, pipelines, fields and integrations."""
import asyncio
import hmac
import os
import re
import time
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from .. import booking_ext, config, crm, crm_amo, crm_ext, database, docs, inbox, meta_api, rc_push, rc_rates, rc_sync, tg_channels, wazzup

logger = logging.getLogger("nova.crm.api")
router = APIRouter(prefix="/crm", tags=["crm"])


def current_user(request: Request) -> dict:
    u = crm.user_from_token(request.cookies.get(crm.COOKIE, ""))
    if not u:
        raise HTTPException(status_code=401, detail="Войдите в систему")
    return u


def admin_user(user: dict = Depends(current_user)) -> dict:  # noqa: B008
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Только для администратора")
    return user


def _bad(exc: Exception):
    raise HTTPException(status_code=400, detail=str(exc)) from exc


def _set_cookie(resp: Response, user: dict, request: Request | None = None) -> None:
    https = config.WEBAPP_URL.startswith("https")
    if request is not None:  # behind Cloudflare/Caddy the app sees http; the forwarded scheme tells the truth
        https = https or request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "").split(",")[0].strip() == "https"
    resp.set_cookie(crm.COOKIE, crm.make_token(user), max_age=crm.SESSION_DAYS * 86400, httponly=True,
                    samesite="lax", secure=https, path="/")


def client_ip(request: Request) -> str:
    """The visitor's address even behind Cloudflare / Caddy / the tunnel. On the server Caddy is the only door and adds the
    real address itself: anything else in these headers was written by the visitor (to get round the limit of attempts)."""
    if os.environ.get("NOVA_DOCKER") == "1":
        v = request.headers.get("x-forwarded-for", "").split(",")[-1].strip()
        return v[:64] or (request.client.host if request.client else "?")
    for h in ("cf-connecting-ip", "x-real-ip", "x-forwarded-for"):
        v = request.headers.get(h)
        if v:
            return v.split(",")[0].strip()[:64]
    return request.client.host if request.client else "?"


# ---- auth ---------------------------------------------------------------------
class LoginIn(BaseModel):
    email: str
    password: str


class SetupIn(BaseModel):
    name: str = "Администратор"
    email: str
    password: str
    token: str = ""


def _setup_token() -> str:
    """First-run protection: creating the admin needs the code from
    data/setup_token.txt (written at start-up and logged) unless the request
    comes from the machine itself. A fresh install on a public address must not
    hand the admin account to the first visitor."""
    path = config.BASE_DIR / "data" / "setup_token.txt"
    try:
        tok = path.read_text(encoding="utf-8").strip()
        if len(tok) >= 12:
            return tok
    except OSError:
        pass
    import secrets
    tok = secrets.token_hex(6).upper()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(tok, encoding="utf-8")
    except OSError:
        pass
    logger.warning("CRM first run: setup code %s (also in data/setup_token.txt)", tok)
    return tok


@router.get("/session")
def session(request: Request):
    u = crm.user_from_token(request.cookies.get(crm.COOKIE, ""))
    need = not crm.has_users()
    local = request.client and request.client.host in ("127.0.0.1", "::1")
    if need and not local:
        _setup_token()  # make sure the code exists and is logged
    return {"user": u, "setup_needed": need, "setup_code_required": bool(need and not local),
            "version": config.APP_VERSION, "times": crm.default_times()}


@router.post("/setup")
def setup(payload: SetupIn, request: Request, response: Response):
    if crm.has_users():
        raise HTTPException(status_code=403, detail="Администратор уже создан")
    local = request.client and request.client.host in ("127.0.0.1", "::1")
    if not local and not hmac.compare_digest((payload.token or "").strip().upper(), _setup_token()):
        raise HTTPException(status_code=403, detail="Неверный код первого запуска: он лежит в файле data/setup_token.txt на сервере и в логе")
    try:
        u = crm.create_user(payload.name, payload.email, payload.password, "admin")
    except ValueError as exc:
        _bad(exc)
    _set_cookie(response, u, request)
    return {"user": u}


_fails: dict[str, list[float]] = {}  # ip -> timestamps of failed logins


@router.post("/login")
def login(payload: LoginIn, request: Request, response: Response):
    import time
    now = time.time()
    for k in [k for k, v in _fails.items() if not v or now - v[-1] > 600]:  # forget old entries
        _fails.pop(k, None)
    keys = (f"ip:{client_ip(request)}", f"email:{(payload.email or '').strip().lower()[:120]}")
    for k in keys:
        if len([t for t in _fails.get(k, []) if now - t < 600]) >= (10 if k.startswith("ip:") else 200):  # by e-mail much later: a stranger must not lock the owner out
            raise HTTPException(status_code=429, detail="Слишком много попыток — подождите 10 минут")
    u = crm.login(payload.email, payload.password)
    if not u:
        for k in keys:
            _fails[k] = [t for t in _fails.get(k, []) if now - t < 600] + [now]
        raise HTTPException(status_code=401, detail="Неверный email или пароль")
    for k in keys:
        _fails.pop(k, None)
    _set_cookie(response, u, request)
    return {"user": u}


@router.post("/logout")
def logout(request: Request, response: Response):
    u = crm.user_from_token(request.cookies.get(crm.COOKIE, ""))
    if u:
        crm.bump_tver(u["id"])  # «Выйти» invalidates the cookie on every device, not just this one
    response.delete_cookie(crm.COOKIE, path="/")
    return {"ok": True}


# ---- users --------------------------------------------------------------------
class UserIn(BaseModel):
    name: str | None = None
    email: str | None = None
    password: str | None = None
    role: str | None = None
    active: bool | None = None


@router.get("/users")
def users(user: dict = Depends(current_user)):  # noqa: B008
    return crm.list_users()


@router.post("/users")
def add_user(payload: UserIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return crm.create_user(payload.name or "", payload.email or "", payload.password or "", payload.role or "manager")
    except ValueError as exc:
        _bad(exc)


@router.patch("/users/{uid}")
def edit_user(uid: int, payload: UserIn, user: dict = Depends(admin_user)):  # noqa: B008
    if uid == user["id"] and (payload.active is False or (payload.role and payload.role != "admin")):
        raise HTTPException(status_code=400, detail="Нельзя заблокировать или понизить себя")
    try:
        return crm.update_user(uid, payload.name, payload.email, payload.password, payload.role, payload.active)
    except ValueError as exc:
        _bad(exc)


class PasswordIn(BaseModel):
    password: str
    current: str = ""


@router.get("/me/telegram")
def me_telegram(user: dict = Depends(current_user)):  # noqa: B008
    from .. import alerts
    return alerts.status(user["id"])


@router.post("/me/telegram/prefs")
def me_telegram_prefs(data: dict, user: dict = Depends(current_user)):  # noqa: B008
    from .. import alerts
    return {"prefs": alerts.set_prefs(user["id"], data)}


@router.post("/me/telegram/code")
def me_telegram_code(user: dict = Depends(current_user)):  # noqa: B008
    return {"code": crm.link_code(user["id"])}


@router.post("/me/telegram/unlink")
def me_telegram_unlink(user: dict = Depends(current_user)):  # noqa: B008
    crm.unlink_telegram(user["id"])
    return {"ok": True}


# ---- apartment photos (sent by the assistant and from the booking card) ---------------
@router.get("/apartments/photos")
def apartment_photos(user: dict = Depends(current_user)):  # noqa: B008
    return crm.apartment_photos()


@router.post("/apartments/{apartment}/photos")
async def apartment_photo_add(apartment: str, request: Request, user: dict = Depends(admin_user)):  # noqa: B008
    """Raw image body (Content-Type image/*), like the chat file upload."""
    body = await request.body()
    mime = (request.headers.get("content-type") or "").split(";")[0].strip()
    if not body or len(body) > 8_000_000:
        raise HTTPException(status_code=400, detail="Пустой файл или больше 8 МБ")
    if mime not in ("image/jpeg", "image/png", "image/webp"):
        raise HTTPException(status_code=400, detail="Нужно фото JPG, PNG или WebP")
    return crm.add_apartment_photo(apartment.strip().upper()[:40], body, mime)


@router.delete("/apartments/photos/{photo_id}")
def apartment_photo_del(photo_id: int, user: dict = Depends(admin_user)):  # noqa: B008
    crm.delete_apartment_photo(photo_id)
    return {"ok": True}


# ---- RealtyCalendar prices ------------------------------------------------------------
@router.get("/rc/rates")
def rc_rates_status(user: dict = Depends(current_user)):  # noqa: B008
    from .. import rc_rates
    return rc_rates.status()


@router.post("/rc/rates/sync")
def rc_rates_sync(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import rc_rates
    r = rc_rates.sync(force=True)
    r["status"] = rc_rates.status()
    return r


@router.get("/rc/rates/quote")
def rc_rates_quote(checkin: str, checkout: str, user: dict = Depends(current_user)):  # noqa: B008
    from .. import ai
    return ai.availability(_date(checkin), _date(checkout))


# ---- AI assistant settings ----------------------------------------------------------
@router.get("/ai/settings")
def ai_settings(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import ai
    return ai.settings()


@router.post("/ai/settings")
def ai_settings_save(payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import ai
    return ai.save_settings(payload or {})


@router.get("/ai/stats")
def ai_stats(user: dict = Depends(current_user)):  # noqa: B008
    from .. import ai
    return ai.stats()


@router.post("/ai/examples/import")
def ai_examples_import(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import ai
    return {"imported": ai.import_examples()}


@router.post("/ai/learn")
def ai_learn(user: dict = Depends(admin_user)):  # noqa: B008
    """«Изучить переписки»: example pairs from history + a style memo written by the model."""
    from .. import ai
    if not ai.enabled():
        raise HTTPException(status_code=400, detail="Ключ API не задан")
    imported = ai.import_examples()
    try:
        r = ai.learn_style()
        f = ai.learn_facts()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=424, detail=config.redact(str(exc))[:300]) from exc
    r["imported"] = imported
    r["facts"] = f
    return r


@router.get("/ai/lessons")
def ai_lessons(user: dict = Depends(current_user)):  # noqa: B008
    from .. import ai
    return ai.lessons_list(200, all_rows=True)


@router.post("/ai/lessons")
def ai_lesson_add(payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import ai
    lid = ai.add_lesson(str(payload.get("text") or ""), "manual")
    if not lid:
        raise HTTPException(status_code=400, detail="Пустой урок")
    return {"id": lid}


@router.post("/ai/lessons/{lesson_id}")
def ai_lesson_set(lesson_id: int, payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import ai
    ai.set_lesson(lesson_id, active=payload.get("active"), text=payload.get("text"), delete=bool(payload.get("delete")))
    return {"ok": True}


@router.post("/ai/test")
def ai_test(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import ai
    if not ai.enabled():
        raise HTTPException(status_code=400, detail="Ключ API не задан")
    try:
        return ai.test_call()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=424, detail=config.redact(str(exc))[:300]) from exc


@router.get("/apartments/info")
def apartments_info(user: dict = Depends(current_user)):  # noqa: B008
    return {"items": crm.apartment_info(), "review_url": crm.get_setting("review_url", ""), "vars": list(crm.APT_VARS)}


@router.post("/apartments/info")
def apartments_info_save(payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    if "review_url" in payload:
        crm.set_setting("review_url", str(payload.get("review_url") or "").strip()[:300])
    return {"items": crm.save_apartment_info(payload.get("items") or []), "review_url": crm.get_setting("review_url", "")}


@router.post("/me/password")
def my_password(payload: PasswordIn, request: Request, response: Response, user: dict = Depends(current_user)):  # noqa: B008
    if not crm.login(user["email"], payload.current or ""):
        raise HTTPException(status_code=400, detail="Текущий пароль неверный")
    try:
        u = crm.update_user(user["id"], password=payload.password)
    except ValueError as exc:
        _bad(exc)
    _set_cookie(response, u, request)  # the token version changed
    return {"ok": True}


# ---- home ---------------------------------------------------------------------
@router.get("/dashboard")
def dashboard(user: dict = Depends(current_user)):  # noqa: B008
    d = crm_ext.dashboard(user["id"])
    d["wa"] = inbox.bridge_status().get("status")
    from .. import analytics, chat_review
    d["features"] = {**(d.get("features") or {}), "review_public": chat_review.public()}
    if user.get("role") == "admin" or chat_review.public():
        try:
            d["review"] = chat_review.brief()
            if user.get("role") != "admin":
                d["review"]["error"] = ""
            d["speed"] = analytics.reply_stats(7)
        except Exception:  # noqa: BLE001 - the home page opens whatever happens to the review
            logger.exception("home: chat review failed")
    if user.get("role") != "admin":
        d["numbers"] = {k: v for k, v in (d.get("numbers") or {}).items() if k in ("occupancy", "occupied", "available", "free", "occupancy_d", "week_ahead", "calendar", "spark_occupancy")}
    return d


@router.get("/search")
def search(q: str = "", user: dict = Depends(current_user)):  # noqa: B008
    return crm_ext.search(q)


@router.get("/home")
def home(user: dict = Depends(current_user)):  # noqa: B008
    d = crm_amo.home(user["id"])
    d["wa"] = inbox.bridge_status().get("status")
    return d


def _date(value, default: str | None = None) -> str:
    """A ?date= / ?start= parameter as YYYY-MM-DD, or 400 (garbage used to
    reach SQL string comparisons and quietly return nothing)."""
    v = str(value or "").strip()[:10]
    if not v and default:
        return default
    try:
        return crm.date.fromisoformat(v).isoformat()
    except ValueError:
        raise HTTPException(status_code=400, detail="Дата в формате ГГГГ-ММ-ДД") from None


@router.get("/report/arrivals")
def report_arrivals(date: str | None = None, user: dict = Depends(current_user)):  # noqa: B008
    return crm.arrivals_report(_date(date, crm.date.today().isoformat()))


@router.post("/report/arrivals/send")
def report_arrivals_send(payload: dict | None = None, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm.send_arrivals_report(_date((payload or {}).get("date"), crm.date.today().isoformat()), user["name"])
    except ValueError as exc:
        _bad(exc)


@router.post("/bookings/{bid}/eta")
def booking_eta(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return {"ok": True, "eta": crm.set_eta(bid, str(payload.get("eta") or ""), str(payload.get("note") or ""), user["name"])}
    except ValueError as exc:
        _bad(exc)


@router.get("/badges")
async def badges(rev: int = 0, wait: float = 0, user: dict = Depends(current_user)):  # noqa: B008
    """Sidebar counters + the latest incoming message (sound / popup in the shell).
    With rev+wait the request is held until the inbox changes (long-poll)."""
    from starlette.concurrency import run_in_threadpool
    if wait > 0:
        await inbox.wait_for_change(rev, wait)
    return await run_in_threadpool(_badges, user)


def _badges(user: dict) -> dict:
    from datetime import date as _date, timedelta as _td
    with database.get_conn() as conn:
        # one metric everywhere: chats waiting for an answer (not a sum of messages)
        unread = conn.execute("SELECT COUNT(*) FROM inbox_chats WHERE unread > 0").fetchone()[0]
        # today and the last week: a pile of forgotten old tasks must not turn the badge into «1194»
        week_ago = (_date.today() - _td(days=7)).isoformat()
        mine = conn.execute(f"SELECT COUNT(*) FROM crm_tasks WHERE status = 'open' AND {crm.MANUAL_ONLY} AND assignee_uid = ? AND due <= ? AND due >= ?",
                            (user["id"], crm._view_until("today"), week_ago)).fetchone()[0]  # noqa: SLF001
        last = conn.execute(
            "SELECT m.id, m.chat_id, m.kind, m.text, m.at, c.name, c.push_name, c.phone, c.channel FROM inbox_messages m "
            "JOIN inbox_chats c ON c.id = m.chat_id WHERE m.direction = 'in' ORDER BY m.id DESC LIMIT 1").fetchone()
    latest = None
    if last:
        latest = {"id": last["id"], "chat_id": last["chat_id"], "at": last["at"], "channel": inbox.CHANNELS.get(last["channel"] or "wa", "WhatsApp"),
                  "title": last["name"] or last["push_name"] or (("+" + last["phone"]) if last["phone"] else "Гость"),
                  "text": inbox._preview(last["kind"], last["text"])}  # noqa: SLF001
    return {"unread": unread, "my_open_tasks": mine, "latest": latest, "rev": inbox.rev_hint()}


# ---- pipelines & fields -------------------------------------------------------
class PipelineIn(BaseModel):
    name: str
    stages: list[dict]


@router.get("/pipelines")
def get_pipelines(user: dict = Depends(current_user)):  # noqa: B008
    return crm.pipelines()


@router.post("/deals/backfill")
async def deals_backfill(user: dict = Depends(admin_user)):  # noqa: B008
    """«Создать сделки из чатов» + move booking deals along the stay."""
    loop = asyncio.get_event_loop()
    n = await loop.run_in_executor(None, crm_amo.backfill_deals)
    await loop.run_in_executor(None, crm_ext.ensure_flow_stages)
    from .. import deal_sort
    m = await loop.run_in_executor(None, deal_sort.run)
    m += await loop.run_in_executor(None, crm_ext.booking_flow)
    return {"created": n, "moved": m}


@router.post("/pipelines")
def add_pipeline(payload: PipelineIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return crm.save_pipeline(None, payload.name, payload.stages)
    except ValueError as exc:
        _bad(exc)


@router.put("/pipelines/{pid}")
def put_pipeline(pid: int, payload: PipelineIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return crm.save_pipeline(pid, payload.name, payload.stages)
    except ValueError as exc:
        _bad(exc)


@router.delete("/pipelines/{pid}")
def del_pipeline(pid: int, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        crm.delete_pipeline(pid)
    except ValueError as exc:
        _bad(exc)
    return {"ok": True}


class FieldIn(BaseModel):
    name: str
    type: str = "text"
    options: list[str] = []
    entity: str = "client"


@router.get("/fields")
def get_fields(entity: str = "", user: dict = Depends(current_user)):  # noqa: B008
    return crm.fields(entity or None)


@router.post("/fields")
def add_field(payload: FieldIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return crm.save_field(None, payload.name, payload.type, payload.options, payload.entity)
    except ValueError as exc:
        _bad(exc)


@router.put("/fields/{fid}")
def put_field(fid: int, payload: FieldIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return crm.save_field(fid, payload.name, payload.type, payload.options, payload.entity)
    except ValueError as exc:
        _bad(exc)


@router.delete("/fields/{fid}")
def del_field(fid: int, user: dict = Depends(admin_user)):  # noqa: B008
    crm.delete_field(fid)
    return {"ok": True}


class OrderIn(BaseModel):
    ids: list[int]


@router.post("/fields/order")
def order_fields(payload: OrderIn, user: dict = Depends(admin_user)):  # noqa: B008
    crm.reorder("crm_fields", payload.ids)
    return {"ok": True}


# ---- clients ------------------------------------------------------------------
@router.get("/clients")
def get_clients(q: str = "", history: int = 0, status: str | None = None, user: dict = Depends(current_user)):  # noqa: B008
    rows = crm_ext.clients_with_history(q) if history else crm.clients(q)
    if status is not None:
        rows = [c for c in rows if (c.get("status") or "") == status]
    return rows


@router.get("/clients/statuses")
def get_client_statuses(user: dict = Depends(current_user)):  # noqa: B008
    with database.get_conn() as conn:
        counts = {r[0] or "": r[1] for r in conn.execute("SELECT status, COUNT(*) FROM crm_clients GROUP BY status").fetchall()}
    items = crm.client_statuses()
    for it in items:
        it["n"] = counts.get(it["name"], 0)
    return {"items": items, "text": crm.get_setting("client_statuses", crm.DEFAULT_CLIENT_STATUSES),
            "default": crm.DEFAULT_CLIENT_STATUSES, "none": counts.get("", 0)}


class StatusesIn(BaseModel):
    text: str


@router.post("/clients/statuses")
def set_client_statuses(payload: StatusesIn, user: dict = Depends(admin_user)):  # noqa: B008
    crm.set_setting("client_statuses", payload.text.strip())
    return {"ok": True, "items": crm.client_statuses()}


@router.post("/clients/{cid}/status")
def set_client_status(cid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    if not crm.get_client(cid):
        raise HTTPException(status_code=404, detail="Клиент не найден")
    crm.set_client_status(cid, payload.get("status") or "")
    return {"ok": True}


@router.get("/clients/export.xlsx")
def export_clients(user: dict = Depends(admin_user)):  # noqa: B008
    from fastapi.responses import Response as RawResponse
    data = crm_ext.export_clients_xlsx()
    name = f"nova-clients-{crm._now()[:10]}.xlsx"
    return RawResponse(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                       headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/backup/guests.xlsx")
def backup_guests(user: dict = Depends(admin_user)):  # noqa: B008
    """«Резервная копия гостей»: client cards + every booking (also the ones gone from the calendar) + every guest."""
    from fastapi.responses import Response as RawResponse
    from .. import backup
    data = backup.guests_xlsx()
    name = f"nova-guests-backup-{crm._now()[:10]}.xlsx"
    return RawResponse(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                       headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/backup/status")
def backup_status(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import backup
    return backup.status()


@router.post("/clients")
def add_client(payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm.save_client(None, payload)
    except ValueError as exc:
        _bad(exc)


@router.post("/clients/import")
def import_clients(user: dict = Depends(admin_user)):  # noqa: B008
    return {"added": crm.import_clients()}


@router.get("/clients/{cid}")
def get_client(cid: int, user: dict = Depends(current_user)):  # noqa: B008
    c = crm.get_client(cid)
    if not c:
        raise HTTPException(status_code=404, detail="Клиент не найден")
    return c


def _push_client_bg(cid: int, who: str, only_booking: int | None = None) -> None:
    import threading

    def go():
        try:
            r = rc_push.push_client(cid, who, only_booking)
            if r.get("errors"):
                logger.warning("client %s → RC: %s", cid, r["errors"])
        except Exception:  # noqa: BLE001
            logger.exception("client → RC push failed")
    if not config.DEMO_MODE:
        from .. import bg
        bg.run(go)


@router.put("/clients/{cid}")
def put_client(cid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        c = crm.save_client(cid, payload)
    except ValueError as exc:
        _bad(exc)
    _push_client_bg(cid, user["name"], payload.get("booking_id"))
    c["rc_push"] = not config.DEMO_MODE and crm.get_setting("rc_sync_clients", "1") == "1"
    return c


@router.post("/clients/{cid}/push")
def push_client_now(cid: int, user: dict = Depends(current_user)):  # noqa: B008
    """«В календарь»: send the guest card to RealtyCalendar right now and report."""
    try:
        return rc_push.push_client(cid, user["name"])
    except rc_push.RCError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


@router.delete("/clients/{cid}")
def del_client(cid: int, user: dict = Depends(admin_user)):  # noqa: B008
    crm.delete_client(cid)
    return {"ok": True}


@router.post("/clients/{cid}/chat")
def client_chat(cid: int, payload: dict | None = None, user: dict = Depends(current_user)):  # noqa: B008
    """Open (or start) a chat with the client in WhatsApp (default) or Telegram ({"channel": "tg"})."""
    channel = (payload or {}).get("channel") or "wa"
    group = ("tg", "wztg") if channel == "tg" else inbox.WA_LIKE
    c = crm.get_client(cid)
    if not c:
        raise HTTPException(status_code=404, detail="Клиент не найден")
    for ch in crm.client_chats(cid):  # an existing conversation in that messenger
        if ch["channel"] in group:
            return {"chat_id": ch["id"]}
    if not c.get("phone"):
        raise HTTPException(status_code=400, detail="У клиента нет телефона")
    try:
        chat = inbox.start_chat(c["phone"], c.get("name") or "", channel)  # QR bridge / Wazzup / Telegram account
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=f"Не удалось открыть чат: {exc}") from exc
    with database.get_conn() as conn:
        conn.execute("UPDATE crm_clients SET chat_id = COALESCE(chat_id, ?) WHERE id = ?", (chat["id"], cid))
    return {"chat_id": chat["id"]}


# ---- push notifications (phones & computers) ----------------------------------------
@router.get("/push")
def push_status(user: dict = Depends(current_user)):  # noqa: B008
    return docs_push_status(user)


def docs_push_status(user: dict) -> dict:
    from .. import webpush
    st = webpush.status(user["id"])
    st.update({"delay": crm.get_setting("notify_delay", "2"), "escalate": crm.get_setting("notify_escalate", "10"),
               "push": crm.get_setting("notify_push", "1") == "1", "telegram": crm.get_setting("notify_telegram", "1") == "1"})
    return st


@router.post("/push/subscribe")
def push_subscribe(payload: dict, request: Request, user: dict = Depends(current_user)):  # noqa: B008
    from .. import webpush
    try:
        n = webpush.subscribe(user["id"], payload.get("subscription") or payload, request.headers.get("user-agent", ""))
    except ValueError as exc:
        _bad(exc)
    return {"ok": True, "mine": n}


@router.post("/push/unsubscribe")
def push_unsubscribe(payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    from .. import webpush
    webpush.unsubscribe(user["id"], payload.get("endpoint") or "")
    return {"ok": True}


@router.post("/push/test")
def push_test(user: dict = Depends(current_user)):  # noqa: B008
    from .. import webpush
    n = webpush.send_to([user["id"]], "Nova Home CRM", "Уведомления на этом устройстве работают", "/crm/#messages", "nh-test")
    return {"sent": n}


@router.get("/app/news")
async def app_news_wait(request: Request, after: int = -1, wait: int = 0, device: str = ""):
    """The Android app: news newer than `after`, held for up to `wait` seconds while there is none. The first call
    (after = -1) only says where to begin."""
    from .. import app_news
    loop = asyncio.get_event_loop()
    cookie = request.cookies.get(crm.COOKIE, "")
    user = await loop.run_in_executor(None, crm.user_from_token, cookie)
    if not user:
        if not cookie or app_news.say_login(device or cookie):
            raise HTTPException(status_code=401, detail="Войдите в систему")
        # the app rings «войдите в CRM» on every 401 and asks again in seconds: once told, it gets a slow refusal it is silent about
        until = time.monotonic() + max(0, min(wait, 90))
        while time.monotonic() < until and not await request.is_disconnected():
            await asyncio.sleep(1)
        raise HTTPException(status_code=503, detail="Войдите в систему")
    await loop.run_in_executor(None, app_news.touch, user["id"], device)
    if after < 0 or after > app_news.last:
        return {"last": app_news.last, "items": []}
    until, seen = time.monotonic() + max(0, min(wait, 240)), after
    while True:
        if app_news.last > seen:
            seen = app_news.last
            items = await loop.run_in_executor(None, app_news.fetch, user["id"], after)
            if items:
                current_user(request)  # signed out or switched off while waiting: nothing is told
                return {"last": seen, "items": items}
        if time.monotonic() >= until or await request.is_disconnected():
            return {"last": seen, "items": []}
        await asyncio.sleep(1)


class NotifyIn(BaseModel):
    delay: int | None = None
    escalate: int | None = None
    push: bool | None = None
    telegram: bool | None = None


@router.post("/push/settings")
def push_settings(payload: NotifyIn, user: dict = Depends(admin_user)):  # noqa: B008
    if payload.delay is not None:
        crm.set_setting("notify_delay", str(max(0, min(payload.delay, 120))))
    if payload.escalate is not None:
        crm.set_setting("notify_escalate", str(max(0, min(payload.escalate, 240))))
    if payload.push is not None:
        crm.set_setting("notify_push", "1" if payload.push else "0")
    if payload.telegram is not None:
        crm.set_setting("notify_telegram", "1" if payload.telegram else "0")
    return {"ok": True}


# ---- documents (PDF) & email ----------------------------------------------------
class SelectorsIn(BaseModel):
    text: str


@router.post("/channels/booking_ext/catchup")
def ext_catchup(payload: dict | None = None, user: dict = Depends(admin_user)):  # noqa: B008
    """«Догрузить пропущенное»: re-read the extranet list for the last N days (default 7)."""
    days = max(1, min(int((payload or {}).get("days") or 7), 60))
    since = (crm.datetime.now() - crm.timedelta(days=days)).isoformat(timespec="seconds")
    return booking_ext.start_catchup(since, f"вручную, {days} дн.")


@router.post("/channels/booking_ext/import")
def ext_import(payload: dict | None = None, user: dict = Depends(admin_user)):  # noqa: B008
    """Start / stop the history import (the extension walks every thread while the PC is idle)."""
    booking_ext.set_import(bool((payload or {}).get("on", True)))
    return booking_ext.import_status()


@router.post("/channels/booking_ext/selectors")
def set_ext_selectors(payload: SelectorsIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return booking_ext.set_selectors(payload.text)
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=f"JSON не разобран: {exc}") from exc


@router.get("/company")
def get_company(user: dict = Depends(current_user)):  # noqa: B008
    return docs.company()


@router.post("/company")
def set_company(payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    return docs.set_company(payload)


@router.get("/bookings/{bid}/documents")
def booking_documents(bid: int, user: dict = Depends(current_user)):  # noqa: B008
    return docs.documents(booking_id=bid)


@router.post("/bookings/{bid}/documents")
def make_document(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return docs.create_document(bid, payload.get("kind") or "invoice", user["id"], payload.get("lang") or "ru", payload.get("amount"))
    except ValueError as exc:
        _bad(exc)


@router.post("/bookings/{bid}/documents/send")
async def send_documents(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    chat_id = int(payload.get("chat_id") or 0)
    if not chat_id:
        raise HTTPException(status_code=400, detail="Выберите чат гостя")
    try:
        return await asyncio.get_event_loop().run_in_executor(None, lambda: docs.send_to_chat(bid, chat_id, payload.get("kinds") or [], user["id"], user["name"], payload.get("lang")))
    except ValueError as exc:
        _bad(exc)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=424, detail=config.redact(str(exc))[:300]) from exc


@router.post("/bookings/{bid}/documents/pdf")
def document_for_download(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return docs.document_for_download(bid, payload.get("kind") or "confirmation", user["id"], payload.get("lang") or "ru")
    except ValueError as exc:
        _bad(exc)


@router.get("/documents/{did}.pdf")
def document_pdf(did: int, dl: int = 0, user: dict = Depends(current_user)):  # noqa: B008
    d = docs.get_document(did)
    if not d:
        raise HTTPException(status_code=404, detail="Документ не найден")
    try:
        pdf = docs.render_pdf(d)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"PDF не собрался: {exc}") from exc
    from fastapi.responses import Response as RawResponse
    return RawResponse(pdf, media_type="application/pdf",
                       headers={"Content-Disposition": f"{'attachment' if dl else 'inline'}; filename=\"{re.sub(r'[^A-Za-z0-9._-]', '_', str(d['number']))}.pdf\""})


@router.delete("/documents/{did}")
def del_document(did: int, user: dict = Depends(current_user)):  # noqa: B008
    docs.delete_document(did)
    return {"ok": True}


class EmailIn(BaseModel):
    to: str
    subject: str = ""
    text: str = ""
    doc_id: int | None = None
    booking_id: int | None = None
    client_id: int | None = None


@router.get("/email")
def email_status(user: dict = Depends(current_user)):  # noqa: B008
    return docs.email_status()


@router.post("/email")
def email_send(payload: EmailIn, user: dict = Depends(current_user)):  # noqa: B008
    import email.utils as _eu
    to = (_eu.parseaddr(payload.to or "")[1] or "").strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", to):
        raise HTTPException(status_code=400, detail="Некорректный адрес получателя")
    if user["role"] != "admin":
        # a manager sends only to addresses the CRM already knows for this guest/booking
        known = set()
        with database.get_conn() as conn:
            if payload.client_id:
                r = conn.execute("SELECT email FROM crm_clients WHERE id = ?", (payload.client_id,)).fetchone()
                known.add((r["email"] or "").lower() if r else "")
            if payload.booking_id:
                r = conn.execute("SELECT client_email FROM bookings WHERE id = ?", (payload.booking_id,)).fetchone()
                known.add((r["client_email"] or "").lower() if r else "")
        if to not in known:
            raise HTTPException(status_code=403, detail="Менеджер может писать только на email гостя из карточки или брони")
    payload.to = to
    att = []
    if payload.doc_id:
        d = docs.get_document(payload.doc_id)
        if not d:
            raise HTTPException(status_code=404, detail="Документ не найден")
        att.append((f"{d['number']}.pdf", docs.render_pdf(d), "application/pdf"))
    try:
        return docs.send_email(payload.to, payload.subject, payload.text, att, user["name"],
                               payload.booking_id, payload.client_id, payload.doc_id)
    except ValueError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


# ---- deals --------------------------------------------------------------------
class LinkIn(BaseModel):
    chat_id: int


@router.get("/deals")
def get_deals(pipeline: int | None = None, q: str = "", user: dict = Depends(current_user)):  # noqa: B008
    return crm.deals(pipeline, q=q)


@router.get("/kanban")
def kanban(pipeline: int, q: str = "", user: dict = Depends(current_user)):  # noqa: B008
    return crm_amo.kanban(pipeline, q)


@router.post("/deals")
def add_deal(payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        d = crm.save_deal(None, payload, user["id"])
    except ValueError as exc:
        _bad(exc)
    crm_amo.autolink(d["id"])
    return d


@router.get("/deals/{did}")
def get_deal(did: int, user: dict = Depends(current_user)):  # noqa: B008
    d = crm.get_deal(did)
    if not d:
        raise HTTPException(status_code=404, detail="Сделка не найдена")
    d["chats"] = crm_amo.deal_chats(did)
    with database.get_conn() as conn:
        d["log"] = [dict(r) for r in conn.execute(
            "SELECT * FROM crm_auto_log WHERE dedupe LIKE ? ORDER BY id DESC LIMIT 10", (f"stage:%:d{did}:%",)).fetchall()]
    return d


class NoteIn(BaseModel):
    text: str


@router.post("/deals/{did}/notes")
def deal_note(did: int, payload: NoteIn, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm_amo.add_note(payload.text, user["name"], deal_id=did)
    except ValueError as exc:
        _bad(exc)


@router.delete("/notes/{nid}")
def del_note(nid: int, user: dict = Depends(current_user)):  # noqa: B008
    crm_amo.delete_note(nid)
    return {"ok": True}


@router.post("/clients/{cid}/notes")
def client_note(cid: int, payload: NoteIn, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm_amo.add_note(payload.text, user["name"], client_id=cid)
    except ValueError as exc:
        _bad(exc)


@router.post("/deals/{did}/chats")
def deal_link_chat(did: int, payload: LinkIn, user: dict = Depends(current_user)):  # noqa: B008
    crm_amo.link_chat(did, payload.chat_id)
    return {"ok": True}


@router.delete("/deals/{did}/chats/{chat_id}")
def deal_unlink_chat(did: int, chat_id: int, user: dict = Depends(current_user)):  # noqa: B008
    crm_amo.unlink_chat(did, chat_id)
    return {"ok": True}


class DealSendIn(BaseModel):
    chat_id: int
    text: str


@router.post("/deals/{did}/send")
def deal_send(did: int, payload: DealSendIn, user: dict = Depends(current_user)):  # noqa: B008
    try:
        m = inbox.send(payload.chat_id, user["name"], payload.text[:4000])
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc
    crm_amo.link_chat(did, payload.chat_id)
    return m


@router.get("/unsorted")
def get_unsorted(user: dict = Depends(current_user)):  # noqa: B008
    return crm_amo.unsorted()


class AcceptIn(BaseModel):
    pipeline_id: int | None = None


@router.post("/unsorted/{chat_id}/accept")
def accept_unsorted(chat_id: int, payload: AcceptIn, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm_amo.accept(chat_id, user["id"], payload.pipeline_id)
    except ValueError as exc:
        _bad(exc)


@router.post("/unsorted/{chat_id}/reject")
def reject_unsorted(chat_id: int, user: dict = Depends(current_user)):  # noqa: B008
    crm_amo.reject(chat_id)
    return {"ok": True}


@router.get("/chats/{chat_id}/deal")
def chat_deal(chat_id: int, user: dict = Depends(current_user)):  # noqa: B008
    return {"deal_id": crm_amo.deal_for_chat(chat_id)}


@router.patch("/deals/{did}")
def patch_deal(did: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm.save_deal(did, payload, user["id"])
    except ValueError as exc:
        _bad(exc)


@router.delete("/deals/{did}")
def del_deal(did: int, user: dict = Depends(current_user)):  # noqa: B008
    crm.delete_deal(did)
    return {"ok": True}


@router.post("/bookings/{bid}/deal")
def booking_deal(bid: int, user: dict = Depends(current_user)):  # noqa: B008
    try:
        d = crm.deal_for_booking(bid, user["id"])
    except ValueError as exc:
        _bad(exc)
    crm_amo.autolink(d["id"])
    return d


# ---- tasks --------------------------------------------------------------------
@router.get("/tasks")
def get_tasks(mine: int = 0, status: str = "open", booking: int = 0, group: str = "", view: str = "", limit: int = 500, offset: int = 0,
              user: dict = Depends(current_user)):  # noqa: B008
    """view = today | week | all (open tasks due by tonight / within 7 days / every one)."""
    if group == "booking":
        return crm.tasks_by_booking(user["id"] if mine else None, status)
    return crm.tasks(user["id"] if mine else None, status if status != "all" else None, booking_id=booking or None,
                     view=view if view in ("today", "week") else None, limit=limit, offset=offset)


@router.post("/tasks")
def add_task(payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm.save_task(None, payload, user["id"])
    except ValueError as exc:
        _bad(exc)


@router.patch("/tasks/{tid}")
def patch_task(tid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm.save_task(tid, payload, user["id"])
    except ValueError as exc:
        _bad(exc)


@router.post("/tasks/{tid}/send")
def send_task_message(tid: int, user: dict = Depends(current_user)):  # noqa: B008
    """A checklist message task: send it to the guest now and close the task."""
    try:
        return crm_ext.send_task_message(tid, user["name"], force=True)
    except ValueError as exc:
        _bad(exc)


@router.delete("/tasks/{tid}")
def del_task(tid: int, user: dict = Depends(current_user)):  # noqa: B008
    crm.delete_task(tid)
    return {"ok": True}


# ---- bookings -----------------------------------------------------------------
@router.get("/bookings/{bid}/card")
def booking_card(bid: int, user: dict = Depends(current_user)):  # noqa: B008
    b = crm_ext.booking_card(bid)
    if not b:
        raise HTTPException(status_code=404, detail="Бронь не найдена")
    return b


@router.get("/bookings/{bid}/tasks")
def booking_tasks(bid: int, user: dict = Depends(current_user)):  # noqa: B008
    return crm.tasks(booking_id=bid)


@router.post("/bookings/{bid}/checklist")
def booking_checklist(bid: int, payload: dict | None = None, user: dict = Depends(current_user)):  # noqa: B008
    """Create the checklist tasks for a booking from the template (Интеграции → Чек-лист брони)."""
    payload = payload or {}
    try:
        return crm.create_checklist(bid, user["id"], payload.get("assignee_uid") or None, force=True)
    except ValueError as exc:
        _bad(exc)


@router.get("/checklist")
def checklist_settings(user: dict = Depends(current_user)):  # noqa: B008
    return {"steps": crm.steps(), "default": crm.DEFAULT_STEPS, "auto": crm.get_setting("auto_checklist", "1") == "1",
            "bilingual": crm.get_setting("auto_bilingual", "1") == "1",
            "vars": ["имя", "объект", "блок", "заезд время", "выезд время", "время заезда", "время выезда", "дата заезда", "дата выезда", "ночей", "сумма", "долг", "оплачено", "телефон", "адрес", "телефон компании",
                     "код домофона", "ключи", "ключи при выезде", "wifi", "заметка квартиры", "ссылка на отзыв"]}


class ChecklistIn(BaseModel):
    steps: list | None = None
    auto: bool | None = None
    reset: bool | None = None
    bilingual: bool | None = None


@router.post("/checklist")
def set_checklist(payload: ChecklistIn, user: dict = Depends(admin_user)):  # noqa: B008
    if payload.reset:
        crm.set_setting("booking_steps", "")
        crm.set_setting("booking_checklist", "")
    elif payload.steps is not None:
        crm.save_steps(payload.steps)
    if payload.auto is not None:
        crm.set_setting("auto_checklist", "1" if payload.auto else "0")
    if payload.bilingual is not None:
        crm.set_setting("auto_bilingual", "1" if payload.bilingual else "0")
    return {"ok": True, "steps": crm.steps()}


@router.post("/checklist/preview")
def checklist_preview_text(payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    """How a step's message reads for a real booking (the next check-in by default)."""
    with database.get_conn() as conn:
        bid = payload.get("booking_id")
        r = conn.execute("SELECT * FROM bookings WHERE id = ?", (bid,)).fetchone() if bid else conn.execute(
            "SELECT * FROM bookings WHERE COALESCE(is_delete, 0) = 0 AND begin_date >= ? ORDER BY begin_date LIMIT 1", (crm.date.today().isoformat(),)).fetchone()
    b = crm._booking_out(dict(r)) if r else None  # noqa: SLF001
    return {"text": crm_ext.fill(str(payload.get("text") or ""), b, None), "booking": b and {"id": b["id"], "apartment": b["apartment"], "guest": b["guest"]}}


@router.patch("/bookings/{bid}")
def edit_booking(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    """Edit a booking: the RC fields go to RealtyCalendar (and the booking is
    re-read to confirm); everything else stays in the CRM."""
    try:
        return rc_push.update_booking(bid, payload, user["name"])
    except rc_push.RCError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


@router.post("/bookings/{bid}/chats")
def link_chat(bid: int, payload: LinkIn, user: dict = Depends(current_user)):  # noqa: B008
    try:
        crm_ext.link_chat(bid, payload.chat_id, user["name"])
    except ValueError as exc:
        _bad(exc)
    return {"ok": True}


@router.delete("/bookings/{bid}/chats/{chat_id}")
def unlink_chat(bid: int, chat_id: int, user: dict = Depends(current_user)):  # noqa: B008
    crm_ext.unlink_chat(bid, chat_id)
    return {"ok": True}


@router.get("/chats/search")
def chats_search(q: str = "", user: dict = Depends(current_user)):  # noqa: B008
    return [{k: c.get(k) for k in ("id", "title", "phone", "channel", "channel_name", "last_text", "last_at")}
            for c in inbox.chat_list(q, "all", "", 30)]


@router.get("/debts")
def debts(past: int = 0, user: dict = Depends(current_user)):  # noqa: B008
    """Who owes money: unpaid / partly paid stays living now or upcoming (+ the last 60 days with past=1)."""
    return crm_ext.debts(bool(past))


@router.get("/revenue")
def revenue(month: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    from datetime import date as _d
    m = (month or "").strip()[:7]
    if m and not re.match(r"^\d{4}-\d{2}$", m):
        raise HTTPException(status_code=400, detail="Месяц в формате ГГГГ-ММ")
    return crm_ext.revenue(m or _d.today().strftime("%Y-%m"))


# ---- auto-message rules ---------------------------------------------------------
@router.get("/auto")
def get_rules(user: dict = Depends(current_user)):  # noqa: B008
    return {"rules": crm_ext.rules(), "triggers": crm_ext.TRIGGERS, "log": crm_ext.auto_log(100), "steps": crm.steps(),
            "settings": {"auto_step_messages": crm.get_setting("auto_step_messages", "0") == "1", "auto_require_confirmed": crm.get_setting("auto_require_confirmed", "1") == "1",
                         "auto_bilingual": crm.get_setting("auto_bilingual", "1") == "1", "auto_checklist": crm.get_setting("auto_checklist", "1") == "1",
                         "auto_all_channels": crm.get_setting("auto_all_channels", "1") == "1", "review_url": crm.get_setting("review_url", "")},
            "upcoming": crm_ext.upcoming_messages(48), "recent": crm_ext.recent_messages(50)}


@router.post("/auto")
def add_rule(payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return crm_ext.save_rule(None, payload)
    except ValueError as exc:
        _bad(exc)


@router.put("/auto/{rid}")
def put_rule(rid: int, payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return crm_ext.save_rule(rid, payload)
    except ValueError as exc:
        _bad(exc)


class ToggleIn(BaseModel):
    enabled: bool


@router.patch("/auto/{rid}")
def toggle_rule(rid: int, payload: ToggleIn, user: dict = Depends(admin_user)):  # noqa: B008
    crm_ext.toggle_rule(rid, payload.enabled)
    return {"ok": True}


@router.delete("/auto/{rid}")
def del_rule(rid: int, user: dict = Depends(admin_user)):  # noqa: B008
    crm_ext.delete_rule(rid)
    return {"ok": True}


@router.post("/auto/preview")
def preview_rules(user: dict = Depends(current_user)):  # noqa: B008
    """What the enabled booking rules would send right now (nothing is sent)."""
    return crm_ext.run_auto_rules(dry=True)


@router.post("/auto/run")
def run_rules(user: dict = Depends(admin_user)):  # noqa: B008
    return crm_ext.run_auto_rules()


@router.get("/bookings/day")
def bookings_day(date: str, user: dict = Depends(current_user)):  # noqa: B008
    return crm.bookings_day(_date(date))


@router.get("/bookings/grid")
def bookings_grid(start: str, days: int = 30, user: dict = Depends(current_user)):  # noqa: B008
    return crm.bookings_grid(_date(start), max(7, min(days, 400)))


# ---- quick commands -------------------------------------------------------------
class CommandIn(BaseModel):
    command: str = ""
    title: str = ""
    text: str


@router.get("/commands")
def get_commands(user: dict = Depends(current_user)):  # noqa: B008
    return crm.commands()


@router.post("/commands")
def add_command(payload: CommandIn, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm.save_command(None, payload.command, payload.title, payload.text)
    except ValueError as exc:
        _bad(exc)


@router.put("/commands/{tid}")
def put_command(tid: int, payload: CommandIn, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return crm.save_command(tid, payload.command, payload.title, payload.text)
    except ValueError as exc:
        _bad(exc)


@router.delete("/commands/{tid}")
def del_command(tid: int, user: dict = Depends(current_user)):  # noqa: B008
    crm.delete_command(tid)
    return {"ok": True}


# ---- channels & integrations ------------------------------------------------------
def _strip_secrets(d: dict, user: dict) -> dict:
    """Managers see states, not keys: the ext token / Wazzup webhook path / raw
    page dumps let anyone with them inject or read guest messages."""
    if user["role"] == "admin":
        return d
    bk = d.get("booking_ext") or {}
    for k in ("token", "debug", "hook_url", "selectors"):
        bk.pop(k, None)
    wz = d.get("wazzup") or {}
    wz.pop("webhook_url", None)
    wa = d.get("whatsapp") or {}
    wa.pop("qr", None)
    for a in wa.get("accounts") or []:
        a.pop("qr", None)
    tg = d.get("telegram")
    if isinstance(tg, dict):
        for a in (tg, *(tg.get("accounts") or [])):
            a.pop("pending_phone", None)
    return d


@router.get("/channels/whatsapp/qr")
def whatsapp_qr(user: dict = Depends(admin_user)):  # noqa: B008
    """Light poll for the QR card: WhatsApp changes the code every ~20 s and refuses an old one
    («Scan the QR code again»), so the page refreshes just the picture every few seconds."""
    st = inbox.bridge_status(fresh=True)
    keys = ("id", "status", "qr", "qrAt", "error", "code", "events", "me", "linked")
    return {**{k: st.get(k) for k in keys if k != "id"},
            "accounts": [{k: a.get(k) for k in keys} for a in inbox.bridge_accounts()]}


def _wa_accounts() -> list[dict]:
    """The added WhatsApp numbers (not the main one) with their chat counts."""
    with database.get_conn() as conn:
        per = {r[0] or "": r[1] for r in conn.execute(
            "SELECT wa_account, COUNT(*) FROM inbox_chats WHERE channel = 'wa' GROUP BY wa_account").fetchall()}
    out = []
    for a in inbox.bridge_accounts():
        acc = inbox.wa_acc(a.get("id"))
        if acc:
            out.append({**a, "id": acc, "label": inbox.wa_label(acc), "chats": per.get(acc, 0)})
    return out


def _tg_status() -> dict:
    """The Telegram accounts, each with its own chat count."""
    st = tg_channels.user_status()
    with database.get_conn() as conn:
        per = {inbox.wa_acc(r[0]): r[1] for r in conn.execute(
            "SELECT wa_account, COUNT(*) FROM inbox_chats WHERE channel = 'tg' GROUP BY wa_account").fetchall()}
    for a in st["accounts"]:
        a["chats"] = per.pop(a["id"], 0)
    return {**st, "chats": sum(per.values())}  # chats of removed accounts go on through the main one


@router.get("/channels")
def channels(user: dict = Depends(current_user)):  # noqa: B008
    st = inbox.bridge_status(fresh=True)  # the QR / connection page must not show a stale state
    if user["role"] != "admin":
        st.pop("qr", None)
    with database.get_conn() as conn:
        counts = {r[0] or "wa": r[1] for r in conn.execute(
            "SELECT channel, COUNT(*) FROM inbox_chats GROUP BY channel").fetchall()}
    def safe(name, fn):  # one broken channel must not take the whole page down (it used to be a bare 500)
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001
            logger.exception("channels: %s status failed", name)
            return {"configured": True, "ok": False, "error": config.redact(f"{type(exc).__name__}: {exc}")[:300]}
    return _strip_secrets({
        "wazzup": safe("wazzup", wazzup.status),
        "booking_ext": safe("booking_ext", booking_ext.status),
        "whatsapp": {**st, "chats": counts.get("wa", 0), "direct": inbox.wa_direct(), "accounts": _wa_accounts(), "multi": "accounts" in st, "lines": inbox.wa_lines()},
        "whatsapp_cloud": {**safe("wa_cloud", meta_api.wa_status), "chats": counts.get("wac", 0)},
        "instagram": {**safe("instagram", meta_api.ig_status), "chats": counts.get("ig", 0)},
        "facebook": {**safe("facebook", meta_api.fb_status), "chats": counts.get("fb", 0)},
        "meta_webhook": {"url": meta_api.webhook_url(), "verify_token_set": bool(config.META_VERIFY_TOKEN),
                         "app_secret_set": bool(config.META_APP_SECRET)},
        "telegram": {"chats": counts.get("tg", 0), "accounts": [], **safe("telegram", _tg_status)},
        "telegram_guest_bot": {**safe("telegram_bot", tg_channels.bot_status), "chats": counts.get("tgbot", 0)},
        "telegram_bot": {"configured": bool(config.BOT_TOKEN), "notify_targets": config.inbox_notify_targets()},
    }, user)


class WaDirectIn(BaseModel):
    on: bool


@router.post("/channels/whatsapp/direct")
def wa_direct_set(body: WaDirectIn, user: dict = Depends(admin_user)):  # noqa: B008
    crm.set_setting("wa_direct", "1" if body.on else "0")
    return {"direct": body.on, "status": inbox.bridge_status(fresh=True).get("status")}


@router.post("/channels/wazzup/webhook")
def wazzup_register(user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return wazzup.register_webhook()
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


class TgPhoneIn(BaseModel):
    phone: str
    account: str = ""


class TgCodeIn(BaseModel):
    code: str = ""
    password: str = ""
    account: str = ""


class TgAccountIn(BaseModel):
    account: str = ""


class TgKeysIn(BaseModel):
    api_id: str
    api_hash: str


@router.post("/channels/telegram/keys")
async def tg_keys(payload: TgKeysIn, user: dict = Depends(admin_user)):  # noqa: B008
    """Async on purpose: the Telethon client lives on the server's event loop."""
    try:
        return await tg_channels.configure(payload.api_id, payload.api_hash)
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


@router.post("/channels/telegram/send_code")
def tg_send_code(payload: TgPhoneIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return tg_channels.user_send_code(payload.phone, payload.account)
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


@router.post("/channels/telegram/sign_in")
def tg_sign_in(payload: TgCodeIn, user: dict = Depends(admin_user)):  # noqa: B008
    try:
        return tg_channels.user_sign_in(payload.code, payload.password, payload.account)
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


@router.post("/channels/telegram/logout")
def tg_logout(body: TgAccountIn | None = None, user: dict = Depends(admin_user)):  # noqa: B008
    """«Выйти»: the main account waits for a new login, an added one is removed (its chats stay)."""
    try:
        return tg_channels.user_logout(body.account if body else "")
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


@router.post("/channels/telegram/accounts")
def tg_add_account(user: dict = Depends(admin_user)):  # noqa: B008
    """«Добавить аккаунт»: one more Telegram account with its own login."""
    try:
        return tg_channels.user_add_account()
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


class WaAccountIn(BaseModel):
    account: str = ""


@router.post("/channels/whatsapp/logout")
def wa_logout(body: WaAccountIn | None = None, user: dict = Depends(admin_user)):  # noqa: B008
    """«Выйти» for one number: the main one shows a new QR code, an added one is removed (its chats stay)."""
    try:
        res = inbox.bridge_logout((body.account if body else "") or "")
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc
    return {"ok": True, "removed": bool(res.get("removed"))}


class WaLineIn(BaseModel):
    number: str
    name: str = ""
    write: bool = True


@router.post("/channels/whatsapp/line")
def wa_line_save(body: WaLineIn, user: dict = Depends(admin_user)):  # noqa: B008
    """The name of a WhatsApp number («Рабочий», «Личный») and whether new chats may be started from it (v164)."""
    try:
        return inbox.save_wa_line(body.number, body.name, body.write)
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/channels/whatsapp/accounts")
def wa_add_account(user: dict = Depends(admin_user)):  # noqa: B008
    """«Добавить номер»: one more WhatsApp number with its own QR code."""
    try:
        return inbox.bridge_add_account()
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)) from exc


def _cash_sheet_state() -> dict:
    """«Подключения»: is the payments sheet set up, and do rows wait for it (v117)."""
    out = {"enabled": config.FINANCE_ENABLED, "pending": 0, "errors": 0, "last_ok": None, "last_error": ""}
    try:
        with database.get_conn() as conn:
            r = conn.execute("SELECT SUM(CASE WHEN sheet_status = 'pending' THEN 1 ELSE 0 END), SUM(CASE WHEN sheet_status = 'error' THEN 1 ELSE 0 END), "
                             "MAX(CASE WHEN sheet_status = 'ok' THEN sheet_at END) FROM cash_lines WHERE COALESCE(void, 0) = 0").fetchone()
            out.update(pending=r[0] or 0, errors=r[1] or 0, last_ok=r[2])
            e = conn.execute("SELECT sheet_error FROM cash_lines WHERE sheet_status = 'error' ORDER BY id DESC LIMIT 1").fetchone()
            out["last_error"] = config.redact(e[0] or "")[:200] if e else ""
    except Exception:  # noqa: BLE001 — no cash tables yet
        pass
    return out


@router.get("/integrations")
def integrations(user: dict = Depends(current_user)):  # noqa: B008
    with database.get_conn() as conn:
        n = conn.execute("SELECT COUNT(*) FROM bookings WHERE COALESCE(is_delete, 0) = 0").fetchone()[0]
    return {
        "realtycalendar": {"configured": bool(config.RC_TOKEN), "demo": config.DEMO_MODE, "last_sync": database.last_sync(),
                           "bookings": n, "interval_min": config.SYNC_INTERVAL_MINUTES, "apartments": len(config.APARTMENTS),
                           "push_log": rc_push.recent_log(10), "rates": rc_rates.status()},
        "healthchecks": {"configured": bool(config.HEARTBEAT_URL_SERVER or config.HEARTBEAT_URL_BOT)},
        "cash": _cash_sheet_state(),
        "telegram": {"configured": bool(config.BOT_TOKEN), "webapp_url": config.WEBAPP_URL},
        "settings": {"auto_tasks": crm.get_setting("auto_tasks", "0") == "1",
                     "auto_deal": crm.get_setting("auto_deal", "1") == "1",
                     "auto_all_channels": crm.get_setting("auto_all_channels", "1") == "1",
                     "report_auto": crm.get_setting("report_auto", "1") == "1", "report_time": crm.get_setting("report_time", "09:00"),
                     "report_chat_ids": crm.get_setting("report_chat_ids", ""), "report_targets_default": ", ".join(str(x) for x in config.notify_targets()),
                     "booking_flow": crm.get_setting("booking_flow", "1") == "1",
                     "rc_sync_clients": crm.get_setting("rc_sync_clients", "1") == "1",
                     "checkin_time": crm.default_times()[0], "checkout_time": crm.default_times()[1],
                     "auto_checklist": crm.get_setting("auto_checklist", "1") == "1",
                     "auto_bilingual": crm.get_setting("auto_bilingual", "1") == "1",
                     "auto_step_messages": crm.get_setting("auto_step_messages", "0") == "1",
                     "missed_call_reply": crm.get_setting("missed_call_reply", "1") == "1",
                     "auto_require_confirmed": crm.get_setting("auto_require_confirmed", "1") == "1",
                     "missed_call_ru": crm.get_setting("missed_call_ru", "") or inbox.MISSED_CALL_RU,
                     "missed_call_en": crm.get_setting("missed_call_en", "") or inbox.MISSED_CALL_EN,
                     "steps": crm.steps()},
    }


class SettingsIn(BaseModel):
    auto_tasks: bool | None = None
    auto_checklist: bool | None = None
    auto_step_messages: bool | None = None
    missed_call_reply: bool | None = None
    auto_require_confirmed: bool | None = None
    missed_call_ru: str | None = None
    missed_call_en: str | None = None
    auto_all_channels: bool | None = None
    checklist: str | None = None
    auto_deal: bool | None = None
    booking_flow: bool | None = None
    rc_sync_clients: bool | None = None
    checkin_time: str | None = None
    checkout_time: str | None = None
    report_time: str | None = None
    report_chat_ids: str | None = None
    report_auto: bool | None = None


@router.post("/integrations/settings")
def set_settings(payload: SettingsIn, user: dict = Depends(admin_user)):  # noqa: B008
    if payload.auto_tasks is not None:
        crm.set_setting("auto_tasks", "1" if payload.auto_tasks else "0")
    if payload.auto_checklist is not None:
        crm.set_setting("auto_checklist", "1" if payload.auto_checklist else "0")
    if payload.auto_step_messages is not None:
        crm.set_setting("auto_step_messages", "1" if payload.auto_step_messages else "0")
    if payload.missed_call_reply is not None:
        crm.set_setting("missed_call_reply", "1" if payload.missed_call_reply else "0")
    if payload.auto_require_confirmed is not None:
        crm.set_setting("auto_require_confirmed", "1" if payload.auto_require_confirmed else "0")
    if payload.missed_call_ru is not None:
        crm.set_setting("missed_call_ru", payload.missed_call_ru.strip()[:1000])
    if payload.missed_call_en is not None:
        crm.set_setting("missed_call_en", payload.missed_call_en.strip()[:1000])
    if payload.auto_all_channels is not None:
        crm.set_setting("auto_all_channels", "1" if payload.auto_all_channels else "0")
    if payload.report_auto is not None:
        crm.set_setting("report_auto", "1" if payload.report_auto else "0")
    if payload.report_chat_ids is not None:
        crm.set_setting("report_chat_ids", payload.report_chat_ids.strip())
    if payload.report_time is not None and re.match(r"^\d{1,2}:\d{2}$", payload.report_time.strip()):
        crm.set_setting("report_time", crm._hm(payload.report_time, "09:00"))  # noqa: SLF001
    if payload.auto_deal is not None:
        crm.set_setting("auto_deal", "1" if payload.auto_deal else "0")
    if payload.booking_flow is not None:
        crm.set_setting("booking_flow", "1" if payload.booking_flow else "0")
    if payload.rc_sync_clients is not None:
        crm.set_setting("rc_sync_clients", "1" if payload.rc_sync_clients else "0")
    import re as _re
    for key, val in (("checkin_time", payload.checkin_time), ("checkout_time", payload.checkout_time)):
        if val is not None:
            if not _re.match(r"^\d{1,2}:\d{2}$", val.strip()):
                raise HTTPException(status_code=400, detail="Время в формате 14:00")
            crm.set_setting(key, crm._hm(val, "14:00" if key == "checkin_time" else "11:00"))  # noqa: SLF001
    if payload.checklist is not None:
        crm.set_setting("booking_checklist", payload.checklist.strip())
    return {"ok": True, "items": crm.parse_checklist(crm.get_setting("booking_checklist", crm.DEFAULT_CHECKLIST))}


_last_manual_sync = {"at": 0.0}


@router.post("/leads/backfill")
async def leads_backfill(user: dict = Depends(admin_user)):  # noqa: B008
    """«Собрать контакты из переписок»: phones and @handles for every existing chat."""
    from .. import tg_channels

    def run():
        out = crm.backfill_leads()
        try:
            out["telegram"] = tg_channels.backfill_profiles()
        except Exception as exc:  # noqa: BLE001
            out["telegram"] = {"ok": False, "error": config.redact(str(exc))[:200]}
        crm.set_setting("leads_backfilled", crm._now())  # noqa: SLF001
        return out
    return await asyncio.get_event_loop().run_in_executor(None, run)


# ---- v127: Instagram + Facebook wizard (Подключения) ----------------------------------------
class MetaSetupIn(BaseModel):
    page_token: str = ""
    app_secret: str = ""


@router.get("/meta/setup")
def meta_setup_state(user: dict = Depends(admin_user)):  # noqa: B008
    return meta_api.setup_state()


@router.post("/meta/setup")
def meta_setup_save(body: MetaSetupIn, user: dict = Depends(admin_user)):  # noqa: B008
    if not body.page_token.strip() and not body.app_secret.strip():
        raise HTTPException(400, "Вставьте токен страницы и/или App secret")
    try:
        res = meta_api.save_setup(body.page_token, body.app_secret)
    except ValueError as exc:
        raise HTTPException(400, config.redact(str(exc))[:400]) from exc
    logger.info("Meta (Instagram/Facebook) settings saved from the CRM by %s", user.get("name"))
    return {**res, "state": meta_api.setup_state()}


@router.delete("/meta/setup")
def meta_setup_clear(user: dict = Depends(admin_user)):  # noqa: B008
    meta_api.disconnect()
    return meta_api.setup_state()


@router.post("/channels/facebook/subscribe")
def facebook_subscribe(user: dict = Depends(admin_user)):  # noqa: B008
    try:
        meta_api.fb_subscribe()
        return meta_api.fb_status()
    except inbox.BridgeError as exc:
        raise HTTPException(status_code=424, detail=config.redact(str(exc))[:300]) from exc


@router.get("/update")
async def update_status(check: int = 0, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import updater
    return await asyncio.get_event_loop().run_in_executor(None, lambda: updater.status(bool(check)))


@router.post("/update/apply")
async def update_apply(payload: dict | None = None, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import updater
    try:
        return await asyncio.get_event_loop().run_in_executor(None, lambda: updater.apply(force=bool((payload or {}).get("force")), who=user["name"]))
    except RuntimeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)[:300]) from exc


@router.post("/update/rollback")
async def update_rollback(payload: dict | None = None, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import updater
    try:
        return await asyncio.get_event_loop().run_in_executor(None, lambda: updater.rollback((payload or {}).get("name")))
    except RuntimeError as exc:
        raise HTTPException(status_code=424, detail=str(exc)[:300]) from exc


@router.get("/uptime")
def uptime_view(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import uptime
    return uptime.status()


@router.get("/analytics")
def analytics_view(days: int = 30, start: str = "", end: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    from .. import analytics
    try:
        out = analytics.manager_stats(max(1, min(days, 366)), start or None, end or None)
        out["leads"] = analytics.lead_stats(max(1, min(days, 366)), start or None, end or None)
        return out
    except ValueError as exc:
        _bad(exc)


def review_user(user: dict = Depends(current_user)) -> dict:  # noqa: B008
    """«Качество общения»: the whole team, unless the owner has closed it."""
    from .. import chat_review
    if user["role"] != "admin" and not chat_review.public():
        raise HTTPException(status_code=403, detail="Раздел открыт только администратору")
    return user


@router.get("/analytics/replies")
def analytics_replies(days: int = 7, user: dict = Depends(review_user)):  # noqa: B008
    """«Качество общения»: how long guests wait — on average, a new guest, a cold lead."""
    from .. import analytics
    return {**analytics.reply_stats(max(1, min(days, 366))), "game": analytics.game()}


@router.get("/stats")
def stats_view(period: str = "month", date: str = "", start: str = "", end: str = "", apt: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    """Bookings statistics from the chessboard: ADR, occupancy, RevPAR, ALOS… with the previous period and a year ago."""
    from .. import stats
    try:
        return stats.report(period, date, start, end, apt)
    except ValueError as exc:
        _bad(exc)


@router.get("/stats/export.xlsx")
def stats_export(period: str = "month", date: str = "", start: str = "", end: str = "", apt: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    from fastapi.responses import Response as RawResponse
    from .. import stats
    try:
        data = stats.export_xlsx(period, date, start, end, apt)
    except ValueError as exc:
        _bad(exc)
    name = f"nova-statistika-{crm._now()[:10]}.xlsx"
    return RawResponse(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                       headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---- «Уборки и приходы» (v125): the old Telegram dashboard's «Контроль» numbers in the CRM --------
# Same calculations as /api/control/* (Telegram initData / owner key); here with the CRM cookie.
# The running month counts from the 1st up to and including today and is compared with the same
# days of the previous month (owner, v126); a finished month is shown whole against the whole previous one.
STAFF_TODAY = None  # tests pin "today"


def _staff_period(month: str) -> dict:
    import calendar
    from datetime import date as _date
    from . import control
    today = STAFF_TODAY or _date.today()
    ym = control._month(month)
    y, m = int(ym[:4]), int(ym[5:7])
    last = calendar.monthrange(y, m)[1]
    py, pm = (y, m - 1) if m > 1 else (y - 1, 12)
    plast = calendar.monthrange(py, pm)[1]
    current = (y, m) == (today.year, today.month)
    upto = today.day if current else 0
    return {"month": ym, "current": current, "from": f"{ym}-01", "to": f"{ym}-{(upto or last):02d}", "days": upto or last,
            "prev_month": f"{py}-{pm:02d}", "prev_upto": min(upto, plast) if upto else 0,
            "prev_from": f"{py}-{pm:02d}-01", "prev_to": f"{py}-{pm:02d}-{(min(upto, plast) if upto else plast):02d}"}


@router.get("/staff/cleaning")
def staff_cleaning(month: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    from . import control
    per = _staff_period(month)
    d = control.cleaning_stats(per["month"], per["days"] if per["current"] else 0)
    p = control.cleaning_stats(per["prev_month"], per["prev_upto"])
    d["period"] = per
    d["prev"] = {"total": p["total"], "avg": p["avg"], "med": p["med"], "max": p["max"], "min": p["min"],
                 "est_avg": p["est_avg"], "est_max": p["est_max"],
                 "no_before": sum(r["no_before"] for r in p["staff"]), "forced": sum(r["forced"] for r in p["staff"]),
                 "staff": {r["staff"]: {"count": r["count"], "avg": r["avg"], "est_med": r["est_med"]} for r in p["staff"]}}
    return d


def _att_totals(rows: list[dict]) -> dict:
    t = {"days": 0, "ok": 0, "late": 0, "late_min": 0, "absent": 0}
    for r in rows:
        for k in t:
            t[k] += int(r.get(k) or 0)
    t["ok_pct"] = round(t["ok"] / t["days"] * 100) if t["days"] else None
    return t


@router.get("/staff/attendance")
def staff_attendance(month: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    from . import control
    per = _staff_period(month)
    d = control.attendance_stats(per["month"], per["days"] if per["current"] else 0)
    p = control.attendance_stats(per["prev_month"], per["prev_upto"])
    d["period"] = per
    d["totals"] = _att_totals(d["rows"])
    d["prev"] = {**_att_totals(p["rows"]), "staff": {r["staff"]: {"ok": r["ok"], "late": r["late"], "absent": r["absent"], "days": r["days"]} for r in p["rows"]}}
    return d


@router.get("/staff/days")
def staff_days(month: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    """Checkouts against cleaning reports, day by day (missed / next day / without checkout)."""
    from .. import staff_report
    per = _staff_period(month)
    return {**staff_report.cleaning_days(per["from"], per["to"]), "period": per}


class StaffCleanedIn(BaseModel):
    apartment: str
    date: str
    staff: str = ""
    time: str = ""


@router.post("/staff/cleanings")
def staff_mark_cleaned(body: StaffCleanedIn, user: dict = Depends(admin_user)):  # noqa: B008
    """«Убрано» on a missed checkout: the cleaning was done, the report did not come."""
    from datetime import date as _date
    from .. import staff_report
    try:
        _date.fromisoformat(body.date)
    except ValueError:
        raise HTTPException(400, "Неверная дата")  # noqa: B904
    if not body.apartment.strip():
        raise HTTPException(400, "Укажите квартиру")
    sid = staff_report.mark_cleaned(body.apartment.strip(), body.date, body.staff.strip()[:60], body.time.strip())
    return {"success": True, "id": sid}


class StaffSessionFix(BaseModel):
    apartment: str


@router.patch("/staff/cleanings/{session_id}")
def staff_fix_cleaning(session_id: int, body: StaffSessionFix, user: dict = Depends(admin_user)):  # noqa: B008
    """A report with a wrong apartment number: move it to the right apartment."""
    s = database.get_session(session_id)
    if not s:
        raise HTTPException(404, "Уборка не найдена")
    apt = body.apartment.strip()
    if not apt:
        raise HTTPException(400, "Укажите квартиру")
    database.update_session_apartment(session_id, apt)
    if s.get("work_date"):
        database.set_cleaning_status(apt, s["work_date"], "done")
    return {"success": True}


@router.delete("/staff/cleanings/{session_id}")
def staff_delete_cleaning(session_id: int, user: dict = Depends(admin_user)):  # noqa: B008
    if not database.get_session(session_id):
        raise HTTPException(404, "Уборка не найдена")
    database.delete_session(session_id)
    return {"success": True}


class StaffReportAssign(BaseModel):
    apartment: str = ""
    dismiss: bool = False


@router.post("/staff/reports/{report_id}")
def staff_assign_report(report_id: int, body: StaffReportAssign, user: dict = Depends(admin_user)):  # noqa: B008
    """A кружок without an apartment number: say which apartment it was, or drop it («не уборка»)."""
    from .. import staff_report
    if body.dismiss:
        database.resolve_reports([report_id], None, "убран из списка в CRM", resolved=2)
        return {"success": True}
    if not body.apartment.strip():
        raise HTTPException(400, "Укажите квартиру")
    try:
        sid = staff_report.assign_report(report_id, body.apartment.strip())
    except ValueError as exc:
        raise HTTPException(409, str(exc))  # noqa: B904
    return {"success": True, "id": sid}


@router.get("/staff/reports/{report_id}/media")
async def staff_report_media(report_id: int, user: dict = Depends(admin_user)):  # noqa: B008
    """The кружок itself (downloaded from Telegram by its file id) so the owner can see which apartment it is."""
    r = database.get_cleaning_report(report_id)
    if not r or not r.get("file_id") or not config.BOT_TOKEN:
        raise HTTPException(404, "Видео недоступно")
    import httpx
    from fastapi.responses import Response
    base = f"https://api.telegram.org/bot{config.BOT_TOKEN}"
    try:
        async with httpx.AsyncClient(timeout=30) as cl:
            info = (await cl.get(f"{base}/getFile", params={"file_id": r["file_id"]})).json()
            path = (info.get("result") or {}).get("file_path")
            if not path:
                raise HTTPException(404, "Telegram не отдал файл")
            data = await cl.get(f"https://api.telegram.org/file/bot{config.BOT_TOKEN}/{path}")
    except httpx.HTTPError:
        raise HTTPException(502, "Telegram недоступен")  # noqa: B904
    kind = "video/mp4" if (r.get("file_kind") or "") != "photo" else "image/jpeg"
    return Response(data.content, media_type=kind, headers={"Cache-Control": "private, max-age=86400"})


@router.get("/staff/team")
def staff_team(month: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    from .. import staff_report
    per = _staff_period(month)
    return {**staff_report.team(per["month"]), "period": per}


class StaffPenaltyIn(BaseModel):
    kind: str = "fine"
    staff: str
    amount: float
    reason: str = ""


@router.post("/staff/penalties")
def staff_penalty_add(body: StaffPenaltyIn, user: dict = Depends(admin_user)):  # noqa: B008
    from . import penalties
    r = penalties.add_penalty(penalties.PenaltyIn(kind=body.kind, staff=body.staff, amount=body.amount, reason=body.reason))
    if not r.get("success"):
        raise HTTPException(400, "Укажите сотрудника и сумму больше нуля")
    return r


@router.delete("/staff/penalties/{penalty_id}")
def staff_penalty_del(penalty_id: int, user: dict = Depends(admin_user)):  # noqa: B008
    database.delete_penalty(penalty_id)
    return {"success": True}


class StaffTermsIn(BaseModel):
    staff: str
    salary: float = 0


@router.post("/staff/terms")
def staff_terms(body: StaffTermsIn, user: dict = Depends(admin_user)):  # noqa: B008
    staff = body.staff.strip()
    if not staff or body.salary < 0:
        raise HTTPException(400, "Укажите сотрудника и оклад")
    old = {t["staff"]: t for t in database.all_staff_terms()}.get(staff) or {}
    database.set_staff_terms(staff, body.salary, old.get("pay_note") or "")
    return {"success": True}


class StaffPayIn(BaseModel):
    staff: str
    amount: float
    note: str = ""


@router.post("/staff/pay")
def staff_pay(body: StaffPayIn, user: dict = Depends(admin_user)):  # noqa: B008
    from . import payroll
    r = payroll.add_payment(payroll.PaymentIn(staff=body.staff, amount=body.amount, note=body.note))
    if not r.get("success"):
        raise HTTPException(400, "Укажите сотрудника и сумму больше нуля")
    return r


@router.delete("/staff/pay/{payment_id}")
def staff_pay_del(payment_id: int, user: dict = Depends(admin_user)):  # noqa: B008
    database.delete_salary_payment(payment_id)
    return {"success": True}


# ---- prices for the website (v143): the chessboard's nightly prices, public feed + widget ----------
@router.get("/site")
def site_get(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import site_prices
    return site_prices.admin_state()


class SiteIn(BaseModel):
    on: bool = False
    markup: float = 0
    book_url: str = ""
    units: dict = {}


@router.post("/site")
def site_save(body: SiteIn, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import site_prices
    site_prices.save(body.on, body.markup, body.book_url, body.units)
    return site_prices.admin_state()


@router.get("/site/feed")
def site_feed(start: str = "", days: int = 60, apartment: str = "", user: dict = Depends(admin_user)):  # noqa: B008
    """The same feed the website gets, also while it is switched off (preview in the settings window)."""
    from .. import site_prices
    return site_prices.feed(start, days, apartment, preview=True)


# ---- weekly AI review of the chats (v141) ----------------------------------------------
@router.get("/reviews")
def reviews(user: dict = Depends(review_user)):  # noqa: B008
    from .. import chat_review, review_agent
    d = chat_review.latest()
    if user["role"] == "admin":
        return {**d, "public": chat_review.public(), "agent": review_agent.state()}
    for r in [*d["history"], d["review"] or {}]:
        r.pop("cost", None)
    return {**d, "last_error": None}


@router.post("/reviews/key")
def review_key(user: dict = Depends(admin_user)):  # noqa: B008
    """The key for the owner's Claude chat, shown once (v152)."""
    from .. import review_agent
    return {"key": review_agent.new_key(), **review_agent.state()}


@router.delete("/reviews/key")
def review_key_off(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import review_agent
    review_agent.drop_key()
    return review_agent.state()


class ReviewPublicIn(BaseModel):
    on: bool


@router.post("/reviews/public")
def review_public(body: ReviewPublicIn, user: dict = Depends(admin_user)):  # noqa: B008
    crm.set_setting("chat_review_public", "1" if body.on else "0")
    return {"public": body.on}


@router.get("/reviews/export.txt")
def review_export(days: int = 7, user: dict = Depends(admin_user)):  # noqa: B008
    """The period's chats as one text file (with the task on top) — the owner pastes it into an AI chat himself."""
    from fastapi.responses import Response
    from .. import chat_review
    name, text = chat_review.export_text(days)
    return Response(text.encode("utf-8"), media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})


class SlidesIn(BaseModel):
    on: bool | None = None
    chat: int | None = None


@router.post("/reviews/slides")
def slides_set(body: SlidesIn, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import talk_slides
    if body.chat is not None:
        if body.chat not in talk_slides.groups():
            raise HTTPException(400, "Такой группы у бота нет")
        crm.set_setting("talk_chat", str(body.chat))
    if body.on is not None:
        crm.set_setting("talk_slides", "1" if body.on else "0")
    return {"on": talk_slides.enabled(), "chat": talk_slides.chat_id()}


@router.get("/reviews/{review_id}/slides")
def slides_state(review_id: int, user: dict = Depends(review_user)):  # noqa: B008
    """«Слайды недели» (v163): how many pictures there are; for the admin also where they went and who has seen them."""
    from .. import chat_review, talk_slides
    n = len(talk_slides.slides(chat_review.get(review_id)))
    return {"count": n, **(talk_slides.state(review_id) if user["role"] == "admin" else {})}


@router.get("/reviews/{review_id}/slides/{n}.png")
def slides_png(review_id: int, n: int, user: dict = Depends(review_user)):  # noqa: B008
    from fastapi.responses import Response
    from .. import chat_review, talk_slides
    pics = talk_slides.slides(chat_review.get(review_id))
    if not 1 <= n <= len(pics):
        raise HTTPException(404, "Слайда нет")
    return Response(pics[n - 1], media_type="image/png", headers={"Cache-Control": "private, no-cache"})


@router.post("/reviews/{review_id}/slides/send")
def slides_send(review_id: int, again: bool = False, user: dict = Depends(admin_user)):  # noqa: B008
    from .. import talk_slides
    try:
        return talk_slides.send(review_id, again)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/reviews/{review_id}")
def review_one(review_id: int, user: dict = Depends(review_user)):  # noqa: B008
    from .. import chat_review
    r = chat_review.get(review_id)
    if not r or (user["role"] != "admin" and r["status"] != "ok"):
        raise HTTPException(404, "Разбор не найден")
    if user["role"] != "admin":
        r.pop("cost", None)
    return r


@router.post("/reviews/run")
def review_run(user: dict = Depends(admin_user)):  # noqa: B008
    from .. import ai, chat_review
    if not ai.api_key():
        raise HTTPException(400, "Нет ключа ИИ: Подключения → ИИ-ассистент")
    return chat_review.start_background()


class ReviewAutoIn(BaseModel):
    on: bool


@router.post("/reviews/auto")
def review_auto(body: ReviewAutoIn, user: dict = Depends(admin_user)):  # noqa: B008
    crm.set_setting("chat_review_auto", "1" if body.on else "0")
    return {"success": True, "auto": body.on}


@router.get("/staff/supplies")
def staff_supplies(user: dict = Depends(admin_user)):  # noqa: B008
    from . import control
    return control.list_supplies()


class StaffSupplyIn(BaseModel):
    item: str
    qty: int = 1
    apartment: str | None = None


@router.post("/staff/supplies")
def staff_supply_add(body: StaffSupplyIn, user: dict = Depends(admin_user)):  # noqa: B008
    from datetime import datetime as _dt
    item = body.item.strip()[:80]
    if not item:
        raise HTTPException(400, "Напишите, что купить")
    sid = database.add_supply((body.apartment or "").strip()[:20] or None, item, max(1, min(int(body.qty or 1), 999)),
                              user.get("name") or "CRM", _dt.now().isoformat(timespec="minutes"))
    return {"success": True, "id": sid}


class StaffSupplyPatch(BaseModel):
    bought: bool


@router.patch("/staff/supplies/{supply_id}")
def staff_supply_patch(supply_id: int, body: StaffSupplyPatch, user: dict = Depends(admin_user)):  # noqa: B008
    database.set_supply_bought(supply_id, body.bought)
    return {"success": True}


@router.delete("/staff/supplies/{supply_id}")
def staff_supply_delete(supply_id: int, user: dict = Depends(admin_user)):  # noqa: B008
    database.delete_supply(supply_id)
    return {"success": True}


@router.post("/integrations/rc_probe")
async def rc_probe(user: dict = Depends(admin_user)):  # noqa: B008
    """Which booking statuses RealtyCalendar answers to (and with how many events for the past 45 days)."""
    try:
        rep = await asyncio.get_event_loop().run_in_executor(None, rc_sync.probe_statuses)
        n = await asyncio.get_event_loop().run_in_executor(None, rc_sync.sync_to_db)
        rep["synced"] = n
        return rep
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=424, detail=config.redact(str(exc))[:300]) from exc


@router.post("/integrations/sync")
async def sync_now(user: dict = Depends(current_user)):  # noqa: B008
    import time
    if time.time() - _last_manual_sync["at"] < 60 and user["role"] != "admin":
        raise HTTPException(status_code=429, detail="Синхронизация уже запускалась меньше минуты назад")
    _last_manual_sync["at"] = time.time()
    try:
        n = await asyncio.get_event_loop().run_in_executor(None, rc_sync.sync_to_db)
    except Exception as exc:  # noqa: BLE001
        logger.warning("manual sync failed: %s", exc)
        raise HTTPException(status_code=424, detail="Синхронизация не удалась: " + config.redact(str(exc))[:200]) from exc
    try:
        await asyncio.get_event_loop().run_in_executor(None, crm.auto_tasks)
        await asyncio.get_event_loop().run_in_executor(None, crm.auto_checklists)
        await asyncio.get_event_loop().run_in_executor(None, crm_ext.sync_deals_from_bookings)
    except Exception:  # noqa: BLE001
        logger.exception("post-sync CRM refresh failed")
    return {"bookings": n, "last_sync": database.last_sync()}
