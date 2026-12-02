@echo off
REM Keeps the PlaylistSnap OCR service running. If it crashes or exits
REM (e.g. out of memory), it restarts after 3 seconds. Close this window
REM (or press Ctrl+C, then Y) to stop it for good.
title PlaylistSnap OCR (keep this window open)
cd /d "%~dp0"
:loop
echo.
echo [%date% %time%] Starting OCR service on http://127.0.0.1:8000 ...
venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
echo [%date% %time%] OCR service stopped (exit code %errorlevel%). Restarting in 3 seconds...
timeout /t 3 /nobreak >nul
goto loop
