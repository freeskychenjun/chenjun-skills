# wps-office-cooperate shell-free entry point (v1.16, error envelope v1.34, generic fallback v1.39).
#
#   woc.ps1 <word|excel|ppt> <command> [flags...]
#
# Why this exists next to woc.cmd: woc.cmd goes through cmd.exe, and cmd.exe rewrites the
# command line BEFORE the batch file sees it - a bare token starting with "=" loses its "=",
# and "^" is consumed as the cmd escape character. Measured 2026-11-01 on another machine:
#
#   & woc.cmd excel fill -Formula "=A15^1.5"   -> the child received  A151.5   (broken)
#   & woc.cmd excel fill -Formula "=1+1"       -> the child received  1+1      (broken)
#
# PowerShell-to-PowerShell argument passing does not go through cmd.exe, so this wrapper keeps
# every character: formulas, ^, &, |, >, and $ all arrive intact. Use it from PowerShell (or any
# CreateProcessW caller); keep woc.cmd only for cmd.exe callers that pass simple arguments.
#
# It still spawns the real wrapper with -Mta, because the ~2 s tax measured on this machine is
# STA apartment initialization, not PowerShell itself (see woc.cmd and SKILL.md for the numbers).
#
# v1.34: the child's stderr is staged to a temp file and replayed after it exits.
# v1.39: the child's stdout is staged too, and the fallback decision is made on the CONTENT rather
# than on a regex over stderr. If the child failed and stdout is not a JSON answer (the common case
# is a PowerShell parameter-binding failure - unknown flag, bad ValidateSet value, or a comma list
# split by a caller's @args expansion - which prints host text to stderr and leaves stdout empty),
# we emit ONE generic BAD_ARGS envelope that echoes argv, so a mangled comma list is visible in the
# response. A JSON answer (batch ok:false envelopes and helper errors included) is passed through
# byte-for-byte with the child's own exit code; stderr is replayed as before.

$app = $args[0]
if (-not $app) {
    [Console]::Out.Write('{"ok":false,"error":{"code":"BAD_ARGS","message":"usage: woc.ps1 <word|excel|ppt> <command> [flags...]"}}')
    exit 1
}
$target = Join-Path $PSScriptRoot ($app + '.ps1')
if (-not (Test-Path -LiteralPath $target)) {
    [Console]::Out.Write('{"ok":false,"error":{"code":"BAD_ARGS","message":"unknown app: ' + $app + ' (expected word|excel|ppt)"}}')
    exit 1
}
$rest = @($args | Select-Object -Skip 1)
if ($rest.Count -eq 0) {
    [Console]::Out.Write('{"ok":false,"error":{"code":"BAD_ARGS","message":"no command given"}}')
    exit 1
}

$outFile = Join-Path $env:TEMP ('woc-out-' + [guid]::NewGuid().ToString('N') + '.txt')
$errFile = Join-Path $env:TEMP ('woc-err-' + [guid]::NewGuid().ToString('N') + '.txt')
$code = 0
$outText = ''
$errText = ''
try {
    # PS 5.1 decodes a native child's stdout with [Console]::OutputEncoding. Every app wrapper
    # writes UTF-8 (they install a UTF8Encoding themselves), so decode the same way here.
    try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
    & powershell -Mta -NoProfile -ExecutionPolicy Bypass -File $target @rest 1> $outFile 2> $errFile
    $code = $LASTEXITCODE
} finally {
    if (Test-Path -LiteralPath $outFile) {
        try { $outText = [System.IO.File]::ReadAllText($outFile, [System.Text.Encoding]::Unicode) } catch { }
        try { Remove-Item -Force -LiteralPath $outFile } catch { }
    }
    if (Test-Path -LiteralPath $errFile) {
        # PS 5.1 writes redirected native stderr in the console/ANSI code page, hence Default here.
        try { $errText = [System.IO.File]::ReadAllText($errFile, [System.Text.Encoding]::Default) } catch { }
        try { Remove-Item -Force -LiteralPath $errFile } catch { }
    }
}
# The redirect frames the child output with ONE trailing CRLF that the child never wrote; drop
# exactly that one, so a JSON answer is re-emitted byte-for-byte.
if ($outText.EndsWith("`r`n")) { $outText = $outText.Substring(0, $outText.Length - 2) }
if ($errText) { [Console]::Error.Write($errText) }

# A JSON answer is a top-level object; helper responses are single-line compressed objects, but
# accept pretty-printed ones too rather than misreport them as a binding failure.
$responseOk = $false
$probe = $outText.Trim()
if ($probe.StartsWith('{')) {
    try { $null = $probe | ConvertFrom-Json; $responseOk = $true } catch { $responseOk = $false }
}
if ($responseOk) {
    [Console]::Out.Write($outText)
    exit $code
}

if ($code -eq 0) {
    # No JSON, but the child succeeded: keep the old contract and pass its output through.
    if ($outText) { [Console]::Out.Write($outText) }
    exit 0
}

# Generic BAD_ARGS fallback: non-zero exit and no JSON answer on stdout. Report the tail of the
# child's stderr (falling back to stdout) plus argv, so the caller sees exactly what was mangled.
$msg = ''
if ($errText) {
    $lines = @($errText -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($lines.Count -gt 0) {
        # Prefer the actual binding sentence; the rest of a PowerShell error record is chrome
        # (CategoryInfo / FullyQualifiedErrorId / "At <call site>") that would only add noise.
        $hit = -1
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match 'cannot be found|Missing an argument|Cannot validate|Ambiguous parameter|positional parameter|ParameterBinding') { $hit = $i; break }
        }
        if ($hit -ge 0) {
            # v1.42: the console wraps a long binding error mid-word, so the matching line can start
            # in the middle of "A parameter ...". When it starts lowercase, glue it to the line above
            # without a space (that reconstructs "A p" + "arameter name 'Saved'").
            $msg = $lines[$hit]
            if ($hit -gt 0 -and $msg -cmatch '^[a-z]') { $msg = $lines[$hit - 1] + $msg }
            $j = $hit + 1
            while ($j -lt $lines.Count -and $j -le ($hit + 3)) {
                if ($lines[$j] -match '^At ' -or $lines[$j].StartsWith('+')) { break }
                # Console wrapping cuts words in half: when both sides of the break are lowercase
                # letters the pieces belong to one word ("na" + "me"), so glue them without a space.
                if ($msg -cmatch '[a-z]$' -and $lines[$j] -cmatch '^[a-z]') { $msg = $msg + $lines[$j] }
                else { $msg = $msg + ' ' + $lines[$j] }
                $j++
            }
            # Drop the host chrome in front of the sentence: "powershell.exe : <path>.ps1 : A ...".
            $msg = $msg -replace '^powershell(\.exe)? : ', ''
            $msg = $msg -replace '^[A-Za-z]:\\[^:]*\.ps1 : ', ''
        } else {
            $msg = ($lines | Select-Object -Last 3) -join ' | '
        }
    }
}
if (-not $msg -and $outText) { $msg = $outText }
if (-not $msg) { $msg = 'the ' + $app + ' wrapper failed with exit code ' + $code + ' and no output' }
$msg = ($msg -replace '\s+', ' ').Trim()
$envelope = [ordered]@{
    ok = $false
    error = [ordered]@{
        code = 'BAD_ARGS'
        message = $msg
        argv = @($args)
    }
}
[Console]::Out.Write(($envelope | ConvertTo-Json -Depth 5 -Compress))
exit 2
