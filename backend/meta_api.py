"""Official Meta channels for the inbox: WhatsApp Cloud API and Instagram Direct.

Both deliver events to ONE webhook — {WEBAPP_URL}/api/inbox/meta/webhook —
verified with META_VERIFY_TOKEN and (when META_APP_SECRET is set) checked
against the X-Hub-Signature-256 header. Replies go through the Graph API.

WhatsApp Cloud API needs WA_CLOUD_TOKEN + WA_CLOUD_PHONE_ID; Instagram needs
IG_PAGE_TOKEN (a Page access token of the Facebook Page linked to the
Instagram professional account). See README, «Каналы».
"""
import os
import hashlib
import hmac
import logging
import mimetypes
import re
import uuid
from datetime import datetime, timezone

import requests

from . import config, inbox

logger = logging.getLogger("nova.meta")

MAX_MEDIA = 30 * 1024 * 1024


def wa_configured() -> bool:
    return bool(config.WA_CLOUD_TOKEN and config.WA_CLOUD_PHONE_ID)


def fb_configured() -> bool:
    return bool(config.FB_PAGE_TOKEN)


def ig_configured() -> bool:
    return bool(config.IG_PAGE_TOKEN)


def webhook_url() -> str:
    base = (config.WEBAPP_URL or "").split("?")[0].rstrip("/")
    return f"{base}{config.API_PREFIX}/inbox/meta/webhook" if base else ""


def signature_ok(body: bytes, header: str) -> bool:
    if not config.META_APP_SECRET:
        return True  # not configured: accept (the verify token still guards the subscription)
    if not header.startswith("sha256="):
        return False
    calc = hmac.new(config.META_APP_SECRET.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(calc, header[7:])


def _graph(method: str, path: str, token: str, **kw) -> dict:
    kw.setdefault("timeout", 30)
    headers = kw.pop("headers", {})
    headers["Authorization"] = "Bearer " + token
    try:
        resp = requests.request(method, f"{config.META_GRAPH}/{path}", headers=headers, **kw)
    except requests.RequestException as exc:
        raise inbox.BridgeError(f"Meta API недоступен: {exc}") from exc
    try:
        data = resp.json()
    except ValueError:
        data = {}
    if resp.status_code >= 400 or "error" in data:
        err = (data.get("error") or {})
        msg = err.get("message") or f"HTTP {resp.status_code}"
        code = err.get("code")
        if code == 131047 or "24 hours" in msg or "re-engagement" in msg.lower():
            msg = "Прошло больше 24 часов с последнего сообщения гостя — WhatsApp разрешает только шаблонное сообщение"
        raise inbox.BridgeError(msg)
    return data


def _iso(ts) -> str:
    try:
        return datetime.fromtimestamp(int(ts), tz=timezone.utc).isoformat()
    except (TypeError, ValueError):
        return datetime.now(tz=timezone.utc).isoformat()


def _save_media(content: bytes, mime: str, hint: str = "") -> str:
    ext = (mimetypes.guess_extension(mime or "") or ("." + hint.rsplit(".", 1)[-1] if "." in hint else ".bin")).lstrip(".")
    ext = re.sub(r"[^A-Za-z0-9]", "", ext)[:8] or "bin"
    name = f"m{uuid.uuid4().hex}.{ext}"
    config.INBOX_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    (config.INBOX_MEDIA_DIR / name).write_bytes(content)
    return name


def _media_public_url(name: str) -> str:
    base = (config.WEBAPP_URL or "").split("?")[0].rstrip("/")
    return f"{base}{config.API_PREFIX}/inbox/media/{name}?s={inbox.media_sig(name)}"


# ---------------------------------------------------------------------------
# WhatsApp Cloud API
# ---------------------------------------------------------------------------
def _wa_download(media_id: str) -> tuple[bytes, str] | None:
    import re as _re
    if not _re.fullmatch(r"\d{3,40}", str(media_id or "")):
        return None  # a media id is numeric; anything else would steer the Graph path
    meta = _graph("GET", media_id, config.WA_CLOUD_TOKEN)
    url, mime = meta.get("url"), meta.get("mime_type") or ""
    if not url or int(meta.get("file_size") or 0) > MAX_MEDIA:
        return None
    from . import netsafe
    try:
        content, _ = netsafe.safe_get(url, netsafe.META_HOSTS, MAX_MEDIA, 60, {"Authorization": "Bearer " + config.WA_CLOUD_TOKEN})
    except Exception as exc:  # noqa: BLE001
        logger.warning("wa media refused: %s", exc)
        return None
    return content, mime


def _wa_message(value: dict, msg: dict) -> dict | None:
    sender = msg.get("from") or ""
    if not sender:
        return None
    names = {c.get("wa_id"): (c.get("profile") or {}).get("name") for c in value.get("contacts") or []}
    t = msg.get("type")
    out = {"channel": "wac", "id": "wac:" + msg.get("id", uuid.uuid4().hex), "jid": f"{sender}@s.whatsapp.net",
           "phone": sender, "from_me": False, "push_name": names.get(sender), "at": _iso(msg.get("timestamp")),
           "kind": "text", "text": ""}
    ctx = msg.get("context") or {}
    if ctx.get("id"):
        out["quoted_id"] = "wac:" + ctx["id"]
    if t == "text":
        out["text"] = (msg.get("text") or {}).get("body", "")
    elif t in ("image", "video", "audio", "document", "sticker"):
        body = msg.get(t) or {}
        out.update(kind=t, text=body.get("caption", ""), mime=body.get("mime_type"), file_name=body.get("filename"),
                   voice=bool(body.get("voice")))
        try:
            got = _wa_download(body.get("id", ""))
            if got:
                out["media"] = _save_media(got[0], got[1], body.get("filename") or "")
        except Exception:  # noqa: BLE001
            logger.exception("wa cloud media download failed")
    elif t == "location":
        loc = msg.get("location") or {}
        out.update(kind="location", lat=loc.get("latitude"), lng=loc.get("longitude"), text=loc.get("name") or loc.get("address") or "")
    elif t == "contacts":
        out.update(kind="contact", text=", ".join((c.get("name") or {}).get("formatted_name", "") for c in msg.get("contacts") or []))
    elif t == "reaction":
        r = msg.get("reaction") or {}
        out.update(kind="reaction", text=r.get("emoji") or "", reaction_to="wac:" + (r.get("message_id") or ""))
    elif t in ("button", "interactive"):
        b = msg.get("button") or (msg.get("interactive") or {}).get("button_reply") or (msg.get("interactive") or {}).get("list_reply") or {}
        out["text"] = b.get("text") or b.get("title") or ""
    else:
        out["kind"] = "other"
    return out


def _handle_wa_change(value: dict) -> None:
    for msg in value.get("messages") or []:
        try:
            m = _wa_message(value, msg)
            if m:
                inbox.store_message(m, notify=True)
        except Exception:  # noqa: BLE001
            logger.exception("wa cloud message failed")
    for st in value.get("statuses") or []:
        s = st.get("status")
        if s in ("sent", "delivered", "read", "failed"):
            inbox.store_ack("wac:" + (st.get("id") or ""), s)


def wa_send(payload: dict) -> dict:
    if not wa_configured():
        raise inbox.BridgeError("WhatsApp Cloud API не настроен (WA_CLOUD_TOKEN, WA_CLOUD_PHONE_ID)")
    to = inbox.phone_of_jid(payload["jid"]) or re.sub(r"\D", "", payload["jid"])
    body: dict = {"messaging_product": "whatsapp", "recipient_type": "individual", "to": to}
    if payload.get("media"):
        mime = payload.get("mime") or "application/octet-stream"
        kind = ("image" if mime.startswith("image/") and mime != "image/gif" else "video" if mime.startswith("video/")
                else "audio" if mime.startswith("audio/") else "document")
        link = _media_public_url(payload["media"])
        if not link.startswith("https://"):
            raise inbox.BridgeError("Для отправки файлов через Cloud API нужен публичный https-адрес (WEBAPP_URL)")
        obj = {"link": link}
        if kind in ("image", "video", "document") and payload.get("text"):
            obj["caption"] = payload["text"]
        if kind == "document" and payload.get("file_name"):
            obj["filename"] = payload["file_name"]
        body.update(type=kind, **{kind: obj})
    else:
        body.update(type="text", text={"body": payload.get("text") or "", "preview_url": True})
    if payload.get("quoted_id", "").startswith("wac:"):
        body["context"] = {"message_id": payload["quoted_id"][4:]}
    data = _graph("POST", f"{config.WA_CLOUD_PHONE_ID}/messages", config.WA_CLOUD_TOKEN, json=body)
    mid = ((data.get("messages") or [{}])[0]).get("id") or uuid.uuid4().hex
    return {"id": "wac:" + mid}


def wa_status() -> dict:
    if not wa_configured():
        return {"configured": False}
    try:
        d = _graph("GET", config.WA_CLOUD_PHONE_ID, config.WA_CLOUD_TOKEN,
                   params={"fields": "display_phone_number,verified_name,quality_rating"}, timeout=10)
        return {"configured": True, "ok": True, "phone": d.get("display_phone_number"), "name": d.get("verified_name"),
                "quality": d.get("quality_rating")}
    except inbox.BridgeError as exc:
        return {"configured": True, "ok": False, "error": str(exc)}


# ---------------------------------------------------------------------------
# Instagram Direct (Messenger Platform, through the linked Facebook Page)
# ---------------------------------------------------------------------------
_ig_names: dict[str, str] = {}
_ig_users: dict[str, str] = {}


def _ig_name(igsid: str) -> str | None:
    if igsid in _ig_names:
        return _ig_names[igsid]
    try:
        d = _graph("GET", igsid, config.IG_PAGE_TOKEN, params={"fields": "name,username"}, timeout=10)
        nm = d.get("name") or (("@" + d["username"]) if d.get("username") else None)
        if d.get("username"):
            _ig_users[igsid] = d["username"]
    except Exception:  # noqa: BLE001
        nm = None
    _ig_names[igsid] = nm
    return nm


def _ig_username(igsid: str) -> str | None:
    if igsid not in _ig_names:
        _ig_name(igsid)
    return _ig_users.get(igsid)


def _ig_event(ev: dict) -> dict | None:
    msg = ev.get("message")
    if not msg:
        return None
    echo = bool(msg.get("is_echo"))
    other = (ev.get("recipient") if echo else ev.get("sender")) or {}
    igsid = other.get("id")
    if not igsid:
        return None
    out = {"channel": "ig", "id": "ig:" + (msg.get("mid") or uuid.uuid4().hex), "jid": f"ig:{igsid}", "phone": "",
           "from_me": echo, "push_name": None if echo else _ig_name(igsid), "username": None if echo else _ig_username(igsid),
           "at": _iso(int(ev.get("timestamp") or 0) / 1000), "kind": "text", "text": msg.get("text") or ""}
    if (msg.get("reply_to") or {}).get("mid"):
        out["quoted_id"] = "ig:" + msg["reply_to"]["mid"]
    if msg.get("reaction"):
        out.update(kind="reaction", text=msg["reaction"].get("emoji") or "", reaction_to="ig:" + (msg["reaction"].get("mid") or ""))
        return out
    for att in msg.get("attachments") or []:
        t = att.get("type")
        url = (att.get("payload") or {}).get("url")
        kind = {"image": "image", "video": "video", "audio": "audio", "file": "document", "share": "other", "story_mention": "other"}.get(t, "other")
        if t in ("share", "story_mention"):
            out["text"] = (out["text"] + " " + (url or "")).strip() or ("Поделился(ась) " + ("историей" if t == "story_mention" else "публикацией"))
            continue
        out["kind"] = kind
        if url:
            try:
                from . import netsafe
                content, mime = netsafe.safe_get(url, netsafe.META_HOSTS, MAX_MEDIA, 60)
                out["media"] = _save_media(content, mime, url.split("?")[0])
                out["mime"] = mime
            except Exception as exc:  # noqa: BLE001
                logger.warning("ig media refused/failed: %s", exc)
        break
    return out


def _handle_ig_entry(entry: dict) -> None:
    for ev in entry.get("messaging") or entry.get("standby") or []:
        try:
            m = _ig_event(ev)
            if m:
                inbox.store_message(m, notify=True)
            elif ev.get("read"):
                pass  # read receipts carry a watermark, not ids — skipped
        except Exception:  # noqa: BLE001
            logger.exception("instagram event failed")


def ig_send(payload: dict) -> dict:
    if not ig_configured():
        raise inbox.BridgeError("Instagram не настроен (IG_PAGE_TOKEN)")
    igsid = payload["jid"].split(":", 1)[1]
    body: dict = {"recipient": {"id": igsid}, "messaging_type": "RESPONSE"}
    if payload.get("media"):
        mime = payload.get("mime") or ""
        t = "image" if mime.startswith("image/") else "video" if mime.startswith("video/") else "audio" if mime.startswith("audio/") else "file"
        link = _media_public_url(payload["media"])
        if not link.startswith("https://"):
            raise inbox.BridgeError("Для отправки файлов в Instagram нужен публичный https-адрес (WEBAPP_URL)")
        body["message"] = {"attachment": {"type": t, "payload": {"url": link}}}
        if payload.get("text"):
            _graph("POST", "me/messages", config.IG_PAGE_TOKEN, json={"recipient": {"id": igsid}, "messaging_type": "RESPONSE",
                                                                       "message": {"text": payload["text"]}})
    else:
        body["message"] = {"text": payload.get("text") or ""}
    data = _graph("POST", "me/messages", config.IG_PAGE_TOKEN, json=body)
    return {"id": "ig:" + (data.get("message_id") or uuid.uuid4().hex)}


def ig_status() -> dict:
    if not ig_configured():
        return {"configured": False}
    try:
        d = _graph("GET", "me", config.IG_PAGE_TOKEN, params={"fields": "name,instagram_business_account{username}"}, timeout=10)
        ig = d.get("instagram_business_account") or {}
        return {"configured": True, "ok": True, "page": d.get("name"), "username": ig.get("username")}
    except inbox.BridgeError as exc:
        return {"configured": True, "ok": False, "error": str(exc)}


# ---------------------------------------------------------------------------
# Facebook Page — Messenger (webhook object «page», field «messages»)
# ---------------------------------------------------------------------------
_fb_names: dict[str, str | None] = {}


def _fb_name(psid: str) -> str | None:
    """The person's name by page-scoped id; None when Meta does not give it (the chat is titled «Facebook» then)."""
    if psid in _fb_names:
        return _fb_names[psid]
    try:
        d = _graph("GET", psid, config.FB_PAGE_TOKEN, params={"fields": "first_name,last_name,name"}, timeout=10)
        nm = d.get("name") or " ".join(x for x in (d.get("first_name"), d.get("last_name")) if x) or None
    except Exception:  # noqa: BLE001
        nm = None
    if len(_fb_names) > 5000:
        _fb_names.clear()
    _fb_names[psid] = nm
    return nm


def _fb_event(ev: dict) -> dict | None:
    msg = ev.get("message")
    if not msg:
        pb = ev.get("postback")  # a button of the page's menu / «Get started»
        if not pb or not (ev.get("sender") or {}).get("id"):
            return None
        psid = ev["sender"]["id"]
        return {"channel": "fb", "id": "fb:" + (pb.get("mid") or uuid.uuid4().hex), "jid": f"fb:{psid}", "phone": "", "from_me": False,
                "push_name": _fb_name(psid), "at": _iso(int(ev.get("timestamp") or 0) / 1000), "kind": "text", "text": pb.get("title") or pb.get("payload") or "Нажал кнопку"}
    echo = bool(msg.get("is_echo"))
    other = (ev.get("recipient") if echo else ev.get("sender")) or {}
    psid = other.get("id")
    if not psid:
        return None
    out = {"channel": "fb", "id": "fb:" + (msg.get("mid") or uuid.uuid4().hex), "jid": f"fb:{psid}", "phone": "",
           "from_me": echo, "push_name": None if echo else _fb_name(psid),
           "at": _iso(int(ev.get("timestamp") or 0) / 1000), "kind": "text", "text": msg.get("text") or ""}
    if (msg.get("reply_to") or {}).get("mid"):
        out["quoted_id"] = "fb:" + msg["reply_to"]["mid"]
    for att in msg.get("attachments") or []:
        t = att.get("type")
        payload = att.get("payload") or {}
        url = payload.get("url")
        if t == "location":
            c = payload.get("coordinates") or {}
            if c.get("lat") is not None:
                out.update(kind="location", lat=c.get("lat"), lng=c.get("long"))
            break
        if t in ("fallback", "template", "share"):  # a shared link or post
            out["text"] = (out["text"] + " " + (url or att.get("title") or "")).strip() or "Поделился(ась) ссылкой"
            continue
        out["kind"] = {"image": "image", "video": "video", "audio": "audio", "file": "document"}.get(t, "other")
        if url:
            try:
                from . import netsafe
                content, mime = netsafe.safe_get(url, netsafe.META_HOSTS, MAX_MEDIA, 60)
                out["media"] = _save_media(content, mime, url.split("?")[0])
                out["mime"] = mime
            except Exception as exc:  # noqa: BLE001
                logger.warning("fb media refused/failed: %s", exc)
        break
    return out


def _handle_fb_entry(entry: dict) -> None:
    for ev in entry.get("messaging") or entry.get("standby") or []:
        try:
            m = _fb_event(ev)
            if m:
                inbox.store_message(m, notify=True)
        except Exception:  # noqa: BLE001
            logger.exception("facebook event failed")


def _fb_post(body: dict) -> dict:
    """Send inside the 24-hour window; later than that Meta takes only a «human agent» reply (7 days, needs the
    Human Agent permission on the app) — try it before giving up with a clear message."""
    try:
        return _graph("POST", "me/messages", config.FB_PAGE_TOKEN, json={**body, "messaging_type": "RESPONSE"})
    except inbox.BridgeError as exc:
        if not re.search(r"outside (of )?(the )?allowed window|2018278", str(exc), re.I):
            raise
    try:
        return _graph("POST", "me/messages", config.FB_PAGE_TOKEN, json={**body, "messaging_type": "MESSAGE_TAG", "tag": "HUMAN_AGENT"})
    except inbox.BridgeError as exc:
        raise inbox.BridgeError("Прошло больше 24 часов с последнего сообщения гостя — Facebook не даёт написать первым. "
                                "Ответ в течение 7 дней возможен после одобрения права «Human Agent» в приложении Meta.") from exc


def fb_send(payload: dict) -> dict:
    if not fb_configured():
        raise inbox.BridgeError("Facebook не настроен (FB_PAGE_TOKEN)")
    psid = payload["jid"].split(":", 1)[1]
    base = {"recipient": {"id": psid}}
    if payload.get("media"):
        mime = payload.get("mime") or ""
        t = "image" if mime.startswith("image/") else "video" if mime.startswith("video/") else "audio" if mime.startswith("audio/") else "file"
        link = _media_public_url(payload["media"])
        if not link.startswith("https://"):
            raise inbox.BridgeError("Для отправки файлов в Facebook нужен публичный https-адрес (WEBAPP_URL)")
        data = _fb_post({**base, "message": {"attachment": {"type": t, "payload": {"url": link, "is_reusable": False}}}})
        if (payload.get("text") or "").strip():  # Messenger has no captions: the text follows as its own message
            try:
                _fb_post({**base, "message": {"text": payload["text"].strip()}})
            except inbox.BridgeError as exc:
                logger.warning("fb caption after file failed: %s", exc)
    else:
        data = _fb_post({**base, "message": {"text": payload.get("text") or ""}})
    return {"id": "fb:" + (data.get("message_id") or uuid.uuid4().hex)}


def fb_status() -> dict:
    if not fb_configured():
        return {"configured": False}
    try:
        d = _graph("GET", "me", config.FB_PAGE_TOKEN, params={"fields": "name,id"}, timeout=10)
        out = {"configured": True, "ok": True, "page": d.get("name"), "page_id": d.get("id"), "shared_token": not os.environ.get("FB_PAGE_TOKEN", "").strip()}
        try:  # is the page subscribed to this app's webhook for messages?
            sub = _graph("GET", "me/subscribed_apps", config.FB_PAGE_TOKEN, params={"fields": "subscribed_fields"}, timeout=10)
            fields = [f for a in sub.get("data") or [] for f in a.get("subscribed_fields") or []]
            out["subscribed"] = "messages" in fields
        except inbox.BridgeError:
            out["subscribed"] = None
        return out
    except inbox.BridgeError as exc:
        return {"configured": True, "ok": False, "error": str(exc)}


def fb_subscribe() -> dict:
    """Subscribe the Page to this app's webhook (messages, echoes, postbacks) — the step people forget in the Meta console."""
    if not fb_configured():
        raise inbox.BridgeError("Facebook не настроен (FB_PAGE_TOKEN)")
    return _graph("POST", "me/subscribed_apps", config.FB_PAGE_TOKEN, params={"subscribed_fields": "messages,message_echoes,messaging_postbacks"})


# ---------------------------------------------------------------------------
# Webhook entry point
# ---------------------------------------------------------------------------
def handle_webhook(data: dict) -> None:
    """Runs in the background pool: Meta expects a fast 200, media downloads can be slow."""
    from . import bg
    bg.run(_handle, data)


def _handle(data: dict) -> None:
    obj = data.get("object")
    for entry in data.get("entry") or []:
        if obj == "whatsapp_business_account":
            for ch in entry.get("changes") or []:
                if ch.get("field") == "messages":
                    _handle_wa_change(ch.get("value") or {})
        elif obj == "page" and fb_configured():
            _handle_fb_entry(entry)  # Messenger of the Facebook Page
        elif obj in ("instagram", "page"):
            _handle_ig_entry(entry)
        else:
            logger.info("meta webhook: unknown object %s", obj)


# ---------------------------------------------------------------------------
# v127: connect Instagram + Facebook from the CRM (no .env editing, no restart)
# ---------------------------------------------------------------------------
def _env(name: str) -> bool:
    return bool(os.environ.get(name, "").strip())


def ensure_verify_token() -> str:
    """The word Meta sends back when the webhook is added; generated once when nobody set one."""
    if not config.META_VERIFY_TOKEN:
        import secrets as _s
        from . import secrets_store
        tok = "nova-" + _s.token_hex(6)
        secrets_store.save_extra(config.BASE_DIR / "data", meta_verify_token=tok)
        config.META_VERIFY_TOKEN = tok
    return config.META_VERIFY_TOKEN


def _resolve_page_token(token: str) -> tuple[str, dict]:
    """A Page token is used as is. A user token (Graph API Explorer) is swapped for the token of the
    page that carries the Instagram account (or the only page)."""
    try:
        acc = _graph("GET", "me/accounts", token, params={"fields": "name,access_token,instagram_business_account{username}"}, timeout=15)
        pages = [p for p in acc.get("data") or [] if p.get("access_token")]
    except inbox.BridgeError:
        pages = []  # a Page token has no «accounts»
    if pages:
        page = next((p for p in pages if p.get("instagram_business_account")), pages[0])
        return page["access_token"], {"page": page.get("name"), "page_id": page.get("id"),
                                       "username": (page.get("instagram_business_account") or {}).get("username"),
                                       "pages": [p.get("name") for p in pages], "from_user_token": True}
    d = _graph("GET", "me", token, params={"fields": "name,id,instagram_business_account{username}"}, timeout=15)
    return token, {"page": d.get("name"), "page_id": d.get("id"), "username": (d.get("instagram_business_account") or {}).get("username")}


def save_setup(page_token: str = "", app_secret: str = "") -> dict:
    """Checks the token with Meta, stores it (and the App secret), subscribes the page to the webhook."""
    from . import secrets_store
    page_token, app_secret = (page_token or "").strip(), (app_secret or "").strip()
    out: dict = {}
    if app_secret:
        if not re.fullmatch(r"[0-9a-fA-F]{32}", app_secret):
            raise ValueError("App secret — это 32 символа из цифр и букв a–f (Настройки приложения → Основное → Секрет приложения)")
        secrets_store.save_extra(config.BASE_DIR / "data", meta_app_secret=app_secret)
        config.META_APP_SECRET = app_secret
    if page_token:
        try:
            tok, info = _resolve_page_token(page_token)
        except inbox.BridgeError as exc:
            raise ValueError(f"Meta не принял токен: {exc}") from exc
        secrets_store.save_extra(config.BASE_DIR / "data", meta_page_token=tok)
        config.IG_PAGE_TOKEN = tok
        if not _env("FB_PAGE_TOKEN"):
            config.FB_PAGE_TOKEN = tok
        out.update(info)
    ensure_verify_token()
    if fb_configured():
        try:
            fb_subscribe()
            out["subscribed"] = True
        except inbox.BridgeError as exc:
            out["subscribe_error"] = str(exc)
    return out


def disconnect() -> None:
    """Forget what was saved from the CRM (values from .env stay)."""
    from . import secrets_store
    secrets_store.save_extra(config.BASE_DIR / "data", meta_page_token="", meta_app_secret="")
    if not _env("IG_PAGE_TOKEN"):
        config.IG_PAGE_TOKEN = ""
    if not _env("FB_PAGE_TOKEN"):
        config.FB_PAGE_TOKEN = config.IG_PAGE_TOKEN
    if not _env("META_APP_SECRET"):
        config.META_APP_SECRET = ""


def setup_state() -> dict:
    url = webhook_url()
    return {
        "webhook_url": url, "webhook_https": url.startswith("https://"),
        "verify_token": ensure_verify_token(),
        "app_secret_set": bool(config.META_APP_SECRET), "token_set": bool(config.IG_PAGE_TOKEN),
        "from_env": {k: _env(k) for k in ("IG_PAGE_TOKEN", "FB_PAGE_TOKEN", "META_APP_SECRET", "META_VERIFY_TOKEN")},
        "instagram": ig_status(), "facebook": fb_status(),
    }
