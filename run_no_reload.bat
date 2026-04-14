@echo off
title Social Sentiment Dashboard (No Reload)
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

:: Find an available port starting from 8000
set API_PORT=8000
:find_port
if %API_PORT% GTR 8010 (
    echo [!] No available port found between 8000-8010. Exiting.
    exit /b 1
)
netstat -an | findstr "LISTENING" | findstr ":%API_PORT% " >nul 2>&1
if not errorlevel 1 (
    echo [*] Port %API_PORT% is in use, trying next...
    set /a API_PORT+=1
    goto find_port
)
echo [*] Using port %API_PORT%

:: Start API server in background (NO --reload so code edits won't restart it)
echo [*] Starting API server on http://localhost:%API_PORT% (no auto-reload) ...
start "SocialSentiment-API" /min cmd /c "cd /d %~dp0 && .venv\Scripts\activate.bat && python -m uvicorn src.api.main:app --host 0.0.0.0 --port %API_PORT%"

:: Wait for API to be ready
echo [*] Waiting for API...
:wait_api
timeout /t 1 /nobreak >nul
curl -s http://localhost:%API_PORT%/api/health >nul 2>&1
if errorlevel 1 goto wait_api

echo [*] API is ready.

:: Rebuild frontend (requires npm / node)
if not exist "frontend\node_modules" (
    echo [*] Installing frontend dependencies...
    cd frontend
    npm install
    cd ..
)
echo [*] Building frontend...
cd frontend
call npm run build
cd ..
if not exist "frontend\dist\index.html" (
    echo [!] Frontend build failed. Falling back to Vite dev server...
    echo [*] Starting frontend on http://localhost:5205 ...
    start "SocialSentiment-UI" /min cmd /c "cd /d %~dp0\frontend && npm run dev"
    timeout /t 3 /nobreak >nul
    echo.
    echo ============================================
    echo   Social Sentiment Dashboard (No Reload)
    echo.
    echo   Dashboard:  http://localhost:5205
    echo   API:        http://localhost:%API_PORT%
    echo   API Docs:   http://localhost:%API_PORT%/docs
    echo ============================================
    echo.
    echo   Press any key to open the dashboard...
    pause >nul
    start http://localhost:5205
) else (
    echo.
    echo ============================================
    echo   Social Sentiment Dashboard (No Reload)
    echo.
    echo   Dashboard:  http://localhost:%API_PORT%
    echo   API Docs:   http://localhost:%API_PORT%/docs
    echo ============================================
    echo.
    echo   Press any key to open the dashboard...
    pause >nul
    start http://localhost:%API_PORT%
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
