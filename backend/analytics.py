"""Manager analytics: who answers guests, how fast, when — from the inbox messages.

A «question» is one or more guest messages in a row, its answer the first outgoing message after them
(`_questions`); the time runs from the first unanswered guest message. «Автоответ» does not stop the clock.
An answer later than GAP_H (a day) counts as «не ответили за сутки», not as a slow answer: otherwise one
«спасибо» left without a reply and a message two weeks later would spoil the average.
Automatic authors are excluded from the people table but shown in totals."""
import statistics
from collections import defaultdict
from datetime import date, datetime, timedelta

from . import database

SYSTEM_AUTHORS = {"ИИ-ассистент", "Автоответ"}
PHONE_AUTHOR = "Телефон"


def _parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts[:19])


def _pct(part: int, total: int) -> int:
    return round(part * 100 / total) if total else 0


def _questions(d0: date, d1: date) -> list[dict]:
    """Every guest question of the days d0..d1: {chat_id, at, kind, minutes, by, own, waiting, night}.
    kind: «new» — the first message ever of this guest, «return» — after GAP_H hours of silence in the chat (a cold
    lead), «chat» — inside a conversation. minutes = None: no answer within a day (waiting: the day is not over yet).
    own = the part of the wait since the person who answered began the shift (SHIFT_GAP_H)."""
    now = NOW or datetime.now()
    gap = timedelta(hours=GAP_H)
    lo, hi = datetime.combine(d0, datetime.min.time()), datetime.combine(d1, datetime.max.time())
    since = (lo - gap).isoformat(timespec="seconds")
    with database.get_conn() as conn:
        rows = conn.execute("SELECT chat_id, direction, author, at, kind FROM inbox_messages WHERE at >= ? AND at <= ? AND deleted_at IS NULL "
                            "ORDER BY chat_id, at, id", (since, (hi + gap).isoformat(timespec="seconds"))).fetchall()
        older = {r[0] for r in conn.execute("SELECT DISTINCT chat_id FROM inbox_messages WHERE at < ?", (since,)).fetchall()}
    out: list[dict] = []
    cid, prev, q = None, None, None
    acts: dict[str, list] = defaultdict(list)  # when each person wrote anything, in every chat
    for r in rows:
        if r["direction"] != "in":
            acts[(r["author"] or "").strip() or "—"].append(_parse(r["at"]))
    shift: dict[str, dict] = {}  # {author: {time of a message: when that shift began}}
    for who, times in acts.items():
        start = last = None
        shift[who] = {}
        for x in sorted(times):
            if last is None or x - last >= timedelta(hours=SHIFT_GAP_H):
                start = x
            shift[who][x] = start
            last = x

    def close(minutes=None, by=None, at=None):
        nonlocal q
        if q and lo <= q["t"] <= hi:
            t = q.pop("t")
            out.append({**q, "at": t.isoformat(timespec="minutes"), "minutes": minutes, "by": by,
                        "own": None if at is None else round(max(0.0, (at - max(t, shift[by][at])).total_seconds()) / 60, 1),
                        "waiting": minutes is None and now - t < gap, "night": not (9 <= t.hour < 22)})
        q = None
    for r in rows:
        if r["chat_id"] != cid:
            close()
            cid, prev = r["chat_id"], None
        t = _parse(r["at"])
        if r["direction"] == "in":
            fresh = prev is None or t - prev >= gap
            if fresh or (q is None and r["kind"] != "call"):  # a call in the middle of a conversation is answered by voice
                close()
                q = {"chat_id": cid, "t": t, "kind": ("return" if prev is not None or cid in older else "new") if fresh else "chat"}
        elif q and (r["author"] or "").strip() not in AUTO_ONLY:
            wait = t - q["t"]
            if wait < gap:
                close(round(max(0.0, wait.total_seconds()) / 60, 1), (r["author"] or "").strip() or "—", t)
            else:
                close()
        prev = t
    close()
    return out


def reply_stats(days: int = 7) -> dict:
    """«Скорость ответа» (v151): the average answer to a guest's question, to a new guest and to a cold lead
    (silent for a day and more), the same numbers of the previous period, per person."""
    d1 = (NOW or datetime.now()).date()
    d0 = d1 - timedelta(days=max(1, days) - 1)

    def summary(items: list[dict]) -> dict:
        v = sorted(x["minutes"] for x in items if x["minutes"] is not None)
        waiting = sum(1 for x in items if x["waiting"])
        avg = lambda a: round(sum(a) / len(a), 1) if a else None  # noqa: E731
        return {"n": len(items), "answered": len(v), "avg": avg(v), "median": round(statistics.median(v), 1) if v else None,
                "day": avg([x["minutes"] for x in items if x["minutes"] is not None and not x["night"]]),
                "night": avg([x["minutes"] for x in items if x["minutes"] is not None and x["night"]]),
                "waiting": waiting, "missed": len(items) - len(v) - waiting}

    def split(items: list[dict]) -> dict:
        return {"all": summary(items), "new": summary([x for x in items if x["kind"] == "new"]),
                "return": summary([x for x in items if x["kind"] == "return"])}
    qs = _questions(d0, d1)
    by: dict[str, list] = defaultdict(list)
    for x in qs:
        if x["by"]:
            by[x["by"]].append(x)
    people = [{"name": k, "label": "С телефона" if k == PHONE_AUTHOR else k, "system": k in SYSTEM_AUTHORS, **split(v)} for k, v in by.items()]
    people.sort(key=lambda p: (p["system"], -p["all"]["n"]))
    prev = split(_questions(d0 - timedelta(days=days), d0 - timedelta(days=1)))
    return {"from": d0.isoformat(), "to": d1.isoformat(), "days": days, "gap_hours": GAP_H, **split(qs),
            "prev": {k: v["avg"] for k, v in prev.items()}, "people": people, "trend": _trend(qs, d0, d1)}


# ---- «Игра недели» (v155). One mark 0-100 for the team and for everybody: half speed (share of daytime questions
# answered within FAST minutes), half the marks of the chat review; without a review the speed alone. The week runs from
# Monday, then everybody starts again and the best one is the winner of the week. Night questions do not count.
FAST = 15
MIN_ANSWERS = 5  # fewer daytime questions in the week: no mark yet
SHIFT_GAP_H = 3  # silent in every chat for this long = away; the next message starts a new shift
REVIEW_AGE_D = 28  # an older review says nothing about this week
STREAK = 80  # percent of fast answers that keeps the row of days
LEVELS = [(85, "Платина"), (70, "Золото"), (50, "Серебро"), (0, "Бронза")]
QUALITY = ("politeness", "clean", "sales", "clarity")


def level(points: int | None) -> dict | None:
    if points is None:
        return None
    i = next(i for i, (lim, _) in enumerate(LEVELS) if points >= lim)
    return {"name": LEVELS[i][1], "next": LEVELS[i - 1][1] if i else None, "left": LEVELS[i - 1][0] - points if i else 0}


def _counted(items: list[dict], person: bool = False) -> list[dict]:
    """The daytime questions the speed is counted from. For a person without those that had been waiting before the shift
    and were answered in FAST minutes after its start: this wait is the team's, not of the one who came and answered."""
    v = [x for x in items if not x["night"] and not x["waiting"]]
    return [x for x in v if x["minutes"] is None or x["minutes"] <= FAST or x["own"] > FAST] if person else v


def _fast(items: list[dict], person: bool = False, least: int = 1) -> int | None:
    """Share of the questions answered within FAST minutes; nobody answered counts as not fast."""
    v = _counted(items, person)
    return _pct(sum(1 for x in v if x["minutes"] is not None and x["minutes"] <= FAST), len(v)) if len(v) >= least else None


def _points(speed: int | None, marks: dict | None) -> tuple[int | None, int | None]:
    v = [(marks or {}).get(k) for k in QUALITY]
    v = [x for x in v if x is not None]
    quality = round(sum(v) * 10 / len(v)) if v else None
    if speed is None:
        return None, quality
    return (speed if quality is None else round((speed + quality) / 2)), quality


def _trend(qs: list[dict], d0: date, d1: date) -> list[dict]:
    """Share of fast answers per day, or per week when the period is longer than a month."""
    step = 1 if (d1 - d0).days <= 31 else 7
    out, a = [], d0 if step == 1 else d1 - timedelta(days=7 * (((d1 - d0).days + 1) // 7) - 1)
    while a <= d1:
        b = min(d1, a + timedelta(days=step - 1))
        items = [x for x in qs if a.isoformat() <= x["at"][:10] <= b.isoformat()]
        out.append({"from": a.isoformat(), "to": b.isoformat(), "fast": _fast(items), "n": len(items)})
        a = b + timedelta(days=1)
    return out


def _by_person(qs: list[dict]) -> dict[str, list]:
    by: dict[str, list] = defaultdict(list)
    for x in qs:
        if x["by"] and x["by"] not in SYSTEM_AUTHORS and x["by"] not in (PHONE_AUTHOR, "—"):
            by[x["by"]].append(x)
    return by


def _streaks(d1: date) -> dict[str, int]:
    """Working days in a row (back from the last one) with STREAK % of the answers within FAST minutes."""
    out = {}
    for who, items in _by_person(_questions(d1 - timedelta(days=30), d1)).items():
        days: dict[str, list] = defaultdict(list)
        for x in _counted(items, True):
            days[x["at"][:10]].append(x)
        n = 0
        for d in sorted(days, reverse=True):
            if (_fast(days[d], True) or 0) < STREAK:
                break
            n += 1
        out[who] = n
    return out


def _review_for(end: date, reviews: list[dict]) -> dict:
    """The review that belongs to the week ending on `end`: made up to the Monday after it, not older than REVIEW_AGE_D."""
    lo, hi = (end - timedelta(days=REVIEW_AGE_D)).isoformat(), (end + timedelta(days=1)).isoformat()
    r = next((r for r in reviews if lo <= str(r.get("period_to") or "")[:10] <= hi), None)  # newest first
    return (r or {}).get("report") or {}


def _week(d0: date, d1: date, reviews: list[dict]) -> tuple[list[dict], dict]:
    qs, rep = _questions(d0, d1), _review_for(d0 + timedelta(days=6), reviews)
    marks = {m.get("name"): {k: m.get(k) for k in QUALITY} for m in rep.get("managers") or []}
    rows = []
    for who, items in _by_person(qs).items():
        speed = _fast(items, True, MIN_ANSWERS)
        points, quality = _points(speed, marks.get(who))
        rows.append({"name": who, "points": points, "speed": speed, "quality": quality, "marks": marks.get(who), "level": level(points), "answers": len(items),
                     "night": sum(1 for x in items if x["night"]),
                     "spared": len(_counted(items)) - len(_counted(items, True))})
    rows.sort(key=lambda r: (r["points"] is None, -(r["points"] or 0), -r["answers"]))
    speed = _fast(qs, least=MIN_ANSWERS)
    points, quality = _points(speed, rep.get("scores"))
    return rows, {"points": points, "speed": speed, "quality": quality, "level": level(points)}


def game(today: date | None = None) -> dict:
    """This week from Monday: the team's mark, one goal (the level above last week's), the rating, last week's winner."""
    from . import chat_review
    d1 = today or (NOW or datetime.now()).date()
    d0 = d1 - timedelta(days=d1.weekday())
    reviews = chat_review.history(12)
    rows, team = _week(d0, d1, reviews)
    was, before = _week(d0 - timedelta(days=7), d0 - timedelta(days=1), reviews)
    streaks = _streaks(d1)
    for i, r in enumerate(rows):
        r.update(place=i + 1 if r["points"] is not None else None, streak=streaks.get(r["name"], 0), badges=[])

    def award(key: str, value) -> None:  # one winner or nobody
        v = sorted(((value(r) or 0, i) for i, r in enumerate(rows)), reverse=True)
        if v and v[0][0] > 0 and (len(v) == 1 or v[0][0] > v[1][0]):
            rows[v[0][1]]["badges"].append(key)
    if len(rows) > 1:
        award("fast", lambda r: r["speed"])
        award("most", lambda r: r["answers"])
        award("night", lambda r: r["night"] if r["night"] >= 3 else 0)
        award("polite", lambda r: (r["marks"] or {}).get("politeness"))
        award("sales", lambda r: (r["marks"] or {}).get("sales"))
    ranked = [r for r in was if r["points"] is not None]
    best = [r["name"] for r in ranked if r["points"] == ranked[0]["points"]] if len(ranked) > 1 else []
    p = before["points"]
    target, name = (70, "Золото") if p is None else next(((lim, n) for lim, n in reversed(LEVELS) if lim > p), LEVELS[0])
    return {"from": d0.isoformat(), "to": (d0 + timedelta(days=6)).isoformat(), "today": d1.isoformat(), "league": rows, "team": team,
            "goal": {"target": target, "name": name, "keep": p is not None and p >= LEVELS[0][0], "value": team["points"],
                     "done": team["points"] is not None and team["points"] >= target},
            "last": {"points": p, "winners": best if len(best) < 3 else [], "best": ranked[0]["points"] if best else None}}


def manager_stats(days: int = 30, start: str | None = None, end: str | None = None) -> dict:
    today = date.today()
    d1 = date.fromisoformat(end) if end else today
    d0 = date.fromisoformat(start) if start else d1 - timedelta(days=max(1, days) - 1)
    lo, hi = d0.isoformat() + "T00:00:00", d1.isoformat() + "T23:59:59"
    with database.get_conn() as conn:
        rows = conn.execute("SELECT chat_id, direction, author, at, kind FROM inbox_messages WHERE at >= ? AND at <= ? AND (deleted_at IS NULL) "
                            "AND kind != 'call' ORDER BY chat_id, at, id", (lo, hi)).fetchall()
        unanswered_now = conn.execute("SELECT COUNT(*) FROM inbox_chats WHERE unread > 0 AND last_dir = 'in'").fetchone()[0]
        names = {r["name"] for r in conn.execute("SELECT name FROM crm_users WHERE active = 1").fetchall()}
    per: dict[str, dict] = {}
    def bucket(name):
        if name not in per:
            per[name] = {"name": name, "replies": 0, "chats": set(), "responses": [], "hours": [0] * 24, "days": set(),
                         "first_by_day": {}, "last_by_day": {}, "is_user": name in names, "system": name in SYSTEM_AUTHORS}
        return per[name]
    guest_msgs = 0
    for r in rows:
        t = _parse(r["at"])
        if r["direction"] == "in":
            guest_msgs += 1
            continue
        author = (r["author"] or "").strip() or "—"
        b = bucket(author)
        b["replies"] += 1
        b["chats"].add(r["chat_id"])
        b["hours"][t.hour] += 1
        dkey = t.date().isoformat()
        b["days"].add(dkey)
        b["first_by_day"][dkey] = min(b["first_by_day"].get(dkey, t), t)
        b["last_by_day"][dkey] = max(b["last_by_day"].get(dkey, t), t)
    questions = _questions(d0, d1)
    bursts_total = len(questions)
    all_responses = [q["minutes"] for q in questions if q["minutes"] is not None]
    bursts_answered = len(all_responses)
    for q in questions:
        if q["minutes"] is not None:
            bucket(q["by"])["responses"].append(q["minutes"])
    def summarize(vals: list[float]) -> dict:
        if not vals:
            return {"n": 0, "median": None, "avg": None, "p90": None, "within5": 0, "within15": 0, "within60": 0, "over60": 0}
        s = sorted(vals)
        return {"n": len(s), "median": round(statistics.median(s), 1), "avg": round(sum(s) / len(s), 1), "p90": round(s[min(len(s) - 1, int(len(s) * 0.9))], 1),
                "within5": _pct(sum(1 for v in s if v <= 5), len(s)), "within15": _pct(sum(1 for v in s if v <= 15), len(s)),
                "within60": _pct(sum(1 for v in s if v <= 60), len(s)), "over60": sum(1 for v in s if v > 60)}
    def avg_time(d: dict) -> str | None:
        if not d:
            return None
        mins = [v.hour * 60 + v.minute for v in d.values()]
        m = int(sum(mins) / len(mins))
        return f"{m // 60:02d}:{m % 60:02d}"
    managers = []
    for b in per.values():
        st = summarize(b["responses"])
        managers.append({"name": b["name"], "label": "С телефона" if b["name"] == PHONE_AUTHOR else b["name"], "system": b["system"], "is_user": b["is_user"],
                         "replies": b["replies"], "chats": len(b["chats"]), "days_active": len(b["days"]), "per_day": round(b["replies"] / max(1, len(b["days"])), 1),
                         "first_reply_avg": avg_time(b["first_by_day"]), "last_reply_avg": avg_time(b["last_by_day"]),
                         "hours": b["hours"], **st})
    managers.sort(key=lambda m: (m["system"], -m["replies"]))
    people = [m for m in managers if not m["system"]]
    total_replies = sum(m["replies"] for m in managers) or 1
    for m in managers:
        m["share"] = _pct(m["replies"], total_replies)
    return {"from": d0.isoformat(), "to": d1.isoformat(), "days": (d1 - d0).days + 1,
            "totals": {"guest_messages": guest_msgs, "replies": sum(m["replies"] for m in managers), "people_replies": sum(m["replies"] for m in people),
                       "bursts": bursts_total, "answered": bursts_answered, "answered_pct": _pct(bursts_answered, bursts_total),
                       "unanswered_now": unanswered_now, **summarize(all_responses)},
            "managers": managers}


# ---------------------------------------------------------------------------
# v128 «Скорость реакции на обращение» (speed to lead / first response time):
# an inquiry starts with a guest message (or a missed call) in a chat that was silent for
# GAP_H hours or had no messages at all (a new client). The clock runs to the first reply that
# is not the automatic «Автоответ». Outcome: did the guest write again after our reply
# (within CONTINUE_D days) and did a booking of this guest appear (within BOOK_D days).
# ---------------------------------------------------------------------------
GAP_H = 24
CONTINUE_D = 7
BOOK_D = 14
AUTO_ONLY = {"Автоответ"}
BANDS = [(5, "до 5 мин"), (15, "5–15 мин"), (60, "15–60 мин"), (180, "1–3 ч"), (720, "3–12 ч"), (None, "больше 12 ч")]
NOW = None  # tests pin "now"


def _band(mins: float | None) -> str:
    if mins is None:
        return "нет ответа"
    for lim, label in BANDS:
        if lim is None or mins <= lim:
            return label
    return BANDS[-1][1]


def _guest_bookings(chat: dict, pins: dict) -> list[dict]:
    from . import inbox
    rows = {r["id"]: r for r in pins.get(chat["id"], [])}
    d = inbox.digits(chat.get("phone") or "")
    if len(d) >= 7:
        for r in inbox._bookings_by_phone().get(d[-9:]) or []:  # noqa: SLF001
            rows.setdefault(r["id"], r)
    return list(rows.values())


def lead_stats(days: int = 30, start: str | None = None, end: str | None = None) -> dict:
    now = NOW or datetime.now()
    d1 = date.fromisoformat(end) if end else now.date()
    d0 = date.fromisoformat(start) if start else d1 - timedelta(days=max(1, days) - 1)
    lo, hi = datetime.combine(d0, datetime.min.time()), datetime.combine(d1, datetime.max.time())
    with database.get_conn() as conn:
        chat_ids = [r[0] for r in conn.execute("SELECT DISTINCT chat_id FROM inbox_messages WHERE direction = 'in' AND at >= ? AND at <= ? AND deleted_at IS NULL",
                                              (d0.isoformat(), (d1 + timedelta(days=1)).isoformat())).fetchall()]
        msgs: dict[int, list] = defaultdict(list)
        chats: dict[int, dict] = {}
        pins: dict[int, list] = defaultdict(list)
        for i in range(0, len(chat_ids), 500):
            part = chat_ids[i:i + 500]
            qs = ",".join("?" * len(part))
            for r in conn.execute(f"SELECT chat_id, direction, author, at, kind FROM inbox_messages WHERE chat_id IN ({qs}) AND deleted_at IS NULL "
                                  "ORDER BY chat_id, at, id", part).fetchall():
                msgs[r["chat_id"]].append(r)
            for r in conn.execute(f"SELECT id, name, push_name, phone, channel, username FROM inbox_chats WHERE id IN ({qs})", part).fetchall():
                chats[r["id"]] = dict(r)
            try:
                for r in conn.execute(f"SELECT l.chat_id, b.* FROM crm_booking_chats l JOIN bookings b ON b.id = l.booking_id "
                                      f"WHERE l.chat_id IN ({qs}) AND COALESCE(b.is_delete, 0) = 0", part).fetchall():
                    pins[r["chat_id"]].append(dict(r))
            except Exception:  # noqa: BLE001 — no pin table in old databases
                pass
    leads = []
    for cid, rows in msgs.items():
        times = [_parse(r["at"]) for r in rows]
        chat = chats.get(cid) or {"id": cid}
        bookings = None
        for i, r in enumerate(rows):
            if r["direction"] != "in":
                continue
            t = times[i]
            if not (lo <= t <= hi):
                continue
            prev = times[i - 1] if i else None
            if prev is not None and (t - prev) < timedelta(hours=GAP_H):
                continue
            kind = "new" if prev is None else "return"
            ans_at, who = None, None
            for j in range(i + 1, len(rows)):
                if rows[j]["direction"] == "out" and (rows[j]["author"] or "").strip() not in AUTO_ONLY:
                    ans_at, who = times[j], (rows[j]["author"] or "").strip() or "—"
                    break
            mins = round((ans_at - t).total_seconds() / 60, 1) if ans_at else None
            cont = bool(ans_at) and any(rows[k]["direction"] == "in" and ans_at < times[k] <= ans_at + timedelta(days=CONTINUE_D) for k in range(len(rows)))
            if bookings is None:
                bookings = _guest_bookings(chat, pins)
            booked = False
            for b in bookings:
                made = (b.get("created_at") or b.get("first_seen") or "")[:19]
                try:
                    if made and t - timedelta(hours=1) <= _parse(made) <= t + timedelta(days=BOOK_D):
                        booked = True
                        break
                except ValueError:
                    continue
            waiting = ans_at is None and (now - t) < timedelta(days=CONTINUE_D)
            leads.append({"chat_id": cid, "name": chat.get("name") or chat.get("push_name") or (("+" + chat["phone"]) if chat.get("phone") else "Гость"),
                          "channel": chat.get("channel"), "at": t.isoformat(timespec="minutes"), "kind": kind, "call": r["kind"] == "call",
                          "minutes": mins, "band": _band(mins), "by": who, "continued": cont, "booked": booked,
                          "lost": not booked and not cont and not waiting, "waiting": waiting,
                          "night": not (9 <= t.hour < 22)})
    def summary(items: list[dict]) -> dict:
        ans = sorted(x["minutes"] for x in items if x["minutes"] is not None)
        n = len(items)
        return {"n": n, "answered": len(ans), "median": round(statistics.median(ans), 1) if ans else None,
                "within5": _pct(sum(1 for v in ans if v <= 5), n), "within15": _pct(sum(1 for v in ans if v <= 15), n),
                "continued": _pct(sum(1 for x in items if x["continued"]), n), "booked": _pct(sum(1 for x in items if x["booked"]), n),
                "lost": sum(1 for x in items if x["lost"]), "lost_pct": _pct(sum(1 for x in items if x["lost"]), n)}
    bands = []
    for label in [b[1] for b in BANDS] + ["нет ответа"]:
        items = [x for x in leads if x["band"] == label]
        bands.append({"band": label, "n": len(items), "continued": _pct(sum(1 for x in items if x["continued"]), len(items)),
                      "booked": _pct(sum(1 for x in items if x["booked"]), len(items)), "lost": sum(1 for x in items if x["lost"])})
    by: dict[str, list] = defaultdict(list)
    for x in leads:
        if x["minutes"] is not None:
            by[x["by"]].append(x)
    people = sorted(({"name": k, "label": "С телефона" if k == PHONE_AUTHOR else k, "system": k in SYSTEM_AUTHORS, **summary(v)} for k, v in by.items()),
                    key=lambda p: (p["system"], -p["n"]))
    lost = sorted((x for x in leads if x["lost"] or x["waiting"]), key=lambda x: x["at"], reverse=True)[:30]
    return {"from": d0.isoformat(), "to": d1.isoformat(), "gap_hours": GAP_H, "continue_days": CONTINUE_D, "book_days": BOOK_D,
            "total": summary(leads), "new": summary([x for x in leads if x["kind"] == "new"]),
            "return": summary([x for x in leads if x["kind"] == "return"]),
            "day": summary([x for x in leads if not x["night"]]), "night": summary([x for x in leads if x["night"]]),
            "bands": bands, "people": people, "lost": lost}
