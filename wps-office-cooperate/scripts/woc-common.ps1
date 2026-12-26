# Shared plumbing for the three wrappers (word / excel / ppt), v1.19.
#
# Two things every wrapper needs and none of them should re-implement:
#
# 1. Get-CachedSourceHash - identify the compiled helper by a hash of its sources. Hashing the
#    .cs files with Get-FileHash costs ~50 ms on EVERY command (measured 2026-11-02 on a 9-file
#    helper), which is pure tax when the answer only changes after an edit. The cache key is
#    "file count + sizes + newest mtime": any normal edit changes at least one of those.
#
# 2. Invoke-WocBatch - run a list of requests over ONE named-pipe connection. The per-command
#    overhead of the CLI path is dominated by spawning PowerShell + parsing the wrapper (~220 ms),
#    while the pipe round trip is 1-15 ms, so a batch of N commands from one tool call is roughly
#    N*COM + one process start instead of N*(process start + parse). Measured on another machine
#    2026-11-02: 405-460 ms per command via the CLI vs 0.7-15 ms per request over a warm pipe.

function Get-CachedSourceHash {
    param(
        [Parameter(Mandatory = $true)][string]$App,
        [Parameter(Mandatory = $true)]$Sources
    )
    $files = @($Sources)
    if ($files.Count -eq 0) { throw "no source files for $App" }
    $sizes = @($files | ForEach-Object { $_.Length })
    $newest = ($files | Measure-Object -Property LastWriteTimeUtc -Maximum).Maximum.Ticks
    $key = "$($files.Count)|$($newest)|" + (($sizes | Sort-Object) -join ',')
    $cacheDir = Join-Path $env:LOCALAPPDATA 'wps-office-cooperate'
    $cacheFile = Join-Path $cacheDir ("source-hash-" + $App + ".json")
    try {
        if (Test-Path -LiteralPath $cacheFile) {
            $cached = Get-Content -LiteralPath $cacheFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cached.key -eq $key -and $cached.sha) { return [string]$cached.sha }
        }
    } catch { }
    $hashInput = ($files | ForEach-Object { $_.Name + ':' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }) -join ';'
    $shaGen = [System.Security.Cryptography.SHA256]::Create()
    $sha = ([System.BitConverter]::ToString($shaGen.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($hashInput))) -replace '-', '').ToLowerInvariant().Substring(0, 12)
    try {
        if (-not (Test-Path -LiteralPath $cacheDir)) { New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null }
        @{ key = $key; sha = $sha } | ConvertTo-Json -Compress | Set-Content -LiteralPath $cacheFile -Encoding UTF8
    } catch { }
    return $sha
}

$script:wocPipeTimeoutMs = 180000
$script:wocLastPipeStatus = $null

# Read up to Count bytes, but never longer than the shared deadline in Watch.
# Returns the byte count, 0 when the peer closed/faulted, or -1 when the deadline passed.
function Read-PipeBounded {
    param($Pipe, [byte[]]$Buffer, [int]$Offset, [int]$Count, $Watch, [int]$TimeoutMs)
    $task = $Pipe.ReadAsync($Buffer, $Offset, $Count)
    while ($true) {
        if ($TimeoutMs -le 0) {
            try { return $task.Result } catch { return 0 }
        }
        $remaining = $TimeoutMs - [int]$Watch.ElapsedMilliseconds
        if ($remaining -le 0) { return -1 }
        $slice = [Math]::Min(250, $remaining)
        try {
            if ($task.Wait($slice)) { return $task.Result }
        } catch {
            return 0
        }
    }
}

# Write the whole frame, bounded by the same deadline. Returns 1 on success, 0 on
# disconnect/fault, -1 on timeout.
function Write-PipeBounded {
    param($Pipe, [byte[]]$Buffer, $Watch, [int]$TimeoutMs)
    $task = $Pipe.WriteAsync($Buffer, 0, $Buffer.Length)
    while ($true) {
        if ($TimeoutMs -le 0) {
            try { $task.Wait(); return 1 } catch { return 0 }
        }
        $remaining = $TimeoutMs - [int]$Watch.ElapsedMilliseconds
        if ($remaining -le 0) { return -1 }
        $slice = [Math]::Min(250, $remaining)
        try {
            if ($task.Wait($slice)) { return 1 }
        } catch {
            return 0
        }
    }
}

# One length-prefixed request/response exchange with a single deadline for connect, write,
# response header and response body. Returns a status object so callers can tell an unsent
# request (connect failed) from one that may already have reached the resident helper.
function Invoke-WocPipeExchange {
    param([string]$PipeName, [string]$Json, [int]$ConnectMs = 1500, [int]$TimeoutMs = 0)
    $result = [ordered]@{
        ok = $false; text = $null; stage = 'connect'; sent = $false; timedOut = $false
        code = 'NO_DAEMON'; message = ''
    }
    $pipe = $null
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $pipe = New-Object System.IO.Pipes.NamedPipeClientStream('.', $PipeName, [System.IO.Pipes.PipeDirection]::InOut)
        $connectBudget = $ConnectMs
        if ($TimeoutMs -gt 0) {
            $left = $TimeoutMs - [int]$watch.ElapsedMilliseconds
            if ($left -le 0) {
                $result['timedOut'] = $true
                $result['message'] = 'connect deadline already passed'
                return $result
            }
            if ($connectBudget -le 0 -or $connectBudget -gt $left) { $connectBudget = $left }
        }
        if ($connectBudget -lt 1) { $connectBudget = 1 }
        try {
            $pipe.Connect($connectBudget)
        } catch [System.TimeoutException] {
            $result['timedOut'] = $true
            $result['message'] = 'connect timed out'
            return $result
        } catch {
            $result['message'] = $_.Exception.Message
            return $result
        }
        # Once connected the request may reach the helper even if a later write/read fails.
        $result['sent'] = $true
        $result['stage'] = 'write'
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($Json)
        $frame = New-Object byte[] (4 + $bytes.Length)
        [System.Buffer]::BlockCopy([System.BitConverter]::GetBytes([int]$bytes.Length), 0, $frame, 0, 4)
        if ($bytes.Length -gt 0) { [System.Buffer]::BlockCopy($bytes, 0, $frame, 4, $bytes.Length) }
        $w = Write-PipeBounded -Pipe $pipe -Buffer $frame -Watch $watch -TimeoutMs $TimeoutMs
        if ($w -eq -1) {
            $result['timedOut'] = $true
            $result['code'] = 'TIMEOUT'
            $result['message'] = 'timed out writing the request'
            return $result
        }
        if ($w -le 0) {
            $result['message'] = 'connection closed while writing the request'
            return $result
        }
        try { $pipe.Flush() } catch {
            $result['message'] = 'connection closed while flushing the request'
            return $result
        }
        $result['stage'] = 'header'
        $hdr = New-Object byte[] 4
        $got = 0
        while ($got -lt 4) {
            $n = Read-PipeBounded -Pipe $pipe -Buffer $hdr -Offset $got -Count (4 - $got) -Watch $watch -TimeoutMs $TimeoutMs
            if ($n -eq -1) {
                $result['timedOut'] = $true
                $result['code'] = 'TIMEOUT'
                $result['message'] = 'timed out waiting for the response header'
                return $result
            }
            if ($n -le 0) {
                $result['message'] = 'connection closed while reading the response header'
                return $result
            }
            $got += $n
        }
        $total = [System.BitConverter]::ToInt32($hdr, 0)
        if ($total -le 0 -or $total -gt 33554432) {
            $result['message'] = 'invalid response length'
            return $result
        }
        $result['stage'] = 'body'
        $buf = New-Object byte[] $total
        $got = 0
        while ($got -lt $total) {
            $n = Read-PipeBounded -Pipe $pipe -Buffer $buf -Offset $got -Count ($total - $got) -Watch $watch -TimeoutMs $TimeoutMs
            if ($n -eq -1) {
                $result['timedOut'] = $true
                $result['code'] = 'TIMEOUT'
                $result['message'] = 'timed out waiting for the response body'
                return $result
            }
            if ($n -le 0) {
                $result['message'] = 'connection closed while reading the response body'
                return $result
            }
            $got += $n
        }
        $result['ok'] = $true
        $result['code'] = 'OK'
        $result['stage'] = 'done'
        $result['message'] = ''
        $result['text'] = [System.Text.Encoding]::UTF8.GetString($buf)
        return $result
    } catch {
        $result['message'] = $_.Exception.Message
        return $result
    } finally {
        if ($pipe) { try { $pipe.Dispose() } catch { } }
    }
}

function Invoke-WocPipeOnce {
    param([string]$PipeName, [string]$Json, [int]$ConnectMs = 1500, [int]$TimeoutMs = -1)
    $budget = 0
    if ($TimeoutMs -ge 0) { $budget = $TimeoutMs }
    elseif ($null -ne $script:wocPipeTimeoutMs -and [int]$script:wocPipeTimeoutMs -gt 0) { $budget = [int]$script:wocPipeTimeoutMs }
    $ex = Invoke-WocPipeExchange -PipeName $PipeName -Json $Json -ConnectMs $ConnectMs -TimeoutMs $budget
    $script:wocLastPipeStatus = $ex
    if ([bool]$ex['ok']) { return [string]$ex['text'] }
    return $null
}

# Kept for callers that drive a pipe directly; the framing is the same 4-byte length + UTF-8 JSON.
function Send-WocPipeRequest {
    param($Pipe, [string]$Json, $Watch = $null, [int]$TimeoutMs = 0)
    if ($null -eq $Watch) { $Watch = [System.Diagnostics.Stopwatch]::StartNew() }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Json)
    $frame = New-Object byte[] (4 + $bytes.Length)
    [System.Buffer]::BlockCopy([System.BitConverter]::GetBytes([int]$bytes.Length), 0, $frame, 0, 4)
    if ($bytes.Length -gt 0) { [System.Buffer]::BlockCopy($bytes, 0, $frame, 4, $bytes.Length) }
    if ((Write-PipeBounded -Pipe $Pipe -Buffer $frame -Watch $Watch -TimeoutMs $TimeoutMs) -ne 1) { return $null }
    try { $Pipe.Flush() } catch { return $null }
    $hdr = New-Object byte[] 4
    $got = 0
    while ($got -lt 4) {
        $n = Read-PipeBounded -Pipe $Pipe -Buffer $hdr -Offset $got -Count (4 - $got) -Watch $Watch -TimeoutMs $TimeoutMs
        if ($n -le 0) { return $null }
        $got += $n
    }
    $total = [System.BitConverter]::ToInt32($hdr, 0)
    if ($total -le 0 -or $total -gt 33554432) { return $null }
    $buf = New-Object byte[] $total
    $got = 0
    while ($got -lt $total) {
        $n = Read-PipeBounded -Pipe $Pipe -Buffer $buf -Offset $got -Count ($total - $got) -Watch $Watch -TimeoutMs $TimeoutMs
        if ($n -le 0) { return $null }
        $got += $n
    }
    return [System.Text.Encoding]::UTF8.GetString($buf)
}

function Test-WocPipeNameExists([string]$PipeName) {
    if (-not $PipeName) { return $false }
    try {
        $prefix = '\\.\pipe\'
        foreach ($p in [System.IO.Directory]::GetFiles($prefix)) {
            if ($p.Length -gt $prefix.Length -and $p.Substring($prefix.Length) -eq $PipeName) { return $true }
        }
    } catch { }
    return $false
}

function Test-WocHelperAlive([string]$ExePath) {
    if (-not $ExePath) { return $false }
    # Match the EXECUTABLE PATH, like serve -Action reset does: the image name (EtHelper.exe) is
    # shared by every cached build and by other sessions, so a name match would report someone
    # else's helper as ours.
    foreach ($proc in @(Get-Process -ErrorAction SilentlyContinue)) {
        $procPath = $null
        try { $procPath = $proc.Path } catch { }
        if ($procPath -and $procPath -eq $ExePath) { return $true }
    }
    return $false
}

function Test-WocBatchOps {
    param($Ops)
    if ($null -eq $Ops) { return 'batch ops is empty' }
    $arr = @($Ops)
    if ($arr.Count -eq 0) { return 'batch ops is empty' }
    $i = 0
    foreach ($op in $arr) {
        $i++
        if ($null -eq $op) { return ('op ' + $i + ' must be a JSON object with a non-empty cmd') }
        if ($op -is [string] -or $op -is [ValueType] -or $op -is [System.Array]) { return ('op ' + $i + ' must be a JSON object with a non-empty cmd') }
        $cmdVal = $null
        if ($op -is [System.Collections.IDictionary]) {
            $hasCmd = $false
            foreach ($k in @($op.Keys)) { if ([string]$k -eq 'cmd') { $hasCmd = $true; $cmdVal = $op[$k]; break } }
            if (-not $hasCmd) { return ('op ' + $i + ' is missing cmd') }
        } else {
            $cmdProp = $op.PSObject.Properties['cmd']
            if ($null -eq $cmdProp) { return ('op ' + $i + ' is missing cmd') }
            $cmdVal = $cmdProp.Value
        }
        if ($null -eq $cmdVal -or [string]$cmdVal -eq '') { return ('op ' + $i + ' has an empty cmd') }
        if (([string]$cmdVal).Trim().Length -eq 0) { return ('op ' + $i + ' has an empty cmd') }
    }
    return $null
}

# Run a list of request objects (already parsed from JSON) over one pipe connection.
# Each op may carry "doc"; relative paths are resolved to absolute here because the helper runs
# with its own working directory.
function Invoke-WocBatch {
    param(
        [string]$PipeName,
        [string]$ExePath,
        $Ops,
        [int]$ConnectMs = 1500,
        [int]$TimeoutSec = 180,
        [switch]$StopOnError
    )
    $opsArray = @($Ops)
    if ($opsArray.Count -eq 0) {
        return [ordered]@{ ok = $false; cmd = 'batch'; error = [ordered]@{ code = 'BAD_ARGS'; message = 'batch ops is empty' } }
    }
    $validationError = Test-WocBatchOps $opsArray
    if ($validationError) {
        return [ordered]@{ ok = $false; cmd = 'batch'; error = [ordered]@{ code = 'BAD_ARGS'; message = $validationError } }
    }
    $timeoutMs = 180000
    if ($TimeoutSec -gt 0) { $timeoutMs = $TimeoutSec * 1000 }
    if ($ConnectMs -lt 1) { $ConnectMs = 1500 }
    $secondsText = [string]::Format([System.Globalization.CultureInfo]::InvariantCulture, '{0:0.###}', ($timeoutMs / 1000.0))
    $probeTimeoutMs = [Math]::Min($timeoutMs, 5000)

    # Startup probe: bounded connect + write + response read. A connected pipe that does not
    # answer is busy, not absent: never start a second helper in that case.
    $ready = $false
    $busyReason = ''
    $script:wocPipeTimeoutMs = $probeTimeoutMs
    $script:wocLastPipeStatus = $null
    $probeText = Invoke-WocPipeOnce -PipeName $PipeName -Json '{"cmd":"ping"}' -ConnectMs 300
    $probeStatus = $script:wocLastPipeStatus
    if ($null -ne $probeText) {
        $ready = $true
    } else {
        $probeSent = ($null -ne $probeStatus -and [bool]$probeStatus['sent'])
        $probeTimedOut = ($null -ne $probeStatus -and [bool]$probeStatus['timedOut'])
        if ($probeSent) {
            $busyReason = 'the resident helper accepted the startup probe but did not answer within ' + $probeTimeoutMs + ' ms; no batch request was sent and no second helper was started - wait for the earlier request or close the WPS dialog, then retry or run serve -Action reset'
        } elseif ((Test-WocHelperAlive $ExePath) -or ($probeTimedOut -and (Test-WocPipeNameExists $PipeName))) {
            $busyReason = 'a resident helper is already running or the pipe is busy; no second helper was started - wait for it to answer, then retry or run serve -Action reset'
        } elseif ($ExePath -and (Test-Path -LiteralPath $ExePath)) {
            $spawned = $false
            try {
                Start-Process -FilePath $ExePath -ArgumentList @('--serve', $PipeName) -WindowStyle Hidden | Out-Null
                $spawned = $true
            } catch { $spawned = $false }
            if ($spawned) {
                $startupWatch = [System.Diagnostics.Stopwatch]::StartNew()
                $startupBudget = [Math]::Min($timeoutMs, 5000)
                $sawConnected = $false
                for ($i = 0; $i -lt 50; $i++) {
                    $left = $startupBudget - [int]$startupWatch.ElapsedMilliseconds
                    if ($left -le 0) { break }
                    Start-Sleep -Milliseconds ([Math]::Min(100, $left))
                    $left = $startupBudget - [int]$startupWatch.ElapsedMilliseconds
                    if ($left -le 0) { break }
                    $pollBudget = [Math]::Min($left, 1000)
                    $script:wocPipeTimeoutMs = $pollBudget
                    $script:wocLastPipeStatus = $null
                    $pollText = Invoke-WocPipeOnce -PipeName $PipeName -Json '{"cmd":"ping"}' -ConnectMs ([Math]::Min(300, $pollBudget))
                    $pollStatus = $script:wocLastPipeStatus
                    if ($null -ne $pollText) { $ready = $true; break }
                    if ($null -ne $pollStatus -and [bool]$pollStatus['sent']) { $sawConnected = $true; break }
                }
                if (-not $ready -and $sawConnected) {
                    $busyReason = 'the newly started resident helper accepted the startup probe but did not answer; no batch request was sent - wait for it, then retry or run serve -Action reset'
                }
            }
        }
    }
    if (-not $ready -and $busyReason) {
        return [ordered]@{ ok = $false; cmd = 'batch'; error = [ordered]@{ code = 'DAEMON_BUSY'; message = $busyReason } }
    }

    $results = New-Object System.Collections.ArrayList
    $idx = 0
    $stopped = $false
    $stopReason = ''
    $unknownOutcome = $false
    foreach ($op in $opsArray) {
        $idx++
        if ($stopped) {
            [void]$results.Add([ordered]@{
                i = $idx; ms = 0; ok = $false; skipped = $true
                error = [ordered]@{ code = 'SKIPPED'; message = ('not executed: ' + $stopReason) }
            })
            continue
        }
        $req = @{}
        if ($op -is [System.Collections.IDictionary]) {
            foreach ($key in @($op.Keys)) {
                $val = $op[$key]
                if ([string]$key -eq 'doc' -and $val) {
                    try { $val = [System.IO.Path]::GetFullPath([string]$val) } catch { }
                }
                $req[[string]$key] = $val
            }
        } else {
            foreach ($prop in $op.PSObject.Properties) {
                $val = $prop.Value
                if ($prop.Name -eq 'doc' -and $val) {
                    try { $val = [System.IO.Path]::GetFullPath([string]$val) } catch { }
                }
                $req[$prop.Name] = $val
            }
        }
        $json = $req | ConvertTo-Json -Depth 12 -Compress
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        # One request per connection: PipeServer creates a fresh NamedPipeServerStream per request,
        # so a batch reconnects per op. Every attempt is bounded and never retried.
        $script:wocPipeTimeoutMs = $timeoutMs
        $script:wocLastPipeStatus = $null
        $resp = Invoke-WocPipeOnce -PipeName $PipeName -Json $json -ConnectMs $ConnectMs
        $st = $script:wocLastPipeStatus
        $sw.Stop()
        if ($null -eq $resp) {
            $mayHaveSent = ($null -ne $st -and [bool]$st['sent'])
            if ($mayHaveSent) {
                $errCode = 'NO_DAEMON'
                if ([bool]$st['timedOut']) {
                    $errCode = 'TIMEOUT'
                    $errMsg = 'the resident helper did not complete the request within ' + $secondsText + ' s; the request may have been received and its outcome is unknown - wait for WPS to recover, then verify the target area or diff before retrying'
                } else {
                    $errMsg = 'the resident helper closed the connection after the request was sent; the request may have been received and its outcome is unknown - wait for WPS to recover, then verify the target area or diff before retrying'
                }
                [void]$results.Add([ordered]@{
                    i = $idx; ms = $sw.ElapsedMilliseconds; ok = $false
                    error = [ordered]@{ code = $errCode; message = $errMsg; outcome = 'unknown' }
                })
                $unknownOutcome = $true
                $stopped = $true
                $stopReason = 'an earlier request has an unknown outcome'
                continue
            }
            [void]$results.Add([ordered]@{
                i = $idx; ms = $sw.ElapsedMilliseconds; ok = $false
                error = [ordered]@{ code = 'NO_DAEMON'; message = 'the resident helper did not answer' }
            })
            if ($StopOnError) {
                $stopped = $true
                $stopReason = ('op ' + $idx + ' failed (NO_DAEMON)')
            }
            continue
        }
        try {
            $obj = $resp | ConvertFrom-Json -ErrorAction Stop
        } catch {
            $errMsg = 'the resident helper returned an invalid JSON response; the request may have been received and its outcome is unknown - wait for WPS to recover, then verify the target area or diff before retrying'
            [void]$results.Add([ordered]@{
                i = $idx; ms = $sw.ElapsedMilliseconds; ok = $false
                error = [ordered]@{ code = 'INTERNAL'; message = $errMsg; outcome = 'unknown' }
            })
            $unknownOutcome = $true
            $stopped = $true
            $stopReason = 'an earlier request has an unknown outcome'
            continue
        }
        $entry = [ordered]@{ i = $idx; ms = $sw.ElapsedMilliseconds; ok = [bool]$obj.ok }
        if ([bool]$obj.ok) {
            $entry['result'] = $obj.result
        } else {
            $entry['error'] = $obj.error
            if ($StopOnError) {
                $stopped = $true
                $codeText = 'ERROR'
                try { if ($obj.error.code) { $codeText = [string]$obj.error.code } } catch { }
                $stopReason = ('op ' + $idx + ' failed (' + $codeText + ')')
            }
        }
        [void]$results.Add($entry)
    }
    $totalMs = 0
    $okCount = 0
    $failedCount = 0
    $skippedCount = 0
    foreach ($r in $results) {
        $totalMs += [int]$r['ms']
        if ([bool]$r['ok']) { $okCount++ }
        elseif ($r['skipped'] -eq $true) { $skippedCount++ }
        else { $failedCount++ }
    }
    # Default behaviour stays compatible: a mixed batch succeeds when at least one op worked.
    # -StopOnError requires every op to succeed (skipped ops only happen after a failure).
    # Any outcome:unknown failure stops the whole batch and is never reported as success.
    $topOk = ($okCount -gt 0)
    if ($unknownOutcome) { $topOk = $false }
    if ($StopOnError) { $topOk = ($failedCount -eq 0 -and $skippedCount -eq 0) }
    return [ordered]@{
        ok = $topOk
        cmd = 'batch'
        result = [ordered]@{
            count = $results.Count
            okCount = $okCount
            failedCount = $failedCount
            skippedCount = $skippedCount
            totalMs = $totalMs
            ops = @($results)
        }
    }
}
