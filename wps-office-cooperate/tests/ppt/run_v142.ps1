# v1.42 PPT acceptance driver.
#
# Builds the v1.42 fixtures from scratch, runs the acceptance calls against
# scripts\ppt.ps1, saves every JSON envelope as resp-<step>.json and finally
# hands the folder to check_v142.py.
#
# What v1.42 adds, and where it is exercised here:
#   A. ppt read returns textColor (#RRGGBB or null) and bold (true / false /
#      null when the runs disagree): read-before (title) and read-before-body
#      (body paragraph, bold false).
#   B. ppt text keeps the shape's typeface, size, bold and colour across the
#      rewrite instead of resetting the font to SimSun: read-before-body is
#      taken immediately before text and read-after immediately after, so
#      check_v142.py can compare the five style fields.
#   C. ppt image -Fit cover|contain works with -W/-H, and any other value is
#      BAD_ARGS: fit-cover fills 480x540, fit-contain centres a 300x171
#      picture in 300x300, fit-bad must fail with the "cover or contain"
#      message.
#
# This file must stay pure ASCII (Windows PowerShell 5.1 reads it as ANSI):
# the deck and every Chinese literal are built by make_v142_deck.py.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\ppt\run_v142.ps1
#   ... -OutDir <folder>     use another output folder
#   ... -SkipRun             only run check_v142.py over an existing folder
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

if (-not $OutDir) { $OutDir = Join-Path $Root 'out-v142' }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$Deck   = Join-Path $OutDir 'v142-deck.pptx'
$Wide   = Join-Path $OutDir 'v142-wide.png'

function Quote-Arg([string]$Value) {
    if ($null -eq $Value) { return '""' }
    # '#' must be quoted too: in PowerShell argument mode a token that starts
    # with '#' is an inline comment (kept for parity with run_v141.ps1).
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
    & $PythonExe (Join-Path $Root 'make_v142_deck.py') --out $OutDir | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'RESULT: FAIL  (fixture build failed)' -ForegroundColor Red
        exit 1
    }

    $pristine = Join-Path $OutDir 'v142-deck.pristine.pptx'
    Copy-Item -LiteralPath $pristine -Destination $Deck -Force
    $M = [System.IO.File]::ReadAllText((Join-Path $OutDir 'v142-meta.json'), $Utf8) | ConvertFrom-Json
    $BodyName  = [string]$M.bodyShape
    $BodySlide = [string]$M.bodySlide

    try {
        Invoke-Ppt $OutDir 'open' @('open', '-Doc', $Deck)

        # A: read-side fields on the title page.  The title shape is built with
        # explicit latin Arial + east-asian Microsoft YaHei, bold and #053B58.
        Invoke-Ppt $OutDir 'read-before' @('read', '-Doc', $Deck,
            '-From', '1', '-Count', '1')

        # B: baseline read of the shape the rewrite will touch.  This step is
        # not in the bare acceptance list, but without it there is no "before"
        # to compare font/size/bold/color against.
        Invoke-Ppt $OutDir 'read-before-body' @('read', '-Doc', $Deck,
            '-From', $BodySlide, '-Count', '1')

        # B: replace the body text; the style must survive.
        Invoke-Ppt $OutDir 'text' @('text', '-Doc', $Deck,
            '-Slide', $BodySlide, '-Shape', $BodyName,
            '-Text', 'alpha beta gamma')

        # B: the same shape must still report SimSun / 18 / #333333 / not bold.
        Invoke-Ppt $OutDir 'read-after' @('read', '-Doc', $Deck,
            '-From', $BodySlide, '-Count', '1')

        # C: cover pre-crops the 1728x985 photo to the 480x540 box aspect.
        Invoke-Ppt $OutDir 'fit-cover' @('image', '-Doc', $Deck,
            '-Slide', '3', '-Path', $Wide,
            '-L', '480', '-T', '0', '-W', '480', '-H', '540', '-Fit', 'cover')

        # C: contain shrinks to 300x171 and centres it in the 300x300 box.
        Invoke-Ppt $OutDir 'fit-contain' @('image', '-Doc', $Deck,
            '-Slide', '3', '-Path', $Wide,
            '-L', '10', '-T', '10', '-W', '300', '-H', '300', '-Fit', 'contain')

        # C: any other fit mode must fail with BAD_ARGS mentioning the two
        # allowed values.  The response is saved like the others; its envelope
        # is ok:false, so check_v142.py reads it specially.
        Invoke-Ppt $OutDir 'fit-bad' @('image', '-Doc', $Deck,
            '-Slide', '3', '-Path', $Wide,
            '-W', '300', '-H', '300', '-Fit', 'stretch')

        # C: both inserted pictures must be listed on slide 3 with the geometry
        # the two image commands reported.
        Invoke-Ppt $OutDir 'read-images' @('read', '-Doc', $Deck,
            '-From', '3', '-Count', '1')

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

& $PythonExe (Join-Path $Root 'check_v142.py') --dir $OutDir
$code = $LASTEXITCODE
if ($code -eq 0) {
    Write-Host 'RESULT: PASS' -ForegroundColor Green
} else {
    Write-Host 'RESULT: FAIL' -ForegroundColor Red
}
exit $code
