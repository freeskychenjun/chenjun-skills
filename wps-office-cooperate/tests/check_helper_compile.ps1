# check_helper_compile.ps1 - compile the three C# helpers with the exact csc flags the wrappers use.
#
# Compile only: nothing here starts a helper, touches WPS/COM, writes LOCALAPPDATA, or touches a
# document. The output exe goes to a throwaway folder under the system TEMP and is removed.
#
# Mirrors Initialize-WocHelper in scripts\woc-app-common.ps1:
#   - sources: scripts\helper\<app>\*.cs sorted by name + scripts\helper\shared\*.cs sorted by name
#   - refs: System, System.Core, System.Drawing, System.Windows.Forms, Microsoft.CSharp, /codepage:65001
#   - csc: -nologo -optimize+ -target:exe -out:<temp exe>
#
# Pure ASCII (Windows PowerShell 5.1 parses BOM-less .ps1 as ANSI).
#
[CmdletBinding()]
param(
    [string]$Root = '',
    [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$scripts = Join-Path $Root 'scripts'

$csc = $null
foreach ($arch in @('Framework64', 'Framework')) {
    $candidate = Join-Path $env:SystemRoot ("Microsoft.NET\" + $arch + "\v4.0.30319\csc.exe")
    if (Test-Path -LiteralPath $candidate) { $csc = $candidate; break }
}
if (-not $csc) {
    Write-Host 'helper-compile: FAIL - .NET Framework csc.exe was not found under %SystemRoot%\Microsoft.NET'
    exit 1
}

$refs = @('-r:System.dll', '-r:System.Core.dll', '-r:System.Drawing.dll', '-r:System.Windows.Forms.dll', '-r:Microsoft.CSharp.dll', '/codepage:65001')
$owned = $false
if (-not $OutDir) {
    $OutDir = Join-Path $env:TEMP ('woc-helper-compile-' + [guid]::NewGuid().ToString('N'))
    $owned = $true
}

$apps = @('word', 'excel', 'ppt')
$failed = 0
$compiled = New-Object System.Collections.ArrayList
try {
    if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }
    $sharedDir = Join-Path $scripts 'helper\shared'
    foreach ($app in $apps) {
        $sourceDir = Join-Path $scripts ('helper\' + $app)
        if (-not (Test-Path -LiteralPath $sourceDir)) {
            Write-Host ('FAIL  ' + $app + ': helper folder missing: ' + $sourceDir)
            $failed++
            continue
        }
        $sources = @(Get-ChildItem -LiteralPath $sourceDir -Filter *.cs -File | Sort-Object Name)
        if ($sources.Count -eq 0) {
            Write-Host ('FAIL  ' + $app + ': no .cs files in ' + $sourceDir)
            $failed++
            continue
        }
        if (Test-Path -LiteralPath $sharedDir) {
            $sources += @(Get-ChildItem -LiteralPath $sharedDir -Filter *.cs -File | Sort-Object Name)
        }
        $outExe = Join-Path $OutDir ($app + '-helper.exe')
        $watch = [System.Diagnostics.Stopwatch]::StartNew()
        $compileLog = & $csc -nologo -optimize+ -target:exe ("-out:" + $outExe) $refs ($sources | ForEach-Object { $_.FullName }) 2>&1 | Out-String
        $code = $LASTEXITCODE
        $watch.Stop()
        if ($code -ne 0 -or -not (Test-Path -LiteralPath $outExe)) {
            Write-Host ('FAIL  ' + $app + ': csc exit ' + $code)
            if ($compileLog -and $compileLog.Trim()) { Write-Host $compileLog.Trim() }
            $failed++
            continue
        }
        $kb = [math]::Round(((Get-Item -LiteralPath $outExe).Length / 1KB), 0)
        Write-Host ('{0,-5} {1,-6} {2,5:N1}s  {3} source(s), {4} KB' -f 'PASS', $app, $watch.Elapsed.TotalSeconds, $sources.Count, $kb)
        [void]$compiled.Add($app)
    }
}
finally {
    if ($owned -and (Test-Path -LiteralPath $OutDir)) {
        Remove-Item -Recurse -Force -LiteralPath $OutDir -ErrorAction SilentlyContinue
    }
}

if ($failed -gt 0) {
    Write-Host ('helper-compile: FAIL - ' + $failed + ' helper(s) failed to compile')
    exit 1
}
Write-Host ('helper-compile: PASS - ' + ($compiled -join ', ') + ' compiled by csc (not started)')
exit 0
