"""Weekly AI review of the team's chats with guests (owner, v141): «раз в неделю чекал переписки и сам говорил,
что как лучше» — politeness, speed, how to sell, mistakes with quotes and better wording, per-manager notes,
missed sales, ready phrases.

Once a week (Monday morning, or the next morning the server is up if the last review is older than 8 days) the
conversations of the last 7 days are packed into one request: phone numbers and e-mails are cut out, each chat
is labelled «Чат N» (the report links back through `chats`). The result is stored in `chat_reviews` and shown
on Аналитика → Менеджеры; the owner gets a short note in Telegram."""
from __future__ import annotations

import json
import logging
import re
import time
from datetime import date, datetime, timedelta

from . import config, database

logger = logging.getLogger("nova.review")

TODAY = None          # tests pin the date
MAX_CHATS = 45        # chats per review
CHAT_CHARS = 3500     # characters per chat
TOTAL_CHARS = 90000   # whole request (~30k tokens)
BOT_AUTHORS = ("ИИ-ассистент", "Автоответ")

SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["summary", "scores", "strengths", "problems", "recommendations", "managers", "lost", "phrases"],
    "properties": {
        "summary": {"type": "string"},
        "scores": {"type": "object", "additionalProperties": False, "required": ["politeness", "clean", "speed", "sales", "clarity"],
                   "properties": {k: {"type": "integer"} for k in ("politeness", "clean", "speed", "sales", "clarity")}},
        "strengths": {"type": "array", "items": {"type": "string"}},
        "problems": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["title", "chat", "quote", "better", "why"],
            "properties": {"title": {"type": "string"}, "chat": {"type": "string"}, "quote": {"type": "string"},
                           "better": {"type": "string"}, "why": {"type": "string"}}}},
        "recommendations": {"type": "array", "items": {"type": "string"}},
        "managers": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["name", "politeness", "clean", "sales", "good", "tip"],
            "properties": {"name": {"type": "string"}, "politeness": {"type": "integer"}, "clean": {"type": "integer"}, "sales": {"type": "integer"},
                           "good": {"type": "string"}, "tip": {"type": "string"}}}},
        "lost": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["chat", "what", "do"],
            "properties": {"chat": {"type": "string"}, "what": {"type": "string"}, "do": {"type": "string"}}}},
        "phrases": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["situation", "phrase"],
            "properties": {"situation": {"type": "string"}, "phrase": {"type": "string"}}}},
    },
}

SYSTEM = """Ты — наставник по продажам и сервису для команды апартаментов Nova Home (Nest One, Ташкент; посуточная аренда, гости пишут в WhatsApp, Telegram, Instagram, Booking). Раз в неделю ты читаешь переписки менеджеров с гостями за неделю и пишешь владельцу разбор.

Оцени:
- вежливость и тон: приветствие, обращение (по имени, на «вы»), благодарность, извинения, нет ли сухости, грубости, давления; уместные эмодзи; язык гостя (русский, узбекский, английский) — отвечали ли на нём;
- чистота речи (clean): грамотно ли написано на языке гостя — ошибки, опечатки, пропущенные буквы и знаки, сленг, обрывки фраз, «ок» вместо ответа, капслок, лишние сокращения;
- скорость: в тексте у каждого сообщения время, «(ответ через N мин)» — сколько ждал гость; долгие паузы в рабочее время — проблема;
- продажи: выяснили ли даты, число гостей, цель поездки; предложили ли конкретный вариант с ценой за ночь и итогом; показали ли ценность (вид, расположение, фото); работали ли с возражением «дорого»; предложили ли альтернативу, если занято; попросили ли предоплату и назначили следующий шаг; не потеряли ли гостя без ответа или без дожима;
- ясность: короткие понятные сообщения, нет ли путаницы с датами и суммами.

Правила разбора:
- Опирайся только на переписки. Цитируй реальные фразы (коротко, до 200 символов) и пиши, как сказать лучше — готовой фразой на том же языке.
- Чаты называй так, как они подписаны: «Чат 7». Менеджеров — по имени из квадратных скобок; [Команда] — сообщение без имени автора (с телефона). Сообщения [ИИ-ассистент] и [Автоответ] не оценивай как менеджеров.
- Оценки — целые от 1 до 10. summary — 3–5 предложений: главное за неделю. strengths — 2–5 пунктов. problems — до 8 самых важных случаев. recommendations — 3–6 конкретных правил на следующую неделю, от самого важного. managers — каждый менеджер с ответами (good — что получается, tip — один главный совет). lost — гости, которых можно было довести до брони (что случилось, что сделать сейчас), до 8. phrases — 4–8 готовых фраз для частых ситуаций (приветствие, цена, «дорого», предоплата, занято, напоминание гостю, который замолчал) на языках, на которых пишут гости.
- Пиши по-русски, просто и по делу. Не выдумывай факты об апартаментах и ценах. Не пиши телефоны и фамилии гостей."""

_PHONE = re.compile(r"(?<![\w])\+?\d[\d\s().-]{7,}\d")
_MAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
KIND_RU = {"image": "[фото]", "video": "[видео]", "audio": "[голосовое]", "document": "[файл]", "sticker": "[стикер]",
           "location": "[геолокация]", "contact": "[контакт]", "call": "[звонок]"}


def _today() -> date:
    return TODAY or date.today()


def _ensure(conn) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS chat_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT, "
                 "period_from TEXT, period_to TEXT, status TEXT, model TEXT, chats INTEGER, messages INTEGER, "
                 "cost REAL, report TEXT, chat_map TEXT, stats TEXT, error TEXT, auto INTEGER DEFAULT 0, source TEXT)")
    if "source" not in {r[1] for r in conn.execute("PRAGMA table_info(chat_reviews)").fetchall()}:
        conn.execute("ALTER TABLE chat_reviews ADD COLUMN source TEXT")  # 'claude' = handed in through review_agent


def _clean(text: str) -> str:
    t = _MAIL.sub("[e-mail]", _PHONE.sub("[телефон]", text or ""))
    return re.sub(r"\s+", " ", t).strip()


def _ts(v):
    try:
        return datetime.fromisoformat(str(v)[:19])
    except (TypeError, ValueError):
        return None


def collect(d0: str, d1: str, max_chats: int = MAX_CHATS, chat_chars: int = CHAT_CHARS, total_chars: int = TOTAL_CHARS,
            silent_max: int = 8, with_ids: bool = False) -> dict:
    """The week's conversations as text, plus local numbers (per manager: messages, chats, median reply).
    The limits keep the AI request small; the downloadable file (export_text) passes bigger ones."""
    lo, hi = d0, (date.fromisoformat(d1) + timedelta(days=1)).isoformat()
    with database.get_conn() as conn:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(inbox_messages)").fetchall()}
        alive = " AND deleted_at IS NULL" if "deleted_at" in cols else ""
        rows = [dict(r) for r in conn.execute(
            "SELECT id, chat_id, direction, author, kind, text, at FROM inbox_messages "
            f"WHERE at >= ? AND at < ?{alive} ORDER BY chat_id, at, id", (lo, hi)).fetchall()]
        chats = {r["id"]: dict(r) for r in conn.execute("SELECT id, channel, name, push_name FROM inbox_chats").fetchall()}
    by_chat: dict[int, list[dict]] = {}
    for r in rows:
        by_chat.setdefault(r["chat_id"], []).append(r)

    def human_out(m):
        return m["direction"] == "out" and (m.get("author") or "") not in BOT_AUTHORS

    # chats with a guest message; those the team answered first, the busiest first; a few unanswered ones too
    cand = [(cid, ms) for cid, ms in by_chat.items() if any(m["direction"] == "in" for m in ms)]
    answered = sorted([c for c in cand if any(human_out(m) for m in c[1])], key=lambda c: -len(c[1]))
    silent = sorted([c for c in cand if not any(human_out(m) for m in c[1])], key=lambda c: -len(c[1]))
    picked = answered[:max_chats - min(silent_max, len(silent))] + silent[:silent_max]
    picked = picked[:max_chats]

    blocks, chat_map, total = [], {}, 0
    people: dict[str, list[str]] = {}  # who of the team answered in «Чат N»
    per: dict[str, dict] = {}
    for n, (cid, ms) in enumerate(picked, 1):
        label = f"Чат {n}"
        ch = chats.get(cid) or {}
        chat_map[label] = cid
        lines, last_in, before = [], None, None
        for m in ms:
            t = _ts(m["at"])
            if before and t and t - before >= timedelta(hours=24):  # a new inquiry: an old «спасибо» does not wait for an answer
                lines.append(f"— тишина {(t - before).days} дн. —")
                last_in = None
            before = t or before
            body = _clean(m.get("text") or "") or KIND_RU.get(m.get("kind") or "", "")
            if not body:
                continue
            if m["direction"] == "in":
                who = "Гость"
                if last_in is None:
                    last_in = t
            else:
                who = (m.get("author") or "").strip() or "Команда"
                wait = ""
                if last_in and t and human_out(m):
                    mins = int((t - last_in).total_seconds() // 60)
                    wait = f" (ответ через {mins} мин)" if mins >= 1 else " (ответ сразу)"
                    p = per.setdefault(who, {"name": who, "messages": 0, "chats": set(), "waits": []})
                    p["waits"].append(max(0, mins))
                if human_out(m):
                    p = per.setdefault(who, {"name": who, "messages": 0, "chats": set(), "waits": []})
                    p["messages"] += 1
                    p["chats"].add(cid)
                    if who not in people.setdefault(label, []):
                        people[label].append(who)
                if human_out(m):
                    last_in = None  # the assistant's or auto reply does not stop the clock for the team
                body = body + wait
            lines.append(f"{(t.strftime('%d.%m %H:%M') if t else '')} [{who}] {body[:600]}")
        text = "\n".join(lines)
        if len(text) > chat_chars:
            text = text[:chat_chars // 3] + "\n…\n" + text[-(chat_chars * 2 // 3):]
        head = f"=== {label} · {CHANNEL_RU.get(ch.get('channel') or '', ch.get('channel') or '')}{f' · CRM {cid}' if with_ids else ''} ==="
        if total + len(text) > total_chars:
            break
        total += len(text)
        blocks.append(head + "\n" + text)
    chat_map = {k: v for k, v in chat_map.items() if any(b.startswith(f"=== {k} ·") for b in blocks)}
    stats = []
    for p in sorted(per.values(), key=lambda x: -x["messages"]):
        w = sorted(p["waits"])
        stats.append({"name": p["name"], "messages": p["messages"], "chats": len(p["chats"]),
                      "reply_med": w[len(w) // 2] if w else None, "replies": len(w)})
    return {"text": "\n\n".join(blocks), "chats": len(blocks), "messages": sum(len(ms) for _, ms in picked),
            "guests": len(cand), "unanswered": len(silent), "chat_map": chat_map, "stats": stats,
            "people": {k: v for k, v in people.items() if k in chat_map}}


CHANNEL_RU = {"wa": "WhatsApp", "wz": "WhatsApp", "wac": "WhatsApp", "wztg": "Telegram", "tg": "Telegram",
              "tgbot": "Telegram-бот", "ig": "Instagram", "fb": "Facebook", "bk": "Booking"}


def run(auto: bool = False, d1: str | None = None) -> dict:
    """Review the 7 days up to d1 (default yesterday). Stored whatever happens (an error row explains why)."""
    from . import ai
    end = date.fromisoformat(d1) if d1 else _today() - timedelta(days=1)
    start = end - timedelta(days=6)
    data = collect(start.isoformat(), end.isoformat())
    row = {"created_at": datetime.now().isoformat(timespec="seconds"), "period_from": start.isoformat(),
           "period_to": end.isoformat(), "chats": data["chats"], "messages": data["messages"],
           "chat_map": json.dumps(data["chat_map"], ensure_ascii=False),
           "stats": json.dumps({"managers": data["stats"], "guests": data["guests"], "unanswered": data["unanswered"]},
                               ensure_ascii=False), "auto": 1 if auto else 0, "model": "", "cost": 0.0,
           "report": None, "error": None, "status": "ok"}
    if not ai.api_key():
        row.update(status="error", error="Нет ключа ИИ (Подключения → ИИ-ассистент)")
    elif data["chats"] < 3:
        row.update(status="error", error=f"За неделю мало переписок для разбора ({data['chats']})")
    else:
        model = ai.setting("ai_model") or "claude-opus-5-5"
        row["model"] = model
        t0 = time.time()
        try:
            resp = ai._client().with_options(timeout=300.0).messages.create(
                model=model, max_tokens=6000, system=SYSTEM,
                output_config={"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}},
                messages=[{"role": "user", "content":
                           f"Переписки за {start:%d.%m}–{end:%d.%m.%Y} ({data['chats']} чатов; гостей писало {data['guests']}, "
                           f"без ответа команды {data['unanswered']}).\n\n{data['text']}"}])
            raw = "".join(b.text for b in resp.content if b.type == "text")
            rep = json.loads(raw)
            row["report"] = json.dumps(rep, ensure_ascii=False)
            row["cost"] = ai._log(0, "review", model, "ok", (rep.get("summary") or "")[:400], resp.usage, (time.time() - t0) * 1000)
        except Exception as exc:  # noqa: BLE001
            logger.exception("chat review failed")
            row.update(status="error", error=config.redact(str(exc))[:300])
            try:
                ai._log(0, "review", model, "error", "", None, (time.time() - t0) * 1000, error=row["error"])
            except Exception:  # noqa: BLE001
                pass
    with database.get_conn() as conn:
        _ensure(conn)
        cur = conn.execute(
            "INSERT INTO chat_reviews (created_at, period_from, period_to, status, model, chats, messages, cost, report, "
            "chat_map, stats, error, auto) VALUES (:created_at, :period_from, :period_to, :status, :model, :chats, "
            ":messages, :cost, :report, :chat_map, :stats, :error, :auto)", row)
        row["id"] = cur.lastrowid
    if row["status"] == "ok" and auto:
        _notify(row)
    return get(row["id"])


def _notify(row: dict) -> None:
    from . import alerts, crm
    rep = json.loads(row["report"] or "{}")
    s = {k: v for k, v in (rep.get("scores") or {}).items() if v is not None}
    recs = (rep.get("recommendations") or [])[:3]
    link = f"{config.WEBAPP_URL.rstrip('/')}/crm/#analytics/review" if config.WEBAPP_URL else ""
    text = (f"🧠 Разбор переписок за {date.fromisoformat(row['period_from']):%d.%m}–{date.fromisoformat(row['period_to']):%d.%m}\n"
            f"Вежливость {s.get('politeness', '—')}/10 · чистота речи {s.get('clean', '—')}/10 · скорость {s.get('speed', '—')}/10 · продажи {s.get('sales', '—')}/10\n\n"
            f"{rep.get('summary') or ''}\n\n" + "\n".join(f"• {r}" for r in recs) + (f"\n\nПодробно: {link}" if link else ""))
    try:
        admins = [u["id"] for u in crm.list_users() if u.get("role") == "admin"]
        alerts.broadcast("system", text, base=alerts.owner_private(), uids=admins)
    except Exception:  # noqa: BLE001
        logger.exception("chat review notice failed")


def _out(r: dict | None) -> dict | None:
    if not r:
        return None
    r = dict(r)
    for k in ("report", "chat_map", "stats"):
        try:
            r[k] = json.loads(r[k]) if r.get(k) else None
        except ValueError:
            r[k] = None
    r["chat_names"] = _chat_names(r.get("chat_map") or {})
    return r


def _chat_names(chat_map: dict) -> dict:
    """{«Чат 7»: the name people see in the inbox}: a number says nothing to the team (owner)."""
    ids = [int(v) for v in chat_map.values() if v]
    if not ids:
        return {}
    with database.get_conn() as conn:
        rows = conn.execute("SELECT id, COALESCE(NULLIF(TRIM(name), ''), NULLIF(TRIM(push_name), ''), '+' || NULLIF(phone, '')) AS title "
                            f"FROM inbox_chats WHERE id IN ({','.join('?' * len(ids))})", ids).fetchall()
    names = {r["id"]: r["title"] for r in rows if r["title"]}
    return {k: names[int(v)] for k, v in chat_map.items() if v and int(v) in names}


def get(review_id: int) -> dict | None:
    with database.get_conn() as conn:
        _ensure(conn)
        r = conn.execute("SELECT * FROM chat_reviews WHERE id = ?", (review_id,)).fetchone()
        return _out(dict(r) if r else None)


def history(limit: int = 9) -> list[dict]:
    with database.get_conn() as conn:
        _ensure(conn)
        return [_out(dict(r)) for r in conn.execute("SELECT * FROM chat_reviews WHERE status = 'ok' ORDER BY id DESC LIMIT ?", (limit,)).fetchall()]


def public() -> bool:
    """The whole team sees the review and the waiting times (owner, v152: «чтобы все видели»)."""
    from . import crm
    return crm.get_setting("chat_review_public", "1") == "1"


def latest() -> dict:
    with database.get_conn() as conn:
        _ensure(conn)
        rows = [dict(r) for r in conn.execute(
            "SELECT id, created_at, period_from, period_to, status, chats, cost, auto, source FROM chat_reviews WHERE status != 'draft' ORDER BY id DESC LIMIT 20").fetchall()]
        last = conn.execute("SELECT * FROM chat_reviews WHERE status = 'ok' ORDER BY id DESC LIMIT 1").fetchone()
        err = conn.execute("SELECT * FROM chat_reviews WHERE status != 'draft' ORDER BY id DESC LIMIT 1").fetchone()
    from . import crm
    return {"review": _out(dict(last) if last else None), "history": rows,
            "last_error": dict(err) if err and err["status"] != "ok" else None,
            "auto": crm.get_setting("chat_review_auto", "0") == "1", "running": _bg["running"]}


def brief() -> dict:
    """The last review in a few lines for the owner's home page."""
    x = latest()
    r, err = x["review"], x["last_error"]
    out = {"running": bool(x["running"]), "auto": x["auto"], "error": (err or {}).get("error") or "", "review": None}
    if r and r.get("report"):
        rep, chats = r["report"], r.get("chat_map") or {}
        out["review"] = {"id": r["id"], "from": r["period_from"], "to": r["period_to"], "chats": r.get("chats") or 0, "scores": rep.get("scores") or {},
                         "recommendations": (rep.get("recommendations") or [])[:3],
                         "lost": [{"chat_id": chats.get(p.get("chat")), "what": p.get("what") or ""} for p in rep.get("lost") or []]}
    return out


def due() -> bool:
    """Monday (or the next day the server is up once the last review is 8+ days old), auto on, nothing in 6 days."""
    from . import crm
    if crm.get_setting("chat_review_auto", "0") != "1":
        return False
    with database.get_conn() as conn:
        _ensure(conn)
        r = conn.execute("SELECT created_at FROM chat_reviews WHERE auto = 1 OR (source = 'claude' AND status = 'ok') ORDER BY id DESC LIMIT 1").fetchone()
    last = _ts(r[0]) if r else None
    days = (_today() - last.date()).days if last else None  # whole days: the hour of the run must not matter
    if days is not None and days < 6:
        return False
    return _today().weekday() == 0 or days is None or days >= 8


EXPORT_TASK = SYSTEM.split("Правила разбора:")[0].strip() + """

Что написать (обычным текстом, по-русски, просто и по делу — разбор пойдёт команде):
1. Оценки от 1 до 10: вежливость, чистота речи (грамотность, без ошибок и сленга), скорость, продажи, ясность — каждая с одной фразой почему.
2. Главное за период — 3–5 предложений.
3. Что получается — 2–5 пунктов.
4. Ошибки с примерами — до 8 самых важных: «Чат N», цитата (коротко), как сказать лучше готовой фразой на языке гостя, почему это важно.
5. Гости, которых ещё можно вернуть — до 8: «Чат N», что случилось, что написать сейчас.
6. По каждому менеджеру (по имени в квадратных скобках): вежливость, чистота речи и продажи 1–10, что получается, один главный совет. [Команда] — сообщения без имени (с телефона). [ИИ-ассистент] и [Автоответ] не оценивай.
7. Правила на следующую неделю — 3–6 пунктов, от самого важного.
8. Готовые фразы — 4–8 для частых ситуаций (приветствие, цена, «дорого», предоплата, занято, гость замолчал) на языках гостей.

Опирайся только на переписки, цитируй реальные фразы, не выдумывай факты об апартаментах и ценах, не пиши фамилии гостей."""

EXPORT_LIMITS = {"max_chats": 300, "chat_chars": 12000, "total_chars": 700000, "silent_max": 60}


def export_text(days: int = 7) -> tuple[str, str]:
    """One plain-text file with the chats of the last ``days`` days (today included) and the task on top,
    for the owner to hand to an AI chat himself — no API key, no cost here. Returns (filename, text)."""
    days = max(1, min(int(days or 7), 31))
    end = _today()
    start = end - timedelta(days=days - 1)
    data = collect(start.isoformat(), end.isoformat(), with_ids=True, **EXPORT_LIMITS)
    out = [f"Nova Home — переписки команды с гостями за {start:%d.%m}–{end:%d.%m.%Y}",
           f"Чатов в файле: {data['chats']} (гостей писало {data['guests']}, без ответа команды {data['unanswered']}), "
           f"сообщений: {data['messages']}. Телефоны и e-mail удалены. «CRM N» — номер чата в CRM.", "",
           "ЗАДАНИЕ", EXPORT_TASK, ""]
    if data["stats"]:
        out.append("ЦИФРЫ ИЗ CRM (ответы команды)")
        for m in data["stats"]:
            med = "—" if m["reply_med"] is None else (f"{m['reply_med']} мин" if m["reply_med"] < 120 else f"{m['reply_med'] // 60} ч {m['reply_med'] % 60} мин")
            out.append(f"- {m['name']}: {m['messages']} сообщ. в {m['chats']} чатах, обычно отвечает за {med}")
        out.append("")
    out += ["ПЕРЕПИСКИ", data["text"] or "(за этот период переписок нет)", ""]
    return f"nova-chats-{start.isoformat()}_{end.isoformat()}.txt", "\n".join(out)


_bg = {"running": False, "started": None}


def start_background() -> dict:
    """«Разобрать сейчас» from the CRM: one review at a time, in a thread (a long answer outlives a web request)."""
    import threading
    if _bg["running"]:
        return {"started": False, "running": True, "since": _bg["started"]}
    _bg.update(running=True, started=datetime.now().isoformat(timespec="seconds"))

    def go():
        try:
            run(auto=False)
        except Exception:  # noqa: BLE001
            logger.exception("manual chat review failed")
        finally:
            _bg["running"] = False
    threading.Thread(target=go, daemon=True, name="chat-review").start()
    return {"started": True, "running": True, "since": _bg["started"]}


def weekly() -> None:
    """Scheduler: every day at 09:47 — runs only when due()."""
    try:
        if due():
            run(auto=True)
    except Exception:  # noqa: BLE001
        logger.exception("weekly chat review failed")
