@echo off
rem Opens TAB PMS in the browser, starting it first if it is not running.
cd /d "%~dp0.."
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 http://localhost:3000/login | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  call "%~dp0start.bat"
) else (
  start "" http://localhost:3000
)
