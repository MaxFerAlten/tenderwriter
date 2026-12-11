@echo off
REM ============================================================
REM TenderWriter - avvio stack Docker
REM
REM   build_and_start.bat            apre la GUI con l'interruttore ON/OFF per ogni
REM                                  servizio (utility\compose_gui.ps1); da li' premi
REM                                  "Build + Avvia" sui servizi che hai acceso.
REM   build_and_start.bat --dry-run  GUI in dry-run: mostra i comandi, non esegue docker.
REM   build_and_start.bat --cli      vecchio flusso a riga di comando (tutti i servizi).
REM ============================================================

if /I "%~1"=="--cli" goto cli
if /I "%~1"=="-cli" goto cli

set "GUI_ARGS="
if /I "%~1"=="--dry-run" set "GUI_ARGS=-DryRun"
if /I "%~1"=="-dry-run" set "GUI_ARGS=-DryRun"

set "PSCMD=powershell"
where pwsh >nul 2>nul && set "PSCMD=pwsh"

echo =========================================
echo Selection GUI - docker services
echo =========================================
"%PSCMD%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0utility\compose_gui.ps1" %GUI_ARGS%
exit /b %ERRORLEVEL%

:cli
pushd "%~dp0"
echo =========================================
echo Starting Docker build and startup process
echo =========================================
echo.

echo [Step 1/3] Building frontend...
docker compose build frontend
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Failed to build frontend. Exiting.
    exit /b %ERRORLEVEL%
)
echo [SUCCESS] Frontend built successfully.
echo.

echo [Step 2/3] Building backend...
docker compose build backend
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Failed to build backend. Exiting.
    exit /b %ERRORLEVEL%
)
echo [SUCCESS] Backend built successfully.
echo.

echo [Step 3/3] Building profile services (keycloak, videochat)...
docker compose --profile keycloak --profile videochat build
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Failed to build profile services. Exiting.
    exit /b %ERRORLEVEL%
)

echo [Step 4/4] Starting services (profiles: keycloak, videochat)...
docker compose --profile keycloak --profile videochat up -d
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Failed to start services. Exiting.
    exit /b %ERRORLEVEL%
)

echo [Wait] Waiting for containers to become healthy (this may take a minute)...
set ATTEMPTS=0

:waitloop
docker compose --profile keycloak --profile videochat ps | findstr /I "starting" >nul
if %ERRORLEVEL% neq 0 goto check_unhealthy

set /A ATTEMPTS=ATTEMPTS+1
if %ATTEMPTS% GEQ 60 (
    echo [ERROR] Timeout waiting for containers to start. Checking for unhealthy containers...
    goto check_unhealthy
)
timeout /t 2 /nobreak >nul
goto waitloop

:check_unhealthy
docker compose --profile keycloak --profile videochat ps | findstr /I "unhealthy" >nul
if %ERRORLEVEL% equ 0 (
    echo [ERROR] Some containers are unhealthy:
    docker compose --profile keycloak --profile videochat ps | findstr /I "unhealthy"
    exit /b 1
)

echo [SUCCESS] All services started and are healthy.
echo.
echo Process completed!
popd
exit /b 0
