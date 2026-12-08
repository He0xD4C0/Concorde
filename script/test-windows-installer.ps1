param(
    [Parameter(Mandatory)][string] $Installer,
    [Parameter(Mandatory)][string] $Version,
    [string] $PreviousInstaller
)
$ErrorActionPreference = 'Stop'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$protocol = 'HKCU:\Software\Classes\concorde\shell\open\command'
$state = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Temp\concorde-smoke-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $state | Out-Null
$env:TEMP = $env:TMP = Join-Path $state 'tmp'
New-Item -ItemType Directory -Path $env:TEMP | Out-Null
$env:APPDATA = Join-Path $state 'appdata'
$env:XDG_DATA_HOME = Join-Path $state 'data'
$env:XDG_STATE_HOME = Join-Path $state 'state'
$env:XDG_CONFIG_HOME = Join-Path $state 'config'
$env:XDG_CACHE_HOME = Join-Path $state 'cache'
New-Item -ItemType Directory -Path $env:APPDATA | Out-Null

function Invoke-Installer([string] $Path, [string] $Arguments = '/S') {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "$Path exited $($process.ExitCode)" }
}

$desktop = $null
$failure = $null
$dir = $null
try {
    if ($PreviousInstaller) {
        Invoke-Installer (Resolve-Path -LiteralPath $PreviousInstaller).Path
        $previousCommand = (Get-Item -LiteralPath $protocol).GetValue('')
        if ($previousCommand -notmatch '^"([^"]+\.exe)"') { throw 'Previous installer did not register Concorde' }
        $exe = $Matches[1]
        $dir = Split-Path -Parent $exe
        $previousResources = Join-Path $dir 'resources'
        $previousVersion = (Get-Content -Raw -LiteralPath (Join-Path $previousResources 'opencode-cli.version')).Trim()
        if ($previousVersion -eq $Version) { throw 'Upgrade fixture must have another version' }
    }
    Invoke-Installer $Installer
    $command = (Get-Item -LiteralPath $protocol).GetValue('')
    if ($command -notmatch '^"([^"]+\.exe)"') { throw 'Missing Concorde protocol command' }
    $exe = $Matches[1]
    $dir = Split-Path -Parent $exe
    $resources = Join-Path $dir 'resources'
    foreach ($file in @('app.asar', 'opencode-cli.exe', 'sandbox/wxc-exec.exe', 'sandbox/mxc_ffi.dll', 'stop-desktop-core.ps1')) {
        if ((Get-Item -LiteralPath (Join-Path $resources $file)).Length -eq 0) { throw "Empty package file $file" }
    }
    $expected = (Get-Content -Raw -LiteralPath (Join-Path $resources 'opencode-cli.sha256')).Trim()
    $binary = Join-Path $resources 'opencode-cli.exe'
    if ((Get-FileHash -LiteralPath $binary).Hash -ne $expected) { throw 'Core checksum mismatch' }
    $desktop = Start-Process -FilePath $exe -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        Start-Sleep -Milliseconds 500
        $desktop.Refresh()
        if ($desktop.HasExited) { throw 'Desktop exited before its window opened' }
    } until ($desktop.MainWindowHandle -or [DateTime]::UtcNow -gt $deadline)
    if (!$desktop.MainWindowHandle) { throw 'Desktop window did not open' }

    $registration = Join-Path $env:XDG_STATE_HOME 'concorde/service.json'
    $service = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        try { $service = Get-Content -Raw -LiteralPath $registration | ConvertFrom-Json } catch { Start-Sleep -Milliseconds 500 }
    } until ($service.pid -or [DateTime]::UtcNow -gt $deadline)
    if (!$service.pid -or !$service.password) { throw 'Desktop did not start its managed Core' }
    if ($service.binarySha256 -ne $expected) { throw 'Desktop started a different Core binary' }
    $url = ([UriBuilder]::new($service.url)).Uri.GetLeftPart([UriPartial]::Authority)
    $auth = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("opencode:$($service.password)"))
    $headers = @{ Authorization = "Basic $auth" }
    $unauthorized = Invoke-WebRequest "$url/api/info" -SkipHttpErrorCheck -TimeoutSec 10
    if ($unauthorized.StatusCode -ne 401) { throw 'Installed Core accepted an unauthenticated request' }
    $info = Invoke-RestMethod "$url/api/info" -Headers $headers -TimeoutSec 10
    if ($info.version -ne $Version) { throw 'Installed Core version differs from the build version' }
    $html = (Invoke-WebRequest "$url/" -UseBasicParsing -TimeoutSec 10).Content
    if ($html -notmatch 'src="([^"]+\.js)"') { throw 'Embedded Web entry script missing' }
    Invoke-WebRequest ([Uri]::new([Uri]$url, $Matches[1])) -UseBasicParsing -TimeoutSec 10 | Out-Null
    $project = Join-Path $state 'project'
    New-Item -ItemType Directory -Path $project | Out-Null
    $body = @{ title = 'Installed package test'; location = @{ directory = $project } } | ConvertTo-Json
    $session = Invoke-RestMethod "$url/api/session" -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 10
    $body = @{ command = "Set-Content -LiteralPath 'sandbox-test.txt' -Value 'concorde-sandbox'" } | ConvertTo-Json
    $sessionUrl = "$url/api/session/$($session.data.id)"
    Invoke-RestMethod "$sessionUrl/shell" -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 60 | Out-Null
    $marker = Join-Path $project 'sandbox-test.txt'
    if (!(Test-Path -LiteralPath $marker) -or (Get-Content -LiteralPath $marker) -ne 'concorde-sandbox') {
        $messages = Invoke-RestMethod "$sessionUrl/message" -Headers $headers -TimeoutSec 10
        $summary = $messages.data | Where-Object type -EQ shell | Select-Object status,exit,output | ConvertTo-Json -Depth 4 -Compress
        throw "Windows sandbox command did not write the marker. Shell records $summary"
    }
} catch {
    $failure = $_
} finally {
    if ($desktop -and !$desktop.HasExited) {
        $null = $desktop.CloseMainWindow()
        if (!$desktop.WaitForExit(15000)) { Stop-Process -Id $desktop.Id }
    }
    if ($dir) {
        try {
            # NSIS normally relaunches itself from TEMP. Wait for the actual uninstall and collect its exit code.
            $uninstaller = Join-Path $state 'Uninstall Concorde.exe'
            Copy-Item -LiteralPath (Join-Path $dir 'Uninstall Concorde.exe') -Destination $uninstaller
            Invoke-Installer $uninstaller "/S _?=$dir"
            $remaining = @($exe, $protocol) | Where-Object { Test-Path -LiteralPath $_ }
            if ($remaining) { throw "Uninstall left $($remaining -join ', ')" }
            if ($service.pid -and (Get-Process -Id $service.pid -ErrorAction SilentlyContinue)) { throw 'Uninstall left the managed Core running' }
        } catch {
            if ($service.pid) {
                $managed = Get-CimInstance Win32_Process -Filter "ProcessId = $($service.pid)" -ErrorAction SilentlyContinue
                if ($managed) { Write-Warning "Managed Core still running from $($managed.ExecutablePath)" }
            }
            if (!$failure) { $failure = $_ } else { Write-Warning $_ }
        }
    }
    if (!$failure) { Remove-Item -LiteralPath $state -Recurse -Force }
}
if ($failure) { throw $failure }
