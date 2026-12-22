"""Text on a passport photo read on this server, without the AI service.

The reader needs ~450 MB while it works, so it runs as a separate short process
(`python -m backend.passport_ocr`, JPEG on stdin → JSON on stdout): the memory goes
back to the system and a crash cannot take the CRM down. Not installed or failed →
None, and the AI reads alone as before.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import subprocess
import sys
import threading
from datetime import date
from pathlib import Path

logger = logging.getLogger("nova.ocr")
_lock = threading.Lock()  # one at a time: the server is small
TIMEOUT = 60


def read(jpeg: bytes) -> list[str] | None:
    """Rows of text from top to bottom, or None when the reader is not available."""
    try:
        with _lock:
            p = subprocess.run([sys.executable, "-m", "backend.passport_ocr"], input=jpeg, capture_output=True, timeout=TIMEOUT,
                               cwd=str(Path(__file__).resolve().parent.parent), env={**os.environ, "OMP_NUM_THREADS": "2"})
        if p.returncode:
            err = p.stderr.decode("utf-8", "replace").strip().splitlines()
            logger.warning("passport OCR failed: %s", (err or ["?"])[-1][:200])
            return None
        return json.loads(p.stdout.decode("utf-8").strip().splitlines()[-1])
    except Exception as exc:  # noqa: BLE001
        logger.warning("passport OCR failed: %s", type(exc).__name__)
        return None


MONTHS = {m: i + 1 for i, m in enumerate("JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split())}


def dates(rows: list[str]) -> list[str]:
    """Every date printed on the page, ISO."""
    out = []
    for r in rows:
        if r.count("<") > 2:
            continue
        found = [(d, m, y) for d, m, y in re.findall(r"(?<!\d)(\d{2})[ ./-]?(\d{2})[ ./-]?((?:19|20)\d{2})", r)]
        found += [(d, m, y) for y, m, d in re.findall(r"(?<!\d)((?:19|20)\d{2})[./-](\d{2})[./-](\d{2})(?!\d)", r)]
        found += [(d, MONTHS[m], y) for d, m, y in re.findall(r"(?<!\d)(\d{1,2})\W*(?:[^\W\d_]+\W+)?(" + "|".join(MONTHS) + r")[A-Z]*(?:\W+[^\W\d_]+)?\W*((?:19|20)\d{2})", r.upper())]
        for d, m, y in found:
            try:
                out.append(date(int(y), int(m), int(d)).isoformat())
            except ValueError:
                pass
    return list(dict.fromkeys(out))


def issued(rows: list[str], birth: str, expiry: str) -> str:
    """The date of issue = the only printed date between the birth and today that is neither birth nor expiry."""
    c = [d for d in dates(rows) if d not in (birth, expiry) and (birth or "1900") < d <= date.today().isoformat()]
    return c[0] if len(c) == 1 else ""


def _main() -> None:
    import io

    import numpy as np
    from PIL import Image
    from rapidocr_onnxruntime import RapidOCR
    from .mehmon import find_mrz
    im, engine, best = Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB"), RapidOCR(), []
    for turn in (0, 180, 90, 270):  # a passport photographed upside down or sideways
        res, _ = engine(np.asarray(im.rotate(turn, expand=True) if turn else im)[:, :, ::-1])
        res = res or []
        # the tilt of the page = the tilt of the longest line: levelled first, or a long line would swallow its neighbour
        wide = max((b for b, _t, _s in res), key=lambda b: math.dist(b[0], b[1]), default=[(0, 0), (1, 0)])
        a = math.atan2(wide[1][1] - wide[0][1], wide[1][0] - wide[0][0])
        boxes = []
        for b, text, _s in res:
            cx, cy, h = sum(p[0] for p in b) / 4, sum(p[1] for p in b) / 4, math.dist(b[0], b[3])
            boxes.append((cy * math.cos(a) - cx * math.sin(a), h, cx * math.cos(a) + cy * math.sin(a), text))
        lines: list = []
        for y, h, x, text in sorted(boxes):  # pieces of one printed line go together
            if lines and y - lines[-1][0] < min(h, lines[-1][1]) / 2:
                lines[-1][2].append((x, text))
            else:
                lines.append((y, h, [(x, text)]))
        rows = [" ".join(t for _x, t in sorted(p)) for _a, _b, p in lines]
        if find_mrz(rows):
            best = rows
            break
        best = best or rows
    print(json.dumps(best, ensure_ascii=True))


if __name__ == "__main__":
    _main()
