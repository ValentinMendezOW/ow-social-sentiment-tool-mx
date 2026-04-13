@echo off
title Build Social Sentiment Tool
cd /d "%~dp0"

echo ============================================
echo   Building Social Sentiment Tool
echo ============================================
echo.

:: Build frontend
echo [1/2] Building frontend...
cd frontend
if not exist "node_modules" (
    echo       Installing npm dependencies...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        exit /b 1
    )
)
call npm run build
if errorlevel 1 (
    echo [ERROR] Frontend build failed.
    exit /b 1
)
cd ..
echo       Done. Output in frontend\dist\

:: Create zip
echo.
echo [2/2] Creating zip package...

:: Use PowerShell to build the zip
powershell -NoProfile -Command ^
    "$outZip = 'social_sentiment_tool.zip';" ^
    "if (Test-Path $outZip) { Remove-Item $outZip };" ^
    "$tmp = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('sst_build_' + [guid]::NewGuid().ToString('N'))) -Force;" ^
    "$dest = Join-Path $tmp 'social_sentiment_tool';" ^
    "New-Item -ItemType Directory -Path $dest -Force | Out-Null;" ^
    "" ^
    "$items = @(" ^
        "'src'," ^
        "'frontend\dist'," ^
        "'requirements.txt'," ^
        "'run.bat'," ^
        "'run_tag.py'," ^
        "'run_fetch.py'," ^
        "'run_phase.py'," ^
        "'README.html'" ^
    ");" ^
    "" ^
    "foreach ($item in $items) {" ^
        "$srcPath = Join-Path $PWD $item;" ^
        "if (Test-Path $srcPath) {" ^
            "$destPath = Join-Path $dest $item;" ^
            "$destDir = Split-Path $destPath -Parent;" ^
            "if (-not (Test-Path $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null };" ^
            "Copy-Item -Path $srcPath -Destination $destPath -Recurse -Force;" ^
        "} else {" ^
            "Write-Host ('  [SKIP] Not found: ' + $item);" ^
        "}" ^
    "};" ^
    "" ^
    "Get-ChildItem -Path $dest -Recurse -Directory -Filter '__pycache__' | Remove-Item -Recurse -Force;" ^
    "" ^
    "Compress-Archive -Path $dest -DestinationPath $outZip -Force;" ^
    "Remove-Item -Path $tmp -Recurse -Force;" ^
    "" ^
    "$size = (Get-Item $outZip).Length / 1MB;" ^
    "Write-Host ('  Created: ' + $outZip + ' (' + [math]::Round($size, 1) + ' MB)');"

if errorlevel 1 (
    echo [ERROR] Zip creation failed.
    exit /b 1
)

echo.
echo ============================================
echo   Build complete!
echo   Output: social_sentiment_tool.zip
echo.
echo   To use on another machine:
echo     1. Unzip
echo     2. Run: run.bat
echo     (Requires Python 3.10+)
echo ============================================
