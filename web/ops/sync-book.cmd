@echo off
rem Send the desktop book folder (C:\Users\QinOt\Desktop\The Long Rot) up to Web Instar and pull proposed changes.
rem Scheduled task "Instar Web Book Sync" runs this daily; double-click it to send right now.
rem Log: %USERPROFILE%\.instar\sync.log
cd /d "%~dp0..\.."
echo ==== %DATE% %TIME% >> "%USERPROFILE%\.instar\sync.log"
node --no-warnings web\sync-up.ts >> "%USERPROFILE%\.instar\sync.log" 2>&1
echo exit %ERRORLEVEL% >> "%USERPROFILE%\.instar\sync.log"
