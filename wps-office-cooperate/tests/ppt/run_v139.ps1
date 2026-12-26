# v1.39 PPT acceptance driver.
#
# Builds the v1.39 fixture from scratch, runs the nine acceptance calls against
# scripts\ppt.ps1, saves every JSON envelope as resp-<step>.json and finally
# hands the folder to check_v139.py.
#
# This file must stay pure ASCII (Windows PowerShell 5.1 reads it as ANSI):
# all Chinese payloads live in v139-strings.json, written by make_v139_deck.py
# and loaded here as UTF-8.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\ppt\run_v139.ps1
#   ... -OutDir <folder>     use another output folder
#   ... -SkipRun             only run check_v139.py over an existing folder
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

if (-not $OutDir) { $OutDir = Join-Path $Root 'out-v139' }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$Deck = Join-Path $OutDir 'v139-deck.pptx'

function Quote-Arg([string]$Value) {
    if ($null -eq $Value) { return '""' }
    if ($Value -match '[\s"]') { return '"' + ($Value -replace '"', '\"') + '"' }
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
    if (Test-Path -LiteralPath $Deck) {
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $Deck, '-Discard') | Out-Null
    }

    if (Test-Path -LiteralPath $OutDir) {
        Remove-Item -LiteralPath $OutDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

    Write-Host ('building fixture into ' + $OutDir)
    & $PythonExe (Join-Path $Root 'make_v139_deck.py') --out $OutDir | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'RESULT: FAIL  (fixture build failed)' -ForegroundColor Red
        exit 1
    }

    $pristine = Join-Path $OutDir 'v139-deck.pristine.pptx'
    Copy-Item -LiteralPath $pristine -Destination $Deck -Force
    $stringsPath = Join-Path $OutDir 'v139-strings.json'
    $S = [System.IO.File]::ReadAllText($stringsPath, $Utf8) | ConvertFrom-Json
    $WidePng = Join-Path $OutDir 'v139-wide.png'

    try {
        # Slide 1 is the decorative-heavy page, slide 2 the body page, slide 3
        # the blank page with no notes body placeholder, slide 4 the photo page.
        Invoke-Ppt $OutDir 'open' @('open', '-Doc', $Deck)

        # A1-A3: textbox defaults, overflow estimate, font override.
        Invoke-Ppt $OutDir 'textbox-default' @('textbox', '-Doc', $Deck, '-Slide', '2',
            '-Text', $S.textShort, '-L', '48', '-T', '400', '-W', '300', '-H', '60')
        Invoke-Ppt $OutDir 'textbox-overflow' @('textbox', '-Doc', $Deck, '-Slide', '2',
            '-Text', $S.textLong, '-L', '48', '-T', '400', '-W', '300', '-H', '24')
        Invoke-Ppt $OutDir 'textbox-font' @('textbox', '-Doc', $Deck, '-Slide', '2',
            '-Text', $S.textShort, '-L', '400', '-T', '400', '-W', '300', '-H', '60',
            '-Font', $S.overrideFont)

        # A4: notes on the blank-layout slide must fall back to a textbox.
        Invoke-Ppt $OutDir 'notes-write' @('notes', '-Doc', $Deck, '-Slide', '3',
            '-Text', $S.notesText)
        Invoke-Ppt $OutDir 'notes-rerun' @('notes', '-Doc', $Deck, '-Slide', '3',
            '-Text', $S.notesText)
        Invoke-Ppt $OutDir 'notes-read' @('notes', '-Doc', $Deck, '-Slide', '3')
        Invoke-Ppt $OutDir 'notes-clear' @('notes', '-Doc', $Deck, '-Slide', '3', '-Clear')
        Invoke-Ppt $OutDir 'notes-cover' @('notes', '-Doc', $Deck, '-Slide', '1',
            '-Text', $S.notesCoverText)

        # A5: observed theme detection on the decorative-heavy deck.
        Invoke-Ppt $OutDir 'theme-detect' @('theme', '-Doc', $Deck, '-Detect')
        Invoke-Ppt $OutDir 'theme-plain' @('theme', '-Doc', $Deck)

        # A8: decorative out-of-frame shapes are info, content bleed is a blocker.
        Invoke-Ppt $OutDir 'check-decor' @('check', '-Doc', $Deck,
            '-Rules', 'outframe,decor-outframe')
        Invoke-Ppt $OutDir 'check-strict' @('check', '-Doc', $Deck,
            '-Rules', 'outframe,decor-outframe', '-Strict')

        # A9: supersampled render, then the plain render.
        Invoke-Ppt $OutDir 'render-super' @('render', '-Doc', $Deck,
            '-Out', (Join-Path $OutDir 'render-super'), '-From', '2', '-To', '2', '-Width', '1200')
        Invoke-Ppt $OutDir 'render-nosuper' @('render', '-Doc', $Deck,
            '-Out', (Join-Path $OutDir 'render-nosuper'), '-From', '2', '-To', '2',
            '-Width', '1200', '-NoSupersample')

        # A6: crop a 1728x985 photo to exactly 580x540 at the page edge.
        Invoke-Ppt $OutDir 'crop' @('crop', '-Doc', $Deck, '-Slide', '4',
            '-Path', $WidePng, '-L', '380', '-T', '0', '-W', '580', '-H', '540')

        # A7: a slide inserted at the front must be reported as an index shift,
        # not as changes on every later page.
        Invoke-Ppt $OutDir 'snapshot' @('snapshot', '-Doc', $Deck, '-Tag', 'before')
        Invoke-Ppt $OutDir 'slide-add' @('slide', '-Action', 'add', '-Doc', $Deck,
            '-At', '1', '-Layout', '12')
        Invoke-Ppt $OutDir 'diff' @('diff', '-Doc', $Deck, '-Since', 'before')
    } catch {
        Write-Host ('ERROR: ' + $_) -ForegroundColor Red
        $runFailed = $true
    } finally {
        # Leave no deck open and no helper daemon behind.
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $Deck, '-Save') | Out-Null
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

& $PythonExe (Join-Path $Root 'check_v139.py') --dir $OutDir
$code = $LASTEXITCODE
if ($code -eq 0) {
    Write-Host 'RESULT: PASS' -ForegroundColor Green
} else {
    Write-Host 'RESULT: FAIL' -ForegroundColor Red
}
exit $code
