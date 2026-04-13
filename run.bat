@echo off
title Social Sentiment Dashboard
cd /d "%~dp0"

:: Check Python venv
if not exist ".venv\Scripts\activate.bat" (
    echo [!] Python venv not found. Creating...
    python -m venv .venv
    call .venv\Scripts\activate.bat
    pip install -r requirements.txt
) else (
    call .venv\Scripts\activate.bat
)

:: Init database
echo [*] Initializing database...
python -c "from src.db.models import init_db; from src.db.store import ensure_dirs; init_db(); ensure_dirs()"

:: Start API server in background
echo [*] Starting API server on http://localhost:8000 ...
start "SocialSentiment-API" /min cmd /c "cd /d %~dp0 && .venv\Scripts\activate.bat && python -m uvicorn src.api.main:app --host 0.0.0.0 --port 8000 --reload"

:: Wait for API to be ready
echo [*] Waiting for API...
:wait_api
timeout /t 1 /nobreak >nul
curl -s http://localhost:8000/api/health >nul 2>&1
if errorlevel 1 goto wait_api

echo [*] API is ready.

:: If pre-built frontend exists, serve via API only (no npm needed)
if exist "frontend\dist\index.html" (
    echo.
    echo ============================================
    echo   Social Sentiment Dashboard is running!
    echo.
    echo   Dashboard:  http://localhost:8000
    echo   API Docs:   http://localhost:8000/docs
    echo ============================================
    echo.
    echo   Press any key to open the dashboard...
    pause >nul
    start http://localhost:8000
) else (
    :: Fall back to Vite dev server (requires npm)
    if not exist "frontend\node_modules" (
        echo [!] Node modules not found. Installing...
        cd frontend
        npm install
        cd ..
    )
    echo [*] Starting frontend on http://localhost:5205 ...
    start "SocialSentiment-UI" /min cmd /c "cd /d %~dp0\frontend && npm run dev"
    timeout /t 3 /nobreak >nul
    echo.
    echo ============================================
    echo   Social Sentiment Dashboard is running!
    echo.
    echo   Dashboard:  http://localhost:5205
    echo   API:        http://localhost:8000
    echo   API Docs:   http://localhost:8000/docs
    echo ============================================
    echo.
    echo   Press any key to open the dashboard...
    pause >nul
    start http://localhost:5205
)

echo.
echo   Press any key to STOP all servers...
pause >nul

:: Kill servers
echo [*] Shutting down...
taskkill /fi "WINDOWTITLE eq SocialSentiment-API" /f >nul 2>&1
taskkill /fi "WINDOWTITLE eq SocialSentiment-UI" /f >nul 2>&1
:: Also kill child processes
for /f "tokens=2" %%a in ('tasklist /fi "WINDOWTITLE eq SocialSentiment-API" /fo list ^| find "PID"') do taskkill /pid %%a /f >nul 2>&1
for /f "tokens=2" %%a in ('tasklist /fi "WINDOWTITLE eq SocialSentiment-UI" /fo list ^| find "PID"') do taskkill /pid %%a /f >nul 2>&1
echo [*] Done.
