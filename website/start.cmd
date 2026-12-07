@echo off
setlocal

if exist "%~dp0.venv\Scripts\python.exe" (
    "%~dp0.venv\Scripts\python.exe" -X utf8 "%~dp0start_website.py" %*
) else (
    python -X utf8 "%~dp0start_website.py" %*
)

set "website_status=%ERRORLEVEL%"
if not "%website_status%"=="0" pause
exit /b %website_status%
