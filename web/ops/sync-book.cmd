@echo off
rem Send the book folder (the path in %USERPROFILE%\.instar\book-folder) up to Web Instar and pull proposed changes.
rem Scheduled task "Instar Web Book Sync" runs this daily; double-click it to send right now.
rem Log: %USERPROFILE%\.instar\sync.log
cd /d "%~dp0..\.."
echo ==== %DATE% %TIME% >> "%USERPROFILE%\.instar\sync.log"
node --no-warnings web\sync-up.ts >> "%USERPROFILE%\.instar\sync.log" 2>&1
set "SYNC_EXIT=%ERRORLEVEL%"
echo exit %SYNC_EXIT% >> "%USERPROFILE%\.instar\sync.log"
rem Pass the real result on, so the scheduled task shows a failed sync instead of 0.
exit /b %SYNC_EXIT%
