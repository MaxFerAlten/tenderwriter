# utility/refresh-strata.ps1
# Riallinea la configurazione LLM di TenderWriter sul motore Strata attivo:
#   1. legge l'istanza Strata piu' recente (chiave API + porta correnti)
#   2. verifica che il motore risponda
#   3. assicurarsi che il relay TCP (.tmp/strata_relay.py, 18180 -> 18500) sia attivo
#   4. aggiorna LLAMA_API_KEY / EXTERNAL_LLM_API_KEY nel .env
#   5. aggiorna il gateway target "tender" via API del backend
#   6. ricrea backend + celery-worker perche' il .env venga riletto (salvo -NoRestart)
#
# Uso:  pwsh utility\refresh-strata.ps1        (oppure -NoRestart per non riavviare)
# Da rilanciare dopo un riavvio del PC o quando Strata ricarica il modello
# (la chiave API ruota a ogni reload).

param([switch]$NoRestart)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$envFile = Join-Path $root '.env'

# 1. chiave + porta correnti dall'istanza Strata piu' recente
$instDir = Join-Path $env:USERPROFILE '.strata\data\native-instances'
$newest = Get-ChildItem $instDir -Filter *.json -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $newest) { throw "Nessuna istanza Strata trovata in $instDir" }
$j = Get-Content $newest.FullName -Raw | ConvertFrom-Json
$key = $j.api_key
$port = $j.port
Write-Host "Istanza Strata: model=$($j.model_name) porta=$port"

# 2. il motore deve rispondere con la chiave corrente
try {
    Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" `
        -Headers @{Authorization = "Bearer $key"} -TimeoutSec 10 | Out-Null
} catch {
    throw "Il motore Strata sulla porta $port non risponde con la chiave corrente: $($_.Exception.Message)"
}
Write-Host "Motore OK su 127.0.0.1:$port"

# 3. relay 18180 -> porta del motore (i container non raggiungono il loopback)
$relayScript = Join-Path $root '.tmp\strata_relay.py'
if (-not (Get-NetTCPConnection -LocalPort 18180 -State Listen -ErrorAction SilentlyContinue)) {
    $py = Join-Path $env:LOCALAPPDATA 'Programs\Strata\control\python\python.exe'
    if (-not (Test-Path $py)) { $py = 'python' }
    Start-Process -FilePath $py -ArgumentList $relayScript -WindowStyle Hidden
    Start-Sleep -Seconds 2
    Write-Host 'Relay avviato sulla 18180'
} else {
    Write-Host "Relay gia' in ascolto sulla 18180"
}

# 4. chiave nel .env
$envText = Get-Content $envFile -Raw
$envText = $envText -replace '(?m)^LLAMA_API_KEY=.*$', "LLAMA_API_KEY=$key"
$envText = $envText -replace '(?m)^EXTERNAL_LLM_API_KEY=.*$', "EXTERNAL_LLM_API_KEY=$key"
Set-Content -Path $envFile -Value $envText -NoNewline
Write-Host 'Chiavi API aggiornate nel .env'

# 5. gateway target "tender" via API
$pairs = @{}
Get-Content $envFile | ForEach-Object {
    if ($_ -match '^([A-Z_]+)=([^#]*\S)\s*(#.*)?$') { $pairs[$Matches[1]] = $Matches[2] }
}
$login = Invoke-RestMethod -Uri http://localhost:8000/api/auth/login -Method Post `
    -ContentType 'application/json' `
    -Body (@{ email = $pairs['ADMIN_USERNAME']; password = $pairs['ADMIN_PASSWORD'] } | ConvertTo-Json) `
    -TimeoutSec 30
$tok = $login.access_token; if (-not $tok) { $tok = $login.token }
$targets = Invoke-RestMethod -Uri 'http://localhost:8000/api/gateway/targets' `
    -Headers @{Authorization = "Bearer $tok"} -TimeoutSec 30
$tender = $targets | Where-Object { $_.route_key -eq 'tender' } | Select-Object -First 1
$body = @{
    base_url   = 'http://127.0.0.1:18180/v1'
    model_name = $j.model_name
    api_key    = $key
    enabled    = $true
} | ConvertTo-Json
Invoke-RestMethod -Uri "http://localhost:8000/api/gateway/targets/$($tender.id)" -Method Put `
    -Headers @{Authorization = "Bearer $tok"} -ContentType 'application/json' `
    -Body $body -TimeoutSec 60 | Out-Null
Write-Host "Gateway target $($tender.id) aggiornato"

# 6. ricrea backend + celery-worker (il worker cuoce OPENAI_API_KEY alla
#    creazione: senza ricreazione tiene la chiave vecchia quando Strata la ruota)
if (-not $NoRestart) {
    Push-Location $root
    docker compose up -d backend celery-worker | Out-Null
    Pop-Location
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 5
        $s = docker inspect tw-backend --format '{{.State.Health.Status}}' 2>$null
        if ($s -eq 'healthy') { Write-Host 'Backend healthy'; break }
    }
}
Write-Host 'Fatto: la AI search usa ora Strata.'