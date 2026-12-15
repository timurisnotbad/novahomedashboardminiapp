"""v134: server notices («system») go to the owners in private, never to work groups."""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
from fastapi.testclient import TestClient
from backend.main import app
from backend import alerts, config, notify, uptime, watchdog
from datetime import datetime, timedelta

sent = []
notify.send = lambda text, targets=None, topic=None, token=None: sent.append((text, list(targets or []), token))
config.OWNER_TELEGRAM_IDS = [36201702, -1001234]
config.NOTIFY_CHAT_IDS = [-1009999]

def mine(t):
    return [x for x in sent if x[0] == t or t in x[0]]

with TestClient(app):
    import time; time.sleep(2)  # the start-up outage notice (from the copied DB) arrives in the background
    assert all(x[1] == [36201702] for x in sent if "не работал" in x[0]), sent
    sent.clear()
    alerts.broadcast("system", "x")
    assert mine("x") == [("x", [36201702], None)], sent
    sent.clear()
    alerts.broadcast("bookings", "y")
    assert set(mine("y")[0][1]) == {36201702, -1001234, -1009999}, sent
    sent.clear()
    alerts.broadcast("system", "z", base=[555])
    assert mine("z") == [("z", [555], None)], sent
    # outage notice
    sent.clear()
    now = datetime.now()
    uptime.beat(now - timedelta(minutes=40))
    row = uptime.on_start(now)
    assert row and row["minutes"] >= 39, row
    got = mine("не работал")
    assert len(got) == 1 and got[0][1] == [36201702], sent
    # bot watchdog
    sent.clear()
    watchdog._state["alerted"] = True
    watchdog._state["bot_down_since"] = now
    import inspect
    src = inspect.getsource(watchdog)
    assert "owners = None" in src
print("OK v134")
