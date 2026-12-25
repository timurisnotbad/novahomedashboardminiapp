"""Prices for the website (v143). The owner keeps nightly prices in the RealtyCalendar chessboard; rc_rates.py
mirrors them hourly. This module turns that mirror into a small public feed — apartment, price per night,
free or taken, minimum stay — that the embeddable widget (frontend/widget/prices.js) shows on any site.

Nothing personal leaves the server: no guests, no amounts paid, only the price list and which nights are taken.
The feed is off until the owner switches it on in the CRM (Подключения → «Цены на сайт»).
"""
import json
import time
from datetime import date, datetime, timedelta

from . import crm, database, services

MAX_DAYS = 190            # rc_rates mirrors 180 days ahead
CACHE_S = 300             # the public feed is rebuilt at most every 5 minutes
TODAY = None              # tests pin the date
_cache: dict = {}


def _today() -> date:
    return TODAY or date.today()


def _json(key: str, default):
    try:
        v = json.loads(crm.get_setting(key, "") or "null")
    except ValueError:
        v = None
    return default if v is None else v


def settings() -> dict:
    units = _json("site_units", {})
    try:
        markup = float(crm.get_setting("site_markup", "0") or 0)
    except ValueError:
        markup = 0.0
    return {"on": crm.get_setting("site_prices_on", "0") == "1", "markup": markup,
            "book_url": crm.get_setting("site_book_url", ""), "units": units if isinstance(units, dict) else {}}


def save(on: bool, markup: float, book_url: str, units: dict) -> dict:
    book_url = (book_url or "").strip()
    if book_url and not book_url.startswith(("https://", "http://")):
        if book_url.lstrip("+").replace(" ", "").isdigit():  # a bare phone number → WhatsApp link
            book_url = "https://wa.me/" + book_url.lstrip("+").replace(" ", "")
        else:
            book_url = "https://" + book_url
    markup = max(-50.0, min(100.0, float(markup or 0)))
    clean = {}
    for name, u in (units or {}).items():
        if not isinstance(u, dict):
            continue
        clean[str(name)[:40]] = {"show": bool(u.get("show", True)), "title": str(u.get("title") or "").strip()[:60]}
    crm.set_setting("site_prices_on", "1" if on else "0")
    crm.set_setting("site_markup", f"{markup:g}")
    crm.set_setting("site_book_url", book_url[:300])
    crm.set_setting("site_units", json.dumps(clean, ensure_ascii=False))
    _cache.clear()
    return settings()


def _apartments() -> list[str]:
    names = services.current_apartments()
    if not names:
        with database.get_conn() as conn:
            names = sorted({r[0] for r in conn.execute("SELECT DISTINCT apartment_name FROM rc_rates WHERE apartment_name IS NOT NULL")})
    return names or services.apartment_names()


def _taken(d0: date, d1: date) -> dict[str, set]:
    """{apartment: {iso day}} — nights covered by a live booking (stale copies of moved stays ignored)."""
    raw = database.get_bookings(d0.isoformat(), d1.isoformat())
    stale = database.stale_copies(raw)
    out: dict[str, set] = {}
    for b in raw:
        if b["id"] in stale or not b.get("begin_date") or not b.get("end_date"):
            continue
        a, z = date.fromisoformat(str(b["begin_date"])[:10]), date.fromisoformat(str(b["end_date"])[:10])
        d = max(a, d0)
        while d < min(z, d1):
            out.setdefault(b.get("apartment_name") or "", set()).add(d.isoformat())
            d += timedelta(days=1)
    return out


def _price(v, markup: float):
    if v is None:
        return None
    p = float(v) * (1 + markup / 100.0)
    return int(round(p)) if p > 0 else None


def feed(start: str = "", days: int = 60, apartment: str = "", preview: bool = False) -> dict:
    """The public feed: per apartment one [price, free, min_nights] triple per day from ``start``.
    ``preview`` (the CRM settings window) shows it while the feed is still switched off."""
    st = settings()
    if not st["on"] and not preview:
        return {"enabled": False}
    try:
        d0 = max(date.fromisoformat(start[:10]), _today()) if start else _today()
    except ValueError:
        d0 = _today()
    days = max(1, min(int(days or 60), MAX_DAYS))
    d1 = d0 + timedelta(days=days)
    key = (d0.isoformat(), days, apartment.strip().lower(), preview)
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < CACHE_S:
        return hit[1]
    names = [n for n in _apartments() if st["units"].get(n, {}).get("show", True)]
    if apartment:
        names = [n for n in names if n.lower() == apartment.strip().lower()]
    with database.get_conn() as conn:
        rows = conn.execute("SELECT apartment_name, day, price, min_nights, updated_at FROM rc_rates WHERE day >= ? AND day < ?",
                            (d0.isoformat(), d1.isoformat())).fetchall()
    rates = {(r["apartment_name"], r["day"]): r for r in rows}
    updated = max((r["updated_at"] or "" for r in rows), default="") or None
    taken = _taken(d0, d1)
    out = []
    for n in names:
        cells, prices = [], []
        for i in range(days):
            d = (d0 + timedelta(days=i)).isoformat()
            r = rates.get((n, d))
            p = _price(r["price"], st["markup"]) if r else None
            free = d not in taken.get(n, set())
            cells.append([p, 1 if free else 0, (r["min_nights"] or None) if r else None])
            if p and free:
                prices.append(p)
        title = st["units"].get(n, {}).get("title") or ""
        out.append({"name": n, "title": title, "from_price": min(prices) if prices else None, "days": cells})
    data = {"enabled": True, "currency": "USD", "symbol": "$", "book_url": st["book_url"], "from": d0.isoformat(),
            "days": days, "updated": updated, "apartments": out,
            "generated": datetime.now().isoformat(timespec="seconds")}
    if len(_cache) > 60:  # the question is free text from anybody
        _cache.clear()
    _cache[key] = (time.time(), data)
    return data


def quote(data: dict, name: str, checkin: str, checkout: str) -> dict:
    """Total for [checkin, checkout) of one apartment of a feed — the same rule the widget applies."""
    d0 = date.fromisoformat(checkin)
    nights = (date.fromisoformat(checkout) - d0).days
    first = date.fromisoformat(data["from"])
    cells = next(a for a in data["apartments"] if a["name"] == name)["days"]
    total, need = 0, 1
    for i in range(nights):
        idx = (d0 - first).days + i
        if idx < 0 or idx >= len(cells):
            return {"ok": False, "why": "range"}
        p, free, mn = cells[idx]
        if not free:
            return {"ok": False, "why": "busy"}
        if not p:
            return {"ok": False, "why": "price"}
        total += p
        if i == 0 and mn:
            need = mn
    if nights < need:
        return {"ok": False, "why": "min", "min": need}
    return {"ok": True, "nights": nights, "total": total}


def admin_state() -> dict:
    """What the CRM settings window shows: settings, every apartment with its tick/title, the price mirror state."""
    from . import rc_rates
    st = settings()
    names = _apartments()
    return {**st, "apartments": [{"name": n, "show": st["units"].get(n, {}).get("show", True),
                                  "title": st["units"].get(n, {}).get("title", "")} for n in names],
            "rates": rc_rates.status()}
