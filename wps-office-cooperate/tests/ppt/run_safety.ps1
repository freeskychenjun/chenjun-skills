# run_safety.ps1 - PPT creation / close / finish / quit / restore identity regressions.
#
# Pure ASCII on purpose (Windows PowerShell 5.1 parses a BOM-less .ps1 as ANSI).
#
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
$Ppt = Join-Path $Repo 'scripts\ppt.ps1'
$Utf8 = New-Object System.Text.UTF8Encoding($false)
if (-not $OutDir) { $OutDir = Join-Path $Root 'out-safety' }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
$fails = New-Object System.Collections.ArrayList

function Quote-Arg([string]$Value) {
    if ($null -eq $Value) { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }
    return '"' + ($Value -replace '"', '\"') + '"'
}

function Invoke-Ppt([string]$Folder, [string]$Step, [string[]]$PptArgs) {
    if (-not (Test-Path -LiteralPath $Folder)) { New-Item -ItemType Directory -Force -Path $Folder | Out-Null }
    $outFile = Join-Path $Folder ('.out-' + $Step + '.txt')
    $errFile = Join-Path $Folder ('.err-' + $Step + '.txt')
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Ppt) + $PptArgs
    $argList = @($argList | ForEach-Object { Quote-Arg $_ })
    $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -NoNewWindow -PassThru `
        -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    if (-not $proc.WaitForExit(300000)) {
        try { $proc.Kill() } catch { }
        throw ('ppt.ps1 timed out after 300 s: ' + ($PptArgs -join ' '))
    }
    $text = ''
    for ($i = 0; $i -lt 20; $i++) {
        if (Test-Path -LiteralPath $outFile) { $text = [System.IO.File]::ReadAllText($outFile, $Utf8) }
        if ($text) { break }
        Start-Sleep -Milliseconds 100
    }
    $json = $null
    try { $json = $text | ConvertFrom-Json } catch { $json = $null }
    $short = ($text -replace '\s+', ' ').Trim()
    if ($short.Length -gt 160) { $short = $short.Substring(0, 160) + '...' }
    Write-Host ('    {0,-18} [{1}] {2}' -f $Step, $proc.ExitCode, $short)
    return [pscustomobject]@{ Code = $proc.ExitCode; Text = $text; Json = $json }
}

function Get-Prop($Object, [string]$Name, $Default = $null) {
    if ($null -eq $Object) { return $Default }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop) { return $Default }
    return $prop.Value
}

function Check([bool]$Cond, [string]$What, [string]$Detail = '') {
    if ($Cond) { Write-Host ('  PASS  ' + $What) }
    else {
        Write-Host ('  FAIL  ' + $What + $(if ($Detail) { '  <- ' + $Detail } else { '' }))
        [void]$fails.Add($What)
    }
}

function Read-ShapeText([string]$Folder, [string]$Step, [string]$Deck, [int]$Slide, [string]$Shape) {
    $r = Invoke-Ppt $Folder $Step @('read', '-Doc', $Deck, '-From', [string]$Slide, '-Count', '1')
    if (-not (Get-Prop $r.Json 'ok' $false)) { return '' }
    foreach ($it in @($r.Json.result.items)) {
        if ([int]$it.i -ne $Slide) { continue }
        foreach ($sh in @($it.shapes)) {
            if ([string]$sh.name -eq $Shape) { return [string]$sh.text }
        }
    }
    return ''
}

function Close-Ignore([string]$Folder, [string]$Step, [string]$Deck) {
    if ($Deck -and (Test-Path -LiteralPath $Deck)) {
        Invoke-Ppt $Folder $Step @('close', '-Doc', $Deck, '-Discard') | Out-Null
    }
}

if (-not $SkipRun) {
    $fixtures = @(
        (Join-Path $OutDir 'safety-deck.pptx'),
        (Join-Path $OutDir 'copy-a.pptx'),
        (Join-Path $OutDir 'copy-b.pptx'),
        (Join-Path $OutDir 'copy-restore.pptx'),
        (Join-Path $OutDir 'copy-legacy.pptx'),
        (Join-Path $OutDir 'copy-prereplace.pptx'),
        (Join-Path $OutDir 'copy-shapes.pptx'),
        (Join-Path $OutDir 'created-by-flag.pptx')
    )
    foreach ($f in $fixtures) { Close-Ignore $OutDir 'stale-close' $f }
    if (Test-Path -LiteralPath $OutDir) { try { Remove-Item -LiteralPath $OutDir -Recurse -Force } catch { } }
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
    & $PythonExe (Join-Path $Root 'make_safety_deck.py') --out $OutDir | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'make_safety_deck.py failed' }

    $deck = Join-Path $OutDir 'safety-deck.pptx'
    $deckA = Join-Path $OutDir 'copy-a.pptx'
    $deckB = Join-Path $OutDir 'copy-b.pptx'
    $restoreDeck = Join-Path $OutDir 'copy-restore.pptx'
    $legacyDeck = Join-Path $OutDir 'copy-legacy.pptx'
    $prDeck = Join-Path $OutDir 'copy-prereplace.pptx'
    $shapesDeck = Join-Path $OutDir 'copy-shapes.pptx'
    foreach ($pair in @(@($deck, $deckA), @($deck, $deckB), @($deck, $restoreDeck), @($deck, $legacyDeck), @($deck, $prDeck), @($deck, $shapesDeck))) {
        Copy-Item -LiteralPath $pair[0] -Destination $pair[1] -Force
    }

    try {
        Write-Host '== A. explicit -Create only =='
        $missing = Join-Path (Join-Path $OutDir 'not-created') 'typo.pptx'
        $r = Invoke-Ppt $OutDir 'open-missing' @('open', '-Doc', $missing)
        Check (-not (Get-Prop $r.Json 'ok' $true)) 'open missing without -Create fails'
        Check ((Get-Prop (Get-Prop $r.Json 'error') 'code') -eq 'NOT_FOUND') 'error is NOT_FOUND' ([string](Get-Prop (Get-Prop $r.Json 'error') 'code'))
        Check (-not (Test-Path -LiteralPath $missing)) 'missing file was not created'
        Check (-not (Test-Path -LiteralPath (Split-Path -Parent $missing))) 'missing parent directory was not created'

        $newDeck = Join-Path $OutDir 'created-by-flag.pptx'
        $r = Invoke-Ppt $OutDir 'create-new' @('open', '-Doc', $newDeck, '-Create', '-NoHint')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'open -Create creates a new deck'
        Check ([string](Get-Prop $r.Json.result 'how') -eq 'created') 'response says how:created'
        Check (Test-Path -LiteralPath $newDeck) 'new deck file exists'
        $r = Invoke-Ppt $OutDir 'create-open-again' @('open', '-Doc', $newDeck, '-Create', '-NoHint')
        Check (-not (Get-Prop $r.Json 'ok' $true)) 'open -Create refuses an already open deck'
        $r = Invoke-Ppt $OutDir 'create-close' @('close', '-Doc', $newDeck, '-Discard')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'clean new deck closes'
        # WPS locks the newly created presentation while it is open.
        $hashBefore = (Get-FileHash -LiteralPath $newDeck -Algorithm SHA256).Hash
        $r = Invoke-Ppt $OutDir 'create-exists' @('open', '-Doc', $newDeck, '-Create', '-NoHint')
        Check (-not (Get-Prop $r.Json 'ok' $true)) 'open -Create refuses an existing file'
        Check ((Get-Prop (Get-Prop $r.Json 'error') 'code') -eq 'FILE_EXISTS') 'existing file error is FILE_EXISTS' ([string](Get-Prop (Get-Prop $r.Json 'error') 'code'))
        $hashAfter = (Get-FileHash -LiteralPath $newDeck -Algorithm SHA256).Hash
        Check ($hashAfter -eq $hashBefore) 'existing deck was not overwritten'

        Write-Host '== B. close keeps unsaved work unless -Save/-Discard =='
        $r = Invoke-Ppt $OutDir 'dirty-open' @('open', '-Doc', $deck, '-NoHint')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'fixture opened'
        $r = Invoke-Ppt $OutDir 'dirty-text' @('text', '-Doc', $deck, '-Slide', '1', '-Shape', 'title', '-Expect', 'Overview', '-Text', 'Overview edited')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'title changed in memory'
        $r = Invoke-Ppt $OutDir 'dirty-close-bare' @('close', '-Doc', $deck)
        Check (-not (Get-Prop $r.Json 'ok' $true)) 'close without choice refuses dirty deck'
        Check ((Get-Prop (Get-Prop $r.Json 'error') 'code') -eq 'UNSAVED') 'dirty close error is UNSAVED' ([string](Get-Prop (Get-Prop $r.Json 'error') 'code'))
        $still = Read-ShapeText $OutDir 'dirty-read-open' $deck 1 'title'
        Check ($still -eq 'Overview edited') 'dirty deck stayed open with its edit' $still
        $r = Invoke-Ppt $OutDir 'dirty-discard' @('close', '-Doc', $deck, '-Discard')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'close -Discard closes the dirty deck'
        $r = Invoke-Ppt $OutDir 'discard-reopen' @('open', '-Doc', $deck, '-NoHint')
        $afterDiscard = Read-ShapeText $OutDir 'discard-read' $deck 1 'title'
        Check ($afterDiscard -eq 'Overview') 'close -Discard did not save the edit' $afterDiscard
        Invoke-Ppt $OutDir 'discard-close' @('close', '-Doc', $deck, '-Discard') | Out-Null

        Write-Host '== C. finish never falls back to the active deck =='
        Invoke-Ppt $OutDir 'fin-open-a' @('open', '-Doc', $deckA, '-NoHint') | Out-Null
        Invoke-Ppt $OutDir 'fin-open-b' @('open', '-Doc', $deckB, '-NoHint') | Out-Null
        Invoke-Ppt $OutDir 'fin-mark-b' @('hint', '-Doc', $deckB, '-SlideMark', '-Quiet') | Out-Null
        Invoke-Ppt $OutDir 'fin-edit-b' @('text', '-Doc', $deckB, '-Slide', '1', '-Shape', 'title', '-Expect', 'Overview', '-Text', 'B unsaved') | Out-Null
        Invoke-Ppt $OutDir 'fin-close-a' @('close', '-Doc', $deckA, '-Discard') | Out-Null
        $r = Invoke-Ppt $OutDir 'finish-closed-a' @('finish', '-Doc', $deckA, '-Quiet')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'finish on closed deck reports normally'
        Check ((Get-Prop $r.Json.result 'skipped') -eq $true) 'finish reports skipped:true for closed -Doc'
        $bTitle = Read-ShapeText $OutDir 'fin-read-b' $deckB 1 'title'
        Check ($bTitle -eq 'B unsaved') 'active deck B text untouched by finish -Doc A' $bTitle
        $readB = Invoke-Ppt $OutDir 'fin-read-b-badge' @('read', '-Doc', $deckB, '-From', '1', '-Count', '1')
        $badgeB = $false
        if ((Get-Prop $readB.Json 'ok' $false) -eq $true) {
            foreach ($it in @($readB.Json.result.items)) { if ((Get-Prop $it 'takeoverBadge' $false) -eq $true) { $badgeB = $true } }
        }
        Check $badgeB 'active deck B badge untouched by finish -Doc A'
        Invoke-Ppt $OutDir 'fin-clear-b' @('hint', '-Doc', $deckB, '-Clear', '-Quiet') | Out-Null
        Invoke-Ppt $OutDir 'fin-close-b' @('close', '-Doc', $deckB, '-Discard') | Out-Null

        Write-Host '== D. quit refuses dirty / unowned work =='
        Invoke-Ppt $OutDir 'quit-open' @('open', '-Doc', $deckA, '-NoHint') | Out-Null
        Invoke-Ppt $OutDir 'quit-edit' @('text', '-Doc', $deckA, '-Slide', '1', '-Shape', 'title', '-Expect', 'Overview', '-Text', 'Quit dirty') | Out-Null
        $r = Invoke-Ppt $OutDir 'quit-dirty' @('quit')
        Check (-not (Get-Prop $r.Json 'ok' $true)) 'quit refuses when a deck has unsaved changes'
        Check ((Get-Prop (Get-Prop $r.Json 'error') 'code') -eq 'QUIT_REFUSED') 'quit error is QUIT_REFUSED' ([string](Get-Prop (Get-Prop $r.Json 'error') 'code'))
        $stillA = Read-ShapeText $OutDir 'quit-read' $deckA 1 'title'
        Check ($stillA -eq 'Quit dirty') 'refused quit left the deck open' $stillA
        Invoke-Ppt $OutDir 'quit-close' @('close', '-Doc', $deckA, '-Discard') | Out-Null

        Write-Host '== E. restore uses document/slide/shape identity, not page numbers =='
        Invoke-Ppt $OutDir 'rest-open' @('open', '-Doc', $restoreDeck, '-NoHint') | Out-Null
        $r = Invoke-Ppt $OutDir 'rest-snapshot' @('snapshot', '-Doc', $restoreDeck, '-Tag', 'base')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'new snapshot taken'
        Invoke-Ppt $OutDir 'rest-edit' @('text', '-Doc', $restoreDeck, '-Slide', '1', '-Shape', 'title', '-Expect', 'Overview', '-Text', 'Overview edited') | Out-Null
        $r = Invoke-Ppt $OutDir 'rest-insert' @('slide', '-Doc', $restoreDeck, '-Action', 'add', '-Preset', 'title', '-At', '1', '-Title', 'Inserted cover')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'new page inserted before the snapshot pages'
        $r = Invoke-Ppt $OutDir 'rest-restore' @('restore', '-Doc', $restoreDeck, '-Since', 'base')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'restore runs'
        Check ((Get-Prop $r.Json.result 'refused' $false) -ne $true) 'restore accepted proven identities'
        Check ([int](Get-Prop $r.Json.result 'restored' 0) -ge 1) 'restore changed the old slide at its new position' ([string](Get-Prop $r.Json.result 'restored' 0))
        $s1 = Read-ShapeText $OutDir 'rest-read-1' $restoreDeck 1 'title'
        $s2 = Read-ShapeText $OutDir 'rest-read-2' $restoreDeck 2 'title'
        $s3 = Read-ShapeText $OutDir 'rest-read-3' $restoreDeck 3 'title'
        Check ($s1 -eq 'Inserted cover') 'inserted page was not overwritten' $s1
        Check ($s2 -eq 'Overview') 'old first page restored on its current slide' $s2
        Check ($s3 -eq 'Conclusion') 'old second page untouched' $s3
        Invoke-Ppt $OutDir 'rest-close' @('close', '-Doc', $restoreDeck, '-Discard') | Out-Null

        Write-Host '== E2. restore -Shapes page numbers refer to snapshot pages after insertion =='
        Invoke-Ppt $OutDir 'sh-open' @('open', '-Doc', $shapesDeck, '-NoHint') | Out-Null
        $r = Invoke-Ppt $OutDir 'sh-snapshot' @('snapshot', '-Doc', $shapesDeck, '-Tag', 'shbase')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'shape selector snapshot taken'
        Invoke-Ppt $OutDir 'sh-edit-1' @('text', '-Doc', $shapesDeck, '-Slide', '1', '-Shape', 'title', '-Expect', 'Overview', '-Text', 'Overview edited') | Out-Null
        Invoke-Ppt $OutDir 'sh-edit-2' @('text', '-Doc', $shapesDeck, '-Slide', '2', '-Shape', 'title', '-Expect', 'Conclusion', '-Text', 'Conclusion edited') | Out-Null
        $r = Invoke-Ppt $OutDir 'sh-insert' @('slide', '-Doc', $shapesDeck, '-Action', 'add', '-Preset', 'title', '-At', '1', '-Title', 'Inserted cover')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'shape selector page inserted before snapshot pages'
        $r = Invoke-Ppt $OutDir 'sh-restore' @('restore', '-Doc', $shapesDeck, '-Since', 'shbase', '-Shapes', '2!title')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'restore -Shapes runs'
        Check ((Get-Prop $r.Json.result 'refused' $false) -ne $true) 'restore -Shapes accepted proven identities'
        Check ([int](Get-Prop $r.Json.result 'restored' 0) -eq 1) 'restore -Shapes 2!title restored only snapshot page 2' ([string](Get-Prop $r.Json.result 'restored' 0))
        $t1 = Read-ShapeText $OutDir 'sh-read-1' $shapesDeck 1 'title'
        $t2 = Read-ShapeText $OutDir 'sh-read-2' $shapesDeck 2 'title'
        $t3 = Read-ShapeText $OutDir 'sh-read-3' $shapesDeck 3 'title'
        Check ($t1 -eq 'Inserted cover') 'restore -Shapes left the inserted page untouched' $t1
        Check ($t2 -eq 'Overview edited') 'restore -Shapes did not confuse snapshot page 2 with live slide 2' $t2
        Check ($t3 -eq 'Conclusion') 'restore -Shapes restored snapshot page 2 at its current slide' $t3
        Invoke-Ppt $OutDir 'sh-close' @('close', '-Doc', $shapesDeck, '-Discard') | Out-Null

        Write-Host '== F. legacy snapshot with ambiguous duplicate page keys refuses with zero writes =='
        Invoke-Ppt $OutDir 'leg-open' @('open', '-Doc', $legacyDeck, '-NoHint') | Out-Null
        $r = Invoke-Ppt $OutDir 'leg-snapshot' @('snapshot', '-Doc', $legacyDeck, '-Tag', 'legbase')
        $basePath = [string](Get-Prop $r.Json.result 'path')
        $legacyPath = Join-Path (Split-Path -Parent $basePath) 'legacy-manual.json'
        $snapObj = [System.IO.File]::ReadAllText($basePath, $Utf8) | ConvertFrom-Json
        foreach ($propName in @('version', 'kind', 'docPath', 'docKey', 'slideIds')) {
            $p = $snapObj.PSObject.Properties[$propName]
            if ($null -ne $p) { $snapObj.PSObject.Properties.Remove($propName) }
        }
        foreach ($sl in @($snapObj.slides)) {
            foreach ($sh in @($sl)) {
                $p = $sh.PSObject.Properties['id']
                if ($null -ne $p) { $sh.PSObject.Properties.Remove('id') }
            }
        }
        [System.IO.File]::WriteAllText($legacyPath, (ConvertTo-Json -InputObject $snapObj -Depth 12 -Compress), $Utf8)
        Invoke-Ppt $OutDir 'leg-insert-dup' @('slide', '-Doc', $legacyDeck, '-Action', 'add', '-Preset', 'title', '-At', '1', '-Title', 'Overview') | Out-Null
        $r = Invoke-Ppt $OutDir 'leg-restore' @('restore', '-Doc', $legacyDeck, '-Since', $legacyPath)
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'legacy restore call returns a report'
        Check ((Get-Prop $r.Json.result 'refused' $false) -eq $true) 'ambiguous legacy restore is refused'
        Check ([int](Get-Prop $r.Json.result 'restored' 0) -eq 0) 'ambiguous restore wrote nothing' ([string](Get-Prop $r.Json.result 'restored' 0))
        Check (@(Get-Prop $r.Json.result 'conflicts' @()).Count -ge 1) 'refusal reports conflicts'
        Invoke-Ppt $OutDir 'leg-close' @('close', '-Doc', $legacyDeck, '-Discard') | Out-Null

        Write-Host '== G. prereplace restore after inserting a page =='
        Invoke-Ppt $OutDir 'pr-open' @('open', '-Doc', $prDeck, '-NoHint') | Out-Null
        $r = Invoke-Ppt $OutDir 'pr-replace' @('replace', '-Doc', $prDeck, '-Find', 'body', '-Replace', 'changed')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'replace took its prereplace snapshot'
        Invoke-Ppt $OutDir 'pr-insert' @('slide', '-Doc', $prDeck, '-Action', 'add', '-Preset', 'title', '-At', '1', '-Title', 'Inserted cover') | Out-Null
        $r = Invoke-Ppt $OutDir 'pr-restore' @('restore', '-Doc', $prDeck, '-Since', 'prereplace')
        Check ((Get-Prop $r.Json 'ok' $false) -eq $true) 'prereplace restore runs'
        Check ((Get-Prop $r.Json.result 'refused' $false) -ne $true) 'prereplace restore accepted proven identities'
        Check ([int](Get-Prop $r.Json.result 'restored' 0) -ge 1) 'prereplace restore changed old slots' ([string](Get-Prop $r.Json.result 'restored' 0))
        $p1 = Read-ShapeText $OutDir 'pr-read-1' $prDeck 1 'title'
        $pb2 = Read-ShapeText $OutDir 'pr-read-2' $prDeck 2 'body'
        $pb3 = Read-ShapeText $OutDir 'pr-read-3' $prDeck 3 'body'
        Check ($p1 -eq 'Inserted cover') 'prereplace restore left the inserted page untouched' $p1
        Check ($pb2 -eq 'Overview body') 'prereplace restore reverted old slide 1 at its new position' $pb2
        Check ($pb3 -eq 'Conclusion body') 'prereplace restore reverted old slide 2 at its new position' $pb3
        Invoke-Ppt $OutDir 'pr-close' @('close', '-Doc', $prDeck, '-Discard') | Out-Null
    }
    finally {
        foreach ($f in @($deck, $deckA, $deckB, $restoreDeck, $legacyDeck, $prDeck, $shapesDeck, (Join-Path $OutDir 'created-by-flag.pptx'))) {
            Close-Ignore $OutDir 'cleanup-close' $f
        }
    }
}

if ($fails.Count -gt 0) {
    Write-Host ('PPT SAFETY TEST FAIL (' + $fails.Count + ')')
    exit 1
}
Write-Host 'PPT SAFETY TEST PASS'
exit 0
