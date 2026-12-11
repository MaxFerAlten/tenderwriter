@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if errorlevel 1 (
    echo [ERROR] Unable to switch to the project directory.
    exit /b 1
)

if not exist ".env" (
    if not exist ".env.example" (
        echo [ERROR] Neither .env nor .env.example exists.
        exit /b 1
    )
    copy /Y ".env.example" ".env" >nul
    if errorlevel 1 (
        echo [ERROR] Could not create .env.
        exit /b 1
    )
)

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is required for the host Copilot bridge.
    exit /b 1
)

 powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0copilot-cli\prepare-host-env.ps1" -EnvPath "%~dp0.env" >nul
if errorlevel 1 (
    echo [ERROR] Could not prepare the host bridge configuration.
    exit /b 1
)

for /f "tokens=1,* delims==" %%A in ('findstr /B /C:"COPILOT_CLI_URL=" ".env"') do set "COPILOT_CLI_URL=%%B"
for /f "tokens=1,* delims==" %%A in ('findstr /B /C:"COPILOT_CLI_SECRET=" ".env"') do set "COPILOT_CLI_SECRET=%%B"
for /f "tokens=1,* delims==" %%A in ('findstr /B /C:"COPILOT_AUTH_MODE=" ".env"') do set "COPILOT_AUTH_MODE=%%B"
if not defined NODE_EXTRA_CA_CERTS (
    for /f "tokens=1,* delims==" %%A in ('findstr /B /C:"BUILD_CA_CERT_FILE=" ".env"') do if exist "%%B" set "NODE_EXTRA_CA_CERTS=%%B"
)
if not defined COPILOT_CLI_SECRET (
    echo [ERROR] COPILOT_CLI_SECRET is missing from .env.
    exit /b 1
)
if not defined LOCALAPPDATA (
    echo [ERROR] LOCALAPPDATA is unavailable for the current Windows user.
    exit /b 1
)

set "COPILOT_BRIDGE_HOST=0.0.0.0"
for /f "tokens=1,* delims=:" %%A in ("%COPILOT_CLI_URL:http://=%") do set "COPILOT_BRIDGE_PORT=%%B"
if not defined COPILOT_BRIDGE_PORT set "COPILOT_BRIDGE_PORT=8091"
set "COPILOT_BRIDGE_LOCAL_URL=http://127.0.0.1:%COPILOT_BRIDGE_PORT%"
set "COPILOT_CLI_PUBLIC_URL=%COPILOT_CLI_URL%"
set "TENDERWRITER_COPILOT_BRIDGE_FILE=%LOCALAPPDATA%\TenderWriter\copilot-bridge.json"
set "COPILOT_HOME=%USERPROFILE%\.copilot"
set "COPILOT_CLI_PATH=%~dp0copilot-cli\node_modules\@github\copilot\npm-loader.js"
for /f "delims=" %%A in ('where node') do if not defined COPILOT_RUNTIME_PATH set "COPILOT_RUNTIME_PATH=%%A"
set "COPILOT_RUNTIME_ARGUMENT=%COPILOT_CLI_PATH%"
set "COPILOT_WORKING_DIRECTORY=%TEMP%"
set "COPILOT_HOST_BRIDGE=true"
set "PORT=%COPILOT_BRIDGE_PORT%"

if not exist "%COPILOT_CLI_PATH%" (
    echo [Setup] Installing pinned Copilot CLI and SDK dependencies locally...
    pushd "%~dp0copilot-cli"
    npm ci
    if errorlevel 1 (
        popd
        echo [ERROR] Could not install Copilot CLI bridge dependencies.
        exit /b 1
    )
    popd
)

echo [Setup] Installing the TenderWriter Copilot app extension for this Windows user...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0copilot-extension\Install-TenderWriterCopilot.ps1"
if errorlevel 1 (
    echo [ERROR] Could not install the TenderWriter Copilot app extension.
    exit /b 1
)

if not exist "%~dp0copilot-cli\logs" mkdir "%~dp0copilot-cli\logs"
set "BRIDGE_OUT=%~dp0copilot-cli\logs\host-bridge.stdout.log"
set "BRIDGE_ERR=%~dp0copilot-cli\logs\host-bridge.stderr.log"
set "BRIDGE_SERVER=%~dp0copilot-cli\server.mjs"

call :check_bridge
if errorlevel 5 goto restart_bridge
if errorlevel 4 goto bridge_ready_not_connected
if errorlevel 3 goto host_not_authenticated
if not errorlevel 1 goto bridge_ready

:start_bridge
echo [Bridge] Starting authenticated host relay...
powershell -NoProfile -Command "$launchArg='\"'+$env:BRIDGE_SERVER+'\"'; $p=Start-Process -FilePath $env:COPILOT_RUNTIME_PATH -ArgumentList $launchArg -WorkingDirectory $env:COPILOT_WORKING_DIRECTORY -WindowStyle Hidden -RedirectStandardOutput $env:BRIDGE_OUT -RedirectStandardError $env:BRIDGE_ERR -PassThru; if (-not $p) { exit 1 }"
if errorlevel 1 (
    echo [ERROR] Could not start the host Copilot bridge.
    exit /b 1
)

set ATTEMPTS=0
:wait_bridge
call :check_bridge
if errorlevel 5 goto restart_bridge
if errorlevel 4 goto bridge_ready_not_connected
if errorlevel 3 goto host_not_authenticated
if not errorlevel 1 goto bridge_ready
set /A ATTEMPTS+=1
if %ATTEMPTS% GEQ 20 (
    echo [ERROR] Host Copilot relay did not become ready. Review copilot-cli\logs\host-bridge.stderr.log.
    exit /b 1
)
timeout /t 1 /nobreak >nul
goto wait_bridge

:check_bridge
powershell -NoProfile -Command "$headers=@{Authorization=('Bearer '+$env:COPILOT_CLI_SECRET)}; try { $health=Invoke-RestMethod -Uri ($env:COPILOT_BRIDGE_LOCAL_URL+'/health') -Headers $headers -TimeoutSec 2; $s=Invoke-RestMethod -Uri ($env:COPILOT_BRIDGE_LOCAL_URL+'/status') -Headers $headers -TimeoutSec 8; if ($health.status -ne 'ok') { exit 2 }; if ($s.auth_mode -ne $env:COPILOT_AUTH_MODE) { exit 5 }; if ($s.state -eq 'connected' -and $s.authenticated -eq $true) { exit 0 }; if ($s.state -eq 'not_connected' -or $s.state -eq 'not_active' -or $s.state -eq 'not_installed') { exit 4 }; if ($s.state -eq 'not_authenticated') { exit 3 }; exit 2 } catch { exit 2 }"
set "BRIDGE_CHECK=%ERRORLEVEL%"
if "%BRIDGE_CHECK%"=="5" exit /b 5
if "%BRIDGE_CHECK%"=="4" exit /b 4
if "%BRIDGE_CHECK%"=="3" exit /b 3
if "%BRIDGE_CHECK%"=="0" exit /b 0
exit /b 1

:restart_bridge
echo [Bridge] Replacing the existing bridge because its authentication mode changed...
powershell -NoProfile -Command "$expected=[IO.Path]::GetFullPath($env:BRIDGE_SERVER); $processes=Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:COPILOT_RUNTIME_PATH -and $_.CommandLine -and $_.CommandLine.IndexOf($expected,[StringComparison]::OrdinalIgnoreCase) -ge 0 }; foreach ($process in $processes) { Stop-Process -Id $process.ProcessId -ErrorAction Stop }"
if errorlevel 1 (
   echo [ERROR] Could not replace the previous host bridge process.
   exit /b 1
)
timeout /t 2 /nobreak >nul
goto start_bridge

:host_not_authenticated
echo [ERROR] Copilot CLI on this Windows host is not authenticated.
echo [ACTION] Open a terminal as this Windows user and run: copilot login
exit /b 1

:bridge_ready_not_connected
call :install_watchdog
echo [READY] Host relay is running, but the Copilot app session is not active.
echo [ACTION] Reopen the linked session in GitHub Copilot; it will reconnect automatically.
echo [ACTION] To choose another session, run tenderwriter_copilot_bridge_connect in that session.
exit /b 0

:bridge_ready
call :install_watchdog
echo [SUCCESS] Host relay is healthy and the Copilot app session is connected.
exit /b 0

:install_watchdog
if "%TENDERWRITER_COPILOT_WATCHDOG%"=="1" exit /b 0
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0copilot-cli\install-host-bridge-watchdog.ps1" -StartNow >nul
if errorlevel 1 echo [WARNING] Could not install the logon Copilot relay watchdog.
exit /b 0
