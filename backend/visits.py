"""Who came and when: bookings → people → visits → stays (v162).

RealtyCalendar holds bookings, not guests. One visit of one guest is often several of them: an extension is a new
booking, a company takes two apartments, a guest is moved to another one. Counted by bookings, such a guest looked
«repeat» on the second line of the same visit. Here:
  person — the same phone / second phone / e-mail; a number used under SHARED or more different names (an agent, a
           manager's own number) is no person by itself: the name is needed too; with no contact — the full name;
  visit  — bookings of one person without a free night between them;
  stay   — bookings of a visit that follow each other day to day (an extension or a move): one length of stay.
A repeat guest is a person whose earlier visit ended before this one began."""
from __future__ import annotations

import re
from collections import defaultdict

SHARED = 3
GENERIC = {"гость", "гости", "guest", "клиент", "client", "booking", "com", "airbnb", "whatsapp", "telegram", "instagram", "без", "имени", "чел", "новый", "mr", "mrs", "ms"}
_LAT = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюяўқғҳ",
                ["a", "b", "v", "g", "d", "e", "e", "j", "z", "i", "i", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f", "h", "c", "ch", "sh", "sh", "", "i", "", "e", "yu", "ya", "o", "k", "g", "h"]))


def words(name: str) -> list[str]:
    """«Ольга Смирнова» and «Olga Smirnova» → the same words."""
    out = [w for w in re.findall(r"[^\W\d_]+", (name or "").lower()) if len(w) > 1 and w not in GENERIC]
    return ["".join(_LAT.get(c, c) for c in w).replace("kh", "h").replace("y", "i").replace("x", "h") for w in out]


def _alike(a: list[str], b: list[str]) -> bool:
    return any(x == y or (len(x) > 4 and len(y) > 4 and x[:4] == y[:4]) for x in a for y in b)


def _phone(s) -> str:
    d = "".join(c for c in str(s or "") if c.isdigit())
    return "" if len(d) < 7 or len(set(d[-7:])) == 1 else d[-9:]


def mark(bookings: list[dict]) -> dict:
    """Adds to every booking: person, known, visit_first (it opens a visit), stay_nights (whole stay, on its first
    booking only, else None), repeat, prev_visit (last day of the earlier visit). Returns {shared: numbers left out}."""
    name = {b["id"]: words(b["guest"]) for b in bookings}
    uses: dict[str, list[dict]] = defaultdict(list)
    keys: dict[int, list[str]] = {}
    for b in bookings:
        mail = str(b.get("email") or "").strip().lower()
        ks = ["p" + p for p in dict.fromkeys((_phone(b.get("phone")), _phone(b.get("phone2")))) if p] + (["e" + mail] if "@" in mail else [])
        keys[b["id"]] = ks
        for k in ks:
            uses[k].append(b)
    shared = 0
    for k, lst in uses.items():
        groups: list[list[str]] = []
        put: dict[int, int] = {}
        for b in lst:
            w = name[b["id"]]
            if not w:
                continue
            i = next((i for i, g in enumerate(groups) if _alike(g, w)), None)
            if i is None:
                groups.append([])
                i = len(groups) - 1
            groups[i] += [x for x in w if x not in groups[i]]
            put[b["id"]] = i
        if len(groups) < SHARED:
            continue
        shared += 1
        for b in lst:  # the number says nothing without the name
            ks = keys[b["id"]]
            ks.remove(k)
            if b["id"] in put:
                ks.append(f"{k}#{put[b['id']]}")
    # the same contact = the same person
    root: dict[str, str] = {}

    def find(k: str) -> str:
        root.setdefault(k, k)
        while root[k] != k:
            root[k] = root[root[k]]
            k = root[k]
        return k
    for ks in keys.values():
        for k in ks:
            root[find(k)] = find(ks[0])
    by_name: dict[str, set] = defaultdict(set)
    full = {i: " ".join(sorted(w[:2])) if len(w) > 1 else "" for i, w in name.items()}
    for b in bookings:
        if keys[b["id"]] and full[b["id"]]:
            by_name[full[b["id"]]].add(find(keys[b["id"]][0]))
    people: dict[str, list[dict]] = defaultdict(list)
    for b in bookings:
        ks, f = keys[b["id"]], full[b["id"]]
        b["known"] = bool(ks or f)
        b["person"] = find(ks[0]) if ks else (next(iter(by_name[f])) if len(by_name.get(f, ())) == 1 else "n" + f) if f else f"?{b['id']}"
        people[b["person"]].append(b)
    for lst in people.values():
        lst.sort(key=lambda b: (b["begin"], b["end"], b["id"]))
        end = prev = None
        stays: list[list] = []  # [first booking, end, apartment]
        for b in lst:
            b["visit_first"] = end is None or b["begin"] > end
            if b["visit_first"]:
                prev, stays = end, []
            b["prev_visit"], b["repeat"] = prev, prev is not None
            b["stay_nights"] = None
            s = next((s for s in stays if s[1] == b["begin"] and s[2] == b["apartment"]), None) or next((s for s in stays if s[1] == b["begin"]), None)
            if s:
                s[0]["stay_nights"] += b["nights"]
                s[1], s[2] = b["end"], b["apartment"]
            else:
                b["stay_nights"] = b["nights"]
                stays.append([b, b["end"], b["apartment"]])
            end = b["end"] if end is None else max(end, b["end"])
    return {"shared": shared}
