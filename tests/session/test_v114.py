import sys, subprocess, tempfile, shutil, pathlib
src = pathlib.Path("/home/user/novahomedashboardminiapp")
d = pathlib.Path(tempfile.mkdtemp()); shutil.copy(src / "setup_env.py", d); shutil.copy(src / ".env.example", d)
(d / ".env").write_text("﻿BOT_TOKEN=keep\nWAZZUP_API_KEY=\nCRM_BOT_TOKEN=already\n", encoding="utf-8")
(d / "env.add").write_text("WAZZUP_API_KEY=abc123\nCRM_BOT_TOKEN=other\nNEW_KEY=v\n", encoding="utf-8")
r = subprocess.run([sys.executable, str(d / "setup_env.py"), "--add"], capture_output=True, text=True); assert r.returncode == 0, r.stderr
env = (d / ".env").read_text(encoding="utf-8")
assert "WAZZUP_API_KEY=abc123" in env and "CRM_BOT_TOKEN=already" in env and "NEW_KEY=v" in env and "BOT_TOKEN=keep" in env, env
assert not (d / "env.add").exists() and "RC_TOKEN" not in env  # --add does not append the .env.example block
r = subprocess.run([sys.executable, str(d / "setup_env.py"), "--add"], capture_output=True, text=True); assert r.returncode == 0  # no env.add: nothing happens
print("v114 tests OK")
