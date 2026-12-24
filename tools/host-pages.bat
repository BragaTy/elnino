@echo off
setlocal EnableDelayedExpansion

rem ======================================================================
rem  ElNino - PS5 User's Guide DNS + HTTPS host (GitHub Pages mode)
rem  Runs tools\host.js as administrator on the privileged ports:
rem     UDP 53   DNS  -> answers manuals.playstation.net with this PC's IP
rem     TCP 443  HTTPS -> one 302 redirect to the GitHub Pages site
rem  The PS5 never downloads anything from this PC; only the DNS answer and
rem  the certificate come from here.
rem ======================================================================

rem -- Must be elevated: ports 53 and 443 are privileged on Windows. -----
net session >nul 2>&1
if errorlevel 1 (
  echo Requesting administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" >nul 2>&1
  exit /b
)

rem -- Where this fork's GitHub Pages copy lives (must end with a slash). -
set "PAGES_URL=https://bragaty.github.io/elnino/"

rem -- Repo root = the folder above this script's own tools\ directory. --
cd /d "%~dp0.."
set "REPO=%CD%"

rem -- Node is required to run tools\host.js. -----------------------------
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found in PATH.
  echo Install it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

rem -- An empty root: with nothing to serve locally, every request hits the
rem    302 redirect below. The certificate is generated inside it on the
rem    first run (certs\localhost.pem).
set "EMPTY_ROOT=%REPO%\.host-empty"
if not exist "%EMPTY_ROOT%" mkdir "%EMPTY_ROOT%"

echo.
echo  ElNino User's Guide host
echo  ------------------------
echo  Repo     : %REPO%
echo  Redirect : %PAGES_URL%
echo  Ports    : UDP 53 (DNS) + TCP 443 (HTTPS)
echo  PS5 DNS  : set Primary DNS to this PC's IP, Secondary DNS empty
echo.
echo  Keep this window open while the PS5 is loading the page.
echo  Press Ctrl+C to stop.
echo.

node "%REPO%\tools\host.js" --root "%EMPTY_ROOT%" --redirect "%PAGES_URL%" --cert "%REPO%\tools\certs\localhost.pem"

echo.
echo  The host stopped. Read the output above for the error if it exited early.
pause
