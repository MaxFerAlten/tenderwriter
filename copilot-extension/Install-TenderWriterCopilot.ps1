param(
    [string]$ExtensionRoot = (Join-Path $env:USERPROFILE '.copilot\extensions'),
    [string]$SourceRoot = (Join-Path $PSScriptRoot 'tenderwriter-copilot')
)

$ErrorActionPreference = 'Stop'
$sourceEntry = Join-Path $SourceRoot 'extension.mjs'
$sourceBridge = Join-Path $SourceRoot 'bridge.mjs'
$sourceLifecycle = Join-Path $SourceRoot 'claim-lifecycle.mjs'
$sourceClaimFile = Join-Path $SourceRoot 'claim-file.mjs'
$sourceLifecycleLog = Join-Path $SourceRoot 'lifecycle-log.mjs'
if (-not (Test-Path -LiteralPath $sourceEntry -PathType Leaf) -or
    -not (Test-Path -LiteralPath $sourceBridge -PathType Leaf) -or
    -not (Test-Path -LiteralPath $sourceLifecycle -PathType Leaf) -or
    -not (Test-Path -LiteralPath $sourceClaimFile -PathType Leaf) -or
    -not (Test-Path -LiteralPath $sourceLifecycleLog -PathType Leaf)) {
    throw 'TenderWriter Copilot extension source files were not found.'
}

$destination = Join-Path $ExtensionRoot 'tenderwriter-copilot'
New-Item -ItemType Directory -Path $destination -Force | Out-Null
Copy-Item -LiteralPath $sourceEntry -Destination (Join-Path $destination 'extension.mjs') -Force
Copy-Item -LiteralPath $sourceBridge -Destination (Join-Path $destination 'bridge.mjs') -Force
Copy-Item -LiteralPath $sourceLifecycle -Destination (Join-Path $destination 'claim-lifecycle.mjs') -Force
Copy-Item -LiteralPath $sourceClaimFile -Destination (Join-Path $destination 'claim-file.mjs') -Force
Copy-Item -LiteralPath $sourceLifecycleLog -Destination (Join-Path $destination 'lifecycle-log.mjs') -Force

Write-Output 'TenderWriter Copilot extension installed for the current Windows user.'
Write-Output 'Reload extensions in the Copilot app, then run tenderwriter_copilot_bridge_connect in the session to use for inference.'
