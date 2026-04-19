@echo off
title Social Sentiment Dashboard
cd /d "%~dp0"

:: Kill any orphaned servers from a previous run
if exist ".api_pids" (
    echo [*] Cleaning up orphaned processes from previous run...
    for /f "tokens=*" %%p in (.api_pids) do (
        taskkill /pid %%p /t /f >nul 2>&1
    )
    del .api_pids >nul 2>&1
)
:: Also kill any python processes still holding ports 8000-8010
for /L %%P in (8000,1,8010) do (
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr "LISTENING" ^| findstr ":%%P " 2^>nul') do (
        for /f "tokens=1" %%b in ('tasklist /fi "PID eq %%a" /fo csv /nh 2^>nul ^| findstr /i "python"') do (
            echo [*] Killing orphan PID %%a on port %%P
            taskkill /pid %%a /t /f >nul 2>&1
        )
    )
)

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

:: Start API server in background
echo [*] Starting API server on http://localhost:%API_PORT% ...
start "SocialSentiment-API" /min cmd /c "cd /d %~dp0 && .venv\Scripts\activate.bat && python -m uvicorn src.api.main:app --host 0.0.0.0 --port %API_PORT% --reload"

:: Wait a moment then capture the PID of the python process on our port
timeout /t 2 /nobreak >nul
for /f "tokens=5" %%a in ('netstat -ano ^| findstr "LISTENING" ^| findstr ":%API_PORT% "') do (
    echo %%a>> .api_pids
)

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
    echo   Social Sentiment Dashboard is running!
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
    echo   Social Sentiment Dashboard is running!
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

:: Kill servers by PID (reliable) and by window title (fallback)
echo [*] Shutting down...
if exist ".api_pids" (
    for /f "tokens=*" %%p in (.api_pids) do (
        taskkill /pid %%p /t /f >nul 2>&1
    )
    del .api_pids >nul 2>&1
)
taskkill /fi "WINDOWTITLE eq SocialSentiment-API" /f >nul 2>&1
taskkill /fi "WINDOWTITLE eq SocialSentiment-UI" /f >nul 2>&1
:: Kill any remaining python on our port
for /f "tokens=5" %%a in ('netstat -ano ^| findstr "LISTENING" ^| findstr ":%API_PORT% " 2^>nul') do (
    taskkill /pid %%a /t /f >nul 2>&1
)
echo [*] Done.
