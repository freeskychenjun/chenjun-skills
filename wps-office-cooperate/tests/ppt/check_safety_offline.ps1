# check_safety_offline.ps1 - offline compile + reflection checks for PPT restore identity logic.
# No WPS/COM, no network, no repository writes (only a temporary exe under %TEMP%).
#
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

$Root = $PSScriptRoot
$Repo = Split-Path -Parent (Split-Path -Parent $Root)
$helper = Join-Path $Repo 'scripts\helper'
$sources = @(Get-ChildItem -LiteralPath (Join-Path $helper 'ppt') -Filter *.cs | Sort-Object Name)
$sources += @(Get-ChildItem -LiteralPath (Join-Path $helper 'shared') -Filter *.cs | Sort-Object Name)
$csc = $null
foreach ($arch in @('Framework64', 'Framework')) {
    $candidate = Join-Path $env:SystemRoot ('Microsoft.NET\' + $arch + '\v4.0.30319\csc.exe')
    if (Test-Path -LiteralPath $candidate) { $csc = $candidate; break }
}
if (-not $csc) { Write-Host 'FAIL csc.exe not found'; exit 1 }
$outExe = Join-Path $env:TEMP ('WppHelper-offline-' + [guid]::NewGuid().ToString('N') + '.exe')
$refs = @('-r:System.dll', '-r:System.Core.dll', '-r:System.Drawing.dll', '-r:System.Windows.Forms.dll', '-r:Microsoft.CSharp.dll', '/codepage:65001')
$log = & $csc -nologo -optimize+ -target:exe ('-out:' + $outExe) $refs ($sources | ForEach-Object { $_.FullName }) 2>&1 | Out-String
if (-not (Test-Path -LiteralPath $outExe)) {
    Write-Host ('FAIL compile: ' + $log)
    exit 1
}
$fails = New-Object System.Collections.ArrayList
function Check([bool]$Cond, [string]$What, [string]$Detail = '') {
    if ($Cond) { Write-Host ('  PASS  ' + $What) }
    else { Write-Host ('  FAIL  ' + $What + $(if ($Detail) { '  <- ' + $Detail } else { '' })); [void]$fails.Add($What) }
}
try {
    $asm = [Reflection.Assembly]::LoadFrom($outExe)
    $program = $asm.GetType('Program')
    $slideType = $program.GetNestedType('SlideIdentityInfo', [Reflection.BindingFlags]'NonPublic')
    $shapeType = $program.GetNestedType('SnapShapeInfo', [Reflection.BindingFlags]'NonPublic')
    $flags = [Reflection.BindingFlags]'NonPublic,Static'
    $slideMethod = $program.GetMethod('ResolveSlideMatch', $flags)
    $shapeMethod = $program.GetMethod('ResolveShapeMatch', $flags)
    if ($null -eq $slideMethod -or $null -eq $shapeMethod) { throw 'identity methods not found via reflection' }

    function New-Slide([int]$Index, [string]$Id, [string]$Key) {
        $o = [Activator]::CreateInstance($slideType, $true)
        $slideType.GetField('Index').SetValue($o, $Index)
        $slideType.GetField('Id').SetValue($o, $Id)
        $slideType.GetField('Key').SetValue($o, $Key)
        return $o
    }
    function New-SlideList($Items) {
        $listType = [System.Collections.Generic.List``1].MakeGenericType($slideType)
        $list = [Activator]::CreateInstance($listType)
        foreach ($it in @($Items)) { [void]$list.Add($it) }
        return ,$list
    }
    function Test-Slide($Snap, $All, $Live, [bool]$LiveIds) {
        $args2 = @($Snap, (New-SlideList $All), (New-SlideList $Live), $LiveIds, $null, $null, $null, $false)
        $ok = [bool]$slideMethod.Invoke($null, $args2)
        return [pscustomobject]@{ Ok = $ok; Match = $args2[4]; Code = [string]$args2[5]; Missing = [bool]$args2[7] }
    }

    $s1 = New-Slide 1 '10' 'Overview'
    $r = Test-Slide $s1 @($s1) @((New-Slide 1 '99' 'Cover'), (New-Slide 2 '10' 'Overview'), (New-Slide 3 '11' 'Conclusion')) $true
    Check ($r.Ok -and $r.Match.Index -eq 2) 'stable slide id maps to shifted page' ($r.Code)
    $r = Test-Slide $s1 @($s1) @((New-Slide 1 '99' 'Cover'), (New-Slide 2 '11' 'Conclusion')) $true
    Check ((-not $r.Ok) -and $r.Code -eq 'SLIDE_MISSING' -and $r.Missing) 'stable slide id missing is reported missing' $r.Code

    $dup1 = New-Slide 1 '' 'Same'
    $dup2 = New-Slide 2 '' 'Same'
    $r = Test-Slide $dup1 @($dup1, $dup2) @((New-Slide 1 '' 'Same'), (New-Slide 2 '' 'Same')) $false
    Check ((-not $r.Ok) -and $r.Code -eq 'AMBIGUOUS_PAGE_KEY') 'duplicate page keys without ids conflict' $r.Code

    $legacy = New-Slide 1 '' 'Overview'
    $leg2 = New-Slide 2 '' 'Conclusion'
    $r = Test-Slide $legacy @($legacy, $leg2) @((New-Slide 1 '' 'Cover'), (New-Slide 2 '' 'Overview'), (New-Slide 3 '' 'Conclusion')) $false
    Check ($r.Ok -and $r.Match.Index -eq 2) 'unique legacy page key maps without assuming index' $r.Code

    $oneSnap = New-Slide 1 '' 'Only title'
    $r = Test-Slide $oneSnap @($oneSnap) @((New-Slide 1 '' 'Only title')) $false
    Check ($r.Ok -and $r.Match.Index -eq 1) 'single-slide legacy unique page key still matches' $r.Code
    $oneOld = New-Slide 1 '' 'Old title'
    $r = Test-Slide $oneOld @($oneOld) @((New-Slide 1 '' 'New title')) $false
    Check ((-not $r.Ok) -and $r.Code -eq 'UNVERIFIED_SLIDE') 'single-slide legacy changed title cannot be proven' $r.Code

    function New-Shape([int]$Index, [string]$Id, [string]$Name, [string]$Text, [int]$Ph = 0) {
        $o = [Activator]::CreateInstance($shapeType, $true)
        $shapeType.GetField('Index').SetValue($o, $Index)
        $shapeType.GetField('Id').SetValue($o, $Id)
        $shapeType.GetField('Name').SetValue($o, $Name)
        $shapeType.GetField('Text').SetValue($o, $Text)
        $shapeType.GetField('Ph').SetValue($o, $Ph)
        return $o
    }
    function New-ShapeList($Items) {
        $listType = [System.Collections.Generic.List``1].MakeGenericType($shapeType)
        $list = [Activator]::CreateInstance($listType)
        foreach ($it in @($Items)) { [void]$list.Add($it) }
        return ,$list
    }
    function Test-Shape($Snap, $SnapShapes, $LiveShapes, [bool]$LiveIds) {
        $args2 = @($Snap, (New-ShapeList $SnapShapes), (New-ShapeList $LiveShapes), $LiveIds, $null, $null, $null, $false)
        $ok = [bool]$shapeMethod.Invoke($null, $args2)
        return [pscustomobject]@{ Ok = $ok; Match = $args2[4]; Code = [string]$args2[5]; Missing = [bool]$args2[7] }
    }

    $shId = New-Shape 1 '5' 'title' 'Overview'
    $shOtherSnap = New-Shape 2 '6' 'title' 'Body'
    $shOtherLive = New-Shape 1 '6' 'title' 'Body'
    $shIdLive = New-Shape 2 '5' 'title' 'Edited'
    $r = Test-Shape $shId @($shId, $shOtherSnap) @($shOtherLive, $shIdLive) $true
    Check ($r.Ok -and $r.Match.Id -eq '5') 'stable shape id wins over duplicate shape names' $r.Code

    $shDupA = New-Shape 1 '' 'title' 'A'
    $shDupB = New-Shape 2 '' 'title' 'B'
    $r = Test-Shape $shDupA @($shDupA, $shDupB) @((New-Shape 1 '' 'title' 'A')) $false
    Check ((-not $r.Ok) -and $r.Code -eq 'AMBIGUOUS_SHAPE_NAME') 'duplicate snapshot shape names without id conflict' $r.Code

    $shGone = New-Shape 1 '5' 'title' 'A'
    $r = Test-Shape $shGone @($shGone) @((New-Shape 1 '6' 'title' 'New')) $true
    Check ((-not $r.Ok) -and $r.Code -eq 'SHAPE_MISSING' -and $r.Missing) 'missing shape id does not fall back to a same-named new shape' $r.Code

    $shLegacy = New-Shape 1 '' 'title' 'A'
    $shLegacyBody = New-Shape 2 '' 'body' 'B'
    $r = Test-Shape $shLegacy @($shLegacy, $shLegacyBody) @((New-Shape 1 '' 'title' 'A'), (New-Shape 2 '' 'body' 'B'), (New-Shape 3 '' 'ui-temp' '')) $false
    Check ($r.Ok -and $r.Match.Name -eq 'title') 'unique legacy shape name tolerates extra live UI shape' $r.Code
}
finally {
    try { Remove-Item -LiteralPath $outExe -Force -ErrorAction SilentlyContinue } catch { }
}
if ($fails.Count -gt 0) { Write-Host ('OFFLINE SAFETY TEST FAIL (' + $fails.Count + ')'); exit 1 }
Write-Host 'OFFLINE SAFETY TEST PASS'
exit 0
