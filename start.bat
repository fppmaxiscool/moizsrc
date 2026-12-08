@echo off
setlocal EnableExtensions EnableDelayedExpansion
title ChessLens - Local Game Review
cd /d "%~dp0"

set "PORT="
set "URL="
set "SERVER_CMD="
set "LAST_BUSY_PORT="

echo.
echo   ============================================
echo      ChessLens  -  local game review server
echo   ============================================
echo.

rem ---------------------------------------------------------------
rem  Pick a port. ChessLens prefers port 8000, but it will never
rem  hijack another local website. If 8000 is busy, it checks whether
rem  it is already ChessLens, then moves to 8001, 8002, and so on.
rem ---------------------------------------------------------------
for /L %%P in (8000,1,8010) do (
  if not defined PORT (
    netstat -ano 2>nul | findstr /R /C:":%%P .*LISTENING" >nul 2>&1
    if errorlevel 1 (
      set "PORT=%%P"
    ) else (
      powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%%P/' -TimeoutSec 2; if ($r.Content -match 'ChessLens' -and (($r.Headers['Cross-Origin-Opener-Policy'] -join ' ') -match 'same-origin')) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
      if not errorlevel 1 (
        echo  ChessLens is already running at http://127.0.0.1:%%P/
        echo  Opening the existing ChessLens window in your browser...
        echo.
        start "" "http://127.0.0.1:%%P/"
        exit /b 0
      ) else (
        echo  Port %%P is already occupied. Looking for the next free port...
        set "LAST_BUSY_PORT=%%P"
      )
    )
  )
)

if not defined PORT (
  echo.
  echo  Ports 8000 through 8010 are all in use.
  echo  Close another local server, then run start.bat again.
  echo.
  pause
  exit /b 1
)

set "URL=http://127.0.0.1:%PORT%/"

if defined LAST_BUSY_PORT (
  echo.
  echo  ChessLens will use port %PORT% because another local app owns a lower port.
  echo.
)

rem ---------------------------------------------------------------
rem  A delayed launcher waits until this ChessLens server responds,
rem  using 127.0.0.1 so stale localhost service workers cannot mask the app,
rem  then opens the selected address in the default browser.
rem ---------------------------------------------------------------
set "OPEN_BROWSER=powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "$url='%URL%'; for ($i=0; $i -lt 80; $i++) { try { $r=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if ($r.StatusCode -ge 200) { break } } catch {}; Start-Sleep -Milliseconds 400 }; Start-Process $url""

rem  Prefer Python's built-in server, extended with the COOP/COEP
rem  headers that let Kokoro's WASM runtime use every CPU thread.
where py >nul 2>&1
if not errorlevel 1 (
  py -3 -c "import sys" >nul 2>&1
  if not errorlevel 1 (
    call :write_python_server
    if exist "%TEMP%\chesslens-server.py" (
      set "SERVER_CMD=py -3 "%TEMP%\chesslens-server.py" %PORT%"
      goto :server_found
    )
  )
)

where python >nul 2>&1
if not errorlevel 1 (
  python -c "import sys" >nul 2>&1
  if not errorlevel 1 (
    call :write_python_server
    if exist "%TEMP%\chesslens-server.py" (
      set "SERVER_CMD=python "%TEMP%\chesslens-server.py" %PORT%"
      goto :server_found
    )
  )
)

rem  Node.js fallback. "serve" is fetched by npx on first use.
where npx >nul 2>&1
if not errorlevel 1 (
  set "SERVER_CMD=npx --yes serve@14 -l %PORT% --no-clipboard ."
  goto :server_found
)

rem  PHP fallback.
where php >nul 2>&1
if not errorlevel 1 (
  set "SERVER_CMD=php -S 127.0.0.1:%PORT% -t ."
  goto :server_found
)

:no_server
echo  Could not find Python, Node.js (npx) or PHP on this computer.
echo.
echo  Install one of the following, then run this file again:
echo    - Python 3  (https://www.python.org/downloads/)
echo    - Node.js   (https://nodejs.org/)
echo    - PHP       (https://www.php.net/downloads/)
echo.
echo  The game can also be opened through any local web server.
echo.
pause
exit /b 1

:server_found
echo  Serving:  %CD%
echo  Address:  %URL%
echo  Command:  !SERVER_CMD!
echo.
echo  Your browser will open automatically in a moment.
echo  Keep this window open while you use ChessLens.
echo  Press Ctrl+C to stop the server.
echo.

start "" /b %OPEN_BROWSER%
!SERVER_CMD!
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo  The server has stopped.
if not "%EXIT_CODE%"=="0" (
  echo  Server exit code: %EXIT_CODE%
  echo.
  echo  If the selected port was unexpectedly busy, close the other process
  echo  and run start.bat again.
)
pause
exit /b %EXIT_CODE%

rem ---------------------------------------------------------------
rem  Small local server used only by this launcher. The extra
rem  headers enable cross-origin isolation, which lets ONNX Runtime
rem  use multiple WASM threads for the Kokoro voice model.
rem ---------------------------------------------------------------
:write_python_server
set "PY_SERVER=%TEMP%\chesslens-server.py"
> "%PY_SERVER%" echo import functools
>> "%PY_SERVER%" echo import http.server
>> "%PY_SERVER%" echo import os
>> "%PY_SERVER%" echo import sys
>> "%PY_SERVER%" echo.
>> "%PY_SERVER%" echo.
>> "%PY_SERVER%" echo class Handler(http.server.SimpleHTTPRequestHandler):
>> "%PY_SERVER%" echo     def end_headers(self):
>> "%PY_SERVER%" echo         self.send_header("Cross-Origin-Opener-Policy", "same-origin")
>> "%PY_SERVER%" echo         self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
>> "%PY_SERVER%" echo         self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
>> "%PY_SERVER%" echo         super().end_headers()
>> "%PY_SERVER%" echo.
>> "%PY_SERVER%" echo.
>> "%PY_SERVER%" echo port = int(sys.argv[1])
>> "%PY_SERVER%" echo root = os.getcwd()
>> "%PY_SERVER%" echo handler = functools.partial(Handler, directory=root)
>> "%PY_SERVER%" echo server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
>> "%PY_SERVER%" echo server.serve_forever()
exit /b 0
