param(
    [Parameter(Mandatory = $true)]
    [string]$EnvPath
)

$ErrorActionPreference = 'Stop'
$lines = @()
if (Test-Path -LiteralPath $EnvPath) {
    $lines = @(Get-Content -LiteralPath $EnvPath)
}

$values = @{}
foreach ($line in $lines) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
        $values[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
    }
}

$url = $values['COPILOT_CLI_URL']
if ([string]::IsNullOrWhiteSpace($url) -or $url -eq 'http://copilot-cli:8091') {
    $url = 'http://host.docker.internal:8091'
}

$uri = $null
$validUri = [Uri]::TryCreate($url, [UriKind]::Absolute, [ref]$uri)
if (-not $validUri) {
    throw 'COPILOT_CLI_URL must be an absolute http URL with an explicit host/port.'
}
if ($uri.Scheme -ne 'http' -or ($uri.AbsolutePath -ne '/' -and $uri.AbsolutePath -ne '') -or $uri.Query) {
    throw 'COPILOT_CLI_URL must be an http base URL without a path or query.'
}

$secret = $values['COPILOT_CLI_SECRET']
if ($secret -notmatch '^[A-Fa-f0-9]{64,}$') {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    $secret = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

$authMode = $values['COPILOT_AUTH_MODE']
if ($authMode -notin @('session', 'host')) {
    $authMode = 'session'
}

$keptLines = @(
    $lines | Where-Object {
        $_ -notmatch '^\s*(COPILOT_CLI_URL|COPILOT_CLI_SECRET|COPILOT_AUTH_MODE)='
    }
)
$updatedLines = @(
    $keptLines
    "COPILOT_AUTH_MODE=$authMode"
    "COPILOT_CLI_URL=$url"
    "COPILOT_CLI_SECRET=$secret"
)
[IO.File]::WriteAllLines($EnvPath, $updatedLines, [Text.UTF8Encoding]::new($false))

Write-Output "Configured Copilot relay in '$authMode' mode on port $($uri.Port)."
