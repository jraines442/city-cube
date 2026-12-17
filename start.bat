@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed or not on your PATH.
  echo Download the LTS version from https://nodejs.org , install it, then run this file again.
  echo.
  pause
  exit /b 1
)

rem First run only: install the packages the app needs. This needs internet access once.
if not exist "node_modules\pg" (
  echo.
  echo Installing the packages CC3 needs. This happens once and takes a minute or two.
  echo.
  call npm install --omit=dev
  if errorlevel 1 (
    echo.
    echo The packages could not be installed. Check your internet connection, then run this file again.
    echo.
    pause
    exit /b 1
  )
)

rem CC3 keeps its data in PostgreSQL. The address must be set before the demo starts.
if "%DATABASE_URL%"=="" (
  echo.
  echo DATABASE_URL is not set. CC3 needs your PostgreSQL database address.
  echo.
  echo Set it once, for example:
  echo   setx DATABASE_URL "postgres://cc3:change-me@localhost:5432/cc3"
  echo.
  echo Then close this window, open a new one, and run start.bat again.
  echo The README section "Run it on Windows" explains how to install PostgreSQL.
  echo.
  pause
  exit /b 1
)

echo.
echo Starting CC3 demo...
echo Open http://localhost:3000 in your browser.
echo Close this window (or press Ctrl+C) to stop the demo.
echo.
node --disable-warning=ExperimentalWarning server.js
echo.
echo The demo has stopped.
pause
