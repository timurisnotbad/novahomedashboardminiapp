"""«Слайды недели» (v163): the weekly chat review as 3–4 pictures for the staff group.

Nothing is written anew and no AI is called: the slides are drawn from the finished review (chat_reviews.report) —
two real examples «так ответили / так лучше», the rules of the week and one ready phrase. No names: neither the guest's
nor the employee's (the group is for learning, not for blame). The dashboard bot posts an album and a message with the
button «Посмотрел(а)»; who pressed it is in `talk_seen`. Posted by the scheduler from 10:07 once per review, or by hand."""
from __future__ import annotations

import io
import json
import logging
import re
from datetime import date, datetime, timedelta
from functools import lru_cache
from pathlib import Path

import requests

from . import chat_review, config, database, visits

logger = logging.getLogger(__name__)

W, H, PAD = 1080, 1350, 84
INK, GREY, BG = "#14132B", "#6B6A80", "#F4F3FB"
VIOLET, RED, GREEN, WHITE = "#5B47E0", "#C93A32", "#0B7A5D", "#FFFFFF"
FONTS = Path(__file__).parent / "fonts"
ICON = Path(__file__).resolve().parents[1] / "frontend" / "crm" / "icon-512.png"
MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"]
SECRET = re.compile(r"(код|парол|домофон|wi-?fi|code|password)\D{0,25}\d", re.I)
REMIND_H = 24


# ---------------------------------------------------------------------------
# what is on the slides
# ---------------------------------------------------------------------------
def _plain(t) -> str:
    """Without what the font cannot draw (emoji) and without numbers of chats, which say nothing to people."""
    t = re.sub(r"\s*\(?\b[Чч]ат(?:а|е|у|ом)? \d+\)?", "", chat_review._clean(str(t or "")))  # noqa: SLF001
    t = "".join(c for c in t if ord(c) < 0x250 or 0x2B9 <= ord(c) <= 0x2BC or 0x400 <= ord(c) < 0x500 or c in "–—‘’“”„•…‹›€₽№−≈×→")
    return re.sub(r"\s+([,.!?])", r"\1", re.sub(r"\s+", " ", t)).strip()


def _names(r: dict) -> tuple[set, set]:
    """Words of the names of guests and of the staff, lower case."""
    guests = list((r.get("chat_names") or {}).values())
    staff = [m.get("name") for m in ((r.get("report") or {}).get("managers") or []) + ((r.get("stats") or {}).get("managers") or [])]
    with database.get_conn() as conn:
        lo = (date.fromisoformat(r["period_from"]) - timedelta(days=60)).isoformat()
        guests += [x[0] for x in conn.execute("SELECT DISTINCT client_name FROM bookings WHERE end_date >= ? AND client_name IS NOT NULL", (lo,)).fetchall()]
        try:
            staff += [x[0] for x in conn.execute("SELECT name FROM crm_users").fetchall()]
        except Exception:  # noqa: BLE001 — no CRM tables yet
            pass
    stop = visits.GENERIC | {"nova", "home", "апартаменты", "телефон", "администратор", "менеджер", "команда", "nest", "one", "квартира", "здравствуйте", "добрый", "день", "спасибо", "hello"}

    def split(lst):
        return {w for n in lst for w in re.findall(r"[^\W\d_]+", str(n or "").lower()) if len(w) >= 3 and w not in stop}
    return split(guests), split(staff)


def content(r: dict) -> dict:
    """{period, examples: [{title, bad, good, why}], rules, phrase} — empty examples = nothing to show."""
    rep = r.get("report") or {}
    guests, staff = _names(r)

    def has_staff(t: str) -> bool:  # names bend in Russian: «Алины», «Алине»
        return any(w[0].isupper() and any(w.lower() == n or (len(n) > 3 and w.lower().startswith(n[:-1]) and len(w) <= len(n) + 2) for n in staff)
                   for w in re.findall(r"[^\W\d_]+", t))

    def hide(t: str) -> str:
        t = re.sub(r"[^\W\d_]+", lambda m: "Имя" if m[0][0].isupper() and m[0].lower() in guests | staff else m[0], t)
        return re.sub(r"Имя(?: Имя)+", "Имя", t)
    ex = []
    for p in rep.get("problems") or []:
        title, bad, good, why = (_plain(p.get(k)) for k in ("title", "quote", "better", "why"))
        if not (title and bad and good) or has_staff(title) or SECRET.search(bad) or SECRET.search(good):
            continue
        ex.append({"title": hide(title), "bad": hide(bad), "good": hide(good), "why": "" if has_staff(why) else hide(why)})
    # two different lessons, the review lists the most important first
    ex = [e for i, e in enumerate(ex) if e["title"].lower() not in {x["title"].lower() for x in ex[:i]}][:2]
    rules = [_plain(x) for x in rep.get("recommendations") or []]
    rules = [hide(x) for x in rules if x and not has_staff(x)][:3]
    ph = next(({"situation": _plain(x.get("situation")), "phrase": hide(_plain(x.get("phrase")))} for x in rep.get("phrases") or []
               if x.get("phrase") and not SECRET.search(x["phrase"])), None)
    a, b = date.fromisoformat(r["period_from"]), date.fromisoformat(r["period_to"])
    per = f"{a.day}–{b.day} {MONTHS[b.month - 1]}" if a.month == b.month else f"{a.day} {MONTHS[a.month - 1]} – {b.day} {MONTHS[b.month - 1]}"
    return {"period": per, "examples": ex, "rules": rules, "phrase": ph}


# ---------------------------------------------------------------------------
# drawing
# ---------------------------------------------------------------------------
@lru_cache(maxsize=64)
def _font(weight: str, size: int):
    from PIL import ImageFont
    return ImageFont.truetype(str(FONTS / f"Inter-{weight}.otf"), size)


def _wrap(text: str, font, width: int) -> list[str]:
    out, line = [], ""
    for word in text.split():
        while font.getlength(word) > width:  # a link or another endless word
            n = next(i for i in range(len(word), 0, -1) if i == 1 or font.getlength(word[:i]) <= width)
            if line:
                out.append(line)
                line = ""
            out.append(word[:n])
            word = word[n:]
        if line and font.getlength(f"{line} {word}") > width:
            out.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    return out + ([line] if line else [])


def _fit(text: str, weight: str, sizes, width: int, height: int, lead: float = 1.32):
    """The largest size at which the text fits; the smallest one with «…» when nothing does."""
    for s in sizes:
        f = _font(weight, s)
        lines, lh = _wrap(text, f, width), round(s * lead)
        if len(lines) * lh <= height:
            return f, lines, lh
    n = max(1, height // lh)
    last = lines[n - 1]
    while last and f.getlength(last + "…") > width:
        last = last[:-1]
    return f, lines[:n - 1] + [last.rstrip(" ,.") + "…"], lh


def _put(d, x, y, fit, fill) -> int:
    f, lines, lh = fit
    for i, t in enumerate(lines):
        d.text((x, y + i * lh + (lh - f.size) // 2), t, font=f, fill=fill, anchor="la")
    return y + len(lines) * lh


def _round(d, box, r: int, fill) -> None:
    """A rounded shape with smooth edges (Pillow draws them jagged)."""
    from PIL import Image, ImageDraw
    x0, y0, x1, y1 = (int(v) for v in box)
    m = Image.new("L", ((x1 - x0) * 3, (y1 - y0) * 3), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, m.width - 1, m.height - 1), r * 3, fill=255)
    d._image.paste(Image.new("RGB", (x1 - x0, y1 - y0), fill), (x0, y0), m.resize((x1 - x0, y1 - y0), Image.LANCZOS))  # noqa: SLF001


def _logo(size: int):
    from PIL import Image, ImageDraw
    im = Image.open(ICON).convert("RGB").resize((size, size), Image.LANCZOS)
    m = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), size, fill=255)
    return im, m.resize((size, size), Image.LANCZOS)


def _page(n: int, total: int, period: str, dark: bool = False):
    from PIL import Image, ImageDraw
    im = Image.new("RGB", (W, H), VIOLET if dark else BG)
    d = ImageDraw.Draw(im)
    logo, mask = _logo(64)
    im.paste(logo, (PAD, 72), mask)
    d.text((PAD + 84, 104), "Nova Home", font=_font("Bold", 32), fill=WHITE if dark else INK, anchor="lm")
    d.text((W - PAD, 104), period, font=_font("SemiBold", 30), fill="#DCD7FF" if dark else GREY, anchor="rm")
    bw, gap = 56, 12  # where we are: one bar per slide
    x = (W - total * bw - (total - 1) * gap) // 2
    for i in range(total):
        c = (WHITE if i == n else "#8778EE") if dark else (VIOLET if i == n else "#D5D1F0")
        _round(d, (x + i * (bw + gap), H - 66, x + i * (bw + gap) + bw, H - 58), 4, c)
    return im, d


def _cover(c: dict, total: int):
    im, d = _page(0, total, c["period"], dark=True)
    y = _put(d, PAD, 300, (_font("Bold", 104), ["Как общаться", "с гостями"], 122), WHITE) + 40
    y = _put(d, PAD, y, _fit("Примеры из наших переписок за неделю", "Regular", (42,), W - 2 * PAD, 140), "#DCD7FF") + 90
    for i, e in enumerate(c["examples"]):
        f = _fit(e["title"], "SemiBold", (44, 40, 36), W - 2 * PAD - 100, 170)
        _round(d, (PAD, y, PAD + 68, y + 68), 34, WHITE)
        d.text((PAD + 34, y + 34), str(i + 1), font=_font("Bold", 34), fill=VIOLET, anchor="mm")
        y = max(_put(d, PAD + 100, y + max(0, (68 - f[2]) // 2), f, WHITE), y + 68) + 44
    return im


def _bubble(d, y: int, label: str, text: str, color: str, tint: str, height: int) -> int:
    f = _fit(text, "SemiBold", (54, 50, 46, 42, 38, 34, 31, 28), W - 2 * PAD - 96, height - 130)
    h = 130 + len(f[1]) * f[2]
    _round(d, (PAD, y, W - PAD, y + h), 40, tint)
    d.text((PAD + 48, y + 58), label, font=_font("Bold", 32), fill=color, anchor="lm")
    _put(d, PAD + 48, y + 90, f, INK)
    return y + h


def _example(c: dict, i: int, total: int):
    im, d = _page(i + 1, total, c["period"])
    e = c["examples"][i]
    y = _put(d, PAD, 200, _fit(e["title"], "Bold", (64, 58, 52, 46), W - 2 * PAD, 230, 1.2), INK) + 40
    room = H - 120 - y - (190 if e["why"] else 0)  # both answers share what is left
    y = _bubble(d, y, "Так ответили", e["bad"], RED, "#FCE6E4", room // 2 - 14) + 28
    y = _bubble(d, y, "Так лучше", e["good"], GREEN, "#DDF3EA", room // 2 - 14) + 44
    if e["why"]:
        _put(d, PAD, y, _fit(e["why"], "Regular", (42, 38, 35, 32, 29), W - 2 * PAD, H - 110 - y), GREY)
    return im


def _rules(c: dict, total: int):
    im, d = _page(total - 1, total, c["period"])
    y = _put(d, PAD, 200, (_font("Bold", 64), ["Запомнить на неделю"], 78), INK) + 44
    ph, n = c["phrase"], max(1, len(c["rules"]))
    room = H - 120 - y - (330 if ph else 0)
    sizes = (46, 42, 38, 35, 32, 29)
    size = min((_fit(t, "SemiBold", sizes, W - 2 * PAD - 100, room // n - 36)[0].size for t in c["rules"]), default=29)  # one size for all
    for i, t in enumerate(c["rules"]):
        f = _fit(t, "SemiBold", (size,), W - 2 * PAD - 100, room // n - 36)
        _round(d, (PAD, y, PAD + 68, y + 68), 34, VIOLET)
        d.text((PAD + 34, y + 34), str(i + 1), font=_font("Bold", 34), fill=WHITE, anchor="mm")
        y = max(_put(d, PAD + 100, y + max(0, (68 - f[2]) // 2), f, INK), y + 68) + 36
    if ph:
        y += 16
        lab = _fit("Готовая фраза" + (f": {ph['situation'][:1].lower()}{ph['situation'][1:]}" if ph["situation"] else ""), "Bold", (32, 29, 26), W - 2 * PAD - 96, 46)
        f = _fit(ph["phrase"], "SemiBold", (46, 42, 38, 34, 31, 28), W - 2 * PAD - 96, H - 110 - y - 130)
        _round(d, (PAD, y, W - PAD, y + 130 + len(f[1]) * f[2]), 40, WHITE)
        _put(d, PAD + 48, y + 36, lab, VIOLET)
        _put(d, PAD + 48, y + 90, f, INK)
    return im


@lru_cache(maxsize=4)
def _draw(key: str) -> tuple[bytes, ...]:
    c = json.loads(key)
    total = len(c["examples"]) + 1 + bool(c["rules"] or c["phrase"])
    pages = [_cover(c, total)] + [_example(c, i, total) for i in range(len(c["examples"]))]
    if c["rules"] or c["phrase"]:
        pages.append(_rules(c, total))
    out = []
    for im in pages:
        b = io.BytesIO()
        im.save(b, "PNG", optimize=True)
        out.append(b.getvalue())
    return tuple(out)


def slides(r: dict | None) -> list[bytes]:
    """PNG pictures of a finished review, [] when it has no example to learn from."""
    if not r or r.get("status") != "ok" or not r.get("report"):
        return []
    c = content(r)
    return list(_draw(json.dumps(c, ensure_ascii=False, sort_keys=True))) if c["examples"] else []


# ---------------------------------------------------------------------------
# the group
# ---------------------------------------------------------------------------
def _ensure(conn) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS talk_posts (review_id INTEGER PRIMARY KEY, sent_at TEXT, chat_id INTEGER, msg_id INTEGER, "
                 "first_id INTEGER, state TEXT, reminded_at TEXT)")
    conn.execute("CREATE TABLE IF NOT EXISTS talk_seen (review_id INTEGER, tg_id INTEGER, name TEXT, at TEXT, PRIMARY KEY (review_id, tg_id))")


def groups() -> list[int]:
    return [i for i in config.NOTIFY_CHAT_IDS if isinstance(i, int) and i < 0]


def chat_id() -> int | None:
    from . import crm
    ids = groups()
    want = crm.get_setting("talk_chat", "")
    return next((i for i in ids if str(i) == want), ids[0] if ids else None)


@lru_cache(maxsize=16)
def _title(cid: int, _hour: str) -> str:
    from . import notify
    r = notify._call("getChat", {"chat_id": cid}) if config.BOT_TOKEN else None  # noqa: SLF001
    return (r.get("title") if isinstance(r, dict) else "") or f"Группа {cid}"


def enabled() -> bool:
    from . import crm
    return crm.get_setting("talk_slides", "1") == "1"


def post_of(review_id: int) -> dict | None:
    with database.get_conn() as conn:
        _ensure(conn)
        r = conn.execute("SELECT * FROM talk_posts WHERE review_id = ? AND state = 'sent'", (review_id,)).fetchone()
        return dict(r) if r else None


def seen(review_id: int) -> list[dict]:
    with database.get_conn() as conn:
        _ensure(conn)
        return [dict(r) for r in conn.execute("SELECT tg_id, name, at FROM talk_seen WHERE review_id = ? ORDER BY at", (review_id,)).fetchall()]


def waiting(review_id: int) -> list[dict]:
    """Employees with a linked Telegram who have not pressed the button (admins are not chased)."""
    from . import crm
    done = {s["tg_id"] for s in seen(review_id)}
    return [{"name": u["name"], "tg_id": int(u["tg_id"])} for u in crm.list_users()
            if u["active"] and u.get("tg_id") and u["role"] != "admin" and int(u["tg_id"]) not in done]


def state(review_id: int | None) -> dict:
    hour = datetime.now().strftime("%Y-%m-%d %H")
    p = post_of(review_id) if review_id else None
    return {"on": enabled(), "chat": chat_id(), "chats": [{"id": i, "title": _title(i, hour)} for i in groups()], "bot": bool(config.BOT_TOKEN),
            "sent_at": p and p["sent_at"], "seen": [{"name": s["name"], "at": s["at"]} for s in seen(review_id)] if p else [],
            "waiting": [w["name"] for w in waiting(review_id)] if p else []}


def _text(review_id: int) -> str:
    who = [s["name"] for s in seen(review_id)]
    return "👆 Как общаться с гостями: примеры недели. Листайте, это одна минута.\nПосмотрели — нажмите кнопку." + (f"\n\n✅ Посмотрели ({len(who)}): {', '.join(who)}" if who else "")


def keyboard(review_id: int) -> dict:
    return {"inline_keyboard": [[{"text": "✅ Посмотрел(а)", "callback_data": f"talk:{review_id}"}]]}


def _album(cid: int, thread, pics: list[bytes]) -> int:
    media = [{"type": "photo", "media": f"attach://s{i}"} for i in range(len(pics))]
    data = {"chat_id": cid, "media": json.dumps(media), "disable_notification": config.quiet_now()}
    if thread:
        data["message_thread_id"] = thread
    resp = requests.post(f"https://api.telegram.org/bot{config.BOT_TOKEN}/sendMediaGroup", data=data,
                         files={f"s{i}": (f"slide{i + 1}.png", p, "image/png") for i, p in enumerate(pics)}, timeout=60)
    try:
        d = resp.json()
    except ValueError:
        d = {}
    if resp.status_code != 200 or not d.get("ok"):
        raise RuntimeError(f"Telegram не принял слайды: {str(d.get('description') or resp.status_code)[:200]}")
    return d["result"][0]["message_id"]


def send(review_id: int, again: bool = False) -> dict:
    """Post to the group. One post per review unless `again`; ValueError = nothing was sent, with the reason in words."""
    from . import notify
    pics, cid = slides(chat_review.get(review_id)), chat_id()
    if not pics:
        raise ValueError("В этом разборе нет примеров для слайдов")
    if not config.BOT_TOKEN or not cid:
        raise ValueError("Рабочая группа не подключена к боту")
    with database.get_conn() as conn:  # claimed first: the button and the scheduler must not post twice
        _ensure(conn)
        if again:
            conn.execute("DELETE FROM talk_posts WHERE review_id = ?", (review_id,))
        if not conn.execute("INSERT OR IGNORE INTO talk_posts (review_id, sent_at, chat_id, state) VALUES (?, ?, ?, 'sending')",
                            (review_id, datetime.now().isoformat(timespec="seconds"), cid)).rowcount:
            raise ValueError("Слайды уже отправлены")
    thread = notify._thread_for(cid, "talk")  # noqa: SLF001
    try:
        first = _album(cid, thread, pics)
    except requests.Timeout as exc:  # it may have arrived: never repeated by itself
        with database.get_conn() as conn:
            conn.execute("UPDATE talk_posts SET state = 'sent' WHERE review_id = ?", (review_id,))
        raise ValueError("Telegram долго не отвечал. Проверьте чат: слайды могли дойти") from exc
    except Exception as exc:  # noqa: BLE001
        with database.get_conn() as conn:
            conn.execute("DELETE FROM talk_posts WHERE review_id = ?", (review_id,))
        raise ValueError(config.redact(str(exc)) if isinstance(exc, RuntimeError) else "Нет связи с Telegram, попробуйте позже") from exc
    body = {"chat_id": cid, "text": _text(review_id), "reply_markup": keyboard(review_id), "disable_notification": True}
    if thread:
        body["message_thread_id"] = thread
    m = notify._call("sendMessage", body)  # noqa: SLF001
    with database.get_conn() as conn:
        conn.execute("UPDATE talk_posts SET state = 'sent', first_id = ?, msg_id = ? WHERE review_id = ?",
                     (first, m.get("message_id") if isinstance(m, dict) else None, review_id))
    return state(review_id)


def mark_seen(review_id: int, cid: int, tg_id: int, name: str) -> str | None:
    """The button: the new text of the message, None = not our message or pressed before."""
    p = post_of(review_id)
    if not p or p["chat_id"] != cid:
        return None
    with database.get_conn() as conn:
        n = conn.execute("INSERT OR IGNORE INTO talk_seen (review_id, tg_id, name, at) VALUES (?, ?, ?, ?)",
                         (review_id, tg_id, (name or "Сотрудник")[:60], datetime.now().isoformat(timespec="seconds"))).rowcount
    return _text(review_id) if n else None


def auto(now: datetime | None = None) -> None:
    """Scheduler, hourly 10:07–18:07: the fresh review goes to the group; a day later the button is asked for in private."""
    from . import crm, notify
    now = now or datetime.now()
    last = (chat_review.history(1) or [None])[0]
    if crm.get_setting("talk_from", "") == "":  # reviews made before this feature are not posted by themselves
        crm.set_setting("talk_from", str(last["id"] if last else 0))
    if not last or not enabled() or last["id"] <= int(crm.get_setting("talk_from", "0") or 0):
        return
    p = post_of(last["id"])
    if not p:
        if date.fromisoformat(last["period_to"]) >= now.date() - timedelta(days=6) and slides(last):
            try:
                send(last["id"])
            except ValueError as exc:
                logger.warning("talk slides: %s", exc)
        return
    if p["reminded_at"] or now - datetime.fromisoformat(p["sent_at"]) < timedelta(hours=REMIND_H):
        return
    with database.get_conn() as conn:
        conn.execute("UPDATE talk_posts SET reminded_at = ? WHERE review_id = ?", (now.isoformat(timespec="seconds"), last["id"]))
    ids = [w["tg_id"] for w in waiting(last["id"])]
    if ids:
        cid = str(p["chat_id"])
        link = f"\nhttps://t.me/c/{cid[4:]}/{p['first_id']}" if cid.startswith("-100") and p["first_id"] else ""
        notify.send(f"Посмотрите слайды недели «Как общаться с гостями» в рабочем чате, это одна минута, и нажмите там «Посмотрел(а)».{link}", targets=ids, token=config.crm_bot_token())
