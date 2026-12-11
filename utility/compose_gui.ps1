<#
    compose_gui.ps1 — Selettore grafico dei servizi Docker Compose di TenderWriter.

    Un interruttore ON/OFF per ogni servizio dichiarato in docker-compose.yml (profili
    inclusi: keycloak, videochat, ...). La scelta viene ricordata in utility/compose-selection.json
    e "docker compose" viene lanciato solo sui servizi accesi, aggiungendo da solo i
    --profile necessari alle selezioni.

    Uso:
      powershell -NoProfile -ExecutionPolicy Bypass -File utility\compose_gui.ps1
      ... -ListOnly      stampa l'inventario senza GUI (test del parser)
      ... -SelfTest      costruisce la GUI senza mostrarla e riporta dei controlli (test)
      ... -DryRun        la GUI non esegue docker: stampa il comando che eseguirebbe
      ... -ComposeFile <path>
#>

param(
    [string]$ComposeFile,
    [switch]$ListOnly,
    [switch]$SelfTest,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $ComposeFile) { $ComposeFile = Join-Path $RepoRoot 'docker-compose.yml' }
$StatePath = Join-Path $PSScriptRoot 'compose-selection.json'

if (-not (Test-Path -LiteralPath $ComposeFile)) {
    Write-Error "Compose file non trovato: $ComposeFile"
    exit 2
}

# ---------------------------------------------------------------------------
# Inventario: servizi, profili, container_name, dipendenze
# ---------------------------------------------------------------------------
function Get-ComposeServices {
    param([string]$Path)

    $services = New-Object System.Collections.ArrayList
    $inServices = $false
    $current = $null
    $section = ''

    foreach ($raw in (Get-Content -LiteralPath $Path)) {
        $line = $raw -replace "`t", '  '
        if ($line -match '^\s*#' -or $line -match '^\s*$') { continue }

        if ($line -match '^([a-zA-Z0-9_\-]+):') {
            $inServices = ($matches[1] -eq 'services')
            $current = $null
            $section = ''
            continue
        }
        if (-not $inServices) { continue }

        if ($line -match '^  ([a-zA-Z0-9_\-]+):\s*(#.*)?$') {
            $current = [pscustomobject]@{
                Name      = $matches[1]
                Profiles  = @()
                Container = ''
                DependsOn = @()
            }
            [void]$services.Add($current)
            $section = ''
            continue
        }
        if (-not $current) { continue }

        if ($line -match '^    profiles:\s*\[(.*)\]\s*$') {
            $found = [regex]::Matches($matches[1], '"([^"]+)"|''([^'']+)''')
            $list = @()
            foreach ($m in $found) {
                $value = $m.Groups[1].Value
                if (-not $value) { $value = $m.Groups[2].Value }
                $list += $value
            }
            $current.Profiles = $list
            $section = ''
            continue
        }
        if ($line -match '^    profiles:\s*$') { $section = 'profiles'; continue }

        if ($line -match '^    container_name:\s*(\S+)') { $current.Container = $matches[1]; $section = ''; continue }

        if ($line -match '^    depends_on:\s*$') { $section = 'depends_on'; continue }
        if ($line -match '^    ([a-zA-Z0-9_\-]+):') { $section = $matches[1]; continue }

        if ($section -eq 'profiles' -and $line -match '^      -\s*"?([a-zA-Z0-9_\-]+)"?') {
            $current.Profiles += $matches[1]
            continue
        }
        if ($section -eq 'depends_on') {
            if ($line -match '^      -\s*"?([a-zA-Z0-9_\-]+)"?') { $current.DependsOn += $matches[1]; continue }
            if ($line -match '^      ([a-zA-Z0-9_\-]+):') { $current.DependsOn += $matches[1]; continue }
        }
    }

    $dependents = @{}
    foreach ($svc in $services) {
        foreach ($dep in $svc.DependsOn) {
            if (-not $dependents.ContainsKey($dep)) { $dependents[$dep] = New-Object System.Collections.ArrayList }
            [void]$dependents[$dep].Add($svc.Name)
        }
    }
    foreach ($svc in $services) {
        $svc | Add-Member -NotePropertyName DependedBy -NotePropertyValue (@($dependents[$svc.Name]))
    }
    return @($services)
}

$Services = Get-ComposeServices -Path $ComposeFile
$AllNames = @($Services | ForEach-Object { $_.Name })
$AllProfiles = @($Services | ForEach-Object { $_.Profiles } | Where-Object { $_ } | Sort-Object -Unique)

function Get-ProfileArgForNames {
    param([string[]]$Names)
    $profiles = @($Services | Where-Object { $Names -contains $_.Name } | ForEach-Object { $_.Profiles } | Where-Object { $_ } | Sort-Object -Unique)
    return ($profiles | ForEach-Object { "--profile $_" }) -join ' '
}

$AllProfileArg = ''
if ($AllProfiles.Count) { $AllProfileArg = ($AllProfiles | ForEach-Object { "--profile $_" }) -join ' ' }

# ---------------------------------------------------------------------------
# Stato dei container (degrada con garbo se Docker non e' raggiungibile)
# ---------------------------------------------------------------------------
function Get-RunningStatusMap {
    $map = @{}
    try {
        $argLine = 'compose {0} -f "{1}" ps -a --format json' -f $AllProfileArg, $ComposeFile
        $out = Invoke-Expression ('docker ' + $argLine + ' 2>$null')
        if (-not $out) { return $map }
        foreach ($line in @($out)) {
            if (-not $line) { continue }
            try { $item = $line | ConvertFrom-Json } catch { continue }
            $name = $item.Service
            if (-not $name -and $item.Name) { $name = ($item.Name -replace '^tw-', '') }
            if ($name) { $map[$name] = $item.State }
        }
    } catch { }
    return $map
}

# ---------------------------------------------------------------------------
# Preselezione
# ---------------------------------------------------------------------------
$script:chosen = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($name in $AllNames) { [void]$script:chosen.Add($name) }   # default: tutto, come build_and_start.bat

if (Test-Path -LiteralPath $StatePath) {
    try {
        $saved = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
        $savedSelected = @($saved.selected | Where-Object { $AllNames -contains $_ })
        if ($savedSelected.Count -gt 0) {
            $script:chosen = New-Object 'System.Collections.Generic.HashSet[string]'
            foreach ($name in $savedSelected) { [void]$script:chosen.Add($name) }
        }
    } catch { }
}

function Save-Selection {
    $payload = [pscustomobject]@{
        compose  = $ComposeFile
        saved_at = (Get-Date).ToString('s')
        selected = @($script:chosen) | Sort-Object
    }
    $payload | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $StatePath -Encoding UTF8
}

if ($ListOnly) {
    Write-Output "compose: $ComposeFile"
    Write-Output ("servizi: {0} | selezionati: {1} | profili: {2}" -f $AllNames.Count, $script:chosen.Count, ($AllProfiles -join ','))
    foreach ($svc in $Services) {
        $profileText = if ($svc.Profiles.Count) { ($svc.Profiles -join ',') } else { 'core' }
        $deps = if ($svc.DependedBy.Count) { '<- ' + ($svc.DependedBy -join ',') } else { '' }
        $mark = if ($script:chosen.Contains($svc.Name)) { 'ON ' } else { 'off' }
        Write-Output ("[{0}] {1,-22} profilo={2,-10} container={3,-26} {4}" -f $mark, $svc.Name, $profileText, $svc.Container, $deps)
    }
    $names = @($script:chosen) | Sort-Object
    $profileArg = Get-ProfileArgForNames -Names $names
    Write-Output ''
    Write-Output ('docker compose -f "{0}" {1} up -d {2}' -f $ComposeFile, $profileArg, ($names -join ' '))
    exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# ---------------------------------------------------------------------------
# Finestra
# ---------------------------------------------------------------------------
$form = New-Object System.Windows.Forms.Form
$form.Text = 'TenderWriter - servizi Docker da avviare'
$form.Size = New-Object System.Drawing.Size(940, 780)
$form.MinimumSize = New-Object System.Drawing.Size(760, 520)
$form.StartPosition = 'CenterScreen'

$title = New-Object System.Windows.Forms.Label
$title.Text = 'Accendi/spegni ogni servizio: i --profile e le dipendenze (depends_on) vengono aggiunti da soli.'
$title.Location = New-Object System.Drawing.Point(12, 8)
$title.Size = New-Object System.Drawing.Size(900, 20)
$form.Controls.Add($title)

$filter = New-Object System.Windows.Forms.TextBox
$filter.Location = New-Object System.Drawing.Point(12, 30)
$filter.Size = New-Object System.Drawing.Size(220, 26)
$form.Controls.Add($filter)

$counter = New-Object System.Windows.Forms.Label
$counter.Location = New-Object System.Drawing.Point(250, 33)
$counter.Size = New-Object System.Drawing.Size(660, 22)
$form.Controls.Add($counter)

$listView = New-Object System.Windows.Forms.ListView
$listView.View = 'Details'
$listView.FullRowSelect = $true
$listView.HideSelection = $false
$listView.MultiSelect = $false
$listView.CheckBoxes = $true
$listView.Location = New-Object System.Drawing.Point(12, 62)
$listView.Size = New-Object System.Drawing.Size(900, 400)
$listView.Anchor = 'Top,Bottom,Left,Right'
[void]$listView.Columns.Add('Servizio', 180)
[void]$listView.Columns.Add('Profilo', 95)
[void]$listView.Columns.Add('Container', 200)
[void]$listView.Columns.Add('Stato', 110)
[void]$listView.Columns.Add('Scelta', 70)
[void]$listView.Columns.Add('Dipendenze', 220)
$form.Controls.Add($listView)

$commandHint = New-Object System.Windows.Forms.Label
$commandHint.Location = New-Object System.Drawing.Point(12, 468)
$commandHint.Size = New-Object System.Drawing.Size(900, 34)
$commandHint.Anchor = 'Bottom,Left,Right'
$commandHint.Text = ''
$form.Controls.Add($commandHint)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Location = New-Object System.Drawing.Point(12, 508)
$logBox.Size = New-Object System.Drawing.Size(900, 150)
$logBox.Anchor = 'Bottom,Left,Right'
$logBox.Multiline = $true
$logBox.ReadOnly = $true
$logBox.ScrollBars = 'Vertical'
$logBox.Font = New-Object System.Drawing.Font('Consolas', 9)
$form.Controls.Add($logBox)

$actionStatus = New-Object System.Windows.Forms.Label
$actionStatus.Text = 'pronto'
$actionStatus.Location = New-Object System.Drawing.Point(12, 666)
$actionStatus.Size = New-Object System.Drawing.Size(360, 22)
$actionStatus.Anchor = 'Bottom,Left'
$form.Controls.Add($actionStatus)

# ---------------------------------------------------------------------------
# Renderizzazione lista + contatori
# ---------------------------------------------------------------------------
$script:statusMap = @{}
$script:rowsByName = @{}

function Update-Counter {
    $names = @($script:chosen)
    $profileArg = Get-ProfileArgForNames -Names $names
    $counter.Text = ('accesi: {0} / {1}' -f $names.Count, $AllNames.Count)
    $commandHint.Text = ('docker compose -f "{0}" {1} up -d {2}' -f (Split-Path -Leaf $ComposeFile), $profileArg, (($names | Sort-Object) -join ' '))
}

function Render-List {
    $needle = $filter.Text.Trim().ToLower()
    $listView.BeginUpdate()
    [void]$listView.Items.Clear()
    $script:rowsByName = @{}
    foreach ($svc in $Services) {
        $profileText = if ($svc.Profiles.Count) { ($svc.Profiles -join ', ') } else { 'core' }
        if ($needle) {
            if (-not ($svc.Name.ToLower().Contains($needle) -or $profileText.ToLower().Contains($needle))) { continue }
        }
        $item = New-Object System.Windows.Forms.ListViewItem($svc.Name)
        [void]$item.SubItems.Add($profileText)
        [void]$item.SubItems.Add($svc.Container)
        $state = '-'
        if ($script:statusMap.ContainsKey($svc.Name)) { $state = $script:statusMap[$svc.Name] }
        [void]$item.SubItems.Add($state)
        $on = $script:chosen.Contains($svc.Name)
        [void]$item.SubItems.Add($(if ($on) { 'ON' } else { 'off' }))
        $depsText = if ($svc.DependedBy.Count) { 'auto se attivi: ' + ($svc.DependedBy -join ', ') } else { '' }
        [void]$item.SubItems.Add($depsText)
        $item.Checked = $on
        $item.Tag = $svc.Name
        if ($on) { $item.BackColor = [System.Drawing.Color]::FromArgb(226, 244, 226) }
        $script:rowsByName[$svc.Name] = $item
        [void]$listView.Items.Add($item)
    }
    $listView.EndUpdate()
    Update-Counter
}

$listView.Add_ItemChecked({
    $name = $this.Tag
    if (-not $name) { return }
    if ($this.Checked) {
        [void]$script:chosen.Add($name)
        $this.BackColor = [System.Drawing.Color]::FromArgb(226, 244, 226)
        $this.SubItems[5].Text = 'ON'
    } else {
        [void]$script:chosen.Remove($name)
        $this.BackColor = [System.Drawing.Color]::White
        $this.SubItems[5].Text = 'off'
    }
    Update-Counter
})
$listView.Add_MouseDoubleClick({
    # doppio click sulla riga = interrompere/accendere il servizio come un interruttore
    $focused = $listView.FocusedItem
    if ($focused) { $focused.Checked = -not $focused.Checked }
})

$filter.Add_TextChanged({ Render-List })

# ---------------------------------------------------------------------------
# Stato dei container
# ---------------------------------------------------------------------------
function Refresh-Status {
    $script:statusMap = Get-RunningStatusMap
    foreach ($name in $script:rowsByName.Keys) {
        $item = $script:rowsByName[$name]
        $state = '-'
        if ($script:statusMap.ContainsKey($name)) { $state = $script:statusMap[$name] }
        $item.SubItems[3].Text = $state
    }
}

# ---------------------------------------------------------------------------
# Coda di comandi docker eseguiti senza bloccare l'interfaccia
# ---------------------------------------------------------------------------
$script:queue = New-Object System.Collections.Queue
$script:process = $null
$script:outFile = $null
$script:errFile = $null
$script:outPos = 0
$script:errPos = 0
$script:stepLabel = ''

function Append-Log {
    param([string]$Text)
    $logBox.AppendText($Text + "`r`n")
    $logBox.SelectionStart = $logBox.Text.Length
    $logBox.ScrollToCaret()
}

function Set-ButtonsEnabled {
    param([bool]$Enabled)
    foreach ($control in $form.Controls) {
        if ($control -is [System.Windows.Forms.Button]) { $control.Enabled = $Enabled }
    }
}

function Start-Next-Step {
    if ($script:queue.Count -eq 0) {
        $timer.Stop()
        Set-ButtonsEnabled $true
        $script:process = $null
        $actionStatus.Text = 'completato'
        Refresh-Status
        return
    }
    $step = $script:queue.Dequeue()
    $script:stepLabel = $step.Label
    $script:outFile = Join-Path ([System.IO.Path]::GetTempPath()) ('tw_gui_' + [guid]::NewGuid().ToString('N') + '.out')
    $script:errFile = $script:outFile + '.err'
    $script:outPos = 0
    $script:errPos = 0
    Append-Log ('$ docker ' + $step.Args)
    try {
        $script:process = Start-Process -FilePath 'docker' -ArgumentList $step.Args -NoNewWindow -PassThru `
            -RedirectStandardOutput $script:outFile -RedirectStandardError $script:errFile
    } catch {
        Append-Log ('[errore] avvio docker fallito: ' + $_.Exception.Message)
        $script:queue.Clear()
        $script:process = $null
        Set-ButtonsEnabled $true
        $actionStatus.Text = 'fallito'
    }
}

function Read-LogFile {
    param([string]$Path, [ref]$Position)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $lines = @(Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue)
    while ($Position.Value -lt $lines.Count) {
        $line = ($lines[$Position.Value] -replace '\s+$', '')
        if ($line.Trim()) { Append-Log $line }
        $Position.Value = $Position.Value + 1
    }
}

function Poll-Process {
    if (-not $script:process) { return }
    Read-LogFile -Path $script:outFile -Position ([ref]$script:outPos)
    Read-LogFile -Path $script:errFile -Position ([ref]$script:errPos)
    if (-not $script:process.HasExited) {
        $actionStatus.Text = ($script:stepLabel + ' in corso...')
        return
    }
    $code = $script:process.ExitCode
    $script:process.WaitForExit()
    Append-Log ('[exit code] ' + $code)
    $script:process = $null
    if ($code -ne 0) {
        $script:queue.Clear()
        Set-ButtonsEnabled $true
        $actionStatus.Text = ('fallito: ' + $script:stepLabel + ' (exit ' + $code + ')')
        Refresh-Status
        return
    }
    Start-Next-Step
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 700
$timer.Add_Tick({ Poll-Process })

function Enqueue-Compose {
    param([string[]]$Verbs, [string]$Description)

    $names = @($script:chosen)
    if ($names.Count -eq 0) {
        [System.Windows.Forms.MessageBox]::Show('Nessun servizio acceso: accendine almeno uno.', 'TenderWriter', 'OK', 'Warning') | Out-Null
        return
    }
    Save-Selection
    $profileArg = Get-ProfileArgForNames -Names $names
    $sorted = @($names | Sort-Object)

    foreach ($verb in $Verbs) {
        $args = 'compose -f "{0}" {1} {2} {3}' -f $ComposeFile, $profileArg, $verb, ($sorted -join ' ')
        $label = $verb
        if ($DryRun) {
            Append-Log ('[dry-run] docker ' + $args)
            continue
        }
        [void]$script:queue.Enqueue([pscustomobject]@{ Args = $args; Label = $label })
    }

    if ($DryRun) {
        $actionStatus.Text = 'dry-run: nessun comando eseguito'
        return
    }
    Set-ButtonsEnabled $false
    $actionStatus.Text = $Description
    Start-Next-Step
    $timer.Start()
}

# ---------------------------------------------------------------------------
# Pulsanti
# ---------------------------------------------------------------------------
function Add-Button {
    param([string]$Text, [int]$X, [int]$Width, [scriptblock]$Action)
    $button = New-Object System.Windows.Forms.Button
    $button.Text = $Text
    $button.Location = New-Object System.Drawing.Point($X, 664)
    $button.Size = New-Object System.Drawing.Size($Width, 32)
    $button.Anchor = 'Bottom'
    $button.Add_Click($Action)
    $form.Controls.Add($button)
    return $button
}

$null = Add-Button 'Build + Avvia' 380 106 { Enqueue-Compose -Verbs @('build', 'up -d') -Description 'build in corso' }
$null = Add-Button 'Avvia' 490 70 { Enqueue-Compose -Verbs @('up -d') -Description 'avvio in corso' }
$null = Add-Button 'Build' 564 66 { Enqueue-Compose -Verbs @('build') -Description 'build in corso' }
$null = Add-Button 'Ferma' 634 66 { Enqueue-Compose -Verbs @('stop') -Description 'arresto in corso' }

$refresh = Add-Button 'Aggiorna stato' 704 106 { Refresh-Status }
$copy = Add-Button 'Copia comando' 814 98 {
    $names = @($script:chosen) | Sort-Object
    $cmd = 'docker compose -f "{0}" {1} up -d {2}' -f $ComposeFile, (Get-ProfileArgForNames -Names $names), ($names -join ' ')
    [System.Windows.Forms.Clipboard]::SetText($cmd)
    $actionStatus.Text = 'comando copiato negli appunti'
}

$allBtn = New-Object System.Windows.Forms.Button
$allBtn.Text = 'Tutti'
$allBtn.Location = New-Object System.Drawing.Point(480, 30)
$allBtn.Size = New-Object System.Drawing.Size(60, 26)
$allBtn.Add_Click({
    foreach ($name in $AllNames) { [void]$script:chosen.Add($name) }
    Render-List
    Save-Selection
})
$form.Controls.Add($allBtn)

$noneBtn = New-Object System.Windows.Forms.Button
$noneBtn.Text = 'Nessuno'
$noneBtn.Location = New-Object System.Drawing.Point(544, 30)
$noneBtn.Size = New-Object System.Drawing.Size(66, 26)
$noneBtn.Add_Click({
    $script:chosen = New-Object 'System.Collections.Generic.HashSet[string]'
    Render-List
    Save-Selection
})
$form.Controls.Add($noneBtn)

$coreBtn = New-Object System.Windows.Forms.Button
$coreBtn.Text = 'Solo core'
$coreBtn.Location = New-Object System.Drawing.Point(614, 30)
$coreBtn.Size = New-Object System.Drawing.Size(74, 26)
$coreBtn.Add_Click({
    $script:chosen = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($svc in $Services) { if (-not $svc.Profiles.Count) { [void]$script:chosen.Add($svc.Name) } }
    Render-List
    Save-Selection
})
$form.Controls.Add($coreBtn)

$keycloakBtn = New-Object System.Windows.Forms.Button
$keycloakBtn.Text = 'core + keycloak'
$keycloakBtn.Location = New-Object System.Drawing.Point(692, 30)
$keycloakBtn.Size = New-Object System.Drawing.Size(110, 26)
$keycloakBtn.Add_Click({
    $script:chosen = New-Object 'System.Collections.Generic.HashSet[string]'
    foreach ($svc in $Services) {
        if (-not $svc.Profiles.Count) { [void]$script:chosen.Add($svc.Name) }
        if ($svc.Profiles -contains 'keycloak') { [void]$script:chosen.Add($svc.Name) }
    }
    Render-List
    Save-Selection
})
$form.Controls.Add($keycloakBtn)

# ---------------------------------------------------------------------------
# Test senza finestra (parser + widgets + piano di comando)
# ---------------------------------------------------------------------------
if ($SelfTest) {
    Render-List
    Write-Output ('servizi in lista    : ' + $listView.Items.Count)
    Write-Output ('righe indicizzate   : ' + $script:rowsByName.Count)
    Write-Output ('accesi di default   : ' + $script:chosen.Count)
    Write-Output ('profili rilevati    : ' + ($AllProfiles -join ', '))
    $profileOnly = @($Services | Where-Object { $_.Profiles.Count -gt 0 } | ForEach-Object { $_.Name })
    Write-Output ('solo-profilo        : ' + ($profileOnly -join ', '))
    $names = @($script:chosen) | Sort-Object
    Write-Output ('comando pianificato : ' + ('docker compose -f "{0}" {1} up -d {2}' -f $ComposeFile, (Get-ProfileArgForNames -Names $names), ($names -join ' ')))
    $sample = @('backend', 'frontend', 'keycloak')
    Write-Output ('profile arg campione: ' + (Get-ProfileArgForNames -Names $sample))
    Write-Output ('dipendenze postgres : ' + ((($Services | Where-Object { $_.Name -eq 'postgres' }).DependedBy) -join ', '))
    $form.Dispose()
    exit 0
}

$form.Add_Shown({
    Append-Log ('compose file: ' + $ComposeFile)
    if ($DryRun) { Append-Log 'dry-run attivo: docker non verra'' eseguito' }
    Render-List
    Refresh-Status
})

[void]$form.ShowDialog()
Save-Selection
