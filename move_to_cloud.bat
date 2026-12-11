@echo off
chcp 65001 >nul
cd /d %~dp0
title Nova Home - pereezd v oblako
echo ==========================================================
echo   Nova Home - pereezd s etogo kompyutera na oblachnyy server
echo ==========================================================
echo.
echo  Nuzhno: IP servera i parol root (prishli ot hostinga v pisme),
echo  domen, na kotorom rabotaet CRM (naprimer app.novahomedashboard.com).
echo  Parol budet sprashivat 2 raza - vvodite ego sami (simvoly ne vidny, eto normalno).
echo.
set /p IP="IP servera: "
set /p DOMAIN="Domen CRM (Enter = app.novahomedashboard.com): "
if "%DOMAIN%"=="" set "DOMAIN=app.novahomedashboard.com"
echo.
echo  Sejchas Nova na ETOM kompyutere budet ostanovlena (WhatsApp i Telegram
echo  ne mogut rabotat v dvuh mestah srazu) i upakovana v nova-transfer.zip.
echo  Esli chto-to pojdyot ne tak - zapustite restart_all.bat, vsyo vernyotsya.
echo.
pause

echo [1/3] Upakovka dannyh...
python export_for_server.py --stop
if errorlevel 1 (
  echo  !!! ne udalos upakovat dannye
  pause
  exit /b 1
)

echo.
echo [2/3] Otpravka arhiva na server %IP% (vvedite parol root)...
scp -o StrictHostKeyChecking=accept-new nova-transfer.zip root@%IP%:/root/nova-transfer.zip
if errorlevel 1 (
  echo  !!! ne udalos otpravit. Proverte IP i parol. Nova na etom kompyutere: restart_all.bat
  pause
  exit /b 1
)

echo.
echo [3/3] Ustanovka na servere, 5-10 minut (snova vvedite parol root)...
ssh -o StrictHostKeyChecking=accept-new root@%IP% "curl -fsSL https://raw.githubusercontent.com/timurisnotbad/novahomedashboardminiapp/claude/fervent-planck-gno50t/deploy/install_server.sh | bash -s -- %DOMAIN%"

echo.
echo ==========================================================
echo  Ostalos odno: v DNS domena %DOMAIN% ukazat IP %IP%
echo  (A-zapis). Podrobno - v chate / deploy\README.md.
echo  Arhiv nova-transfer.zip soderzhit vse klyuchi: posle pereezda udalite ego.
echo ==========================================================
pause
