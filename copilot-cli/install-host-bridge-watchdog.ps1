param(
    [switch]$StartNow
)

$ErrorActionPreference = 'Stop'
$watchdogScript = Join-Path $PSScriptRoot 'watch-host-bridge.ps1'
if (-not (Test-Path -LiteralPath $watchdogScript -PathType Leaf)) {
    throw 'The host relay watchdog script was not found.'
}

$powerShellPath = Join-Path $PSHOME 'powershell.exe'
$arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$watchdogScript`""
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$taskName = 'TenderWriter Copilot Relay Watchdog'
$action = New-ScheduledTaskAction -Execute $powerShellPath -Argument $arguments
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
    -TaskName $taskName `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description 'Keeps the local authenticated TenderWriter Copilot relay available for Docker.' `
    -Force | Out-Null

if ($StartNow) {
    Start-ScheduledTask -TaskName $taskName
}

Write-Output 'Installed the current-user Copilot relay watchdog scheduled task.'
