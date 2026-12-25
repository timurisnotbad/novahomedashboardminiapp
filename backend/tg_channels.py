"""Telegram as a guest channel for the inbox — two ways:

* «tg» — the company's own Telegram account (what Wazzup does): log in once
  from CRM → Каналы with the phone number + code, then every private chat of
  that account appears in «Чаты» and the team answers from there. Uses
  Telethon (MTProto); needs TG_API_ID / TG_API_HASH from my.telegram.org.
  The client lives in the server's asyncio loop; sync callers hop into it.

* «tgbot» — a separate bot guests write to (TG_GUEST_BOT_TOKEN). Plain Bot
  API long-polling in a thread; no limits, no login, but the guest must start
  the conversation.
"""
import asyncio
import logging
import mimetypes
import re
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

import requests

from . import config, database, inbox

logger = logging.getLogger("nova.tg")

MAX_MEDIA = 30 * 1024 * 1024
SESSION = config.DATA_DIR / "tg_user"


# ---------------------------------------------------------------------------
# Own accounts (Telethon). '' = the main one, "2", "3", … = added in CRM → Подключения (v151).
# Every account has its own session file, watcher and login. Message numbers in private chats are
# counted by Telegram per account, so the stored ids differ: tg:<guest>:<n> and tg2:<guest>:<n>.
# The chat itself is one per guest (jid tg:<guest>); inbox_chats.wa_account says through which account.
# ---------------------------------------------------------------------------
_loop: asyncio.AbstractEventLoop | None = None
WATCH_S = 120  # how often a working login is checked
CATCH_UP_DAYS, CATCH_UP_CHAT = 30, 200  # after a break: how far back, how many messages per chat


def user_configured() -> bool:
    return bool(config.TG_API_ID and config.TG_API_HASH)


def _remember_keys() -> None:
    """Keep the working keys next to the other secrets, so a lost/edited .env no longer disconnects Telegram."""
    try:
        from . import secrets_store
        secrets_store.save_extra(config.DATA_DIR, tg_api_id=str(config.TG_API_ID), tg_api_hash=config.TG_API_HASH)
    except Exception:  # noqa: BLE001
        logger.warning("could not remember Telegram keys", exc_info=True)


def _run(coro, timeout: float = 60):
    """Run a coroutine on the server loop from a worker thread."""
    if _loop is None:
        coro.close()
        raise inbox.BridgeError("Telegram-клиент ещё не запущен")
    return asyncio.run_coroutine_threadsafe(coro, _loop).result(timeout)


def _new_client(acc: "Account"):
    from telethon import TelegramClient
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    return TelegramClient(str(acc.session), config.TG_API_ID, config.TG_API_HASH, connection_retries=2, retry_delay=2,
                          device_model="Nova Home CRM", system_version="1.0", app_version=config.APP_VERSION)


def _dead(exc: BaseException) -> str | None:
    """The saved login can never be used again: the reason in words. None for every other error."""
    try:
        from telethon import errors
    except ImportError:
        return None
    if isinstance(exc, errors.AuthKeyDuplicatedError):
        return ("Telegram закрыл вход: им одновременно пользовались два компьютера. Закройте Nova на старом ноутбуке "
                "и войдите заново — чаты на месте")
    if isinstance(exc, (errors.AuthKeyError, errors.AuthKeyUnregisteredError, errors.AuthKeyInvalidError, errors.AuthKeyPermEmptyError,
                        errors.SessionRevokedError, errors.SessionExpiredError)):
        return "Вход в Telegram завершён (его закрыли в «Устройствах» Telegram или он устарел). Войдите заново — чаты на месте"
    return None


def _known(ids: list[str]) -> set[str]:
    with database.get_conn() as conn:
        return {i for i in ids if conn.execute("SELECT 1 FROM inbox_messages WHERE wa_id = ?", (i,)).fetchone()}


def _one_notice(chat_id: int) -> None:
    """An old message is announced once (to the admins), not twice to everybody."""
    with database.get_conn() as conn:
        conn.execute("UPDATE inbox_chats SET notify_stage = 1 WHERE id = ? AND notify_stage = 0", (chat_id,))


class Account:
    def __init__(self, acc: str = ""):
        self.id = acc
        self.prefix = "tg" + acc       # of the stored message ids
        self.label = inbox.acc_label("tg", acc)
        self.client = None
        self.me: dict | None = None
        self.error: str | None = None
        self.login: dict = {}          # phone, phone_code_hash while a login is in progress
        self.task = None               # the one running watcher

    # ---- login state ----
    @property
    def session(self):
        return SESSION.with_name(f"{SESSION.name}_{self.id}") if self.id else SESSION

    def session_saved(self) -> bool:
        """A previous login is kept in data/tg_user*.session: with the keys back it connects without a code."""
        return self.session.with_suffix(".session").exists()

    def was_on(self, value: str | None = None) -> bool:
        """Was this account logged in (kept across restarts)? A new, never used session answers «not registered» too."""
        from . import crm
        key = "tg_account_on" + (f"_{self.id}" if self.id else "")
        try:
            if value is not None:
                crm.set_setting(key, value)
            return crm.get_setting(key, "0") == "1"
        except Exception:  # noqa: BLE001
            return False

    def status(self) -> dict:
        return {"id": self.id or "main", "label": self.label, "authorized": bool(self.me), "me": self.me,
                "pending_phone": self.login.get("phone"), "password_needed": self.login.get("password_needed", False), "error": self.error}

    def need(self) -> None:
        if not self.me:
            raise inbox.BridgeError(f"{self.label} не подключён — войдите в CRM → Подключения")

    def start(self) -> None:
        """On the server loop: a client on the saved session and its watcher."""
        self.stop_watch()
        self.client = _new_client(self)
        self.task = _loop.create_task(self.connect_loop())

    def stop_watch(self) -> None:
        if self.task is not None and not self.task.done():
            self.task.cancel()
        self.task = None

    async def close(self) -> None:
        self.stop_watch()
        client, self.client, self.me = self.client, None, None
        if client is not None:
            try:
                await asyncio.wait_for(client.disconnect(), 10)
            except Exception:  # noqa: BLE001
                pass

    def forget_files(self) -> None:
        for ext in (".session", ".session-journal", ".session.old"):
            self.session.with_suffix(ext).unlink(missing_ok=True)

    async def drop_login(self, client, reason: str, tell: bool = True) -> None:
        """Put the unusable session file aside and start a clean one, so that a new code can be requested."""
        if client is not self.client:
            return  # somebody else has just done it
        self.me, self.error, self.client = None, reason, None
        self.login.clear()
        try:
            await asyncio.wait_for(client.disconnect(), 10)
        except Exception:  # noqa: BLE001
            pass
        old = self.session.with_suffix(".session")
        try:
            if old.exists():
                old.replace(old.with_suffix(".session.old"))
            self.session.with_suffix(".session-journal").unlink(missing_ok=True)
        except OSError:
            logger.warning("could not move the old Telegram session", exc_info=True)
        self.client = _new_client(self)
        self.was_on("0")
        logger.warning("%s: login dropped: %s", self.prefix, reason)
        if tell:
            def _tell():
                from . import alerts
                alerts.broadcast("system", f"⚠️ {self.label} отключился от CRM.\n{reason}.\n\nCRM → Подключения → Telegram → «Получить код».")
            try:
                await asyncio.get_running_loop().run_in_executor(None, _tell)
            except Exception:  # noqa: BLE001
                logger.exception("telegram alert failed")

    async def connect_loop(self) -> None:
        """Connects, then keeps an eye on the login: a lost connection is restored, a closed login is reported."""
        while True:
            client, wait = self.client, 60
            try:
                if client is None:
                    await asyncio.sleep(5)
                    continue
                back = False
                if not client.is_connected():
                    since = await asyncio.get_running_loop().run_in_executor(None, self.last_seen)
                    await asyncio.wait_for(client.connect(), 25)
                    back = bool(self.me)
                if self.login:  # a code is on its way: hands off
                    await asyncio.sleep(wait)
                    continue
                from telethon.tl.functions.updates import GetStateRequest
                await asyncio.wait_for(client(GetStateRequest()), 25)
                if client is self.client:
                    if not self.me:
                        await client.is_user_authorized()  # the library remembers it: needed for its own update loop
                        await self.after_login()
                    elif back:
                        asyncio.get_running_loop().create_task(self.catch_up(client, since))
                    self.error, wait = None, WATCH_S
            except asyncio.TimeoutError:
                self.error = "Telegram не отвечает (нет доступа к серверам Telegram?) — пробую снова"
            except Exception as exc:  # noqa: BLE001
                reason = _dead(exc)
                if not reason:
                    self.error = "Telegram: " + config.redact(str(exc))[:200]
                    logger.warning("%s: connect failed: %s", self.prefix, exc)
                elif self.me or type(exc).__name__ == "AuthKeyDuplicatedError" or self.was_on():
                    await self.drop_login(client, reason)
                elif self.error and self.error.startswith(("Telegram не отвечает", "Telegram: ")):
                    self.error = None  # connected, simply not logged in yet
            await asyncio.sleep(wait)

    async def after_login(self) -> None:
        from telethon import events
        client = self.client
        me = await client.get_me()
        since = await asyncio.get_running_loop().run_in_executor(None, self.last_seen)  # before the first live message arrives
        self.me = {"id": me.id, "name": " ".join(x for x in (me.first_name, me.last_name) if x), "phone": me.phone,
                   "username": me.username}
        self.error = None
        for fn, ev in ((self.on_message, events.NewMessage()), (self.on_edited, events.MessageEdited()), (self.on_raw, events.Raw())):
            client.remove_event_handler(fn)
            client.add_event_handler(fn, ev)
        logger.info("%s: account connected: %s", self.prefix, me.id)
        _remember_keys()
        self.was_on("1")
        asyncio.get_running_loop().create_task(self.catch_up(client, since))

    def err(self, exc: BaseException) -> str:
        reason = _dead(exc)
        if reason:
            if self.me and self.client is not None and _loop is not None:
                asyncio.run_coroutine_threadsafe(self.drop_login(self.client, reason), _loop)
            return reason
        if isinstance(exc, asyncio.TimeoutError):
            return "Telegram не отвечает — проверьте интернет (серверы Telegram должны быть доступны с этого компьютера)"
        return ("Telegram: " + config.redact(str(exc))[:200]) if str(exc) else f"Telegram: {type(exc).__name__}"

    def call(self, coro, timeout: float):
        """Run on the server loop; every failure comes back as a readable reason."""
        try:
            return _run(coro, timeout)
        except inbox.BridgeError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise inbox.BridgeError(self.err(exc)) from exc

    # ---- messages ----
    def last_seen(self) -> datetime | None:
        """Time of the newest stored message of the account; None = never connected before (no old chats are imported)."""
        with database.get_conn() as conn:
            r = conn.execute("SELECT MAX(m.at) AS at FROM inbox_messages m JOIN inbox_chats c ON c.id = m.chat_id "
                             "WHERE c.channel = 'tg' AND m.wa_id LIKE ?", (self.prefix + ":%",)).fetchone()
        try:
            return datetime.fromisoformat(r["at"]).astimezone(timezone.utc) if r and r["at"] else None
        except ValueError:
            return None

    async def catch_up(self, client, since: datetime | None) -> int:
        """Messages of private chats that came while the CRM was not connected. They count as unread,
        but start no auto-replies: the guest wrote long ago."""
        if since is None:
            return 0
        since = max(since, datetime.now(timezone.utc) - timedelta(days=CATCH_UP_DAYS))
        run, found, n = asyncio.get_running_loop().run_in_executor, [], 0
        mid = lambda ent, msg: f"{self.prefix}:{ent.id}:{msg.id}"  # noqa: E731
        try:
            async for d in client.iter_dialogs(ignore_pinned=True):
                if d.date and d.date <= since:
                    break
                if not d.is_user or getattr(d.entity, "bot", False) or getattr(d.entity, "is_self", False) or d.id == 777000:
                    continue  # 777000 = Telegram itself (login codes)
                async for msg in client.iter_messages(d.entity, limit=CATCH_UP_CHAT):
                    if msg.date <= since:
                        break
                    if not getattr(msg, "action", None):
                        found.append((msg, d.entity))
            have = await run(None, _known, [mid(e, m) for m, e in found])
            for msg, ent in sorted(found, key=lambda x: (x[0].date, x[0].id)):
                if mid(ent, msg) in have:
                    continue
                try:
                    m = await self.message_dict(msg, ent)
                    res = await run(None, inbox.store_message, m, False) if m else None
                    if res:
                        n += 1
                        if datetime.now(timezone.utc) - msg.date > timedelta(hours=1):
                            await run(None, _one_notice, res["chat_id"])
                except Exception:  # noqa: BLE001
                    logger.exception("telegram catch-up: message failed")
        except Exception:  # noqa: BLE001
            logger.exception("telegram catch-up failed")
        if n:
            logger.info("%s: catch-up: %s messages since %s", self.prefix, n, since)
        return n

    async def on_raw(self, update) -> None:
        """Read receipts: Telegram tells us the peer read our messages up to max_id
        (UpdateReadHistoryOutbox) — the same «two ticks» as WhatsApp."""
        try:
            from telethon.tl import types as t
            if isinstance(update, t.UpdateReadHistoryOutbox) and isinstance(update.peer, t.PeerUser):
                await asyncio.get_event_loop().run_in_executor(None, self.mark_read, update.peer.user_id, update.max_id)
            elif isinstance(update, t.UpdateReadHistoryInbox) and isinstance(update.peer, t.PeerUser):
                # this account read the guest's messages somewhere else (phone, Telegram
                # Desktop): the guest already sees two ticks — record who did it
                await asyncio.get_event_loop().run_in_executor(None, inbox.receipt_external, f"tg:{update.peer.user_id}", "Telegram на телефоне/компьютере")
        except Exception:  # noqa: BLE001
            logger.exception("telegram read receipt failed")

    def mark_read(self, uid: int, max_id: int) -> None:
        with database.get_conn() as conn:
            rows = conn.execute("SELECT m.wa_id FROM inbox_messages m JOIN inbox_chats c ON c.id = m.chat_id "
                                "WHERE c.jid = ? AND m.direction = 'out' AND m.status != 'read' AND m.wa_id LIKE ?",
                                (f"tg:{uid}", f"{self.prefix}:{uid}:%",)).fetchall()
        for r in rows:
            try:
                if int(r["wa_id"].rsplit(":", 1)[1]) <= max_id:
                    inbox.store_ack(r["wa_id"], "read")
            except (ValueError, IndexError):
                continue

    async def on_message(self, event) -> None:
        try:
            if not event.is_private:
                return
            sender = await event.get_sender()
            if sender is None or getattr(sender, "bot", False) and not event.out:
                return
            m = await self.message_dict(event.message, sender)
            if m:
                await asyncio.get_event_loop().run_in_executor(None, inbox.store_message, m, True)
        except Exception:  # noqa: BLE001
            logger.exception("telegram message failed")

    async def on_edited(self, event) -> None:
        """The guest (or we, from the phone) edited a message: the CRM shows the new text."""
        try:
            if not event.is_private:
                return
            sender = await event.get_sender()
            m = await self.message_dict(event.message, sender)
            if m:
                m["edited"] = True
                await asyncio.get_event_loop().run_in_executor(None, inbox.store_message, m, False)
        except Exception:  # noqa: BLE001
            logger.exception("telegram edit failed")

    async def message_dict(self, msg, peer) -> dict | None:
        from telethon.tl import types as t
        out = bool(msg.out)
        other_id = (await self.client.get_peer_id(msg.peer_id)) if out else (peer.id if peer else None)
        if not other_id or any(a.me and a.me["id"] == other_id for a in accounts.values()):
            return None  # our own accounts writing to each other are not guests
        other = peer if (peer and peer.id == other_id) else await self.client.get_entity(other_id)
        name = " ".join(x for x in (getattr(other, "first_name", None), getattr(other, "last_name", None)) if x) \
            or (("@" + other.username) if getattr(other, "username", None) else None)
        phone = re.sub(r"\D", "", getattr(other, "phone", "") or "")
        m = {"channel": "tg", "account": self.id, "id": f"{self.prefix}:{other_id}:{msg.id}", "jid": f"tg:{other_id}", "phone": phone, "from_me": out,
             "push_name": None if out else name, "username": getattr(other, "username", None) or None,
             "at": (msg.date or datetime.now(timezone.utc)).isoformat(), "kind": "text", "text": msg.message or ""}
        if msg.reply_to and getattr(msg.reply_to, "reply_to_msg_id", None):
            m["quoted_id"] = f"{self.prefix}:{other_id}:{msg.reply_to.reply_to_msg_id}"
        media = msg.media
        if media:
            kind, mime, fname, voice = "document", None, None, False
            if isinstance(media, t.MessageMediaPhoto):
                kind, mime = "image", "image/jpeg"
            elif isinstance(media, t.MessageMediaDocument) and media.document:
                doc = media.document
                mime = doc.mime_type
                for a in doc.attributes:
                    if isinstance(a, t.DocumentAttributeFilename):
                        fname = a.file_name
                    if isinstance(a, t.DocumentAttributeAudio):
                        kind, voice = "audio", bool(a.voice)
                    if isinstance(a, t.DocumentAttributeVideo):
                        kind = "video"
                    if isinstance(a, t.DocumentAttributeSticker):
                        kind = "sticker"
                if kind == "document" and (mime or "").startswith("image/"):
                    kind = "image"
                if doc.size and doc.size > MAX_MEDIA:
                    m.update(kind=kind, text=(msg.message or "") + " (файл больше 30 МБ)")
                    return m
            elif isinstance(media, t.MessageMediaGeo) and media.geo:
                m.update(kind="location", lat=media.geo.lat, lng=media.geo.long)
                return m
            elif isinstance(media, t.MessageMediaContact):
                m.update(kind="contact", text=" ".join(x for x in (media.first_name, media.last_name) if x) + f" {media.phone_number}")
                return m
            else:
                m["kind"] = "other"
                return m
            m.update(kind=kind, mime=mime, file_name=fname, voice=voice)
            try:
                data = await self.client.download_media(msg, file=bytes)
                if data:
                    ext = (fname.rsplit(".", 1)[-1] if fname and "." in fname else (mimetypes.guess_extension(mime or "") or ".bin").lstrip("."))
                    ext = re.sub(r"[^A-Za-z0-9]", "", ext)[:8] or "bin"
                    name_ = f"t{uuid.uuid4().hex}.{ext}"
                    config.INBOX_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
                    (config.INBOX_MEDIA_DIR / name_).write_bytes(data)
                    m["media"] = name_
            except Exception:  # noqa: BLE001
                logger.exception("telegram media download failed")
        return m

    async def peer(self, uid: int):
        """The guest as this account knows them. An account that never talked to the guest can only find them by @username."""
        try:
            return await self.client.get_input_entity(uid)
        except ValueError:
            with database.get_conn() as conn:
                r = conn.execute("SELECT username FROM inbox_chats WHERE jid = ?", (f"tg:{uid}",)).fetchone()
            if r and r["username"]:
                try:
                    return await self.client.get_input_entity(r["username"])
                except ValueError:
                    pass
            raise inbox.BridgeError(f"{self.label} не переписывался с этим гостем, а @имени у гостя нет — Telegram не даёт написать первым") from None


main = Account("")
accounts: dict[str, Account] = {"": main}


# ---- the list of accounts ----
def _load_accounts() -> None:
    """Added accounts are kept in the settings; their numbers are never used twice (chats remember them)."""
    from . import crm
    for i in (crm.get_setting("tg_accounts", "") or "").split(","):
        if i.strip().isdigit() and i.strip() not in accounts:
            accounts[i.strip()] = Account(i.strip())


def _save_accounts() -> None:
    from . import crm
    crm.set_setting("tg_accounts", ",".join(a for a in accounts if a))


def _get(account) -> Account:
    a = accounts.get(inbox.wa_acc(account))
    if a is None:
        raise inbox.BridgeError("Такого Telegram-аккаунта в CRM больше нет — обновите страницу")
    return a


def _of_chat(payload: dict) -> Account:
    """The account a chat goes through. An account that was removed: the main one goes on."""
    a = accounts.get(inbox.wa_acc(payload.get("account"))) or main
    a.need()
    return a


def _of_message(payload: dict) -> Account:
    """A message can be changed only by the account that sent it: the id says which one."""
    acc = str(payload["id"]).split(":", 1)[0][2:]
    a = accounts.get(acc)
    if a is None:
        raise inbox.BridgeError(f"{inbox.acc_label('tg', acc)} отключён от CRM — сообщение изменить нельзя")
    a.need()
    return a


def user_add_account() -> dict:
    """«Добавить аккаунт»: one more account waits for its phone number and code (one unfinished at a time)."""
    from . import crm
    if not user_configured() or _loop is None:
        raise inbox.BridgeError("Сначала подключите первый Telegram-аккаунт")
    for a in accounts.values():  # never logged in so far (a login that was closed keeps "0" in the settings and its error)
        if a.id and not a.me and (not crm.get_setting(f"tg_account_on_{a.id}", "") or not (a.error or a.was_on())):
            return {"id": a.id, "existing": True}
    n = max([1, int(crm.get_setting("tg_account_last", "1") or 1), *(int(i) for i in accounts if i)]) + 1
    a = Account(str(n))
    a.forget_files()

    async def go():
        a.start()
    a.call(go(), 20)
    accounts[a.id] = a
    crm.set_setting("tg_account_last", str(n))
    _save_accounts()
    return {"id": a.id, "existing": False}


async def configure(api_id: str, api_hash: str) -> dict:
    """CRM → Подключения: API ID + API hash from my.telegram.org, no .env editing. Starts the clients at once."""
    api_id, api_hash = re.sub(r"\D", "", str(api_id or "")), str(api_hash or "").strip().lower()
    if not api_id or len(api_id) > 12:
        raise inbox.BridgeError("API ID — это число из my.telegram.org (App api_id)")
    if not re.fullmatch(r"[0-9a-f]{32}", api_hash):
        raise inbox.BridgeError("API hash — 32 знака (буквы a–f и цифры) из my.telegram.org (App api_hash)")
    for a in accounts.values():
        await a.close()
        a.error = None
    config.TG_API_ID, config.TG_API_HASH = int(api_id), api_hash
    _remember_keys()
    await start()
    for _ in range(20):  # a saved login connects in a few seconds: answer with the real state when we can
        if main.me or (main.error and main.client is not None and main.client.is_connected()):
            break
        await asyncio.sleep(0.5)
    return user_status()


async def start() -> None:
    """Called from the FastAPI lifespan. Never blocks startup: the connections
    run in the background and retry every minute while Telegram is
    unreachable (no internet, blocked network)."""
    global _loop
    if not user_configured():
        return
    try:
        import telethon  # noqa: F401
    except ImportError:
        main.error = "Библиотека telethon не установлена — запустите install.bat"
        logger.warning(main.error)
        return
    _loop = asyncio.get_running_loop()
    _load_accounts()
    for a in accounts.values():
        a.start()


def user_status() -> dict:
    """The main account; the added ones in `accounts`."""
    if not user_configured():
        return {"configured": False, "session_saved": main.session_saved(), "accounts": []}
    return {"configured": True, **main.status(), "accounts": [a.status() for a in accounts.values() if a.id]}


# ---- login ----
def user_send_code(phone: str, account: str = "") -> dict:
    a = _get(account)
    phone = "+" + re.sub(r"\D", "", phone)
    if len(phone) < 8:
        raise inbox.BridgeError("Введите номер с кодом страны")
    if a.client is None:
        raise inbox.BridgeError(a.error or "Telegram-клиент не запущен (TG_API_ID / TG_API_HASH)")

    async def ask():
        if not a.client.is_connected():
            await asyncio.wait_for(a.client.connect(), 25)
        return await a.client.send_code_request(phone)

    async def go():
        client = a.client
        try:
            res = await ask()
        except Exception as exc:  # noqa: BLE001
            reason = _dead(exc)
            if not reason:
                raise
            await a.drop_login(client, reason, tell=False)  # the person is already here: a clean session, once more
            res = await ask()
        a.error = None
        a.login.clear()
        a.login.update(phone=phone, phone_code_hash=res.phone_code_hash)
        return {"ok": True, "phone": phone}
    return a.call(go(), 40)


def user_sign_in(code: str = "", password: str = "", account: str = "") -> dict:
    a = _get(account)
    if a.client is None or not a.login.get("phone"):
        raise inbox.BridgeError("Сначала запросите код")

    async def go():
        from telethon.errors import SessionPasswordNeededError
        try:
            if password:
                await a.client.sign_in(password=password)
            else:
                await a.client.sign_in(a.login["phone"], re.sub(r"\D", "", code), phone_code_hash=a.login["phone_code_hash"])
        except SessionPasswordNeededError:
            a.login["password_needed"] = True
            return {"password_needed": True}
        me = await a.client.get_me()
        twin = next((x for x in accounts.values() if x is not a and x.me and x.me["id"] == me.id), None)
        if twin:  # the same account twice would store every message twice
            client = a.client
            try:
                await asyncio.wait_for(client.log_out(), 15)
            except Exception:  # noqa: BLE001
                pass
            await a.drop_login(client, "", tell=False)
            a.error = None
            raise inbox.BridgeError(f"Этот аккаунт уже подключён как «{twin.label}» — введите номер другого аккаунта")
        a.login.clear()
        await a.after_login()
        return {"ok": True, "me": a.me}
    return a.call(go(), 40)


def user_logout(account: str = "") -> dict:
    """«Выйти»: the main account waits for a new login, an added one is removed. Its chats stay."""
    a = _get(account)
    client = a.client

    async def go():
        if client is not None:
            if a.me:
                try:
                    await asyncio.wait_for(client.log_out(), 15)
                except Exception:  # noqa: BLE001
                    pass
            if not a.id:
                await a.drop_login(client, "", tell=False)
        if a.id:
            await a.close()
    if client is not None or a.id:
        _run(go(), 40)
    a.error = None
    if a.id:
        a.was_on("0")
        accounts.pop(a.id, None)
        _save_accounts()
        a.forget_files()
    else:
        a.session.with_suffix(".session.old").unlink(missing_ok=True)
    return {"ok": True, "removed": bool(a.id)}


# ---- sending ----
def _uid(payload: dict) -> int:
    return int(payload["jid"].split(":")[1])


def user_send(payload: dict) -> dict:
    a, uid = _of_chat(payload), _uid(payload)
    reply_to = None
    q = payload.get("quoted_id") or ""
    if q.startswith(a.prefix + ":") and q.count(":") == 2:  # a message of the other account does not exist in this one
        reply_to = int(q.rsplit(":", 1)[1])

    async def go():
        to = await a.peer(uid)
        if payload.get("media"):
            path = config.INBOX_MEDIA_DIR / payload["media"]
            mime = payload.get("mime") or ""
            attrs = {}
            if payload.get("file_name"):
                from telethon.tl.types import DocumentAttributeFilename
                attrs["attributes"] = [DocumentAttributeFilename(payload["file_name"])]
            msg = await a.client.send_file(to, str(path), caption=payload.get("text") or None, reply_to=reply_to,
                                           voice_note=mime in ("audio/ogg", "audio/opus"),
                                           force_document=not (mime.startswith("image/") or mime.startswith("video/")), **attrs)
        else:
            msg = await a.client.send_message(to, payload.get("text") or "", reply_to=reply_to)
        return {"id": f"{a.prefix}:{uid}:{msg.id}", "account": a.id}
    return a.call(go(), 90)


def user_send_album(payload: dict) -> dict:
    """Several photos/videos as one Telegram album (max 10): payload.media is a
    list of file names, payload.text the caption of the first one."""
    a, uid = _of_chat(payload), _uid(payload)
    names = [m for m in (payload.get("media") or []) if m][:10]
    if not names:
        raise inbox.BridgeError("Пустой альбом")

    async def go():
        paths = [str(config.INBOX_MEDIA_DIR / m) for m in names]
        caps = [payload.get("text") or ""] + [""] * (len(paths) - 1)
        msgs = await a.client.send_file(await a.peer(uid), paths, caption=caps)
        if not isinstance(msgs, list):
            msgs = [msgs]
        return {"ids": [f"{a.prefix}:{uid}:{m.id}" for m in msgs], "account": a.id}
    return a.call(go(), 180)


def _tg_ids(payload: dict) -> tuple[int, int]:
    return _uid(payload), int(str(payload["id"]).rsplit(":", 1)[1])


def user_edit(payload: dict) -> dict:
    a = _of_message(payload)
    uid, mid = _tg_ids(payload)

    async def go():
        await a.client.edit_message(await a.peer(uid), mid, payload.get("text") or "")
        return {"ok": True}
    return a.call(go(), 60)


def user_delete(payload: dict) -> dict:
    a = _of_message(payload)
    uid, mid = _tg_ids(payload)

    async def go():
        await a.client.delete_messages(await a.peer(uid), [mid], revoke=True)
        return {"ok": True}
    return a.call(go(), 60)


def user_read(jid: str, account: str = "") -> None:
    a = accounts.get(inbox.wa_acc(account)) or main
    if not a.me:
        return

    async def go():
        await a.client.send_read_acknowledge(await a.peer(int(jid.split(":")[1])))
    _run(go(), 20)


def user_lookup(phone: str, account: str = "") -> dict:
    """Is this number on Telegram? Imports the contact for a moment (the only
    way Telegram offers), returns {exists, id, name, phone}."""
    a = _get(account)
    a.need()
    d = re.sub(r"\D", "", phone or "")

    async def go():
        from telethon.tl.functions.contacts import DeleteContactsRequest, ImportContactsRequest
        from telethon.tl.types import InputPhoneContact
        res = await a.client(ImportContactsRequest([InputPhoneContact(client_id=0, phone="+" + d, first_name=d, last_name="")]))
        users = list(res.users or [])
        if not users:
            return {"exists": False}
        u = users[0]
        try:
            await a.client(DeleteContactsRequest(id=[u]))  # we only wanted to know; don't keep the contact
        except Exception:  # noqa: BLE001
            pass
        name = " ".join(x for x in (getattr(u, "first_name", None), getattr(u, "last_name", None)) if x and x != d) \
            or (("@" + u.username) if getattr(u, "username", None) else "")
        return {"exists": True, "id": u.id, "name": name, "phone": re.sub(r"\D", "", getattr(u, "phone", "") or "") or d}
    return a.call(go(), 40)


def backfill_profiles(limit: int = 2000) -> dict:
    """Ask Telegram for the current profile of every Telegram chat we have:
    @username and the phone (visible when the guest shares it or has us in
    contacts). New facts go through the usual lead registration."""
    if not any(a.me for a in accounts.values()):
        return {"ok": False, "error": "Telegram-аккаунт не подключён", "checked": 0, "updated": 0}
    with database.get_conn() as conn:
        rows = conn.execute("SELECT id, jid, phone, username, push_name, name, wa_account FROM inbox_chats WHERE channel = 'tg' ORDER BY last_at DESC LIMIT ?", (limit,)).fetchall()

    async def go():
        out = []
        for r in rows:
            a = accounts.get(inbox.wa_acc(r["wa_account"])) or main
            if not a.me:
                continue
            try:
                u = await a.client.get_entity(int(r["jid"].split(":")[1]))
            except Exception:  # noqa: BLE001
                continue
            phone = re.sub(r"\D", "", getattr(u, "phone", "") or "")
            uname = getattr(u, "username", None) or ""
            if (phone and not r["phone"]) or (uname and uname != (r["username"] or "")):
                out.append((r["id"], r["jid"], phone, uname, r["push_name"] or r["name"] or ""))
            await asyncio.sleep(0.05)  # gentle on Telegram's limits
        return out
    found = _run(go(), 600)
    n = 0
    for _chat_id, jid, phone, uname, _name in found:
        with database.get_conn() as conn:
            inbox._ensure_chat(conn, jid, None, None, "tg", phone or None, uname or None)  # noqa: SLF001
        n += 1
    inbox._flush_new_clients()  # noqa: SLF001
    return {"ok": True, "checked": len(rows), "updated": n}


def bot_edit(payload: dict) -> dict:
    if not bot_configured():
        raise inbox.BridgeError("Telegram-бот для гостей не настроен")
    cid, mid = _tg_ids(payload)
    method = "editMessageCaption" if payload.get("has_media") else "editMessageText"
    field = "caption" if payload.get("has_media") else "text"
    return _bot_api(method, json={"chat_id": cid, "message_id": mid, field: payload.get("text") or ""})


def bot_delete(payload: dict) -> dict:
    if not bot_configured():
        raise inbox.BridgeError("Telegram-бот для гостей не настроен")
    cid, mid = _tg_ids(payload)
    return _bot_api("deleteMessage", json={"chat_id": cid, "message_id": mid})


# ---------------------------------------------------------------------------
# Guest bot (Bot API, long polling in a thread)
# ---------------------------------------------------------------------------
import os as _os
_BOT_API = _os.environ.get("TG_BOT_API_URL", "https://api.telegram.org").rstrip("/")  # overridable for tests
_bot_thread: threading.Thread | None = None
_bot_me: dict | None = None
_bot_error: str | None = None


def bot_configured() -> bool:
    return bool(config.TG_GUEST_BOT_TOKEN)


def _bot_api(method: str, timeout: int = 35, **kw) -> dict:
    try:
        r = requests.post(f"{_BOT_API}/bot{config.TG_GUEST_BOT_TOKEN}/{method}", timeout=timeout, **kw)
        d = r.json()
    except requests.RequestException as exc:
        logger.warning("guest bot api %s: %s", method, config.redact(str(exc)))
        raise inbox.BridgeError("Telegram Bot API недоступен (сеть)") from exc
    except ValueError as exc:
        raise inbox.BridgeError("Telegram Bot API: некорректный ответ") from exc
    if not d.get("ok"):
        raise inbox.BridgeError(d.get("description") or "Telegram Bot API error")
    return d.get("result")


def bot_start() -> None:
    global _bot_thread, _bot_error
    if not bot_configured() or _bot_thread:
        return
    if config.TG_GUEST_BOT_TOKEN == config.BOT_TOKEN:
        _bot_error = "TG_GUEST_BOT_TOKEN совпадает с BOT_TOKEN — для гостей нужен отдельный бот"
        logger.error(_bot_error)
        return
    _bot_thread = threading.Thread(target=_bot_loop, daemon=True, name="tg-guest-bot")
    _bot_thread.start()


def _bot_loop() -> None:
    global _bot_me, _bot_error
    offset = None
    while True:
        try:
            if _bot_me is None:
                me = _bot_api("getMe", timeout=15) or {}
                _bot_me = {"username": me.get("username"), "name": me.get("first_name")}
                _bot_error = None
            updates = _bot_api("getUpdates", json={"timeout": 30, "offset": offset, "allowed_updates": ["message"]})
            for u in updates or []:
                offset = u["update_id"] + 1
                msg = u.get("message")
                if msg and (msg.get("chat") or {}).get("type") == "private":
                    try:
                        m = _bot_message(msg)
                        if m:
                            inbox.store_message(m, notify=True)
                    except Exception:  # noqa: BLE001
                        logger.exception("guest bot message failed")
        except inbox.BridgeError as exc:
            _bot_error = config.redact(str(exc))[:200]
            logger.warning("guest bot: %s", _bot_error)
            time.sleep(10)
        except Exception:  # noqa: BLE001
            logger.exception("guest bot loop")
            time.sleep(10)


def _bot_download(file_id: str, size: int | None) -> tuple[bytes, str] | None:
    if size and size > MAX_MEDIA:
        return None
    f = _bot_api("getFile", json={"file_id": file_id}, timeout=15)
    path = f.get("file_path")
    if not path:
        return None
    r = requests.get(f"{_BOT_API}/file/bot{config.TG_GUEST_BOT_TOKEN}/{path}", timeout=60)
    return (r.content, path.rsplit(".", 1)[-1] if "." in path else "bin") if r.status_code == 200 else None


def _bot_message(msg: dict) -> dict | None:
    chat = msg.get("chat") or {}
    frm = msg.get("from") or {}
    cid = chat.get("id")
    if not cid:
        return None
    name = " ".join(x for x in (frm.get("first_name"), frm.get("last_name")) if x) or (("@" + frm["username"]) if frm.get("username") else None)
    m = {"channel": "tgbot", "id": f"tgbot:{cid}:{msg.get('message_id')}", "jid": f"tgbot:{cid}", "phone": "",
         "from_me": False, "push_name": name, "at": datetime.fromtimestamp(msg.get("date") or time.time(), tz=timezone.utc).isoformat(),
         "kind": "text", "text": msg.get("text") or msg.get("caption") or ""}
    if (msg.get("reply_to_message") or {}).get("message_id"):
        m["quoted_id"] = f"tgbot:{cid}:{msg['reply_to_message']['message_id']}"
    if msg.get("text") == "/start":
        m["text"] = "Гость открыл бота"
    media = None
    if msg.get("photo"):
        p = msg["photo"][-1]
        media, kind, mime = (p["file_id"], p.get("file_size")), "image", "image/jpeg"
    elif msg.get("voice"):
        media, kind, mime = (msg["voice"]["file_id"], msg["voice"].get("file_size")), "audio", msg["voice"].get("mime_type") or "audio/ogg"
        m["voice"] = True
    elif msg.get("audio"):
        media, kind, mime = (msg["audio"]["file_id"], msg["audio"].get("file_size")), "audio", msg["audio"].get("mime_type")
    elif msg.get("video") or msg.get("video_note"):
        v = msg.get("video") or msg.get("video_note")
        media, kind, mime = (v["file_id"], v.get("file_size")), "video", v.get("mime_type") or "video/mp4"
    elif msg.get("document"):
        d = msg["document"]
        media, kind, mime = (d["file_id"], d.get("file_size")), "document", d.get("mime_type")
        m["file_name"] = d.get("file_name")
    elif msg.get("sticker"):
        s = msg["sticker"]
        media, kind, mime = (s["file_id"], s.get("file_size")), "sticker", "image/webp"
    elif msg.get("location"):
        m.update(kind="location", lat=msg["location"]["latitude"], lng=msg["location"]["longitude"])
    elif msg.get("contact"):
        c = msg["contact"]
        m.update(kind="contact", text=f"{c.get('first_name', '')} {c.get('phone_number', '')}".strip())
    if media:
        m.update(kind=kind, mime=mime)
        try:
            got = _bot_download(*media)
            if got:
                ext = re.sub(r"[^A-Za-z0-9]", "", got[1])[:8] or "bin"
                name_ = f"b{uuid.uuid4().hex}.{ext}"
                config.INBOX_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
                (config.INBOX_MEDIA_DIR / name_).write_bytes(got[0])
                m["media"] = name_
        except Exception:  # noqa: BLE001
            logger.exception("guest bot media failed")
    return m


def bot_send(payload: dict) -> dict:
    if not bot_configured():
        raise inbox.BridgeError("Telegram-бот для гостей не настроен (TG_GUEST_BOT_TOKEN)")
    cid = int(payload["jid"].split(":")[1])
    reply = None
    q = payload.get("quoted_id") or ""
    if q.startswith("tgbot:") and q.count(":") == 2:
        reply = int(q.rsplit(":", 1)[1])
    if payload.get("media"):
        path = config.INBOX_MEDIA_DIR / payload["media"]
        mime = payload.get("mime") or ""
        method, field = ("sendPhoto", "photo") if mime.startswith("image/") and mime != "image/gif" else \
            ("sendVideo", "video") if mime.startswith("video/") else \
            ("sendVoice", "voice") if mime in ("audio/ogg", "audio/opus") else \
            ("sendAudio", "audio") if mime.startswith("audio/") else ("sendDocument", "document")
        data = {"chat_id": cid}
        if payload.get("text"):
            data["caption"] = payload["text"]
        if reply:
            data["reply_to_message_id"] = reply
        with path.open("rb") as fh:
            res = _bot_api(method, data=data, files={field: (payload.get("file_name") or path.name, fh, mime or "application/octet-stream")}, timeout=90)
    else:
        body = {"chat_id": cid, "text": payload.get("text") or ""}
        if reply:
            body["reply_to_message_id"] = reply
        res = _bot_api("sendMessage", json=body, timeout=20)
    return {"id": f"tgbot:{cid}:{res.get('message_id')}"}


def bot_status() -> dict:
    if not bot_configured():
        return {"configured": False}
    return {"configured": True, "ok": _bot_me is not None and not _bot_error, "me": _bot_me, "error": _bot_error}
