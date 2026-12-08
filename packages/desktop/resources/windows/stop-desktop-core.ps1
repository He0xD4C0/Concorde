param([Parameter(Mandatory)][ValidateSet('app.concorde.desktop', 'app.concorde.desktop.beta', 'app.concorde.desktop.dev')][string] $AppId)

$ErrorActionPreference = 'Stop'
# The caller may be PowerShell 7. Use the modules that ship with this Windows PowerShell executable.
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$state = $env:XDG_STATE_HOME
if (-not $state) { $state = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.local\state' }
$registration = Join-Path $state 'concorde\service.json'
if (-not (Test-Path -LiteralPath $registration -PathType Leaf)) { exit 0 }

try { $info = Get-Content -LiteralPath $registration -Raw | ConvertFrom-Json }
catch { exit 0 }
$servicePid = 0
if (-not [int]::TryParse([string]$info.pid, [ref]$servicePid) -or $servicePid -le 0) { exit 0 }
$process = Get-Process -Id $servicePid -ErrorAction SilentlyContinue
if (-not $process) { exit 0 }

# Open and hold the process handle across ownership checks and shutdown.
try { $null = $process.Handle }
catch { exit 0 }
$stageRoot = Join-Path ([Environment]::GetFolderPath('ApplicationData')) "$AppId\cli"
$stagePattern = '^' + [regex]::Escape($stageRoot) + '\\[a-z0-9._-]+-(?:x64|arm64)(?:-[a-f0-9]{64})?\\opencode-cli\.exe$'
try { $record = Get-CimInstance Win32_Process -Filter "ProcessId = $servicePid" }
catch { if ($process.HasExited) { exit 0 }; exit 1 }
if ($record.ExecutablePath -notmatch $stagePattern -or $record.CommandLine -notmatch '\bserve\s+--service\b') { exit 0 }
try { $owner = Invoke-CimMethod -InputObject $record -MethodName GetOwnerSid }
catch { if ($process.HasExited) { exit 0 }; exit 1 }
if ($owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { exit 0 }
try {
    if ($info.binarySha256 -and (Get-FileHash -LiteralPath $record.ExecutablePath -Algorithm SHA256).Hash -ne $info.binarySha256) { exit 0 }
} catch { if ($process.HasExited) { exit 0 }; exit 1 }
if ($process.HasExited) { exit 0 }
try { $current = Get-Content -LiteralPath $registration -Raw | ConvertFrom-Json }
catch { if ($process.HasExited) { exit 0 }; exit 1 }
if ($current.pid -ne $info.pid -or $current.id -ne $info.id -or $current.url -ne $info.url) { exit 1 }
try { if (-not $process.HasExited) { $process.Kill() } }
catch { if ($process.HasExited) { exit 0 }; exit 1 }
if (-not $process.WaitForExit(10000)) { exit 1 }
