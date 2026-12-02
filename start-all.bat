@echo off
REM Opens the three PlaylistSnap services in their own windows.
REM The OCR window restarts itself automatically if it ever stops.
set ROOT=%~dp0
start "PlaylistSnap OCR" cmd /k ""%ROOT%ocr-service\start-ocr.bat""
start "PlaylistSnap Backend" cmd /k "cd /d "%ROOT%backend" && npm run dev"
start "PlaylistSnap Frontend" cmd /k "cd /d "%ROOT%frontend" && npm run dev"
echo Started OCR, backend and frontend in separate windows.
echo Wait for "Application startup complete" in the OCR window before uploading.
