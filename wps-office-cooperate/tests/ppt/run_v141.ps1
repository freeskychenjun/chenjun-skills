# v1.41 PPT acceptance driver.
#
# Builds the v1.41 fixtures from scratch, runs the acceptance calls against
# scripts\ppt.ps1, saves every JSON envelope as resp-<step>.json and finally
# hands the folder to check_v141.py.
#
# What v1.41 fixed, and where it is exercised here:
#   A. textbox / format / text no longer let WPS shrink the frame to the text:
#      textbox-multi / textbox-single / read-boxes / format-one /
#      read-after-format (h must come back as the requested 48 / 330 pt).
#   B. a \\n in a text write is a real paragraph break now (it used to be
#      collapsed to a space): textbox-multi (three lines) and
#      text-items-good / read-after-text (two lines through text -Items),
#      plus fits/needHeight on the textbox result.
#   C. a failing text -Items names the item and the slide and says nothing was
#      changed: text-items-bad (+ read-after-bad proves the good item did not
#      land either), and format's readBack now carries fontFarEast and h.
#
# This file must stay pure ASCII (Windows PowerShell 5.1 reads it as ANSI):
# the deck and the Chinese literals are built by make_v141_deck.py, and the
# multi-line -Text value is the literal backslash-n string from the meta file.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\ppt\run_v141.ps1
#   ... -OutDir <folder>     use another output folder
#   ... -SkipRun             only run check_v141.py over an existing folder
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

if (-not $OutDir) { $OutDir = Join-Path $Root 'out-v141' }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$DeckA = Join-Path $OutDir 'v141-deck.pptx'

function Quote-Arg([string]$Value) {
    if ($null -eq $Value) { return '""' }
    # '#' must be quoted too: in PowerShell argument mode a token that starts
    # with '#' is an inline comment (kept for parity with run_v140.ps1).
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
    if (Test-Path -LiteralPath $DeckA) {
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $DeckA, '-Discard') | Out-Null
    }

    if (Test-Path -LiteralPath $OutDir) {
        Remove-Item -LiteralPath $OutDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

    Write-Host ('building fixtures into ' + $OutDir)
    & $PythonExe (Join-Path $Root 'make_v141_deck.py') --out $OutDir | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'RESULT: FAIL  (fixture build failed)' -ForegroundColor Red
        exit 1
    }

    $pristine = Join-Path $OutDir 'v141-deck.pristine.pptx'
    Copy-Item -LiteralPath $pristine -Destination $DeckA -Force
    $M = [System.IO.File]::ReadAllText((Join-Path $OutDir 'v141-meta.json'), $Utf8) | ConvertFrom-Json
    $BoxName      = [string]$M.boxName
    $OneName      = [string]$M.oneName
    $FontName     = [string]$M.font
    $MultiText    = [string]$M.multiTextEscaped
    $SingleText   = [string]$M.singleText
    $FormatShape  = [string]$M.formatShape
    $FormatSlide  = [string]$M.formatSlide
    $FormatSize   = [string]$M.formatSize
    $TextItems    = Join-Path $OutDir 'v141-text-items.json'
    $BadItems     = Join-Path $OutDir 'v141-bad-items.json'

    try {
        Invoke-Ppt $OutDir 'open-a' @('open', '-Doc', $DeckA)

        # A + B: a 700x48 pt box holding three paragraph-mark separated lines.
        # The text arrives as a literal backslash-n string, exactly like a
        # caller writing -Text "line1\nline2\nline3".
        Invoke-Ppt $OutDir 'textbox-multi' @('textbox', '-Doc', $DeckA, '-Slide', '1',
            '-Text', $MultiText, '-Name', $BoxName,
            '-L', '120', '-T', '380', '-W', '700', '-H', '48',
            '-Size', '18', '-Font', $FontName)

        # Same box, one line: the needHeight comparison must show three lines
        # are estimated as three lines, not as one.
        Invoke-Ppt $OutDir 'textbox-single' @('textbox', '-Doc', $DeckA, '-Slide', '1',
            '-Text', $SingleText, '-Name', $OneName,
            '-L', '120', '-T', '450', '-W', '700', '-H', '48',
            '-Size', '18', '-Font', $FontName)

        # A: read-back geometry (h == 48) and the real paragraph breaks.
        Invoke-Ppt $OutDir 'read-boxes' @('read', '-Doc', $DeckA)

        # A: a font change on the 600x330 pt body1 box must not collapse it,
        # and readBack must now answer fontFarEast + h in one round trip.
        Invoke-Ppt $OutDir 'format-one' @('format', '-Doc', $DeckA,
            '-Slide', $FormatSlide, '-Shape', $FormatShape,
            '-Font', $FontName, '-Size', $FormatSize)
        Invoke-Ppt $OutDir 'read-after-format' @('read', '-Doc', $DeckA)

        # B: two lines through text -Items (deck slide 2, shape body2).
        Invoke-Ppt $OutDir 'text-items-good' @('text', '-Doc', $DeckA, '-Items', $TextItems)
        Invoke-Ppt $OutDir 'read-after-text' @('read', '-Doc', $DeckA)

        # C: a good item followed by a missing shape -> BAD_ARGS naming
        # "item 2 of 2 (slide 5)" and no write at all.
        Invoke-Ppt $OutDir 'text-items-bad' @('text', '-Doc', $DeckA, '-Items', $BadItems)
        Invoke-Ppt $OutDir 'read-after-bad' @('read', '-Doc', $DeckA)

        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $DeckA, '-Save') | Out-Null
    } catch {
        Write-Host ('ERROR: ' + $_) -ForegroundColor Red
        $runFailed = $true
    } finally {
        # Leave no deck open and no helper daemon behind.
        Invoke-Woc -WocArgs @('ppt', 'close', '-Doc', $DeckA, '-Save') | Out-Null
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

& $PythonExe (Join-Path $Root 'check_v141.py') --dir $OutDir
$code = $LASTEXITCODE
if ($code -eq 0) {
    Write-Host 'RESULT: PASS' -ForegroundColor Green
} else {
    Write-Host 'RESULT: FAIL' -ForegroundColor Red
}
exit $code
