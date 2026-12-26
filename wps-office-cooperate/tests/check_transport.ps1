# check_transport.ps1 - offline transport/batch checks (no WPS, no COM, no network).
#
# Exercises the real Invoke-WocBatch / Invoke-WocPipeExchange / Invoke-WocDaemonFirst code against
# a local fake named-pipe server. Covers default mixed batches, -StopOnError, all-fail, truncated
# header/body, disconnect after send, bounded timeout, silent startup probe, bounded write timeout,
# no one-shot fallback after a sent request, and unsent fallback compatibility.
#
# Exit 0 = all checks passed, 1 = at least one failed. Pure ASCII source.
#
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

$Errors = New-Object System.Collections.ArrayList

$csharp = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public class WocFakePipeServer
{
    private readonly string _pipeName;
    private readonly string _scenario;
    private readonly int _delayMs;
    private Thread _thread;
    private volatile bool _stop;
    private NamedPipeServerStream _current;
    private readonly object _gate = new object();
    private readonly List<string> _commands = new List<string>();
    private int _requests;

    public WocFakePipeServer(string pipeName, string scenario, int delayMs)
    {
        _pipeName = pipeName;
        _scenario = scenario;
        _delayMs = delayMs;
    }

    public void Start()
    {
        _stop = false;
        _thread = new Thread(Run);
        _thread.IsBackground = true;
        _thread.Start();
        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < 3000)
        {
            if (PipeExists()) return;
            Thread.Sleep(10);
        }
        throw new Exception("fake pipe did not appear: " + _pipeName);
    }

    private bool PipeExists()
    {
        try
        {
            string prefix = @"\\.\pipe\";
            foreach (string p in Directory.GetFiles(prefix))
            {
                if (p.Length > prefix.Length && p.Substring(prefix.Length) == _pipeName) return true;
            }
        }
        catch (Exception) { }
        return false;
    }

    public List<string> GetCommands()
    {
        lock (_gate) { return new List<string>(_commands); }
    }

    public int CountCommand(string cmd)
    {
        lock (_gate)
        {
            int n = 0;
            foreach (string c in _commands) if (c == cmd) n++;
            return n;
        }
    }

    public void Stop()
    {
        _stop = true;
        try { if (_current != null) _current.Dispose(); } catch (Exception) { }
        try { if (_thread != null) _thread.Join(3000); } catch (Exception) { }
    }

    private void Run()
    {
        while (!_stop)
        {
            NamedPipeServerStream server = null;
            try
            {
                server = new NamedPipeServerStream(_pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                _current = server;
                IAsyncResult ar = server.BeginWaitForConnection(null, null);
                while (!_stop && !ar.AsyncWaitHandle.WaitOne(50)) { }
                if (_stop) break;
                try { server.EndWaitForConnection(ar); } catch (Exception) { continue; }

                if (_scenario == "stall_no_read")
                {
                    while (!_stop) Thread.Sleep(25);
                    break;
                }

                string request = ReadMessage(server);
                if (request == null) continue;
                string cmd = ExtractCmd(request);
                lock (_gate) { _commands.Add(cmd); _requests++; }

                if (cmd == "ping")
                {
                    if (_scenario == "probe_silent")
                    {
                        WaitStop(6000);
                        break;
                    }
                    WriteMessage(server, OkResponse(cmd));
                    continue;
                }

                if (_scenario == "header_partial")
                {
                    byte[] two = new byte[] { 10, 0 };
                    try { server.Write(two, 0, 2); server.Flush(); } catch (Exception) { }
                    break;
                }
                if (_scenario == "body_partial")
                {
                    byte[] hdr = BitConverter.GetBytes(32);
                    byte[] part = Encoding.UTF8.GetBytes("{\"ok\":tr");
                    try
                    {
                        server.Write(hdr, 0, 4);
                        server.Write(part, 0, part.Length);
                        server.Flush();
                    }
                    catch (Exception) { }
                    break;
                }
                if (_scenario == "disconnect_after_read")
                {
                    break;
                }
                if (_scenario == "all_fail")
                {
                    WriteMessage(server, ErrorResponse("ANCHOR_MISSING", "anchor missing"));
                    continue;
                }
                if (_scenario == "mixed")
                {
                    if (cmd == "write") WriteMessage(server, ErrorResponse("ANCHOR_MISSING", "anchor missing"));
                    else WriteMessage(server, OkResponse(cmd));
                    continue;
                }
                if (_scenario == "delay_timeout")
                {
                    WaitStop(_delayMs);
                    if (_stop) break;
                    WriteMessage(server, OkResponse(cmd));
                    continue;
                }
                WriteMessage(server, OkResponse(cmd));
            }
            catch (Exception) { }
            finally
            {
                try { if (server != null) server.Dispose(); } catch (Exception) { }
                _current = null;
            }
        }
    }

    private void WaitStop(int ms)
    {
        Stopwatch sw = Stopwatch.StartNew();
        while (!_stop && sw.ElapsedMilliseconds < ms) Thread.Sleep(25);
    }

    private static string ReadMessage(Stream s)
    {
        byte[] len = new byte[4];
        if (!ReadExactly(s, len, 4)) return null;
        int n = BitConverter.ToInt32(len, 0);
        if (n <= 0 || n > 33554432) return null;
        byte[] buf = new byte[n];
        if (!ReadExactly(s, buf, n)) return null;
        return Encoding.UTF8.GetString(buf);
    }

    private static bool ReadExactly(Stream s, byte[] buf, int count)
    {
        int got = 0;
        while (got < count)
        {
            int r = s.Read(buf, got, count - got);
            if (r <= 0) return false;
            got += r;
        }
        return true;
    }

    private static void WriteMessage(Stream s, string text)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(text);
        byte[] len = BitConverter.GetBytes(bytes.Length);
        s.Write(len, 0, 4);
        s.Write(bytes, 0, bytes.Length);
        s.Flush();
    }

    private static string ExtractCmd(string request)
    {
        Match m = Regex.Match(request, "\"cmd\"\\s*:\\s*\"([^\"]*)\"");
        if (m.Success) return m.Groups[1].Value;
        return "";
    }

    private static string OkResponse(string cmd)
    {
        return "{\"ok\":true,\"cmd\":\"" + cmd + "\",\"result\":{\"echo\":true}}";
    }

    private static string ErrorResponse(string code, string message)
    {
        return "{\"ok\":false,\"error\":{\"code\":\"" + code + "\",\"message\":\"" + message + "\"}}";
    }
}
'@

if (-not ('WocFakePipeServer' -as [type])) {
    Add-Type -TypeDefinition $csharp -Language CSharp
}

$Tests = $PSScriptRoot
$Root = Split-Path -Parent $Tests
$ScriptsDir = Join-Path $Root 'scripts'
$TempDir = Join-Path $env:TEMP ('woc-transport-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
. (Join-Path $ScriptsDir 'woc-common.ps1')

$script:spawnAttempts = 0
function Start-Process {
    param(
        [string]$FilePath,
        $ArgumentList,
        [string]$WindowStyle,
        [switch]$PassThru
    )
    $script:spawnAttempts++
    throw 'Start-Process is blocked by the offline transport test'
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

function Assert-Equal {
    param($Actual, $Expected, [string]$Message)
    if ($Actual -ne $Expected) {
        throw ($Message + ': expected [' + [string]$Expected + '] got [' + [string]$Actual + ']')
    }
}

function New-FakeServer {
    param([string]$Scenario, [int]$DelayMs = 0)
    $pipeName = 'woc-test-' + $PID + '-' + [guid]::NewGuid().ToString('N')
    $server = New-Object WocFakePipeServer -ArgumentList $pipeName, $Scenario, $DelayMs
    $server.Start()
    return New-Object psobject -Property @{ Server = $server; Pipe = $pipeName }
}

function Get-OpCommands {
    param($Server)
    return @($Server.GetCommands() | Where-Object { $_ -ne 'ping' })
}

function Get-DummyExe {
    return (Join-Path $env:TEMP ('woc-missing-helper-' + [guid]::NewGuid().ToString('N') + '.exe'))
}

function Write-ChildScript {
    param([string]$Name, [string]$Content)
    $path = Join-Path $TempDir $Name
    [System.IO.File]::WriteAllText($path, $Content, (New-Object System.Text.UTF8Encoding($false)))
    return $path
}

function Invoke-ChildPowerShell {
    param([string]$ScriptPath, [string[]]$Arguments)
    $all = @('-Mta', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $ScriptPath) + $Arguments
    $output = & powershell.exe @all 2>&1 | Out-String
    $code = $LASTEXITCODE
    if ($null -eq $code) { $code = 0 }
    return New-Object psobject -Property @{ Code = [int]$code; Output = [string]$output }
}

function Invoke-Case {
    param([string]$Name, [scriptblock]$Body)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        & $Body
        $sw.Stop()
        Write-Host ('PASS transport/' + $Name + ' (' + $sw.ElapsedMilliseconds + ' ms)')
    } catch {
        $sw.Stop()
        [void]$Errors.Add($Name + ': ' + $_.Exception.Message)
        Write-Host ('FAIL transport/' + $Name + ': ' + $_.Exception.Message)
    }
}

try {
    Invoke-Case 'batch-mixed-default' {
        $f = New-FakeServer 'mixed'
        try {
            $ops = @(
                [pscustomobject]@{ cmd = 'read'; doc = 'a.docx' },
                [pscustomobject]@{ cmd = 'write'; doc = 'a.docx' },
                [pscustomobject]@{ cmd = 'save'; doc = 'a.docx' }
            )
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 5
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'read,write,save' 'received commands'
            Assert-Equal ([bool]$r['ok']) $true 'top ok'
            Assert-Equal $r['result']['count'] 3 'count'
            Assert-Equal $r['result']['okCount'] 2 'okCount'
            Assert-Equal $r['result']['failedCount'] 1 'failedCount'
            Assert-Equal $r['result']['skippedCount'] 0 'skippedCount'
            Assert-Equal $r['result']['ops'][1]['error'].code 'ANCHOR_MISSING' 'error code'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-strict-stop' {
        $f = New-FakeServer 'mixed'
        try {
            $ops = @(
                [pscustomobject]@{ cmd = 'read'; doc = 'a.docx' },
                [pscustomobject]@{ cmd = 'write'; doc = 'a.docx' },
                [pscustomobject]@{ cmd = 'save'; doc = 'a.docx' }
            )
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 5 -StopOnError
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'read,write' 'received commands'
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['result']['count'] 3 'count'
            Assert-Equal $r['result']['okCount'] 1 'okCount'
            Assert-Equal $r['result']['failedCount'] 1 'failedCount'
            Assert-Equal $r['result']['skippedCount'] 1 'skippedCount'
            Assert-Equal $r['result']['ops'][1]['error'].code 'ANCHOR_MISSING' 'failed op code'
            Assert-Equal ([bool]$r['result']['ops'][2]['skipped']) $true 'third op skipped'
            Assert-Equal $r['result']['ops'][2]['i'] 3 'skipped op index'
            Assert-Equal $r['result']['ops'][2]['error'].code 'SKIPPED' 'skipped op code'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-strict-cli-exit2' {
        $f = New-FakeServer 'mixed'
        try {
            $opsFile = Join-Path $TempDir 'strict-ops.json'
            [System.IO.File]::WriteAllText($opsFile, '{"ops":[{"cmd":"read"},{"cmd":"write"},{"cmd":"save"}]}', (New-Object System.Text.UTF8Encoding($false)))
            $runner = Write-ChildScript 'run-strict-cli.ps1' @'
param([string]$ScriptsDir, [string]$PipeName, [string]$OpsFile)
. (Join-Path $ScriptsDir 'woc-app-common.ps1')
$script:daemonPipe = $PipeName
$exe = Join-Path $env:TEMP ('woc-missing-helper-' + [guid]::NewGuid().ToString('N') + '.exe')
Invoke-WocBatchCli -Ops $OpsFile -ExePath $exe -StopOnError -TimeoutSec 5
'@
            $run = Invoke-ChildPowerShell $runner @($ScriptsDir, $f.Pipe, $opsFile)
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'read,write' 'child received commands'
            Assert-Equal $run.Code 2 'child exit code'
            $text = $run.Output.Trim()
            Assert-True ($text.StartsWith('{')) ('child output not JSON: ' + $text)
            $json = $text | ConvertFrom-Json
            Assert-Equal ([bool]$json.ok) $false 'child top ok'
            Assert-Equal $json.result.count 3 'child count'
            Assert-Equal $json.result.okCount 1 'child okCount'
            Assert-Equal $json.result.failedCount 1 'child failedCount'
            Assert-Equal $json.result.skippedCount 1 'child skippedCount'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-all-fail-default' {
        $f = New-FakeServer 'all_fail'
        try {
            $ops = @(
                [pscustomobject]@{ cmd = 'read' },
                [pscustomobject]@{ cmd = 'write' },
                [pscustomobject]@{ cmd = 'save' }
            )
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 5
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'read,write,save' 'received commands'
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['result']['okCount'] 0 'okCount'
            Assert-Equal $r['result']['failedCount'] 3 'failedCount'
            Assert-Equal $r['result']['skippedCount'] 0 'skippedCount'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-header-partial' {
        $f = New-FakeServer 'header_partial'
        try {
            $ops = @([pscustomobject]@{ cmd = 'write' }, [pscustomobject]@{ cmd = 'save' })
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 5
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'write' 'received commands'
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['result']['failedCount'] 1 'failedCount'
            Assert-Equal $r['result']['skippedCount'] 1 'skippedCount'
            Assert-Equal $r['result']['ops'][0]['error'].outcome 'unknown' 'unknown outcome'
            Assert-Equal ([bool]$r['result']['ops'][1]['skipped']) $true 'remaining skipped'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-body-partial' {
        $f = New-FakeServer 'body_partial'
        try {
            $ops = @([pscustomobject]@{ cmd = 'write' }, [pscustomobject]@{ cmd = 'save' })
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 5
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'write' 'received commands'
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['result']['failedCount'] 1 'failedCount'
            Assert-Equal $r['result']['skippedCount'] 1 'skippedCount'
            Assert-Equal $r['result']['ops'][0]['error'].outcome 'unknown' 'unknown outcome'
            Assert-Equal ([bool]$r['result']['ops'][1]['skipped']) $true 'remaining skipped'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-disconnect-no-retry' {
        $f = New-FakeServer 'disconnect_after_read'
        try {
            $ops = @([pscustomobject]@{ cmd = 'write' }, [pscustomobject]@{ cmd = 'save' })
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 5
            Assert-Equal $f.Server.CountCommand('write') 1 'write sent at most once'
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'write' 'received commands'
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['result']['failedCount'] 1 'failedCount'
            Assert-Equal $r['result']['skippedCount'] 1 'skippedCount'
            Assert-Equal $r['result']['ops'][0]['error'].outcome 'unknown' 'unknown outcome'
            Assert-Equal ([bool]$r['result']['ops'][1]['skipped']) $true 'remaining skipped in default mode'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-timeout-no-retry' {
        $f = New-FakeServer 'delay_timeout' 1800
        try {
            $ops = @([pscustomobject]@{ cmd = 'write' }, [pscustomobject]@{ cmd = 'save' })
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 1
            $sw.Stop()
            Assert-True ($sw.ElapsedMilliseconds -lt 3500) ('batch timeout took ' + $sw.ElapsedMilliseconds + ' ms')
            Assert-Equal $f.Server.CountCommand('write') 1 'write sent at most once'
            $cmds = Get-OpCommands $f.Server
            Assert-Equal ($cmds -join ',') 'write' 'received commands'
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['result']['failedCount'] 1 'failedCount'
            Assert-Equal $r['result']['skippedCount'] 1 'skippedCount'
            Assert-Equal $r['result']['ops'][0]['error'].code 'TIMEOUT' 'timeout code'
            Assert-Equal $r['result']['ops'][0]['error'].outcome 'unknown' 'unknown outcome'
            Assert-Equal ([bool]$r['result']['ops'][1]['skipped']) $true 'remaining skipped'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'batch-probe-silent-no-spawn' {
        $f = New-FakeServer 'probe_silent'
        try {
            $before = $script:spawnAttempts
            $ops = @([pscustomobject]@{ cmd = 'read' }, [pscustomobject]@{ cmd = 'write' })
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops $ops -TimeoutSec 1
            $sw.Stop()
            Assert-True ($sw.ElapsedMilliseconds -lt 3500) ('silent probe took ' + $sw.ElapsedMilliseconds + ' ms')
            Assert-Equal $script:spawnAttempts $before 'no new helper started'
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['error']['code'] 'DAEMON_BUSY' 'busy error code'
            Assert-Equal (Get-OpCommands $f.Server).Count 0 'no batch op sent after silent probe'
            Assert-Equal $f.Server.CountCommand('ping') 1 'only the startup probe ping was sent'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'pipe-write-timeout-bounded' {
        $f = New-FakeServer 'stall_no_read'
        try {
            $big = '{"cmd":"write","data":"' + ('a' * 4000000) + '"}'
            $script:wocLastPipeStatus = $null
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $resp = Invoke-WocPipeOnce -PipeName $f.Pipe -Json $big -ConnectMs 500 -TimeoutMs 300
            $sw.Stop()
            Assert-True ($null -eq $resp) 'request should fail on timeout'
            Assert-True ($sw.ElapsedMilliseconds -lt 3000) ('write timeout took ' + $sw.ElapsedMilliseconds + ' ms')
            Assert-True ($null -ne $script:wocLastPipeStatus) 'status object recorded'
            Assert-Equal ([bool]$script:wocLastPipeStatus['timedOut']) $true 'timedOut flag'
            Assert-Equal ([bool]$script:wocLastPipeStatus['sent']) $true 'sent flag'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'daemon-first-sent-disconnect-no-fallback' {
        $f = New-FakeServer 'disconnect_after_read'
        try {
            $runner = Write-ChildScript 'run-daemon-disconnect.ps1' @'
param([string]$ScriptsDir, [string]$PipeName)
. (Join-Path $ScriptsDir 'woc-app-common.ps1')
$script:daemonPipe = $PipeName
$exe = Join-Path $env:TEMP ('woc-missing-helper-' + [guid]::NewGuid().ToString('N') + '.exe')
$null = Invoke-WocDaemonFirst -Command 'write' -Json '{"cmd":"write","doc":"x.docx"}' -TimeoutSec 2 -ExePath $exe
[Console]::Out.Write('FALLBACK_PATH_REACHED')
exit 0
'@
            $run = Invoke-ChildPowerShell $runner @($ScriptsDir, $f.Pipe)
            Assert-Equal $run.Code 2 'child exit code'
            Assert-True ($run.Output -notmatch 'FALLBACK_PATH_REACHED') 'one-shot fallback must not run after send'
            Assert-Equal $f.Server.CountCommand('write') 1 'write sent once'
            $text = $run.Output.Trim()
            Assert-True ($text.StartsWith('{')) ('child output not JSON: ' + $text)
            $json = $text | ConvertFrom-Json
            Assert-Equal ([bool]$json.ok) $false 'error envelope'
            Assert-Equal $json.error.outcome 'unknown' 'outcome unknown'
        } finally { $f.Server.Stop() }
    }

    Invoke-Case 'daemon-first-unsent-fallback-allowed' {
        $pipe = 'woc-test-missing-' + $PID + '-' + [guid]::NewGuid().ToString('N')
        $runner = Write-ChildScript 'run-daemon-unsent.ps1' @'
param([string]$ScriptsDir, [string]$PipeName)
. (Join-Path $ScriptsDir 'woc-app-common.ps1')
$script:daemonPipe = $PipeName
$exe = Join-Path $env:TEMP ('woc-missing-helper-' + [guid]::NewGuid().ToString('N') + '.exe')
$null = Invoke-WocDaemonFirst -Command 'write' -Json '{"cmd":"write","doc":"x.docx"}' -TimeoutSec 1 -ExePath $exe
[Console]::Out.Write('FALLBACK_PATH_REACHED')
exit 0
'@
        $run = Invoke-ChildPowerShell $runner @($ScriptsDir, $pipe)
        Assert-Equal $run.Code 0 'child exit code'
        Assert-True ($run.Output -match 'FALLBACK_PATH_REACHED') 'unsent request still allows one-shot fallback'
    }

    Invoke-Case 'batch-validation-before-execution' {
        $f = New-FakeServer 'mixed'
        try {
            $r = Invoke-WocBatch -PipeName $f.Pipe -ExePath (Get-DummyExe) -Ops @([pscustomobject]@{ cmd = 'read' }, [pscustomobject]@{ doc = 'x' }) -TimeoutSec 5
            Assert-Equal ([bool]$r['ok']) $false 'top ok'
            Assert-Equal $r['error']['code'] 'BAD_ARGS' 'validation error code'
            Assert-Equal @($f.Server.GetCommands()).Count 0 'no request sent before validation'

            $opsFile = Join-Path $TempDir 'bad-ops.json'
            [System.IO.File]::WriteAllText($opsFile, '{"ops":[{"cmd":"read"},{"doc":"x"}]}', (New-Object System.Text.UTF8Encoding($false)))
            $runner = Write-ChildScript 'run-bad-cli.ps1' @'
param([string]$ScriptsDir, [string]$PipeName, [string]$OpsFile)
. (Join-Path $ScriptsDir 'woc-app-common.ps1')
$script:daemonPipe = $PipeName
$exe = Join-Path $env:TEMP ('woc-missing-helper-' + [guid]::NewGuid().ToString('N') + '.exe')
Invoke-WocBatchCli -Ops $OpsFile -ExePath $exe -TimeoutSec 5
'@
            $run = Invoke-ChildPowerShell $runner @($ScriptsDir, $f.Pipe, $opsFile)
            Assert-Equal $run.Code 1 'bad CLI exit code'
            $text = $run.Output.Trim()
            Assert-True ($text.StartsWith('{')) ('bad CLI output not JSON: ' + $text)
            $json = $text | ConvertFrom-Json
            Assert-Equal $json.error.code 'BAD_ARGS' 'bad CLI error code'
            Assert-Equal @($f.Server.GetCommands()).Count 0 'bad CLI sent nothing'
        } finally { $f.Server.Stop() }
    }
}
finally {
    try { Remove-Item -Recurse -Force -LiteralPath $TempDir -ErrorAction SilentlyContinue } catch { }
}

if ($Errors.Count -gt 0) {
    Write-Host ('transport: FAIL - ' + $Errors.Count + ' case(s) failed')
    foreach ($e in $Errors) { Write-Host ('  ' + $e) }
    exit 1
}
Write-Host 'transport: PASS - offline batch/transport checks passed'
exit 0
