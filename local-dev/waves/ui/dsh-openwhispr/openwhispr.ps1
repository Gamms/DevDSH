[CmdletBinding()]
param(
    [ValidateSet('status', 'install', 'launch')]
    [string]$Action = 'status',
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$Recommendation = 'Рекомендуется OpenAI API для распознавания: выберите OpenAI в настройках OpenWhispr и введите ключ там. Для диктовки вернитесь в поле ввода и нажмите собственное сочетание Dictation Hotkey OpenWhispr (по умолчанию Windows: Ctrl+Win).'

function Find-OpenWhispr {
    $candidates = New-Object 'System.Collections.Generic.List[string]'
    foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if (-not $base) { continue }
        foreach ($relative in @('Programs\OpenWhispr\OpenWhispr.exe', 'Programs\open-whispr\OpenWhispr.exe', 'OpenWhispr\OpenWhispr.exe', 'open-whispr\OpenWhispr.exe')) {
            $candidates.Add((Join-Path $base $relative))
        }
    }
    # Only installation metadata: never open application settings, history or keys.
    foreach ($root in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')) {
        foreach ($entry in @(Get-ItemProperty -Path ($root + '\*') -Name DisplayName, DisplayIcon, InstallLocation -ErrorAction SilentlyContinue)) {
            if ($entry.DisplayName -notmatch '^OpenWhispr(?:\s|$)') { continue }
            if ($entry.InstallLocation) { $candidates.Add((Join-Path $entry.InstallLocation 'OpenWhispr.exe')) }
            if ($entry.DisplayIcon -match '^"?(.+?\.exe)"?(?:,\s*-?\d+)?$') { $candidates.Add($Matches[1]) }
        }
    }
    foreach ($candidate in $candidates) {
        if ((Split-Path -Leaf $candidate) -ieq 'OpenWhispr.exe' -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            return (Get-Item -LiteralPath $candidate).FullName
        }
    }
    return $null
}

$result = [ordered]@{ action = $Action; status = 'not-installed'; installed = $false; path = $null; version = $null; message = ''; recommendation = $Recommendation }
$exitCode = 0
try {
    $appPath = Find-OpenWhispr
    if ($Action -eq 'install' -and -not $appPath) {
        $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
        if (-not $winget) { throw 'WinGet недоступен. Установите App Installer или OpenWhispr с https://github.com/OpenWhispr/openwhispr/releases/latest, затем повторите проверку.' }
        # Upstream currently declares interactive NSIS: do not force unsupported --silent.
        # Capture package-manager output so -Json remains one machine-readable object.
        $installLog = & $winget.Source install --id OpenWhispr.OpenWhispr --exact --source winget --accept-source-agreements --accept-package-agreements --disable-interactivity 2>&1
        $installCode = $LASTEXITCODE
        if ($installCode -ne 0) { throw ('Установка OpenWhispr через WinGet завершилась с кодом ' + $installCode + '. Запустите команду winget install --id OpenWhispr.OpenWhispr --exact --source winget в терминале для диагностики.') }
        $appPath = Find-OpenWhispr
        if (-not $appPath) { throw 'WinGet завершился, но OpenWhispr.exe не найден. Установка не подтверждена; проверьте выбранный каталог установки.' }
    }
    if ($appPath) {
        $result.installed = $true
        $result.path = $appPath
        $result.version = (Get-Item -LiteralPath $appPath).VersionInfo.ProductVersion
        $result.status = 'installed'
        $result.message = 'OpenWhispr установлен: ' + $result.version + ' (' + $appPath + ').'
        if ($Action -eq 'launch') {
            # This is an explicit request to open the interactive desktop app.
            Start-Process -FilePath $appPath -ErrorAction Stop | Out-Null
            $result.status = 'launched'
            $result.message = 'OpenWhispr открыт. Запись запускается его сочетанием Dictation Hotkey после возврата в поле ввода.'
        }
    } elseif ($Action -eq 'launch') {
        throw 'OpenWhispr не установлен. Выполните /install-openwhispr.'
    } else {
        $result.message = 'OpenWhispr не установлен. Установка: /install-openwhispr.'
    }
} catch {
    $exitCode = 1
    $result.status = 'failed'
    $result.message = $_.Exception.Message
}
if ($Json) { $result | ConvertTo-Json -Compress } else {
    Write-Output $result.message
    if ($result.path) { Write-Output ('Путь: ' + $result.path) }
    Write-Output $Recommendation
}
exit $exitCode
