"""Backups (v138).

1. Every night a full copy of the database goes to data/backups/nova-YYYY-MM-DD.db
   (the last KEEP days are kept). On the cloud server data/ is the /data volume.
2. «Резервная копия гостей» — one Excel file with every guest the CRM has ever
   seen: client cards, every booking that came from RealtyCalendar (including
   the ones removed from the calendar since), and one row per guest collected
   from all those bookings. If guests disappear from RealtyCalendar, they stay
   here.
"""
from __future__ import annotations

import io
import json
import logging
import sqlite3
from datetime import date, datetime
from pathlib import Path

from . import config, database

logger = logging.getLogger("nova.backup")

KEEP = 30  # nightly copies kept
REASON_RU = {"cancelled in RC": "отменена в календаре", "old copy (newer booking on the same nights)": "старая копия перенесённой брони"}


def backup_dir() -> Path:
    d = Path(config.DATA_DIR) / "backups"
    d.mkdir(parents=True, exist_ok=True)
    return d


def make_db_backup(force: bool = False) -> Path | None:
    """A consistent copy of the live database (sqlite online backup), once a day."""
    target = backup_dir() / f"nova-{date.today().isoformat()}.db"
    if target.exists() and not force:
        return None
    tmp = target.with_suffix(".tmp")
    src = sqlite3.connect(config.DB_PATH, timeout=30)
    try:
        dst = sqlite3.connect(str(tmp))
        try:
            src.backup(dst)
            dst.execute("PRAGMA journal_mode=DELETE")  # one self-contained file, no -wal / -shm next to it
        finally:
            dst.close()
    finally:
        src.close()
    tmp.replace(target)
    copies = sorted(backup_dir().glob("nova-*.db"))
    for old in copies[:-KEEP]:
        for f in (old, old.with_name(old.name + "-wal"), old.with_name(old.name + "-shm")):
            try:
                f.unlink()
            except OSError:
                pass
    logger.info("database backup: %s (%d KB)", target.name, target.stat().st_size // 1024)
    return target


def status() -> dict:
    copies = sorted(backup_dir().glob("nova-*.db"))
    last = copies[-1] if copies else None
    return {"count": len(copies), "keep": KEEP,
            "last": last.name[5:15] if last else None,
            "last_size_kb": last.stat().st_size // 1024 if last else 0}


def _digits(v) -> str:
    return "".join(ch for ch in str(v or "") if ch.isdigit())


def _safe(v):
    """A guest's name like «=HYPERLINK(…)» must stay text in Excel."""
    return ("'" + v) if isinstance(v, str) and v.startswith("=") else v


def _booking_rows() -> tuple[list[dict], list[dict]]:
    with database.get_conn() as conn:
        live = [dict(r) for r in conn.execute("SELECT * FROM bookings ORDER BY begin_date DESC, id DESC").fetchall()]
        gone = []
        try:
            for r in conn.execute("SELECT id, data, cancelled_at FROM bookings_cancelled ORDER BY cancelled_at DESC").fetchall():
                try:
                    d = json.loads(r["data"] or "{}")
                except ValueError:
                    d = {}
                if not isinstance(d, dict):
                    d = {}
                d.setdefault("id", r["id"])
                d["_removed_at"] = r["cancelled_at"]
                gone.append(d)
        except sqlite3.OperationalError:
            pass
    return live, gone


def guests_xlsx() -> bytes:
    """Clients sheet (the same as Гости → Excel) + every booking + one row per guest from all bookings."""
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter

    from . import crm_ext
    try:
        wb = load_workbook(io.BytesIO(crm_ext.export_clients_xlsx()))
    except Exception:  # noqa: BLE001 — the client sheet must not cost the whole backup
        logger.exception("client sheet for the backup failed")
        wb = Workbook()
        wb.active.title = "Клиенты"
    live, gone = _booking_rows()

    def sheet(title: str, head: list, rows: list, widths: dict | None = None):
        ws = wb.create_sheet(title)
        ws.append(head)
        for c in ws[1]:
            c.font = Font(bold=True)
        for r in rows:
            ws.append([_safe(v) for v in r])
        for i, _ in enumerate(head, 1):
            ws.column_dimensions[get_column_letter(i)].width = (widths or {}).get(i, 15)
        ws.freeze_panes = "A2"
        if rows:
            ws.auto_filter.ref = ws.dimensions
        return ws

    def phone_of(b: dict) -> str:
        d = _digits(b.get("client_phone"))
        return ("+" + d) if d else ""

    head = ["№ брони (RC)", "Квартира", "Заезд", "Выезд", "Ночей", "Гость", "Телефон", "Телефон 2", "Email",
            "Сумма", "Предоплата", "Долг", "Статус", "Источник", "Заметки", "Создана", "Обновлена"]
    def brow(b: dict, extra: list) -> list:
        return [b.get("id"), b.get("apartment_name") or "", (b.get("begin_date") or "")[:10], (b.get("end_date") or "")[:10],
                b.get("days_count"), b.get("client_name") or "", phone_of(b),
                ("+" + _digits(b.get("client_phone2"))) if _digits(b.get("client_phone2")) else "",
                b.get("client_email") or "", b.get("amount"), b.get("prepayment"), b.get("debt"),
                b.get("status") or "", b.get("source_id") or "", b.get("short_notes") or "",
                (str(b.get("created_at") or b.get("first_seen") or ""))[:16], (str(b.get("synced_at") or ""))[:16]] + extra
    sheet("Все брони", head + ["В архиве CRM"],
          [brow(b, ["да" if b.get("is_delete") else ""]) for b in live], {6: 26, 15: 30})
    sheet("Удалены из календаря", head + ["Когда пропала", "Причина"],
          [brow(b, [str(b.get("_removed_at") or "")[:16], REASON_RU.get(b.get("_reason") or "", b.get("_reason") or "пропала из календаря")])
           for b in gone], {6: 26, 15: 30, 19: 30})

    # one row per guest across every booking we have ever seen (phone, else e-mail, else name)
    guests: dict[str, dict] = {}
    for b, removed in [(b, False) for b in live] + [(b, True) for b in gone]:
        name = (b.get("client_name") or "").strip()
        ph = _digits(b.get("client_phone"))
        mail = (b.get("client_email") or "").strip().lower()
        key = ("p" + ph[-9:]) if len(ph) >= 7 else ("e" + mail) if mail else ("n" + name.lower()) if name else ""
        if not key:
            continue
        g = guests.setdefault(key, {"names": [], "phone": "", "email": "", "stays": 0, "nights": 0, "amount": 0.0,
                                    "first": "", "last": "", "apts": [], "removed": 0})
        if name and name not in g["names"]:
            g["names"].append(name)
        g["phone"] = g["phone"] or (("+" + ph) if ph else "")
        g["email"] = g["email"] or mail
        g["stays"] += 1
        g["nights"] += int(b.get("days_count") or 0)
        try:
            g["amount"] += float(b.get("amount") or 0)
        except (TypeError, ValueError):
            pass
        bd, ed = (b.get("begin_date") or "")[:10], (b.get("end_date") or "")[:10]
        if bd and (not g["first"] or bd < g["first"]):
            g["first"] = bd
        if ed and ed > g["last"]:
            g["last"] = ed
        apt = b.get("apartment_name") or ""
        if apt and apt not in g["apts"]:
            g["apts"].append(apt)
        g["removed"] += 1 if removed else 0
    with database.get_conn() as conn:
        try:
            cards = {_digits(r[0])[-9:] for r in conn.execute("SELECT phone FROM crm_clients WHERE phone != ''").fetchall()}
        except sqlite3.OperationalError:
            cards = set()
    rows = sorted(guests.values(), key=lambda g: g["last"], reverse=True)
    sheet("Гости из всех броней",
          ["Имя", "Другие имена", "Телефон", "Email", "Броней", "Ночей", "Сумма", "Первый заезд", "Последний выезд",
           "Квартиры", "Из них удалены из календаря", "Есть карточка в CRM"],
          [[g["names"][0] if g["names"] else "", ", ".join(g["names"][1:]), g["phone"], g["email"], g["stays"], g["nights"],
            round(g["amount"], 2), g["first"], g["last"], ", ".join(g["apts"]), g["removed"] or "",
            "да" if g["phone"] and _digits(g["phone"])[-9:] in cards else ""] for g in rows],
          {1: 26, 2: 26, 10: 24})
    info = wb.create_sheet("О файле")
    info.append(["Резервная копия гостей Nova Home"])
    info["A1"].font = Font(bold=True)
    info.append([f"Создана {datetime.now().strftime('%d.%m.%Y %H:%M')}"])
    info.append([f"Броней в CRM: {len(live)}, удалённых из календаря (последняя копия): {len(gone)}, гостей: {len(rows)}"])
    info.append(["Брони приходят из RealtyCalendar; CRM хранит их у себя, поэтому гость остаётся здесь, даже если пропал из календаря."])
    info.column_dimensions["A"].width = 110
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
