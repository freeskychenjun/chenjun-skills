# Times one skill command end to end (wrapper + daemon + COM) and prints one line per command.
# ASCII only on purpose: PS 5.1 reads .ps1 files as ANSI, so non-ASCII literals break here.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File docs\perf\time.ps1 -Doc <workbook.xlsx> [-Sheet Big]
#       [-Woc <path to woc.ps1>]   (point at a patched copy to A/B the same workbook)
#       [-Only "open,snapshot big"] (comma list of labels; default: all)
param(
    [Parameter(Mandatory = $true)][string]$Doc,
    [string]$Sheet = 'Big',
    [string]$Root = '',
    [string]$Woc = '',
    [string]$Only = '',
    [int]$TimeoutSec = 0
)
$ErrorActionPreference = 'Continue'
if (-not $Root) {
    $dir = $PSScriptRoot
    while ($dir -and -not (Test-Path (Join-Path $dir 'scripts\woc.ps1'))) { $dir = Split-Path -Parent $dir }
    $Root = $dir
}
if (-not $Woc) { $Woc = Join-Path $Root 'scripts\woc.ps1' }

function Run([string]$Label, [string[]]$CmdArgs) {
    if ($Only -and (($Only -split ',') -notcontains $Label)) { return }
    if ($TimeoutSec -gt 0) { $CmdArgs = @($CmdArgs + @('-TimeoutSec', "$TimeoutSec")) }
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $out = & powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $Woc @CmdArgs 2>&1
    $sw.Stop()
    $txt = ($out -join ' ')
    $ok = $txt -match '"ok"\s*:\s*true'
    $head = $txt.Substring(0, [Math]::Min(120, $txt.Length))
    '{0,-26} {1,9:N0} ms  ok={2,-5} {3}' -f $Label, $sw.Elapsed.TotalMilliseconds, $ok, $head
}

Run 'open'            @('excel', 'open', '-Doc', $Doc, '-NoHint')
Run 'status'          @('excel', 'status', '-Doc', $Doc)
Run 'read overview'   @('excel', 'read', '-Doc', $Doc)
Run 'read sheet'      @('excel', 'read', '-Doc', $Doc, '-Sheet', $Sheet)
Run 'snapshot small'  @('excel', 'snapshot', '-Doc', $Doc, '-Sheet', 'Small')
Run 'snapshot big'    @('excel', 'snapshot', '-Doc', $Doc)
Run 'write 1 cell'    @('excel', 'write', '-Doc', $Doc, '-Sheet', $Sheet, '-Cell', 'C2', '-Value', '123')
Run 'diff'            @('excel', 'diff', '-Doc', $Doc)
Run 'restore'         @('excel', 'restore', '-Doc', $Doc)
Run 'close'           @('excel', 'close', '-Doc', $Doc)
