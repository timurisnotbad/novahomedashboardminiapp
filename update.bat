@echo off
chcp 65001 >nul
cd /d %~dp0
title Nova Home - obnovlenie
rem update.bat = install the newest version; update.bat --rollback = put back the previous one
python update.py %*
echo.
pause
