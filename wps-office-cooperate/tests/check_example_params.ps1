# check_example_params.ps1 - offline parameter checks for the three app wrappers.
#
# Layer 1 (static): parse word.ps1 / excel.ps1 / ppt.ps1 with the PowerShell parser to read the
#   declared parameters and ValidateSet command names, then walk the shipped markdown command
#   examples (fenced blocks and inline invocations). Any command or -Parameter name that is not
#   declared is reported.
# Layer 2 (mock request capture): copy the wrappers to a temp folder with a small shim inserted
#   after the common dot-source. The shim replaces the helper compile + daemon/one-shot transport
#   so the real request-building and scripts\param-check.ps1 run, while the JSON that would be
#   sent to the helper is written to a temp file. Each representative example is checked for the
#   expected request fields and for "WARN ignored parameter" (bound but not forwarded).
#
# Nothing here starts WpsHelper/EtHelper/WppHelper, touches WPS/COM, writes LOCALAPPDATA, or
# reads a user document. Temp files live under %TEMP% and are removed.
# Pure ASCII (Windows PowerShell 5.1 parses BOM-less .ps1 as ANSI).
#
[CmdletBinding()]
param(
    [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$script:Root = $Root
$script:Apps = @('word', 'excel', 'ppt')
$script:Problems = New-Object System.Collections.ArrayList
$script:ExampleCount = 0
$script:ParamUseCount = 0
$script:DynamicCount = 0

# ---------------------------------------------------------------- wrappers (AST)

function Get-WrapperInfo {
    param([string]$Path)
    $tokens = $null
    $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errors)
    if ($errors -and $errors.Count -gt 0) { throw ('cannot parse ' + $Path + ': ' + $errors[0].Message) }
    if ($null -eq $ast.ParamBlock) { throw ('no param block in ' + $Path) }
    $params = @{}
    $commands = @{}
    foreach ($p in $ast.ParamBlock.Parameters) {
        $name = $p.Name.VariablePath.UserPath
        $params[$name.ToLowerInvariant()] = $name
        if ($name -ieq 'Command') {
            foreach ($attr in $p.Attributes) {
                if ($attr -is [System.Management.Automation.Language.AttributeAst] -and $attr.TypeName.Name -match 'ValidateSet') {
                    foreach ($arg in $attr.PositionalArguments) {
                        if ($arg -is [System.Management.Automation.Language.StringConstantExpressionAst]) {
                            $commands[$arg.Value.ToLowerInvariant()] = $arg.Value
                        }
                    }
                }
            }
        }
    }
    if ($commands.Count -eq 0) { throw ('no ValidateSet commands on $Command in ' + $Path) }
    return @{ Params = $params; Commands = $commands }
}

$script:WrapperInfo = @{}
foreach ($app in $script:Apps) {
    $path = Join-Path $Root ('scripts\' + $app + '.ps1')
    if (-not (Test-Path -LiteralPath $path)) { throw ('missing wrapper: ' + $path) }
    $script:WrapperInfo[$app] = Get-WrapperInfo -Path $path
}

# ---------------------------------------------------------------- markdown examples

function Test-Placeholder {
    param([string]$Text)
    if (-not $Text) { return $true }
    if ($Text -match '[<>\[\]\|\{\}]') { return $true }
    if ($Text -eq '...') { return $true }
    return $false
}

function Get-ShellTokens {
    param([string]$Line)
    $tokens = New-Object System.Collections.ArrayList
    $BT = [char]96
    $DQ = [char]34
    $SQ = [char]39
    $HASH = [char]35
    $PIPE = [char]124
    $SEMI = [char]59
    $n = $Line.Length
    $i = 0
    while ($i -lt $n) {
        $c = $Line[$i]
        if ([char]::IsWhiteSpace($c)) { $i++; continue }
        if ($c -eq $HASH) { break }
        if ($c -eq $DQ -or $c -eq $SQ) {
            $q = $c
            $i++
            $sb = New-Object System.Text.StringBuilder
            while ($i -lt $n) {
                $ch = $Line[$i]
                if ($q -eq $DQ -and $ch -eq $BT -and ($i + 1) -lt $n) {
                    [void]$sb.Append($Line[$i + 1])
                    $i += 2
                    continue
                }
                if ($ch -eq $q) {
                    if ($q -eq $SQ -and ($i + 1) -lt $n -and $Line[$i + 1] -eq $SQ) {
                        [void]$sb.Append($SQ)
                        $i += 2
                        continue
                    }
                    $i++
                    break
                }
                [void]$sb.Append($ch)
                $i++
            }
            [void]$tokens.Add([pscustomobject]@{ Value = [string]$sb.ToString(); Quoted = $true })
            continue
        }
        $sb = New-Object System.Text.StringBuilder
        $stop = $false
        while ($i -lt $n) {
            $ch = $Line[$i]
            if ([char]::IsWhiteSpace($ch)) { break }
            if ($ch -eq $HASH -and $sb.Length -eq 0) { $stop = $true; break }
            if ($ch -eq $PIPE -or $ch -eq $SEMI) { $stop = $true; break }
            [void]$sb.Append($ch)
            $i++
        }
        if ($sb.Length -gt 0) {
            [void]$tokens.Add([pscustomobject]@{ Value = [string]$sb.ToString(); Quoted = $false })
        }
        if ($stop) { break }
        if ($i -lt $n -and [char]::IsWhiteSpace($Line[$i])) { $i++ }
    }
    return ,$tokens
}

function Analyze-CommandTokens {
    param($Tokens, [string]$Source)
    if ($null -eq $Tokens -or $Tokens.Count -lt 2) { return }

    $app = $null
    $cmdIndex = -1
    for ($i = 0; $i -lt $Tokens.Count; $i++) {
        $val = [string]$Tokens[$i].Value
        $base = (($val -replace '^.*[\\/]', '') -replace '^&$', '').ToLowerInvariant()
        if ($base -eq 'woc.ps1' -or $base -eq 'office.ps1') {
            if (($i + 2) -ge $Tokens.Count) { return }
            $a = ([string]$Tokens[$i + 1].Value).ToLowerInvariant()
            $c = [string]$Tokens[$i + 2].Value
            if ($script:Apps -notcontains $a) { return }
            if ((Test-Placeholder $a) -or (Test-Placeholder $c)) { return }
            $app = $a
            $cmdIndex = $i + 2
            break
        }
        if ($base -eq 'word.ps1' -or $base -eq 'excel.ps1' -or $base -eq 'ppt.ps1') {
            if (($i + 1) -ge $Tokens.Count) { return }
            $c = [string]$Tokens[$i + 1].Value
            if ($c.StartsWith('-') -or (Test-Placeholder $c)) { return }
            $app = $base.Substring(0, $base.Length - 4)
            $cmdIndex = $i + 1
            break
        }
        if ($i -eq 0 -and ($script:Apps -contains $val.ToLowerInvariant())) {
            $a = $val.ToLowerInvariant()
            $c = [string]$Tokens[1].Value
            if ($c.StartsWith('-') -or (Test-Placeholder $c)) { return }
            if ($script:WrapperInfo[$a].Commands.ContainsKey($c.ToLowerInvariant())) {
                $app = $a
                $cmdIndex = 1
                break
            }
        }
    }
    if ($null -eq $app) { return }

    $info = $script:WrapperInfo[$app]
    $cmd = [string]$Tokens[$cmdIndex].Value
    # Real commands are lowercase ASCII; skip directory-listing/prose lines in code blocks.
    if ($cmd -cnotmatch '^[a-z][a-z0-9]*$') { return }
    if (-not $info.Commands.ContainsKey($cmd.ToLowerInvariant())) {
        [void]$script:Problems.Add($Source + ': unknown command "' + $cmd + '" for ' + $app)
        return
    }
    $script:ExampleCount++
    for ($j = $cmdIndex + 1; $j -lt $Tokens.Count; $j++) {
        if ($Tokens[$j].Quoted) { continue }
        $t = [string]$Tokens[$j].Value
        if ($t -match '^-([A-Za-z][A-Za-z0-9]*)(?::|$)') {
            $name = $Matches[1]
            if (-not $info.Params.ContainsKey($name.ToLowerInvariant())) {
                [void]$script:Problems.Add($Source + ': unknown parameter -' + $name + ' for ' + $app + ' ' + $cmd)
            }
            else {
                $script:ParamUseCount++
            }
        }
    }
}

function Get-ShippedDocs {
    $list = New-Object System.Collections.ArrayList
    foreach ($rel in @('SKILL.md', 'README.md')) {
        $p = Join-Path $script:Root $rel
        if (Test-Path -LiteralPath $p) { [void]$list.Add((Get-Item -LiteralPath $p)) }
    }
    $refDir = Join-Path $script:Root 'reference'
    if (Test-Path -LiteralPath $refDir) {
        foreach ($f in @(Get-ChildItem -LiteralPath $refDir -Filter *.md -File -Recurse | Sort-Object FullName)) {
            [void]$list.Add($f)
        }
    }
    return ,$list
}

$docs = Get-ShippedDocs
foreach ($doc in $docs) {
    $relDoc = $doc.FullName.Substring($script:Root.Length).TrimStart('\')
    $text = [System.IO.File]::ReadAllText($doc.FullName, [System.Text.Encoding]::UTF8)
    $lines = [regex]::Split($text, '\r?\n')
    $inFence = $false
    $outsideLines = New-Object System.Collections.ArrayList
    $codeLines = New-Object System.Collections.ArrayList
    for ($li = 0; $li -lt $lines.Count; $li++) {
        $line = $lines[$li]
        if ($line.TrimStart().StartsWith('```')) {
            $inFence = -not $inFence
            continue
        }
        if ($inFence) {
            [void]$codeLines.Add([pscustomobject]@{ Line = $li + 1; Text = $line })
        }
        else {
            [void]$outsideLines.Add([pscustomobject]@{ Line = $li + 1; Text = $line })
        }
    }

    # Fenced code: join PowerShell backtick continuations, then analyze each command line.
    $buf = ''
    $bufLine = 0
    foreach ($item in $codeLines) {
        if ($buf) {
            $buf = $buf + ' ' + $item.Text.Trim()
        }
        else {
            $buf = $item.Text
            $bufLine = $item.Line
        }
        if ($buf.TrimEnd().EndsWith('`')) {
            $buf = $buf.TrimEnd()
            $buf = $buf.Substring(0, $buf.Length - 1)
            continue
        }
        $tokens = Get-ShellTokens -Line $buf
        Analyze-CommandTokens -Tokens $tokens -Source ($relDoc + ':' + $bufLine)
        $buf = ''
    }
    if ($buf) {
        $tokens = Get-ShellTokens -Line $buf
        Analyze-CommandTokens -Tokens $tokens -Source ($relDoc + ':' + $bufLine)
    }

    # Inline code spans outside fences: only full invocations are picked up by Analyze-CommandTokens.
    $rx = [regex]'`([^`\r\n]+)`'
    foreach ($item in $outsideLines) {
        foreach ($m in $rx.Matches($item.Text)) {
            $tokens = Get-ShellTokens -Line $m.Groups[1].Value
            Analyze-CommandTokens -Tokens $tokens -Source ($relDoc + ':' + $item.Line)
        }
    }
}

# ---------------------------------------------------------------- dynamic request capture

function Get-JsonValue {
    param($Object, [string]$Path)
    $cur = $Object
    foreach ($part in ($Path -split '\.')) {
        $name = $part
        $idx = -1
        if ($part -match '^(.*)\[(\d+)\]$') {
            $name = $Matches[1]
            $idx = [int]$Matches[2]
        }
        if ($name) {
            if ($null -eq $cur) { return $null }
            if ($cur -is [System.Collections.IDictionary]) {
                if (-not $cur.Contains($name)) { return $null }
                $cur = $cur[$name]
            }
            else {
                $prop = $cur.PSObject.Properties[$name]
                if ($null -eq $prop) { return $null }
                $cur = $prop.Value
            }
        }
        if ($idx -ge 0) {
            if ($null -eq $cur) { return $null }
            $arr = @($cur)
            if ($idx -ge $arr.Count) { return $null }
            $cur = $arr[$idx]
        }
    }
    return $cur
}

function Test-ValueMatch {
    param($Actual, [string]$Expected)
    if ($null -eq $Actual) { return $false }
    if ($Actual -is [bool]) { return ([string]$Actual -ieq $Expected) }
    if ($Actual -is [ValueType] -and $Expected -match '^-?[0-9]+(\.[0-9]+)?$') {
        $num = 0.0
        if ([double]::TryParse($Expected, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$num)) {
            return ([double]$Actual -eq $num)
        }
    }
    return ([string]$Actual -ieq $Expected)
}

function Test-CaptureResult {
    param($Case, $Result)
    if ($null -eq $Result) { return @{ Ok = $false; Detail = 'missing runner result' } }
    $errText = [string]$Result.error
    if ([int]$Result.code -ne 0) {
        return @{ Ok = $false; Detail = ('exit ' + $Result.code + '; error=' + ($errText.Trim() -replace '\s+', ' ')) }
    }
    $raw = [string]$Result.request
    if (-not $raw) {
        return @{ Ok = $false; Detail = 'wrapper did not reach the mock transport (no captured request)' }
    }
    try { $obj = $raw | ConvertFrom-Json }
    catch { return @{ Ok = $false; Detail = ('captured request is not valid JSON: ' + $raw) } }
    $bad = New-Object System.Collections.ArrayList
    foreach ($key in @($Case.Expect.Keys)) {
        $actual = Get-JsonValue -Object $obj -Path $key
        if (-not (Test-ValueMatch -Actual $actual -Expected ([string]$Case.Expect[$key]))) {
            [void]$bad.Add($key + ' expected "' + $Case.Expect[$key] + '", got "' + $actual + '"')
        }
    }
    if ($bad.Count -gt 0) {
        return @{ Ok = $false; Detail = ('request field mismatch: ' + ($bad -join '; ') + '; request=' + $raw) }
    }
    return @{ Ok = $true; Detail = $raw }
}

function Invoke-DynamicCases {
    $scriptsDir = Join-Path $script:Root 'scripts'
    $commonPath = Join-Path $scriptsDir 'woc-app-common.ps1'
    if (-not (Test-Path -LiteralPath $commonPath)) { throw ('missing ' + $commonPath) }
    $escapedCommon = $commonPath.Replace("'", "''")
    $anchor = '. "$PSScriptRoot\woc-app-common.ps1"'
    $shim = @'
. '__COMMON__'
# --- test shim inserted by tests/check_example_params.ps1 ---
function Initialize-WocHelper { param($App, $ScriptRoot, $ExeName, $Subdir, $Refs) return (Join-Path $env:TEMP 'woc-mock-helper.exe') }
function Start-Daemon { param([string]$exePath2) return $false }
function Invoke-WocDaemonFirst {
    param([string]$Command, [string]$Json, [int]$TimeoutSec = 180, [string]$ExePath = '')
    $cap = $env:WOC_TEST_CAPTURE
    if ($cap) { [System.IO.File]::WriteAllText($cap, $Json, (New-Object System.Text.UTF8Encoding($false))) }
    [Console]::Out.Write('{"ok":true}')
    return '{"ok":true}'
}
function Invoke-WocOneShot {
    param([string]$App, [string]$Command, [string]$ExePath, [string]$Json, [int]$TimeoutSec)
    $cap = $env:WOC_TEST_CAPTURE
    if ($cap) { [System.IO.File]::WriteAllText($cap, $Json, (New-Object System.Text.UTF8Encoding($false))) }
    [Console]::Out.Write('{"ok":true}')
    return '{"ok":true}'
}
'@
    $shim = $shim.Replace('__COMMON__', $escapedCommon)

    $harness = Join-Path $env:TEMP ('woc-param-harness-' + [guid]::NewGuid().ToString('N'))
    $failures = New-Object System.Collections.ArrayList
    try {
        New-Item -ItemType Directory -Force -Path $harness | Out-Null
        foreach ($app in $script:Apps) {
            $srcPath = Join-Path $scriptsDir ($app + '.ps1')
            $src = [System.IO.File]::ReadAllText($srcPath, [System.Text.Encoding]::UTF8)
            if (-not $src.Contains($anchor)) { throw ('wrapper anchor not found in ' + $srcPath) }
            [System.IO.File]::WriteAllText((Join-Path $harness ($app + '.ps1')), $src.Replace($anchor, $shim), (New-Object System.Text.UTF8Encoding($false)))
        }
        Copy-Item -LiteralPath (Join-Path $scriptsDir 'param-check.ps1') -Destination (Join-Path $harness 'param-check.ps1') -Force
        $itemsFile = Join-Path $harness 'slide-items.json'
        [System.IO.File]::WriteAllText($itemsFile, '{"items":[{"head":"h"}]}', (New-Object System.Text.UTF8Encoding($false)))

        $cases = @(
            [pscustomobject]@{
                Name = 'word read'
                App = 'word'
                Args = @('read', '-Doc', 'X.docx', '-From', '2', '-Count', '5', '-SkipTableCells', '-Only', 'alpha')
                Expect = @{ cmd = 'read'; 'from' = '2'; count = '5'; skipTableCells = 'True'; only = 'alpha' }
            },
            [pscustomobject]@{
                Name = 'word open'
                App = 'word'
                Args = @('open', '-Doc', 'X.docx', '-ReadOnly', '-NoHint')
                Expect = @{ cmd = 'open'; show = 'True'; readOnly = 'True'; noHint = 'True' }
            },
            [pscustomobject]@{
                Name = 'word format'
                App = 'word'
                Args = @('format', '-Doc', 'X.docx', '-Para', '2', '-Font', 'SimSun', '-LatinFont', 'Times New Roman', '-Size', '12', '-Bold', '-Color', '#FF0000')
                Expect = @{ cmd = 'format'; para = '2'; font = 'SimSun'; latinFont = 'Times New Roman'; size = '12'; bold = 'True'; color = '#FF0000' }
            },
            [pscustomobject]@{
                Name = 'word close'
                App = 'word'
                Args = @('close', '-Doc', 'X.docx')
                Expect = @{ cmd = 'close'; save = 'False' }
            },
            [pscustomobject]@{
                Name = 'excel chart add axis'
                App = 'excel'
                Args = @('chart', '-Doc', 'X.xlsx', '-Sheet', 'Sheet1', '-Range', 'A1:B2', '-Type', 'scatter', '-XNumberFormat', 'm"yue"', '-XAxisMin', '1', '-XAxisMax', '12', '-XMajorUnit', '2')
                Expect = @{ cmd = 'chart'; action = 'add'; sheet = 'Sheet1'; range = 'A1:B2'; type = 'scatter'; xNumberFormat = 'm"yue"'; xMin = '1'; xMax = '12'; xMajorUnit = '2' }
            },
            [pscustomobject]@{
                Name = 'excel chart axis action'
                App = 'excel'
                Args = @('chart', '-Action', 'axis', '-Index', '2', '-Doc', 'X.xlsx', '-Sheet', 'Sheet1', '-XNumberFormat', '0.0', '-XTitle', 'X axis', '-YNumberFormat', '0', '-YAxisMin', '0', '-YAxisMax', '5', '-YMajorUnit', '1')
                Expect = @{ cmd = 'chart'; action = 'axis'; index = '2'; xNumberFormat = '0.0'; xtitle = 'X axis'; yNumberFormat = '0'; yMin = '0'; yMax = '5'; yMajorUnit = '1' }
            },
            [pscustomobject]@{
                Name = 'excel finish'
                App = 'excel'
                Args = @('finish', '-Doc', 'X.xlsx', '-Note', 'done', '-Toast', '-Quiet', '-Force')
                Expect = @{ cmd = 'finish'; note = 'done'; toast = 'True'; quiet = 'True'; force = 'True' }
            },
            [pscustomobject]@{
                Name = 'ppt image'
                App = 'ppt'
                Args = @('image', '-Doc', 'X.pptx', '-Slide', '3', '-Path', 'pic.jpg', '-L', '480', '-T', '0', '-W', '480', '-H', '540', '-Fit', 'cover')
                Expect = @{ cmd = 'image'; slide = '3'; l = '480'; t = '0'; w = '480'; h = '540'; fit = 'cover' }
            },
            [pscustomobject]@{
                Name = 'ppt slide add items'
                App = 'ppt'
                Args = @('slide', '-Doc', 'X.pptx', '-Action', 'add', '-Preset', 'split', '-At', '2', '-Title', 'Hi', '-Items', $itemsFile)
                Expect = @{ cmd = 'slide'; action = 'add'; preset = 'split'; at = '2'; title = 'Hi'; 'items[0].head' = 'h' }
            },
            [pscustomobject]@{
                Name = 'ppt text'
                App = 'ppt'
                Args = @('text', '-Doc', 'X.pptx', '-Slide', '1', '-Shape', 'title', '-Text', 'hello', '-Expect', 'old')
                Expect = @{ cmd = 'text'; 'items[0].slide' = '1'; 'items[0].shape' = 'title'; 'items[0].text' = 'hello'; 'items[0].expect' = 'old' }
            },
            [pscustomobject]@{
                Name = 'ppt close save'
                App = 'ppt'
                Args = @('close', '-Doc', 'X.pptx', '-Save')
                Expect = @{ cmd = 'close'; save = 'True' }
            }
        )
        $script:DynamicCount = $cases.Count
        $caseJson = ConvertTo-Json -InputObject @($cases | ForEach-Object { @{ name = $_.Name; app = $_.App; args = @($_.Args) } }) -Depth 6 -Compress
        [System.IO.File]::WriteAllText((Join-Path $harness 'cases.json'), $caseJson, (New-Object System.Text.UTF8Encoding($false)))
        $runner = @'
$ErrorActionPreference = 'Continue'
Set-Location -LiteralPath $PSScriptRoot
$cases = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'cases.json'), [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$env:WOC_NO_DAEMON = '1'
Remove-Item Env:WOC_NO_PARAMCHECK -ErrorAction SilentlyContinue
$results = New-Object System.Collections.ArrayList
$idx = 0
foreach ($case in $cases) {
    $idx++
    $wrapper = Join-Path $PSScriptRoot ([string]$case.app + '.ps1')
    $capture = Join-Path $PSScriptRoot ('capture-' + $idx + '.json')
    if (Test-Path -LiteralPath $capture) { Remove-Item -LiteralPath $capture -Force }
    $env:WOC_TEST_CAPTURE = $capture
    $parts = New-Object System.Collections.ArrayList
    foreach ($a in @($case.args)) {
        $s = [string]$a
        if ($s -match '^-[A-Za-z][A-Za-z0-9]*(:.*)?$') { [void]$parts.Add($s) }
        else { [void]$parts.Add("'" + ($s.Replace("'", "''")) + "'") }
    }
    $expr = '& $wrapper ' + ($parts -join ' ')
    $code = 0
    $errorText = ''
    try {
        Invoke-Expression $expr
        $code = $LASTEXITCODE
        if ($null -eq $code) { $code = 0 }
    }
    catch {
        $code = 99
        $errorText = [string]$_.Exception.Message
    }
    $request = ''
    if (Test-Path -LiteralPath $capture) { $request = [System.IO.File]::ReadAllText($capture, [System.Text.Encoding]::UTF8) }
    [void]$results.Add([ordered]@{ name = [string]$case.name; code = [int]$code; request = $request; error = $errorText })
}
[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'results.json'), ($results | ConvertTo-Json -Depth 8 -Compress), (New-Object System.Text.UTF8Encoding($false)))
'@
        [System.IO.File]::WriteAllText((Join-Path $harness 'runner.ps1'), $runner, (New-Object System.Text.UTF8Encoding($false)))
        $runnerOut = Join-Path $harness 'runner-out.txt'
        $runnerErr = Join-Path $harness 'runner-err.txt'
        & powershell.exe -Mta -NoProfile -ExecutionPolicy Bypass -File (Join-Path $harness 'runner.ps1') 1>$runnerOut 2>$runnerErr
        $runnerCode = $LASTEXITCODE
        if ($runnerCode -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $harness 'results.json'))) {
            $e = ''
            if (Test-Path -LiteralPath $runnerErr) { $e = [System.IO.File]::ReadAllText($runnerErr) }
            throw ('mock request runner failed (exit ' + $runnerCode + '): ' + $e)
        }
        $runnerErrText = ''
        if (Test-Path -LiteralPath $runnerErr) { $runnerErrText = [System.IO.File]::ReadAllText($runnerErr) }
        if ($runnerErrText -match 'WARN ignored parameter') {
            [void]$failures.Add('param-check warning: ' + ($runnerErrText.Trim() -replace '\s+', ' '))
        }
        $parsedResults = [System.IO.File]::ReadAllText((Join-Path $harness 'results.json'), [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        $resultList = New-Object System.Collections.ArrayList
        foreach ($pr in @($parsedResults)) {
            if ($pr -is [System.Array]) { foreach ($sub in $pr) { [void]$resultList.Add($sub) } }
            else { [void]$resultList.Add($pr) }
        }
        for ($ci = 0; $ci -lt $cases.Count; $ci++) {
            $case = $cases[$ci]
            $res = $null
            if ($ci -lt $resultList.Count) { $res = $resultList[$ci] }
            $r = Test-CaptureResult -Case $case -Result $res
            if (-not $r.Ok) {
                [void]$failures.Add($case.Name + ': ' + $r.Detail)
            }
            else {
                Write-Host ('PASS  request-capture ' + $case.Name)
            }
        }
    }
    finally {
        if (Test-Path -LiteralPath $harness) { Remove-Item -Recurse -Force -LiteralPath $harness -ErrorAction SilentlyContinue }
    }
    return ,$failures
}

$dynamicFailures = Invoke-DynamicCases

# ---------------------------------------------------------------- summary

if ($script:Problems.Count -gt 0) {
    foreach ($p in $script:Problems) { Write-Host ('FAIL  ' + $p) }
}
if ($dynamicFailures.Count -gt 0) {
    foreach ($f in $dynamicFailures) { Write-Host ('FAIL  ' + $f) }
}
if ($script:Problems.Count -gt 0 -or $dynamicFailures.Count -gt 0) {
    Write-Host ('docs-params: FAIL - ' + $script:Problems.Count + ' static, ' + $dynamicFailures.Count + ' request-capture problem(s)')
    exit 1
}
Write-Host ('docs-params: PASS - ' + $script:ExampleCount + ' documented example(s), ' + $script:ParamUseCount + ' parameter reference(s) checked against wrapper declarations; ' + $script:DynamicCount + ' mock request-capture case(s) checked')
exit 0
