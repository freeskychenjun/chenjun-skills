# v1.40 PPT acceptance driver.
#
# Builds the v1.40 fixtures from scratch, runs the acceptance calls against
# scripts\ppt.ps1, saves every JSON envelope as resp-<step>.json and finally
# hands the folder to check_v140.py.
#
# What v1.40 fixed, and where it is exercised here:
#   A. shape -Fill was painted as a white block on WPS (Fill.Solid() after the
#      colour re-set it): shape-fill / read-fill / format-fill / read-fmt.
#   B. shape -Type line silently drew an ellipse: shape-line must return
#      ok:false with error.code BAD_ARGS, read-after-line proves nothing landed.
#   C. hand-placed page numbers (a 12 pt "3" text box in the footer band) were
#      reported as fontsize + pagenum majors: check-before / read-deck.
#   D. the suppression must not over-reach: slide-add appends one page without
#      a page number and check-after must report exactly one pagenum major.
#   E. a cover that carries a hand page number must still be reported:
#      check-cover.
#
# This file must stay pure ASCII (Windows PowerShell 5.1 reads it as ANSI):
# the decks are built by make_v140_deck.py and v140-meta.json is ASCII.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\ppt\run_v140.ps1
#   ... -OutDir <folder>     use another output folder
#   ... -SkipRun             only run check_v140.py over an existing folder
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

if (-not $OutDir) { $OutDir = Join-Path $Root 'out-v140' }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$DeckA  = Join-Path $OutDir 'v140-deck.pptx'
$DeckB  = Join-Path $OutDir 'v140-blank.pptx'
$DeckC  = Join-Path $OutDir 'v140-cover.pptx'

function Quote-Arg([string]$Value) {
    if ($null -eq $Value) { return '""' }
    # '#' must be quoted too: in PowerShell argument mode a token that starts
    # with '#' is an inline comment, and every colour literal starts with it.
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
    Write-Host ('    {0,-16} {1}' -f $Step, $short)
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
    foreach ($stale in @($DeckA, $DeckB, $DeckC)) {
        if (Test-Path -LiteralPath $stale) {
            Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $stale, '-Discard') | Out-Null
        }
    }

    if (Test-Path -LiteralPath $OutDir) {
        Remove-Item -LiteralPath $OutDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

    Write-Host ('building fixtures into ' + $OutDir)
    & $PythonExe (Join-Path $Root 'make_v140_deck.py') --out $OutDir | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'RESULT: FAIL  (fixture build failed)' -ForegroundColor Red
        exit 1
    }

    $pristine = Join-Path $OutDir 'v140-deck.pristine.pptx'
    Copy-Item -LiteralPath $pristine -Destination $DeckA -Force
    $M = [System.IO.File]::ReadAllText((Join-Path $OutDir 'v140-meta.json'), $Utf8) | ConvertFrom-Json
    $FillHex = [string]$M.fillHex
    $FormatHex = [string]$M.formatHex
    $FillShape = [string]$M.fillShape
    $FormatShape = [string]$M.formatShape

    try {
        # ---- deck A: the 5-page hand-numbered deck (C, D, read-back sanity)
        Invoke-Ppt $OutDir 'open-a' @('open', '-Doc', $DeckA)

        # C: the deck as built.  No fontsize issue from the 12 pt page numbers,
        # no pagenum major on the hand-numbered pages, no blocker at all.
        Invoke-Ppt $OutDir 'check-before' @('check', '-Doc', $DeckA)

        # Fixture sanity: read must see the digits as text boxes (not placeholders).
        Invoke-Ppt $OutDir 'read-deck' @('read', '-Doc', $DeckA)

        # D: append one blank page (no page number).  It must still be reported.
        Invoke-Ppt $OutDir 'slide-add' @('slide', '-Action', 'add', '-Doc', $DeckA,
            '-At', [string]$M.addedSlideAt, '-Layout', '12')
        Invoke-Ppt $OutDir 'check-after' @('check', '-Doc', $DeckA)

        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $DeckA, '-Save') | Out-Null

        # ---- deck B: fill / format-fill / line-refused probes on one blank page
        Invoke-Ppt $OutDir 'open-b' @('open', '-Doc', $DeckB)

        # A1: `shape -Fill` must really paint (v1.40 fix: Solid() before the colour).
        Invoke-Ppt $OutDir 'shape-fill' @('shape', '-Action', 'add', '-Doc', $DeckB,
            '-Slide', '1', '-Type', 'rect', '-L', '100', '-T', '100', '-W', '200', '-H', '60',
            '-Fill', $FillHex, '-Name', $FillShape)
        Invoke-Ppt $OutDir 'read-fill' @('read', '-Doc', $DeckB)

        # A2: `format -Fill` shares the same order bug and the same fix.
        Invoke-Ppt $OutDir 'shape-fmt' @('shape', '-Action', 'add', '-Doc', $DeckB,
            '-Slide', '1', '-Type', 'rect', '-L', '400', '-T', '100', '-W', '300', '-H', '80',
            '-Text', 'hi', '-Name', $FormatShape)
        Invoke-Ppt $OutDir 'format-fill' @('format', '-Doc', $DeckB,
            '-Slide', '1', '-Shape', $FormatShape, '-Fill', $FormatHex)
        Invoke-Ppt $OutDir 'read-fmt' @('read', '-Doc', $DeckB)

        # B: `-Type line` must be refused with BAD_ARGS instead of drawing an oval.
        Invoke-Ppt $OutDir 'shape-line' @('shape', '-Action', 'add', '-Doc', $DeckB,
            '-Slide', '1', '-Type', 'line', '-L', '100', '-T', '300', '-W', '400', '-H', '2')
        Invoke-Ppt $OutDir 'read-after-line' @('read', '-Doc', $DeckB)

        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $DeckB, '-Save') | Out-Null

        # ---- deck C: a cover that does carry a hand page number (E)
        Invoke-Ppt $OutDir 'open-c' @('open', '-Doc', $DeckC)
        Invoke-Ppt $OutDir 'check-cover' @('check', '-Doc', $DeckC)
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $DeckC, '-Save') | Out-Null
    } catch {
        Write-Host ('ERROR: ' + $_) -ForegroundColor Red
        $runFailed = $true
    } finally {
        # Leave no deck open and no helper daemon behind.
        foreach ($doc in @($DeckA, $DeckB, $DeckC)) {
            Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $doc, '-Save') | Out-Null
        }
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

& $PythonExe (Join-Path $Root 'check_v140.py') --dir $OutDir
$code = $LASTEXITCODE
if ($code -eq 0) {
    Write-Host 'RESULT: PASS' -ForegroundColor Green
} else {
    Write-Host 'RESULT: FAIL' -ForegroundColor Red
}
exit $code
