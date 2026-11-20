@echo off
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed on this PC. Install it from nodejs.org, then run this again.
  goto failed
)

if not exist node_modules (
  echo First run: fetching what the till needs. This needs the internet once.
  call npm install --omit=dev
  if errorlevel 1 goto failed
)

call scripts\start-till.cmd
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo The till did not start. Read the message above, then press any key to close.
pause >nul
exit /b 1
