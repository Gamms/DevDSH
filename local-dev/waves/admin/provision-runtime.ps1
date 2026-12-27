[CmdletBinding()]
param(
    [string]$Node = 'node',
    [string]$RuntimeSource,
    [string]$NiubashSource
)

$ErrorActionPreference = 'Stop'
$package = Join-Path $PSScriptRoot 'dsh-ops'
$target = Join-Path $package 'runtime/win32-x64'
$cli = Join-Path $package 'bin/dsh-ops.mjs'
if ($RuntimeSource) {
    $source = (Resolve-Path -LiteralPath $RuntimeSource).Path
    if ($source -ne $target) {
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        foreach ($member in 'dsh-ops-worker.exe', 'provenance.json', 'bash-ipc') {
            Copy-Item -LiteralPath (Join-Path $source $member) -Destination $target -Recurse -Force
        }
    }
}

& $Node (Join-Path $package 'bin/native-runtime.mjs') check --staged
if ($LASTEXITCODE -ne 0) { throw 'Supply the dsh-ops 0.5.11 runtime directory via -RuntimeSource.' }

$previousHome = $env:DSH_HOME
$stagingHome = Join-Path ([System.IO.Path]::GetTempPath()) "devdsh-ops-$([guid]::NewGuid())"
try {
    if ($NiubashSource) {
        $shellStaged = (Resolve-Path -LiteralPath $NiubashSource).Path
    } else {
        $env:DSH_HOME = $stagingHome
        & $Node $cli provision-shells --bash
        if ($LASTEXITCODE -ne 0) { throw 'Niubash provisioning failed.' }
        $shellStaged = Join-Path $stagingHome 'dsh-ops/shells/niubash'
    }
    & $Node (Join-Path $PSScriptRoot 'verify-niubash.mjs') $shellStaged
    if ($LASTEXITCODE -ne 0) { throw 'Niubash verification failed.' }
    $shellTarget = Join-Path $target 'niubash'
    $shellPrevious = Join-Path $target "niubash.previous-$([guid]::NewGuid())"
    if (Test-Path -LiteralPath $shellTarget) {
        Rename-Item -LiteralPath $shellTarget -NewName (Split-Path -Leaf $shellPrevious)
    }
    try {
        Copy-Item -LiteralPath $shellStaged -Destination $shellTarget -Recurse -Force
    } catch {
        if (Test-Path -LiteralPath $shellTarget) {
            Rename-Item -LiteralPath $shellTarget -NewName "niubash.failed-$([guid]::NewGuid())"
        }
        if (Test-Path -LiteralPath $shellPrevious) {
            Rename-Item -LiteralPath $shellPrevious -NewName 'niubash'
        }
        throw
    }
} finally {
    $env:DSH_HOME = $previousHome
    if (Test-Path -LiteralPath $stagingHome) {
        $resolvedStaging = (Resolve-Path -LiteralPath $stagingHome).Path
        if ($resolvedStaging -eq $stagingHome) {
            Remove-Item -LiteralPath $resolvedStaging -Recurse -Force
        }
    }
}
