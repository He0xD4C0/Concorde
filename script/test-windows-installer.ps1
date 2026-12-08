param(
    [Parameter(Mandatory)][string] $Installer,
    [Parameter(Mandatory)][string] $Version,
    [string] $PreviousInstaller
)
$ErrorActionPreference = 'Stop'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$protocol = 'HKCU:\Software\Classes\concorde\shell\open\command'
$state = Join-Path $env:RUNNER_TEMP ('concorde-smoke-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $state | Out-Null
$env:APPDATA = Join-Path $state 'appdata'
$env:XDG_DATA_HOME = Join-Path $state 'data'
$env:XDG_STATE_HOME = Join-Path $state 'state'
$env:XDG_CONFIG_HOME = Join-Path $state 'config'
$env:XDG_CACHE_HOME = Join-Path $state 'cache'
New-Item -ItemType Directory -Path $env:APPDATA | Out-Null

function Start-Installer([string] $Path) {
    $process = Start-Process -FilePath $Path -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "Installer process exited $($process.ExitCode)" }
}

$desktop = $null
$core = $null
try {
    if ($PreviousInstaller) {
        Start-Installer (Resolve-Path -LiteralPath $PreviousInstaller).Path
        $previousCommand = (Get-Item -LiteralPath $protocol).GetValue('')
        if ($previousCommand -notmatch '^"([^"]+\.exe)"') { throw 'Previous installer did not register Concorde' }
        $previousResources = Join-Path (Split-Path -Parent $Matches[1]) 'resources'
        $previousVersion = (Get-Content -Raw -LiteralPath (Join-Path $previousResources 'opencode-cli.version')).Trim()
        if ($previousVersion -eq $Version) { throw 'Upgrade fixture must have another version' }
    }
    Start-Installer $Installer
    $command = (Get-Item -LiteralPath $protocol).GetValue('')
    if ($command -notmatch '^"([^"]+\.exe)"') { throw 'Missing Concorde protocol command' }
    $exe = $Matches[1]
    $dir = Split-Path -Parent $exe
    $resources = Join-Path $dir 'resources'
    foreach ($file in @('app.asar', 'opencode-cli.exe', 'sandbox/wxc-exec.exe', 'sandbox/mxc_ffi.dll')) {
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

    $env:CONCORDE_PASSWORD = [guid]::NewGuid().ToString('N')
    $auth = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("opencode:$env:CONCORDE_PASSWORD"))
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $listener.Stop()
    $core = Start-Process -FilePath $binary -ArgumentList @('serve','--hostname','127.0.0.1','--port',"$port") -PassThru -WindowStyle Hidden
    $url = "http://127.0.0.1:$port"
    $headers = @{ Authorization = "Basic $auth" }
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        try { $info = Invoke-RestMethod "$url/api/info" -Headers $headers -TimeoutSec 3 } catch { Start-Sleep -Milliseconds 500 }
    } until ($info.version -or [DateTime]::UtcNow -gt $deadline)
    if ($info.version -ne $Version) { throw 'Installed Core version differs from the build version' }
    Invoke-RestMethod "$url/api/session" -Headers $headers -TimeoutSec 10 | Out-Null
    $html = (Invoke-WebRequest "$url/" -UseBasicParsing -TimeoutSec 10).Content
    if ($html -notmatch 'src="([^"]+\.js)"') { throw 'Embedded Web entry script missing' }
    Invoke-WebRequest ([Uri]::new([Uri]$url, $Matches[1])) -UseBasicParsing -TimeoutSec 10 | Out-Null
} finally {
    if ($core -and !$core.HasExited) { Stop-Process -Id $core.Id }
    if ($desktop -and !$desktop.HasExited) {
        $null = $desktop.CloseMainWindow()
        if (!$desktop.WaitForExit(15000)) { Stop-Process -Id $desktop.Id }
    }
    if ($dir -and (Test-Path -LiteralPath (Join-Path $dir 'Uninstall Concorde.exe'))) {
        Start-Installer (Join-Path $dir 'Uninstall Concorde.exe')
        if ((Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $protocol)) { throw 'Uninstall left the executable or protocol association' }
    }
}
