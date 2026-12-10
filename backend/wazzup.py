"""Wazzup (wazzup24.ru) as an inbox channel — the paid WhatsApp connection the
company already uses. Wazzup keeps the WhatsApp session; we talk to its
API v3: it POSTs incoming messages and delivery statuses to our webhook, we
send replies with POST /v3/message.

Needs WAZZUP_API_KEY in .env (Wazzup → Интеграция с CRM → Ключ API). The
webhook is registered automatically at startup when WEBAPP_URL is https:
    {WEBAPP_URL}/api/inbox/wazzup/webhook/{token}
(the token in the path is derived from INBOX_SECRET — Wazzup does not sign
its webhooks, so the secret path is what keeps strangers out).

Wazzup channels can be WhatsApp, Instagram or Telegram; a WhatsApp chat
is keyed by phone, so it is the SAME chat as the QR bridge / Cloud API one.
"""
import hashlib
import logging
import mimetypes
import re
import threading
import time
import uuid

import requests

from . import config, database, inbox

logger = logging.getLogger("nova.wazzup")

import os as _os
API = _os.environ.get("WAZZUP_API_URL", "https://api.wazzup24.ru/v3").rstrip("/")  # overridable for tests
MAX_MEDIA = 30 * 1024 * 1024
# chatType in Wazzup → our channel code
CHANNEL_BY_TYPE = {"whatsapp": "wz", "whatsgroup": "wz", "instagram": "wzig", "telegram": "wztg", "tgapi": "wztg", "viber": "wz"}
TYPE_BY_CHANNEL = {"wz": "whatsapp", "wzig": "instagram", "wztg": "telegram"}

SCHEMA = """
-- which Wazzup channel/chat id a chat belongs to (needed to send)
CREATE TABLE IF NOT EXISTS wazzup_chats (
    chat_id INTEGER PRIMARY KEY,
    channel_id TEXT,
    chat_type TEXT,
    ext_chat_id TEXT,
    updated_at TEXT
);
"""

_state: dict = {"webhook_ok": None, "webhook_error": None, "channels": [], "checked_at": 0.0}


def configured() -> bool:
    return bool(config.WAZZUP_API_KEY)


def init_db() -> None:
    with database.get_conn() as conn:
        conn.executescript(SCHEMA)


def webhook_token() -> str:
    return hashlib.sha256(("wazzup:" + config.INBOX_SECRET).encode()).hexdigest()[:24]


def webhook_url() -> str:
    base = (config.WEBAPP_URL or "").split("?")[0].rstrip("/")
    return f"{base}{config.API_PREFIX}/inbox/wazzup/webhook/{webhook_token()}" if base else ""


def _api(method: str, path: str, timeout: int = 20, **kw):
    try:
        resp = requests.request(method, API + path, timeout=timeout,
                                headers={"Authorization": "Bearer " + config.WAZZUP_API_KEY, "Content-Type": "application/json"}, **kw)
    except requests.RequestException as exc:
        raise inbox.BridgeError(f"Wazzup недоступен: {exc}") from exc
    try:
        data = resp.json() if resp.text else {}
    except ValueError:
        data = {}
    if resp.status_code >= 400:
        logger.warning("wazzup %s %s -> HTTP %s %s", method, path, resp.status_code, (resp.text or "")[:1000])
        msg = _error_text(data)
        if resp.status_code == 401:
            msg = "неверный ключ API (WAZZUP_API_KEY)"
        raise inbox.BridgeError(f"Wazzup: {msg or 'HTTP ' + str(resp.status_code)}")
    return data


def _error_text(data) -> str:
    """Wazzup answers {"error": CODE, "description": text, "data": {...}}; older routes nest it in "error"."""
    if not isinstance(data, dict):
        return ""
    err = data.get("error")
    if isinstance(err, dict):
        code, desc, extra = err.get("error") or err.get("code"), err.get("description") or err.get("message"), err.get("data")
    else:
        code, desc, extra = err, data.get("description") or data.get("message"), data.get("data")
    parts = [str(x) for x in (code, desc) if x]
    if extra and not isinstance(extra, (dict, list)):
        parts.append(str(extra))
    elif isinstance(extra, (dict, list)) and extra:
        import json as _json
        parts.append(_json.dumps(extra, ensure_ascii=False)[:200])
    return " · ".join(dict.fromkeys(parts))


# channel "state" values in GET /v3/channels → what the owner should do
STATE_TEXT = {
    "init": "канал запускается",
    "disabled": "канал выключен в Wazzup",
    "phoneUnavailable": "телефон с WhatsApp не в сети — включите его и интернет",
    "qr": "нужно заново отсканировать QR-код в Wazzup",
    "qridle": "нужно заново отсканировать QR-код в Wazzup",
    "openelsewhere": "WhatsApp открыт на другом устройстве / в другом сервисе",
    "notEnoughMoney": "в Wazzup не оплачен тариф",
    "grace": "в Wazzup закончилась оплата (льготные дни) — пополните баланс или переходите на «WhatsApp напрямую»",
    "foreignphone": "в канал отсканирован чужой номер",
    "unauthorized": "канал не авторизован в Wazzup",
    "waitForPassword": "Wazzup ждёт пароль / код подтверждения",
    "blocked": "номер заблокирован WhatsApp",
    "onModeration": "канал на модерации",
    "rejected": "канал отклонён",
}


def number_for_jid(jid: str) -> str:
    """Digits of the Wazzup channel number a WhatsApp chat goes through ("" when unknown)."""
    with database.get_conn() as conn:
        r = conn.execute("SELECT w.channel_id FROM wazzup_chats w JOIN inbox_chats c ON c.id = w.chat_id WHERE c.jid = ?", (jid,)).fetchone()
    cid = r["channel_id"] if r else default_channel("whatsapp")
    for c in channels():
        if c.get("channelId") == cid:
            return re.sub(r"\D", "", str(c.get("plainId") or ""))
    return ""


def channel_problem(channel_id: str | None) -> str:
    """Why a channel cannot send right now, in plain words ("" when it looks fine or is unknown)."""
    if not channel_id:
        return ""
    try:
        chans = channels(force=True)
    except Exception:  # noqa: BLE001
        return ""
    for c in chans:
        if c.get("channelId") == channel_id:
            st = c.get("state")
            if st in (None, "active"):
                return ""
            name = c.get("plainId") or c.get("name") or ""
            return f"канал {name} в Wazzup: {STATE_TEXT.get(st, st)}".replace("канал  в", "канал в")
    return "канал, через который шёл чат, больше не найден в Wazzup"


# ---------------------------------------------------------------------------
# Setup & status
# ---------------------------------------------------------------------------
def channels(force: bool = False) -> list[dict]:
    if not configured():
        return []
    if not force and time.time() - _state["checked_at"] < 60:
        return _state["channels"]
    data = _api("GET", "/channels")
    chans = data if isinstance(data, list) else data.get("channels") or data.get("data") or []
    _state["channels"] = [{"channelId": c.get("channelId"), "transport": c.get("transport"), "plainId": c.get("plainId"),
                           "state": c.get("state"), "name": c.get("name"),
                           "state_text": STATE_TEXT.get(c.get("state") or "", "") if c.get("state") not in (None, "active") else ""}
                          for c in chans]
    _state["checked_at"] = time.time()
    return _state["channels"]


def default_channel(chat_type: str = "whatsapp") -> str | None:
    wanted = {"whatsapp": ("whatsapp", "wapi"), "instagram": ("instagram",), "telegram": ("telegram", "tgapi")}.get(chat_type, (chat_type,))
    if chat_type == "whatsapp" and config.WAZZUP_CHANNEL_ID:
        return config.WAZZUP_CHANNEL_ID
    for c in channels():
        if c.get("transport") in wanted and (c.get("state") in (None, "active")):
            return c["channelId"]
    for c in channels():
        if c.get("transport") in wanted:
            return c["channelId"]
    return None


def register_webhook() -> dict:
    """PATCH /v3/webhooks: Wazzup tests the URL with a POST and expects 200."""
    url = webhook_url()
    if not url.startswith("https://"):
        raise inbox.BridgeError("Для вебхука Wazzup нужен публичный https-адрес (WEBAPP_URL)")
    _api("PATCH", "/webhooks", json={"webhooksUri": url,
                                      "subscriptions": {"messagesAndStatuses": True, "contactsAndDealsCreation": False, "channelsUpdates": True}})
    _state["webhook_ok"] = True
    _state["webhook_error"] = None
    try:
        from . import crm
        crm.set_setting("wazzup_webhook_registered", webhook_token())
    except Exception:  # noqa: BLE001
        pass
    return {"ok": True, "url": url}


def start() -> None:
    """At server startup: check the key, register the webhook — in a thread,
    never blocking startup."""
    if not configured():
        return
    init_db()

    def run():
        try:
            channels(force=True)
            register_webhook()
            logger.info("wazzup: webhook registered, channels: %s", [(c["transport"], c["state"]) for c in _state["channels"]])
        except inbox.BridgeError as exc:
            _state["webhook_ok"] = False
            _state["webhook_error"] = str(exc)
            logger.warning("wazzup setup: %s", exc)
    threading.Thread(target=run, daemon=True).start()


def status() -> dict:
    if not configured():
        return {"configured": False}
    out = {"configured": True, "webhook_url": webhook_url(), "webhook_ok": _state["webhook_ok"], "webhook_error": _state["webhook_error"],
           "send_error": _state.get("send_error")}
    try:
        out["channels"] = channels()
        out["ok"] = True
    except inbox.BridgeError as exc:
        out["ok"] = False
        out["error"] = str(exc)
        out["channels"] = []
    with database.get_conn() as conn:
        out["chats"] = conn.execute("SELECT COUNT(*) FROM inbox_chats WHERE channel IN ('wz', 'wzig', 'wztg')").fetchone()[0]
    return out


# ---------------------------------------------------------------------------
# Incoming webhook
# ---------------------------------------------------------------------------
def _jid(chat_type: str, chat_id: str) -> tuple[str, str]:
    """(jid, phone) for a Wazzup chat."""
    if chat_type in ("whatsapp", "viber"):
        digits = re.sub(r"\D", "", chat_id or "")
        return f"{digits}@s.whatsapp.net", digits
    if chat_type == "whatsgroup":
        return f"wzgroup:{chat_id}", ""
    if chat_type == "instagram":
        return f"wzig:{chat_id}", ""
    return f"wztg:{chat_id}", ""


def _save_media(url: str) -> tuple[str | None, str | None]:
    try:
        from . import netsafe
        content, mime = netsafe.safe_get(url, max_bytes=MAX_MEDIA, timeout=60)
        mime = mime or mimetypes.guess_type(url.split("?")[0])[0] or "application/octet-stream"
        ext = (mimetypes.guess_extension(mime) or "." + (url.split("?")[0].rsplit(".", 1)[-1] if "." in url.split("?")[0].rsplit("/", 1)[-1] else "bin")).lstrip(".")
        ext = re.sub(r"[^A-Za-z0-9]", "", ext)[:8] or "bin"
        name = f"w{uuid.uuid4().hex}.{ext}"
        config.INBOX_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
        (config.INBOX_MEDIA_DIR / name).write_bytes(content)
        return name, mime
    except Exception as exc:  # noqa: BLE001
        logger.warning("wazzup media download refused/failed: %s", exc)
        return None, None


def _message(m: dict) -> dict | None:
    chat_type = m.get("chatType") or "whatsapp"
    ext_chat = str(m.get("chatId") or "")
    if not ext_chat or not m.get("messageId"):
        return None
    jid, phone = _jid(chat_type, ext_chat)
    contact = m.get("contact") or {}
    kind_map = {"text": "text", "image": "image", "video": "video", "audio": "audio", "document": "document", "vcard": "contact",
                "geo": "location", "sticker": "sticker", "wapi_template": "text", "unsupported": "other"}
    out = {"channel": CHANNEL_BY_TYPE.get(chat_type, "wz"), "id": "wz:" + m["messageId"], "jid": jid, "phone": phone,
           "from_me": bool(m.get("isEcho")), "push_name": None if m.get("isEcho") else (contact.get("name") or contact.get("username")),
           "username": contact.get("username") or None,
           "at": m.get("dateTime") or "", "kind": kind_map.get(m.get("type"), "other"), "text": m.get("text") or "",
           "wz": {"channel_id": m.get("channelId"), "chat_type": chat_type, "ext_chat_id": ext_chat}}
    q = m.get("quotedMessage") or {}
    if q.get("messageId"):
        out["quoted_id"] = "wz:" + q["messageId"]
    if m.get("type") == "geo" and m.get("geo"):
        out.update(lat=(m["geo"] or {}).get("latitude"), lng=(m["geo"] or {}).get("longitude"))
    if m.get("contentUri") and out["kind"] in ("image", "video", "audio", "document", "sticker"):
        name, mime = _save_media(m["contentUri"])
        if name:
            out["media"], out["mime"] = name, mime
        out["file_name"] = (m.get("contentUri") or "").split("?")[0].rsplit("/", 1)[-1] if out["kind"] == "document" else None
    if m.get("status") == "error" and m.get("isEcho"):
        out["error"] = _error_text({"error": m.get("error")}) if isinstance(m.get("error"), dict) else m.get("error")
    return out


def _remember(chat_id: int, wz: dict) -> None:
    with database.get_conn() as conn:
        conn.execute("INSERT OR REPLACE INTO wazzup_chats (chat_id, channel_id, chat_type, ext_chat_id, updated_at) VALUES (?, ?, ?, ?, ?)",
                     (chat_id, wz.get("channel_id"), wz.get("chat_type"), wz.get("ext_chat_id"), inbox._now()))  # noqa: SLF001


STATUS = {"sent": "sent", "delivered": "delivered", "read": "read", "error": "failed", "inbound": None}


def handle_webhook(data: dict) -> None:
    from . import bg
    bg.run(_handle, data)


def _handle(data: dict) -> None:
    direct = inbox.wa_direct() and inbox.bridge_status().get("status") == "connected"
    for m in data.get("messages") or []:
        if direct and (m.get("chatType") or "whatsapp") == "whatsapp":
            continue  # the same number is linked directly: the bridge delivers it, a Wazzup copy would double it
        try:
            msg = _message(m)
            if not msg:
                continue
            wz = msg.pop("wz")
            res = inbox.store_message(msg, notify=True)
            chat_id = (res or {}).get("chat_id")
            if chat_id is None:
                with database.get_conn() as conn:
                    r = conn.execute("SELECT id FROM inbox_chats WHERE jid = ?", (msg["jid"],)).fetchone()
                    chat_id = r["id"] if r else None
            if chat_id:
                _remember(chat_id, wz)
            st = STATUS.get(m.get("status"))
            if st and m.get("isEcho"):
                inbox.store_ack(msg["id"], st)
        except Exception:  # noqa: BLE001
            logger.exception("wazzup message failed")
    for s in data.get("statuses") or []:
        st = STATUS.get(s.get("status"))
        if st and s.get("messageId"):
            inbox.store_ack("wz:" + s["messageId"], st)
    if data.get("channelsUpdates"):
        _state["checked_at"] = 0.0


# ---------------------------------------------------------------------------
# Sending
# ---------------------------------------------------------------------------
def send(payload: dict) -> dict:
    if not configured():
        raise inbox.BridgeError("Wazzup не настроен (WAZZUP_API_KEY)")
    jid = payload["jid"]
    with database.get_conn() as conn:
        chat = conn.execute("SELECT id FROM inbox_chats WHERE jid = ?", (jid,)).fetchone()
        wz = conn.execute("SELECT * FROM wazzup_chats WHERE chat_id = ?", (chat["id"],)).fetchone() if chat else None
    if wz:
        channel_id, chat_type, ext = wz["channel_id"], wz["chat_type"], wz["ext_chat_id"]
    else:
        # a WhatsApp chat that came through another transport (QR bridge / Cloud): by phone
        phone = inbox.phone_of_jid(jid)
        if not phone:
            raise inbox.BridgeError("Для этого чата нет Wazzup-канала")
        chat_type, ext = "whatsapp", phone
        channel_id = default_channel("whatsapp")
    if not channel_id:
        raise inbox.BridgeError("В Wazzup нет активного канала для отправки")
    body: dict = {"channelId": channel_id, "chatType": chat_type, "chatId": ext}
    if payload.get("media"):
        base = (config.WEBAPP_URL or "").split("?")[0].rstrip("/")
        if not base.startswith("https://"):
            raise inbox.BridgeError("Для отправки файлов через Wazzup нужен публичный https-адрес (WEBAPP_URL)")
        body["contentUri"] = f"{base}{config.API_PREFIX}/inbox/media/{payload['media']}?s={inbox.media_sig(payload['media'])}"
    else:
        body["text"] = payload.get("text") or ""
    q = payload.get("quoted_id") or ""
    if q.startswith("wz:"):
        body["refMessageId"] = q[3:]
    try:
        data = _api("POST", "/message", timeout=30, json=body)
    except inbox.BridgeError as exc:
        why = channel_problem(channel_id)
        text = f"{exc} — {why}" if why else str(exc)
        _state["send_error"] = {"at": inbox._now(), "text": text}  # noqa: SLF001
        raise inbox.BridgeError(text) from exc
    _state["send_error"] = None
    mid = (data or {}).get("messageId") or uuid.uuid4().hex
    if payload.get("media") and (payload.get("text") or "").strip():
        # Wazzup takes either a file or a text in one message: the caption follows as a second message
        try:
            _api("POST", "/message", timeout=30, json={"channelId": channel_id, "chatType": chat_type, "chatId": ext, "text": payload["text"].strip()})
        except Exception as exc:  # noqa: BLE001
            logger.warning("wazzup caption after file failed: %s", exc)
    if chat and not wz:
        _remember(chat["id"], {"channel_id": channel_id, "chat_type": chat_type, "ext_chat_id": ext})
    return {"id": "wz:" + mid}
