# v1.43 PPT acceptance driver.
#
# Builds the v1.43 fixtures from scratch, runs the acceptance calls against
# scripts\ppt.ps1, saves every JSON envelope as resp-<step>.json and finally
# hands the folder to check_v143.py.
#
# What v1.43 fixed, and where it is exercised here:
#   A. `ppt font -Font X` (the whole-deck font sweep) rewrote every run's
#      typeface without pinning the frame, so WPS re-fit each text box and
#      collapsed it (a 330 pt body box became 85.6 pt, a 60 pt cover title
#      36.3 pt).  read-before .. font .. read-after is the direct probe: every
#      l/t/w/h after the sweep must equal the value before it (+-0.5 pt).
#   B. the font sweep really ran: read-before reports the fixture face
#      (Microsoft YaHei), read-after reports the requested one (SimSun), and
#      the text of both shapes is unchanged.
#   C. v1.41 (geometry) and v1.42 (the rewrite keeps the typeface) still hold
#      together: read-after-text follows `text -Slide 2 -Shape <body>
#      -Text <one paragraph>` and must show the same geometry as read-before
#      AND the swept font.
#
# This file must stay pure ASCII (Windows PowerShell 5.1 reads it as ANSI): the
# deck and every Chinese literal (the sweep target, the replacement text) are
# read from v143-meta.json, which make_v143_deck.py writes as UTF-8.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\ppt\run_v143.ps1
#   ... -OutDir <folder>     use another output folder
#   ... -SkipRun             only run check_v143.py over an existing folder
#   ... -PythonExe <path>    python interpreter (default: python)

[CmdletBinding()]
param(
    [string]$PythonExe = 'python',
    [string]$OutDir = '',
    [switch]$SkipRun
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

$Root = $PSScriptRoot
$Repo = Split-Path -Parent (Split-Path -Parent $Root)
$Ppt  = Join-Path $Repo 'scripts\ppt.ps1'
$Woc  = Join-Path $Repo 'scripts\woc.ps1'
$Utf8 = New-Object System.Text.UTF8Encoding($false)

if (-not $OutDir) { $OutDir = Join-Path $Root 'out-v143' }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$Deck = Join-Path $OutDir 'v143-deck.pptx'

function Quote-Arg([string]$Value) {
    if ($null -eq $Value) { return '""' }
    # '#' must be quoted too: in PowerShell argument mode a token that starts
    # with '#' is an inline comment (kept for parity with run_v142.ps1).
    if ($Value -match '[\s"#]') { return '"' + ($Value -replace '"', '\"') + '"' }
    return $Value
}

function Invoke-Ppt([string]$Folder, [string]$Step, [string[]]$PptArgs) {
    if (-not (Test-Path -LiteralPath $Folder)) {
        New-Item -ItemType Directory -Path $Folder -Force | Out-Null
    }
    $outFile = Join-Path $Folder ('.out-' + $Step + '.txt')
    $errFile = Join-Path $Folder ('.err-' + $Step + '.txt')
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Ppt) + $PptArgs
    $quoted = @($argList | ForEach-Object { Quote-Arg $_ })
    $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $quoted -NoNewWindow -PassThru `
        -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    # Do not use -Wait: it also waits for the resident helper daemon (PS 5.1).
    if (-not $proc.WaitForExit(300000)) {
        try { $proc.Kill() } catch { }
        throw ('ppt.ps1 ' + $Step + ' timed out after 300s')
    }
    $text = ''
    for ($i = 0; $i -lt 20; $i++) {
        try {
            if (Test-Path -LiteralPath $outFile) {
                $text = [System.IO.File]::ReadAllText($outFile, $Utf8)
                break
            }
        } catch { }
        Start-Sleep -Milliseconds 100
    }
    [System.IO.File]::WriteAllText((Join-Path $Folder ('resp-' + $Step + '.json')), $text.Trim(), $Utf8)
    $short = $text.Trim() -replace '\s+', ' '
    if ($short.Length -gt 160) { $short = $short.Substring(0, 160) + '...' }
    Write-Host ('    {0,-18} {1}' -f $Step, $short)
}

function Invoke-Woc([string[]]$WocArgs) {
    $outFile = Join-Path $OutDir ('.woc-out-' + [guid]::NewGuid().ToString('N') + '.txt')
    $errFile = Join-Path $OutDir ('.woc-err-' + [guid]::NewGuid().ToString('N') + '.txt')
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Woc) + $WocArgs
    $quoted = @($argList | ForEach-Object { Quote-Arg $_ })
    try {
        $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $quoted -NoNewWindow -PassThru `
            -RedirectStandardOutput $outFile -RedirectStandardError $errFile
        if (-not $proc.WaitForExit(120000)) {
            try { $proc.Kill() } catch { }
            return $null
        }
        if (Test-Path -LiteralPath $outFile) {
            return [System.IO.File]::ReadAllText($outFile, $Utf8).Trim()
        }
        return $null
    } catch {
        return $null
    } finally {
        Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue
    }
}

$runFailed = $false

if (-not $SkipRun) {
    # Close a deck left open by an interrupted earlier run (best effort only).
    if (Test-Path -LiteralPath $Deck) {
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $Deck, '-Discard') | Out-Null
    }

    if (Test-Path -LiteralPath $OutDir) {
        Remove-Item -LiteralPath $OutDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

    Write-Host ('building fixtures into ' + $OutDir)
    & $PythonExe (Join-Path $Root 'make_v143_deck.py') --outdir $OutDir | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'RESULT: FAIL  (fixture build failed)' -ForegroundColor Red
        exit 1
    }

    # Work on a copy so the pristine fixture stays untouched by the run.
    $pristine = Join-Path $OutDir 'v143-deck.pristine.pptx'
    Copy-Item -LiteralPath $pristine -Destination $Deck -Force
    $M = [System.IO.File]::ReadAllText((Join-Path $OutDir 'v143-meta.json'), $Utf8) | ConvertFrom-Json
    $BodyName   = [string]$M.bodyShape
    $BodySlide  = [string]$M.bodySlide
    $FontTarget = [string]$M.fontTarget
    $TextAfter  = [string]$M.bodyTextAfter

    try {
        Invoke-Ppt $OutDir 'open' @('open', '-Doc', $Deck)

        # A + B: the baseline.  Both boxes must report the requested geometry
        # (60 / 330 pt) and the fixture face (Microsoft YaHei).
        Invoke-Ppt $OutDir 'read-before' @('read', '-Doc', $Deck,
            '-From', '1', '-Count', '2')

        # A: the whole-deck font sweep.  This is the command that used to
        # collapse every text frame it touched.
        Invoke-Ppt $OutDir 'font' @('font', '-Doc', $Deck, '-Font', $FontTarget)

        # A + B: same geometry, new face, same text.
        Invoke-Ppt $OutDir 'read-after' @('read', '-Doc', $Deck,
            '-From', '1', '-Count', '2')

        # C: replace the body text with a single paragraph.  v1.41 must keep the
        # geometry and v1.42 must keep the swept font at the same time.
        Invoke-Ppt $OutDir 'text' @('text', '-Doc', $Deck,
            '-Slide', $BodySlide, '-Shape', $BodyName, '-Text', $TextAfter)

        Invoke-Ppt $OutDir 'read-after-text' @('read', '-Doc', $Deck,
            '-From', '1', '-Count', '2')

        # No -Save: the acceptance run must not alter the fixture copy.
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $Deck, '-Discard') | Out-Null
    } catch {
        Write-Host ('ERROR: ' + $_) -ForegroundColor Red
        $runFailed = $true
    } finally {
        # Leave no deck open and no helper daemon behind.
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $Deck, '-Discard') | Out-Null
        Invoke-Woc -WocArgs @('ppt', 'serve', '-Action', 'stop') | Out-Null
    }

    if ($runFailed) {
        Write-Host 'RESULT: FAIL  (driver step failed)' -ForegroundColor Red
        exit 1
    }
} else {
    if (-not (Test-Path -LiteralPath $OutDir)) {
        Write-Host ('missing output folder ' + $OutDir) -ForegroundColor Red
        exit 1
    }
}

& $PythonExe (Join-Path $Root 'check_v143.py') --dir $OutDir
$code = $LASTEXITCODE
if ($code -eq 0) {
    Write-Host 'RESULT: PASS' -ForegroundColor Green
} else {
    Write-Host 'RESULT: FAIL' -ForegroundColor Red
}
exit $code
