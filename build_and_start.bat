@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 (
    echo [ERROR] Unable to switch to the project directory.
    exit /b 1
)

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
echo =========================================
echo Starting Docker build and startup process
echo =========================================
echo.

where docker >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker CLI was not found. Install Docker Desktop and retry.
    exit /b 1
)

docker info >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Docker Engine is unavailable. Start Docker Desktop and verify access, then retry.
    exit /b 1
)

if not exist ".env" (
    if not exist ".env.example" (
        echo [ERROR] Neither .env nor .env.example exists in the project directory.
        exit /b 1
    )
    echo [Setup] Creating .env from .env.example...
    copy /Y ".env.example" ".env" >nul
    if errorlevel 1 (
        echo [ERROR] Could not create .env from .env.example.
        exit /b 1
    )
    echo [NOTICE] Review the development credentials in .env before exposing this stack.
    echo.
)

if not defined TENDER_LLM_MODE (
    for /f "tokens=1,* delims==" %%A in ('findstr /B /C:"TENDER_LLM_MODE=" ".env"') do set "TENDER_LLM_MODE=%%B"
)
if not defined TENDER_LLM_MODE set "TENDER_LLM_MODE=mock"
set "LLM_PROFILE_ARG="
if /I "%TENDER_LLM_MODE%"=="mock" (
    echo [LLM] Using the temporary mock service; responses are not real AI output.
    set "GATEWAY_TENDER_UPSTREAM=http://mock-external-llm:18080/v1"
    set "GATEWAY_TENDER_DMZ_UPSTREAM=http://mock-external-llm:18080/v1"
    set "EXTERNAL_LLM_URL=http://mock-external-llm:18080/v1"
    set "EXTERNAL_LLM_MODEL=mock-external-llm"
) else if /I "%TENDER_LLM_MODE%"=="local" (
    echo [LLM] Using the local llama.cpp service profile.
    set "LLM_PROFILE_ARG=--profile local-llm"
    set "GATEWAY_TENDER_UPSTREAM=http://llama-tender:8080"
    set "GATEWAY_TENDER_DMZ_UPSTREAM=http://llama-tender:8080"
    set "EXTERNAL_LLM_URL="
    set "EXTERNAL_LLM_MODEL="
) else (
    echo [ERROR] TENDER_LLM_MODE must be "mock" or "local".
    exit /b 1
)

echo [Copilot] Installing the app extension and starting the authenticated Windows relay...
call "%~dp0start_copilot_bridge.bat"
if errorlevel 1 (
    echo [ERROR] Copilot host relay is unavailable. See the message above.
    exit /b 1
)
echo [ACTION] To enable inference, connect an app session with tenderwriter_copilot_bridge_connect if not already connected.
echo.

set "BUILD_CA_CERT_ENABLED=false"
if not defined BUILD_CA_CERT_FILE if defined NODE_EXTRA_CA_CERTS set "BUILD_CA_CERT_FILE=%NODE_EXTRA_CA_CERTS%"
if not defined BUILD_CA_CERT_FILE if exist ".env" (
    for /f "tokens=1,* delims==" %%A in ('findstr /B /C:"BUILD_CA_CERT_FILE=" ".env"') do set "BUILD_CA_CERT_FILE=%%~B"
)
if not defined BUILD_CA_CERT_FILE if not defined NODE_EXTRA_CA_CERTS if exist ".env" (
    for /f "tokens=1,* delims==" %%A in ('findstr /B /C:"NODE_EXTRA_CA_CERTS=" ".env"') do set "BUILD_CA_CERT_FILE=%%~B"
)
if defined BUILD_CA_CERT_FILE (
    if not exist "%BUILD_CA_CERT_FILE%" (
        echo [ERROR] BUILD_CA_CERT_FILE does not exist: %BUILD_CA_CERT_FILE%
        exit /b 1
    )
    set "BUILD_CA_CERT_ENABLED=true"
) else (
    set "BUILD_CA_CERT_FILE=%~dp0.env.example"
)

echo [Preflight] Validating Docker Compose configuration...
docker compose --profile keycloak --profile videochat %LLM_PROFILE_ARG% config --quiet
if errorlevel 1 (
    echo [ERROR] Docker Compose configuration is invalid. Review .env and docker-compose.yml.
    exit /b 1
)
echo [SUCCESS] Docker Compose configuration is valid.
echo.

echo [Step 1/3] Building frontend...
docker compose build frontend
if errorlevel 1 (
    echo [ERROR] Failed to build frontend. Exiting.
    exit /b 1
)
echo [SUCCESS] Frontend built successfully.
echo.

echo [Step 2/3] Building backend...
docker compose build backend
if errorlevel 1 (
    echo [ERROR] Failed to build backend. Exiting.
    exit /b 1
)
echo [SUCCESS] Backend built successfully.
echo.

echo [Step 3/4] Building profile services (keycloak, videochat)...
docker compose --profile keycloak --profile videochat %LLM_PROFILE_ARG% build
if errorlevel 1 (
    echo [ERROR] Failed to build profile services. Exiting.
    exit /b 1
)

echo [Step 4/4] Starting services (profiles: keycloak, videochat)...
docker compose --profile keycloak --profile videochat %LLM_PROFILE_ARG% up -d
if errorlevel 1 (
    echo [ERROR] Failed to start services. Exiting.
    exit /b 1
)

echo [Wait] Waiting for the backend to become healthy and the frontend to run...
set ATTEMPTS=0

:waitloop
set BACKEND_STATE=
set BACKEND_HEALTH=
set FRONTEND_STATE=
for /f "delims=" %%A in ('docker compose --profile keycloak --profile videochat %LLM_PROFILE_ARG% ps --format "{{.State}}" backend 2^>nul') do set BACKEND_STATE=%%A
for /f "delims=" %%A in ('docker compose --profile keycloak --profile videochat %LLM_PROFILE_ARG% ps --format "{{.Health}}" backend 2^>nul') do set BACKEND_HEALTH=%%A
for /f "delims=" %%A in ('docker compose --profile keycloak --profile videochat %LLM_PROFILE_ARG% ps --format "{{.State}}" frontend 2^>nul') do set FRONTEND_STATE=%%A

if /I "%BACKEND_HEALTH%"=="healthy" if /I "%FRONTEND_STATE%"=="running" goto startup_ready
if /I "%BACKEND_HEALTH%"=="unhealthy" goto startup_failed
if /I "%BACKEND_STATE%"=="exited" goto startup_failed

set /A ATTEMPTS+=1
if %ATTEMPTS% GEQ 72 (
    echo [ERROR] Timeout waiting for the backend and frontend to become ready.
    goto startup_failed
)
timeout /t 5 /nobreak >nul
goto waitloop

:startup_failed
echo [ERROR] Application startup did not complete.
echo Backend state: %BACKEND_STATE%  health: %BACKEND_HEALTH%
echo Frontend state: %FRONTEND_STATE%
echo.
echo Recent backend and frontend logs:
docker compose --profile keycloak --profile videochat %LLM_PROFILE_ARG% logs --tail 50 backend frontend
exit /b 1

:startup_ready
echo [SUCCESS] Backend is healthy and frontend is running.
echo.
echo Frontend: http://localhost:3000
echo Backend:  http://localhost:8000/docs
echo.
echo Process completed!
popd
exit /b 0
