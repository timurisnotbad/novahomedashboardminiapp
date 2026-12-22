"""E-mehmon registration (v145): the guest's page (personal link), the CRM page, the Chrome extension."""
import hmac

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool

from .. import crm as crm_core
from .. import mehmon
from .crm import admin_user, current_user

public = APIRouter(prefix="/public/checkin", tags=["checkin"])
crm = APIRouter(prefix="/crm/mehmon", tags=["mehmon"])
ext = APIRouter(prefix="/mehmon-ext", tags=["mehmon-ext"])


def _try(fn, *a, **k):
    try:
        return fn(*a, **k)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _body(request: Request) -> bytes:
    if int(request.headers.get("content-length") or 0) > mehmon.MAX_BYTES:
        raise HTTPException(status_code=413, detail="Фото больше 8 МБ")
    out = bytearray()
    async for part in request.stream():  # stop at the limit instead of buffering whatever is sent
        out += part
        if len(out) > mehmon.MAX_BYTES:
            raise HTTPException(status_code=413, detail="Фото больше 8 МБ")
    return bytes(out)


# ---- guest --------------------------------------------------------------------
def _stay(token: str, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    b = mehmon.by_token(token)
    if not b:
        raise HTTPException(status_code=404, detail="Ссылка не найдена или срок проживания закончился")
    return b


@public.get("/{token}")
def guest_view(b: dict = Depends(_stay)):  # noqa: B008
    return mehmon.public_view(b)


@public.post("/{token}/photo")
async def guest_photo(request: Request, b: dict = Depends(_stay)):  # noqa: B008
    body = await _body(request)
    _try(mehmon.count_photo, b)
    return await run_in_threadpool(_try, mehmon.add_photo, b["id"], body, "guest")


@public.post("/{token}/guests")
def guest_save(payload: dict, b: dict = Depends(_stay)):  # noqa: B008
    gid = payload.get("id") if isinstance(payload.get("id"), int) else None
    if gid and (not mehmon.public_owns(b, gid) or mehmon.guest(gid)["status"] != "draft"):
        raise HTTPException(status_code=404, detail="Гость не найден")
    _try(mehmon.save_guest, b["id"], payload, gid, "guest")
    return mehmon.public_view(b)


@public.delete("/{token}/guests/{gid}")
def guest_delete(gid: int, b: dict = Depends(_stay)):  # noqa: B008
    if not mehmon.public_owns(b, gid) or mehmon.guest(gid)["status"] not in ("draft", "check"):  # verified by the staff: hands off
        raise HTTPException(status_code=404, detail="Гость не найден")
    _try(mehmon.delete_guest, gid, b["id"])
    return mehmon.public_view(b)


# ---- CRM ----------------------------------------------------------------------
@crm.get("")
def board(user: dict = Depends(current_user)):  # noqa: B008
    return mehmon.board()


@crm.post("/setup")
def setup(payload: dict, user: dict = Depends(admin_user)):  # noqa: B008
    if "guest_link" in payload:
        crm_core.set_setting("mehmon_guest_link", "1" if payload["guest_link"] else "0")
    return _try(mehmon.save_setup, payload.get("owners") or [], payload.get("apts") or {})


@crm.get("/extension.zip")
def extension(user: dict = Depends(current_user)):  # noqa: B008
    return Response(mehmon.extension_zip(), media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="nova-emehmon.zip"', "Cache-Control": "no-store"})


@crm.get("/guests/{gid}")
def one(gid: int, user: dict = Depends(current_user)):  # noqa: B008
    g = mehmon.guest(gid)
    if not g:
        raise HTTPException(status_code=404, detail="Гость не найден")
    return g


@crm.get("/guests/{gid}/photo")
def one_photo(gid: int, user: dict = Depends(current_user)):  # noqa: B008
    data = mehmon.photo(gid)
    if not data:
        raise HTTPException(status_code=404, detail="Фото уже удалено")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@crm.put("/guests/{gid}")
def edit(gid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    g = mehmon.guest(gid)
    if not g:
        raise HTTPException(status_code=404, detail="Гость не найден")
    return _try(mehmon.save_guest, g["booking_id"], payload, gid)


@crm.delete("/guests/{gid}")
def remove(gid: int, user: dict = Depends(current_user)):  # noqa: B008
    _try(mehmon.delete_guest, gid)
    return {"ok": True}


@crm.post("/guests/{gid}/done")
def done(gid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    if payload.get("undo"):
        return _try(mehmon.undo_done, gid)
    return _try(mehmon.mark_done, gid, user["name"], str(payload.get("listok") or ""))


@crm.post("/{bid}/invite")
def invite(bid: int, user: dict = Depends(current_user)):  # noqa: B008
    if not mehmon.guest_link_on():
        raise HTTPException(status_code=400, detail="Ссылка для гостей выключена")
    return _try(mehmon.invite, bid, user["name"])


@crm.post("/{bid}/send")
def send(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    try:
        return mehmon.send_invite(bid, int(payload.get("chat_id") or 0), str(payload.get("text") or ""), user["name"])
    except Exception as exc:  # noqa: BLE001 — the channel's own words (no session, blocked…)
        raise HTTPException(status_code=400, detail=str(exc)[:300]) from exc


@crm.post("/{bid}/state")
def state(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    _try(mehmon.set_state, bid, str(payload.get("state") or ""))
    return {"ok": True}


@crm.post("/{bid}/photo")
async def staff_photo(bid: int, request: Request, user: dict = Depends(current_user)):  # noqa: B008
    _try(mehmon.link, bid, user["name"])  # checks that the booking exists
    return await run_in_threadpool(_try, mehmon.add_photo, bid, await _body(request), "staff")


@crm.post("/{bid}/guests")
def staff_add(bid: int, payload: dict, user: dict = Depends(current_user)):  # noqa: B008
    _try(mehmon.link, bid, user["name"])
    return _try(mehmon.save_guest, bid, payload, None, "staff")


# ---- extension ------------------------------------------------------------------
def _ext(response: Response, x_mehmon_token: str = Header(default="")):  # noqa: B008
    if not hmac.compare_digest((x_mehmon_token or "").encode(), mehmon.token().encode()):
        raise HTTPException(status_code=403, detail="Ключ расширения не подходит — скачайте расширение из CRM заново")
    response.headers["Cache-Control"] = "no-store"


@ext.get("/queue", dependencies=[Depends(_ext)])
def queue():
    return mehmon.queue()


@ext.post("/done", dependencies=[Depends(_ext)])
def ext_done(payload: dict):
    _try(mehmon.mark_done, int(payload.get("id") or 0), "Расширение E-mehmon", str(payload.get("listok") or ""), str(payload.get("start") or ""), payload.get("days"))
    return {"ok": True}


@ext.post("/cadastre", dependencies=[Depends(_ext)])
def ext_cadastre(payload: dict):
    _try(mehmon.set_cadastre, str(payload.get("apartment") or ""), str(payload.get("text") or ""))
    return {"ok": True}


@ext.post("/login", dependencies=[Depends(_ext)])
def ext_login(payload: dict):
    _try(mehmon.set_login, str(payload.get("owner") or ""), str(payload.get("login") or ""))
    return {"ok": True}
