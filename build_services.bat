@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 (
    echo [ERROR] Unable to switch to the project directory.
    exit /b 1
)

if "%~1"=="" (
    echo Usage: build_services.bat ^<service^> [service...]
    echo Example: build_services.bat backend frontend
    exit /b 2
)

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
        echo [ERROR] Configured build CA certificate file does not exist.
        exit /b 1
    )
    set "BUILD_CA_CERT_ENABLED=true"
) else (
    set "BUILD_CA_CERT_FILE=%~dp0.env.example"
)

echo [Build] Using the configured trusted CA when available; TLS verification stays enabled.
docker compose build %*
if errorlevel 1 (
    echo [ERROR] Docker Compose build failed.
    exit /b 1
)

echo [SUCCESS] Docker Compose build completed.
exit /b 0
