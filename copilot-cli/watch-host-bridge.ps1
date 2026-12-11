param(
    [switch]$Once
)

$ErrorActionPreference = 'SilentlyContinue'
$projectRoot = Split-Path -Parent $PSScriptRoot
$environmentFile = Join-Path $projectRoot '.env'
$startupScript = Join-Path $projectRoot 'start_copilot_bridge.bat'
$logDirectory = Join-Path $env:LOCALAPPDATA 'TenderWriter'
$logFile = Join-Path $logDirectory 'copilot-relay-watchdog.log'
$intervalSeconds = 30

New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null

function Write-WatchdogLog([string]$message) {
    Add-Content -LiteralPath $logFile -Value "$(Get-Date -Format o) $message"
}

function Read-BridgeConfiguration {
    $values = @{}
    if (-not (Test-Path -LiteralPath $environmentFile -PathType Leaf)) {
        return $values
    }

    foreach ($line in Get-Content -LiteralPath $environmentFile) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
            $values[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
        }
    }
    return $values
}

function Test-BridgeReady {
    $values = Read-BridgeConfiguration
    $url = $values['COPILOT_CLI_URL']
    $secret = $values['COPILOT_CLI_SECRET']
    $authMode = $values['COPILOT_AUTH_MODE']
    if (-not $url -or -not $secret -or -not $authMode) {
        return $false
    }

    try {
        $uri = [Uri]$url
        $localBaseUrl = "http://127.0.0.1:$($uri.Port)"
        $headers = @{ Authorization = "Bearer $secret" }
        $health = Invoke-RestMethod -Uri "$localBaseUrl/health" -Headers $headers -TimeoutSec 3
        $status = Invoke-RestMethod -Uri "$localBaseUrl/status" -Headers $headers -TimeoutSec 5
        return $health.status -eq 'ok' -and $status.auth_mode -eq $authMode
    } catch {
        return $false
    }
}

$wasUnavailable = $false
do {
    if (Test-BridgeReady) {
        if ($wasUnavailable) {
            Write-WatchdogLog 'Relay recovered.'
        }
        $wasUnavailable = $false
    } else {
        if (-not $wasUnavailable) {
            Write-WatchdogLog 'Relay unavailable; invoking the startup script.'
        }
        $wasUnavailable = $true
        try {
            $env:TENDERWRITER_COPILOT_WATCHDOG = '1'
            $command = "/d /c `"`"$startupScript`"`""
            $process = Start-Process `
                -FilePath $env:ComSpec `
                -ArgumentList $command `
                -WindowStyle Hidden `
                -PassThru `
                -Wait
            $exitCode = $process.ExitCode
            if ($exitCode -ne 0) {
                Write-WatchdogLog "Startup script returned exit code $exitCode."
            }
        } catch {
            Write-WatchdogLog 'Startup script could not be invoked.'
        } finally {
            Remove-Item Env:TENDERWRITER_COPILOT_WATCHDOG -ErrorAction SilentlyContinue
        }
    }
    if (-not $Once) {
        Start-Sleep -Seconds $intervalSeconds
    }
} while (-not $Once)
