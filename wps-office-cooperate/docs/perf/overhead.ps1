# Fixed per-command overhead: where do the ~2.2 s of a trivial command go?
# ASCII only on purpose (PS 5.1 reads .ps1 files as ANSI).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File docs\perf\overhead.ps1 -Doc <workbook.xlsx>
param(
    [Parameter(Mandatory = $true)][string]$Doc,
    [string]$Root = ''
)
if (-not $Root) {
    $dir = $PSScriptRoot
    while ($dir -and -not (Test-Path (Join-Path $dir 'scripts\woc.ps1'))) { $dir = Split-Path -Parent $dir }
    $Root = $dir
}
$woc = Join-Path $Root 'scripts\woc.ps1'
$xl = Join-Path $Root 'scripts\excel.ps1'
$ops = Join-Path $PSScriptRoot 'ops-status.json'
$docJson = $Doc.Replace('\', '\\')
$json = '{"ops":[' + ((1..5 | ForEach-Object { '{"cmd":"status","doc":"' + $docJson + '"}' }) -join ',') + ']}'
[System.IO.File]::WriteAllText($ops, $json, (New-Object System.Text.UTF8Encoding($false)))

function T([string]$Label, [scriptblock]$Body) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $out = & $Body 2>&1
    $sw.Stop()
    $txt = ($out -join ' ')
    '{0,-32} {1,8:N0} ms  ok={2}' -f $Label, $sw.Elapsed.TotalMilliseconds, ($txt -match '"ok"\s*:\s*true')
}

& powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $woc excel open -Doc $Doc -NoHint | Out-Null
T 'woc.ps1 status (1)'         { & powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $woc excel status -Doc $Doc }
T 'woc.ps1 status (2)'         { & powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $woc excel status -Doc $Doc }
T 'excel.ps1 direct -Mta (1)'  { & powershell -NoLogo -NoProfile -Mta -ExecutionPolicy Bypass -File $xl status -Doc $Doc }
T 'excel.ps1 direct -Mta (2)'  { & powershell -NoLogo -NoProfile -Mta -ExecutionPolicy Bypass -File $xl status -Doc $Doc }
T 'woc.ps1 -Mta status (1)'     { & powershell -NoLogo -NoProfile -Mta -ExecutionPolicy Bypass -File $woc excel status -Doc $Doc }
T 'woc.ps1 -Mta status (2)'     { & powershell -NoLogo -NoProfile -Mta -ExecutionPolicy Bypass -File $woc excel status -Doc $Doc }
T 'batch: 5x status in 1 call' { & powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $woc excel batch -Ops $ops }
T 'bare powershell (STA) start' { & powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -Command 'exit 0' }
T 'bare powershell -Mta start' { & powershell -NoLogo -NoProfile -Mta -ExecutionPolicy Bypass -Command 'exit 0' }
& powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $woc excel close -Doc $Doc | Out-Null
